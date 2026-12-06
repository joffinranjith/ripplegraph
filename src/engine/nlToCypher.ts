import type { GraphSnapshot, NlTranslation } from '@/types/graph';
import { PropertyGraph } from './propertyGraph';

export type ByokProvider = 'gemini' | 'openai';

export interface ByokConfig {
  provider: ByokProvider;
  apiKey: string;
  model?: string;
}

const GEMINI_MODEL = 'gemini-2.5-flash';
const OPENAI_MODEL = 'gpt-4o-mini';

/** Hints injected into any BYOK prompt so the model targets our real schema. */
export const SCHEMA_HINT = `RippleGraph openCypher schema (Relate property graph):
Nodes:
  (:File {path, language, loc, module})
  (:Symbol {name, kind: 'function'|'endpoint'|'class', file, route, method, public, complexity})
  (:Package {name, version, ecosystem})
  (:CVE {cve, cvss, severity, summary, fixedIn})
  (:ADR {adr, title, status, rule, owner})
  (:AgentSession {agent, model, intent, status, color, nodeId})
Relationships:
  (:Symbol)-[:DEFINES]-(:File)   // stored File->Symbol; traverse either way
  (:Symbol)-[:CALLS]->(:Symbol)
  (:File)-[:IMPORTS]->(:File|:Package)
  (:Package)-[:HAS_VULNERABILITY]->(:CVE)
  (:ADR)-[:GOVERNS]->(:File|:Symbol)
  (:ADR)-[:FORBIDS_DEPENDENCY]->(:Symbol|:File)
  (:AgentSession)-[:HOLDS_LOCK]->(:Symbol)
  (:Symbol)-[:EXPOSES]->(:Symbol) // handler -> public endpoint
Supported: MATCH, OPTIONAL MATCH, WHERE, RETURN, WITH, UNWIND, CREATE, MERGE, SET, DELETE, ORDER BY, LIMIT, SKIP, DISTINCT, COUNT/COLLECT/SUM/AVG/MIN/MAX, variable-length paths *1..5, CASE, IN, CONTAINS, STARTS WITH, coalesce, toString, size.
Write one statement. Use :Symbol {public: true} for public endpoints. Always add LIMIT 100 or less.`;

interface Intent {
  id: string;
  description: string;
  patterns: RegExp[];
  cypher: () => string;
  rationale: string;
}

/**
 * Deterministic intent → openCypher compiler.
 *
 * Every example prompt in the UI is guaranteed to hit an intent here, so the
 * console is fully functional with **zero API keys**. The BYOK path only ever
 * *replaces* this output with a model-authored query, never gates it.
 */
export function buildIntents(graph: PropertyGraph): Intent[] {
  const cve = graph
    .nodesByLabel('CVE')
    .sort((a, b) => Number(b.properties.cvss ?? 0) - Number(a.properties.cvss ?? 0))[0];
  const cveId = String(cve?.properties.cve ?? 'CVE-2026-4189');
  const adr = graph.nodesByLabel('ADR')[0];
  const adrId = String(adr?.properties.adr ?? 'ADR-004');
  const agent = graph.nodesByLabel('AgentSession')[0];
  const agentName = String(agent?.properties.agent ?? 'Agent-Security');

  return [
    {
      id: 'cve-reach',
      description: 'Trace a CVE to every reachable public endpoint',
      patterns: [
        /\bcve\b|\bvulnerab|\bexploit|\brce\b|\breachab|\bsecurity\s+(?:risk|issue|path)/,
        /\bendpoint/,
      ],
      cypher: () => [
        `MATCH (cve:CVE {cve: "${cveId}"})<-[:HAS_VULNERABILITY]-(pkg:Package)`,
        `MATCH (pkg)<-[:IMPORTS]-(file:File)-[:DEFINES]->(symbol:Symbol)`,
        `MATCH p = (symbol)<-[:CALLS*1..4]-(handler:Symbol)-[:EXPOSES]->(endpoint:Symbol)`,
        `WHERE handler <> symbol`,
        `RETURN DISTINCT cve.cve AS cve, cve.cvss AS cvss, pkg.name AS package,`,
        `       file.path AS file, symbol.name AS symbol, handler.name AS handler,`,
        `       endpoint.route AS endpoint, length(p) - 1 AS hops`,
        `ORDER BY cvss DESC, hops ASC, endpoint LIMIT 50`,
      ].join('\n'),
      rationale:
        'Walks CVE ← HAS_VULNERABILITY ← Package ← IMPORTS ← File → DEFINES → Symbol, then follows CALLS* upward to the handler that EXPOSES a public route.',
    },
    {
      id: 'adr-drift',
      description: 'Detect architectural decision drift',
      patterns: [/\badr\b|\bdrift|\bdecision\s+record|\bgovernance|\barchitect|\bviolat|\bbroke/],
      cypher: () => [
        `MATCH (adr:ADR)-[:FORBIDS_DEPENDENCY]->(offender)`,
        `MATCH (adr)-[:GOVERNS]->(governed)`,
        `RETURN adr.adr AS adr, adr.status AS status, adr.rule AS rule,`,
        `       governed.name AS governed, offender.name AS offender,`,
        `       offender.id AS offenderId`,
        `ORDER BY adr.adr LIMIT 100`,
      ].join('\n'),
      rationale:
        'An ADR that both GOVERNS a protected surface and FORBIDS_DEPENDENCY on a concrete offender is drift: the prohibition is attached to live code.',
    },
    {
      id: 'adr-specific',
      description: 'Show one ADR and everything it governs or forbids',
      patterns: [/\badr[- ]?(\d+)/],
      cypher: () => [
        `MATCH (adr:ADR {adr: "${adrId}"})`,
        `OPTIONAL MATCH (adr)-[:GOVERNS]->(governed)`,
        `OPTIONAL MATCH (adr)-[:FORBIDS_DEPENDENCY]->(offender)`,
        `RETURN adr.adr AS adr, adr.title AS title, adr.rule AS rule,`,
        `       collect(DISTINCT governed.name) AS governed,`,
        `       collect(DISTINCT offender.name) AS forbidden`,
      ].join('\n'),
      rationale: `Pins the query to ${adrId} and collects both GOVERNS and FORBIDS_DEPENDENCY targets.`,
    },
    {
      id: 'agent-locks',
      description: 'Show active AI agent locks and overlapping blast zones',
      patterns: [/\bagent|\block|\bwar\s*room|\bcollision|\bconcurren|\boverlap/],
      cypher: () => [
        `MATCH (agent:AgentSession)-[hold:HOLDS_LOCK]->(symbol:Symbol)`,
        `OPTIONAL MATCH (symbol)<-[:CALLS*1..3]-(caller:Symbol)`,
        `RETURN agent.agent AS agent, symbol.name AS lockedSymbol,`,
        `       count(DISTINCT caller) AS overlappingCallers,`,
        `       collect(DISTINCT caller.name)[0..5] AS sampleCallers`,
        `ORDER BY overlappingCallers DESC LIMIT 50`,
      ].join('\n'),
      rationale:
        'Each HOLDS_LOCK is expanded to its 3-hop caller neighbourhood; more overlapping callers means a wider semantic blast zone for that agent.',
    },
    {
      id: 'bottlenecks',
      description: 'Rank the highest-centrality bottleneck functions',
      patterns: [
        /\bbottleneck|\bcentral|\bmost\s+(?:called|critical|important)|\bhotspot|\brank|\bcritical\s+path/,
      ],
      cypher: () => [
        `MATCH (s:Symbol)`,
        `OPTIONAL MATCH (s)<-[:CALLS]-(caller:Symbol)`,
        `WITH s, count(DISTINCT caller) AS directCallers`,
        `OPTIONAL MATCH (s)<-[:CALLS*1..3]-(reachable:Symbol)`,
        `RETURN s.name AS symbol, s.file AS file, s.complexity AS complexity,`,
        `       directCallers, count(DISTINCT reachable) AS transitiveCallers`,
        `ORDER BY transitiveCallers DESC, directCallers DESC LIMIT 5`,
      ].join('\n'),
      rationale:
        'Combines direct fan-in with the 3-hop transitive caller count — the closest pure-Cypher analogue to betweenness centrality.',
    },
    {
      id: 'blast',
      description: 'Blast radius for a named symbol',
      patterns: [/\bblast|\bimpact|\baffect|\bdownstream|\bupstream|\bchange\s+impact/],
      cypher: () => [
        `MATCH (origin:Symbol {name: "processPayment"})`,
        `OPTIONAL MATCH (origin)-[:CALLS*1..4]->(callee:Symbol)`,
        `OPTIONAL MATCH (origin)<-[:CALLS*1..4]-(caller:Symbol)`,
        `RETURN origin.name AS origin,`,
        `       collect(DISTINCT callee.name) AS downstream,`,
        `       collect(DISTINCT caller.name) AS upstream`,
      ].join('\n'),
      rationale:
        'Bidirectional CALLS* expansion from a named symbol; this is the Cypher equivalent of the Blast Radius tab.',
    },
    {
      id: 'endpoints',
      description: 'List every public endpoint and its handler',
      patterns: [/\bendpoint|\broute|\bapi\b|\bpublic\s+(?:surface|api)/],
      cypher: () => [
        `MATCH (handler:Symbol)-[:EXPOSES]->(endpoint:Symbol)`,
        `RETURN endpoint.route AS route, endpoint.method AS method, handler.name AS handler,`,
        `       handler.file AS file`,
        `ORDER BY route LIMIT 100`,
      ].join('\n'),
      rationale:
        'EXPOSES is stored handler → endpoint, so this is a single forward hop with no path expansion.',
    },
    {
      id: 'packages',
      description: 'Inventory packages and their advisories',
      patterns: [/\bpackage|\bdependenc|\bthird[- ]party|\bsbom|\binventory/],
      cypher: () => [
        `MATCH (pkg:Package)`,
        `OPTIONAL MATCH (pkg)-[:HAS_VULNERABILITY]->(cve:CVE)`,
        `OPTIONAL MATCH (pkg)<-[:IMPORTS]-(file:File)`,
        `RETURN pkg.name AS package, pkg.version AS version,`,
        `       collect(DISTINCT cve.cve) AS advisories,`,
        `       count(DISTINCT file) AS importers`,
        `ORDER BY importers DESC LIMIT 100`,
      ].join('\n'),
      rationale:
        'Aggregates advisories and importers per package so the result ranks direct blast surface.',
    },
    {
      id: 'governed-files',
      description: 'Which files are governed by an ADR?',
      patterns: [/\bgoverned|\bprotected\s+file|\bconstraint|\brule/],
      cypher: () => [
        `MATCH (adr:ADR)-[:GOVERNS]->(target)`,
        `RETURN adr.adr AS adr, adr.status AS status, target.name AS target,`,
        `       labels(target)[0] AS targetType`,
        `ORDER BY adr.adr LIMIT 100`,
      ].join('\n'),
      rationale: 'Forward GOVERNS projection with the target label surfaced as a column.',
    },
    {
      id: 'callers-of',
      description: 'Who calls a named function?',
      patterns: [/\bwho\s+calls|\bcallers?\s+of|\bcalls\s+to|\bdepends?\s+on\s+([A-Za-z_]\w*)/],
      cypher: () => [
        `MATCH (target:Symbol {name: "signPayload"})<-[:CALLS*1..3]-(caller:Symbol)`,
        `RETURN DISTINCT caller.name AS caller, caller.file AS file`,
        `ORDER BY caller LIMIT 100`,
      ].join('\n'),
      rationale:
        'CALLS is stored caller → callee, so callers are found by reversing the relationship with CALLS*1..3.',
    },
    {
      id: 'agents-named',
      description: `Show what ${agentName} holds`,
      patterns: [/\bagent[- ]?(security|payments|ledger)\b/],
      cypher: () => [
        `MATCH (agent:AgentSession {agent: "${agentName}"})-[:HOLDS_LOCK]->(symbol:Symbol)`,
        `OPTIONAL MATCH (symbol)-[:CALLS*1..2]->(downstream:Symbol)`,
        `RETURN agent.agent AS agent, agent.intent AS intent, symbol.name AS locked,`,
        `       collect(DISTINCT downstream.name) AS writeSurface`,
      ].join('\n'),
      rationale: 'One agent, its locks, and the downstream symbols inside its write surface.',
    },
    {
      id: 'risk-ranking',
      description: 'Rank symbols by risk indicators',
      patterns: [/\brisk|\bdanger|\bsevere|\bworst|\bhighest/],
      cypher: () => [
        `MATCH (s:Symbol)`,
        `WHERE s.complexity IS NOT NULL`,
        `OPTIONAL MATCH (s)<-[:CALLS]-(caller:Symbol)`,
        `RETURN s.name AS symbol, s.complexity AS complexity,`,
        `       count(DISTINCT caller) AS callers,`,
        `       s.complexity * 2 + count(DISTINCT caller) AS riskScore`,
        `ORDER BY riskScore DESC LIMIT 10`,
      ].join('\n'),
      rationale:
        'Deterministic risk proxy from static complexity plus call-graph fan-in, ranked in Cypher with a computed projection.',
    },
    {
      id: 'count-nodes',
      description: 'Count everything in the graph',
      patterns: [/\bhow\s+many|\bcount\b|\bstatistic|\bsize\s+of\s+the\s+graph/],
      cypher: () => [
        `MATCH (n)`,
        `RETURN count(n) AS nodes,`,
        `       count(DISTINCT labels(n)[0]) AS labelKinds`,
      ].join('\n'),
      rationale: 'A single aggregate over all nodes; no relationship expansion needed.',
    },
  ];
}

/** Default example prompts shown as chips in the console. */
export function examplePrompts(graph: PropertyGraph): string[] {
  const cve = graph
    .nodesByLabel('CVE')
    .sort((a, b) => Number(b.properties.cvss ?? 0) - Number(a.properties.cvss ?? 0))[0];
  const adr = graph.nodesByLabel('ADR')[0];
  const agent = graph.nodesByLabel('AgentSession')[0];
  const cveId = String(cve?.properties.cve ?? 'CVE-2026-4189');
  const adrId = String(adr?.properties.adr ?? 'ADR-004');
  const agentName = String(agent?.properties.agent ?? 'Agent-Security');
  const prompts: string[] = [];

  if (cve) prompts.push(`Which public endpoints can ${cveId} reach?`);
  if (adr) prompts.push(`Detect ${adrId} architectural drift`);
  if (agent) prompts.push(`Show what ${agentName} has locked`);
  prompts.push('Show active agent locks and overlapping blast zones');
  prompts.push('Rank the top 5 bottleneck functions');
  prompts.push('What is the blast radius of processPayment?');
  prompts.push('List every public endpoint and its handler');
  prompts.push('Which packages have advisories?');
  return prompts.slice(0, 7);
}

/** Keyword weights let a specific phrase outrank an incidental keyword. */
const INTENT_WEIGHTS: Record<string, Array<{ pattern: RegExp; weight: number }>> = {
  'cve-reach': [
    { pattern: /\b(cve|vulnerab|exploit|rce|reachab)/, weight: 3 },
    { pattern: /\b(endpoint|route|reach)/, weight: 2 },
  ],
  'adr-drift': [
    { pattern: /\b(drift|violat|broke)/, weight: 4 },
    { pattern: /\b(adr|decision record|governance)/, weight: 2 },
  ],
  'agent-locks': [
    { pattern: /\block|\blocked|\blocking/, weight: 4 },
    { pattern: /\b(agent|collision|concurren|overlap)/, weight: 3 },
  ],
  bottlenecks: [
    { pattern: /\bbottleneck|centrality|hotspot/, weight: 4 },
    { pattern: /\brank|top\s+\d+|highest|most\s+(?:called|critical)/, weight: 2 },
  ],
  blast: [
    { pattern: /\bblast|impact radius|ripple/, weight: 4 },
    { pattern: /\baffect|downstream|upstream|change impact/, weight: 2 },
  ],
  endpoints: [
    { pattern: /\bendpoint|\broute\b|\bpublic (?:api|surface)/, weight: 3 },
    { pattern: /\blist|enumerate|every|all\b/, weight: 1 },
  ],
  packages: [
    { pattern: /\bpackage|dependenc|sbom|third[- ]party/, weight: 3 },
    { pattern: /\badvisor|inventory|version/, weight: 2 },
  ],
  'governed-files': [{ pattern: /\bgoverned|protected|constraint|\brule\b/, weight: 3 }],
  'callers-of': [{ pattern: /\bwho calls|callers of|calls to|who uses/, weight: 4 }],
  'agents-named': [{ pattern: /\bagent[- ]?(security|payments|ledger)/, weight: 4 }],
  'risk-ranking': [{ pattern: /\brisk|danger|severe|worst|highest/, weight: 2 }],
  'count-nodes': [{ pattern: /\bhow many|count|statistic/, weight: 3 }],
};

/**
 * Compile natural language to openCypher using only the in-repo intent table.
 * Deterministic, offline, and covered by tests.
 */
export function compileNl(query: string, graph: PropertyGraph): NlTranslation {
  const text = query.toLowerCase().trim();
  const intents = buildIntents(graph);

  if (!text) {
    return {
      cypher: 'MATCH (n) RETURN n LIMIT 25',
      rationale: 'Empty prompt; returning a sample projection.',
      matchedIntent: 'fallback',
      confidence: 0,
      source: 'deterministic',
      examplePrompts: examplePrompts(graph),
    };
  }

  // Specific ADR ids win over the generic ADR intent.
  const adrMention = query.match(/\badr[-_ ]?(\d{2,4})\b/i);
  if (adrMention) {
    const id = `ADR-${adrMention[1].padStart(3, '0')}`;
    const exists = graph
      .nodesByLabel('ADR')
      .some((node) => String(node.properties.adr) === id);
    if (exists) {
      return {
        cypher: [
          `MATCH (adr:ADR {adr: "${id}"})`,
          `OPTIONAL MATCH (adr)-[:GOVERNS]->(governed)`,
          `OPTIONAL MATCH (adr)-[:FORBIDS_DEPENDENCY]->(offender)`,
          `RETURN adr.adr AS adr, adr.title AS title, adr.status AS status, adr.rule AS rule,`,
          `       collect(DISTINCT governed.name) AS governed,`,
          `       collect(DISTINCT offender.name) AS forbidden`,
        ].join('\n'),
        rationale: `Matched an explicit decision-record reference (${id}); governance pivot with both GOVERNS and FORBIDS_DEPENDENCY.`,
        matchedIntent: 'adr-specific',
        confidence: 0.93,
        source: 'deterministic',
        examplePrompts: examplePrompts(graph),
      };
    }
  }

  // A named agent is more specific than a generic lock question.
  const agentMention = query.match(/\bagent[- ]?(security|payments|ledger)\b/i);
  if (agentMention) {
    const agentName = `Agent-${agentMention[1][0].toUpperCase()}${agentMention[1].slice(1).toLowerCase()}`;
    const exists = graph
      .nodesByLabel('AgentSession')
      .some((node) => String(node.properties.agent) === agentName);
    if (exists) {
      const intent = intents.find((candidate) => candidate.id === 'agents-named');
      if (intent) {
        return {
          cypher: `MATCH (agent:AgentSession {agent: "${agentName}"})-[:HOLDS_LOCK]->(symbol:Symbol)\nOPTIONAL MATCH (symbol)-[:CALLS*1..2]->(downstream:Symbol)\nRETURN agent.agent AS agent, agent.intent AS intent, symbol.name AS locked,\n       collect(DISTINCT downstream.name) AS writeSurface`,
          rationale: `Resolved a specific agent (${agentName}) and projected its HELD symbols plus their 2-hop callees.`,
          matchedIntent: 'agents-named',
          confidence: 0.92,
          source: 'deterministic',
          examplePrompts: examplePrompts(graph),
        };
      }
    }
  }

  // Named function mention ("blast radius of processPayment", "who calls signPayload").
  const named = matchKnownSymbol(query, graph);
  const isCallerQuestion = /\b(who\s+calls|callers?\s+of|calls\s+to|who\s+uses)\b/.test(text);
  if (named && (isCallerQuestion || /\bblast|impact|radius|affect|change\b/.test(text))) {
    if (isCallerQuestion) {
      return {
        cypher: [
          `MATCH (target:Symbol {name: "${named.name}"})<-[:CALLS*1..3]-(caller:Symbol)`,
          `RETURN DISTINCT caller.name AS caller, caller.file AS file`,
          `ORDER BY caller LIMIT 100`,
        ].join('\n'),
        rationale: `Resolved "${named.name}" to ${named.id} and reversed CALLS*1..3 to list callers.`,
        matchedIntent: 'callers-of',
        confidence: 0.9,
        source: 'deterministic',
        examplePrompts: examplePrompts(graph),
      };
    }
    return {
      cypher: [
        `MATCH (origin:Symbol {name: "${named.name}"})`,
        `OPTIONAL MATCH (origin)-[:CALLS*1..4]->(callee:Symbol)`,
        `OPTIONAL MATCH (origin)<-[:CALLS*1..4]-(caller:Symbol)`,
        `RETURN origin.name AS origin, collect(DISTINCT callee.name) AS downstream,`,
        `       collect(DISTINCT caller.name) AS upstream`,
      ].join('\n'),
      rationale: `Resolved "${named.name}" and expanded CALLS in both directions up to 4 hops.`,
      matchedIntent: 'blast',
      confidence: 0.88,
      source: 'deterministic',
      examplePrompts: examplePrompts(graph),
    };
  }

  const scored = intents
    .map((intent) => {
      const weights = INTENT_WEIGHTS[intent.id] ?? [];
      const weightScore = weights.reduce(
        (total, entry) => (entry.pattern.test(text) ? total + entry.weight : total),
        0,
      );
      const patternScore = intent.patterns.reduce(
        (total, pattern) => (pattern.test(text) ? total + 1 : total),
        0,
      );
      return { intent, score: weightScore + patternScore * 0.5 };
    })
    .sort((a, b) => b.score - a.score || a.intent.id.localeCompare(b.intent.id));

  const best = scored[0];
  if (best && best.score >= 1) {
    const confidence = Math.min(0.97, 0.5 + best.score * 0.1);
    return {
      cypher: best.intent.cypher(),
      rationale: best.intent.rationale,
      matchedIntent: best.intent.id,
      confidence: Number(confidence.toFixed(2)),
      source: 'deterministic',
      examplePrompts: examplePrompts(graph),
    };
  }

  // Graceful fallback: keyword search across names instead of failing.
  const words = query
    .split(/\s+/)
    .map((word) => word.replace(/[^\w-]/g, ''))
    .filter((word) => word.length > 3 && !['what', 'which', 'show', 'list', 'find', 'does'].includes(word.toLowerCase()))
    .slice(0, 3);
  const needle = words[0] ?? 'Payment';
  return {
    cypher: [
      `MATCH (n)`,
      `WHERE toLower(n.name) CONTAINS toLower("${escapeForCypher(needle)}")`,
      `RETURN labels(n)[0] AS label, n.name AS name, n.id AS id`,
      `ORDER BY name LIMIT 50`,
    ].join('\n'),
    rationale: `No intent matched strongly; fell back to a case-insensitive name search for "${needle}". Edit the query or use a preset chip.`,
    matchedIntent: 'fallback-search',
    confidence: 0.35,
    source: 'deterministic',
    examplePrompts: examplePrompts(graph),
  };
}

function escapeForCypher(value: string): string {
  return value.replace(/["\\]/g, '\\$&');
}

function matchKnownSymbol(
  query: string,
  graph: PropertyGraph,
): { id: string; name: string } | null {
  const lower = query.toLowerCase();
  const symbols = graph.nodesByLabel('Symbol');
  const matches = symbols
    .filter((node) => lower.includes(node.name.toLowerCase()) && node.name.length > 3)
    .sort((a, b) => b.name.length - a.name.length);
  if (!matches.length) return null;
  return { id: matches[0].id, name: matches[0].name };
}

/* ------------------------------------------------------------------ */
/* BYOK enhancement                                                    */
/* ------------------------------------------------------------------ */

export interface ByokEnhanceResult {
  ok: boolean;
  translation?: NlTranslation;
  error?: string;
}

/**
 * Optional model-assisted translation. Falls back to `compileNl` on any error
 * so the feature never breaks — a bad key degrades to local mode, never to a
 * dead button.
 */
export async function enhanceWithByok(
  query: string,
  graph: PropertyGraph,
  config: ByokConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<ByokEnhanceResult> {
  const fallback = compileNl(query, graph);
  if (!config.apiKey.trim()) {
    return { ok: true, translation: fallback };
  }

  const provider = config.provider;
  const prompt = `${SCHEMA_HINT}\n\nConvert this question to one openCypher statement. Reply with the Cypher only, no markdown fences, no commentary.\n\nQuestion: ${query}`;

  try {
    if (provider === 'gemini') {
      const model = config.model ?? GEMINI_MODEL;
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(config.apiKey)}`;
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0, maxOutputTokens: 900 },
        }),
      });
      if (!response.ok) {
        // The error text promises "using local compiler"; actually deliver it.
        // Returning `{ok:false}` alone left the console with no translation and
        // no notice, so a bad key silently did nothing.
        return {
          ok: false,
          error: `Gemini HTTP ${response.status}. Using local compiler.`,
          translation: fallback,
        };
      }
      const payload = (await response.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const text = payload.candidates?.[0]?.content?.parts?.map((part) => part.text ?? '').join('') ?? '';
      return finalize(text, fallback, 'gemini');
    }

    if (provider === 'openai') {
      const model = config.model ?? OPENAI_MODEL;
      const response = await fetchImpl('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0,
          max_tokens: 900,
          messages: [
            { role: 'system', content: SCHEMA_HINT },
            {
              role: 'user',
              content: `Convert this question to one openCypher statement. Reply with Cypher only.\n\nQuestion: ${query}`,
            },
          ],
        }),
      });
      if (!response.ok) {
        return {
          ok: false,
          error: `OpenAI HTTP ${response.status}. Using local compiler.`,
          translation: fallback,
        };
      }
      const payload = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const text = payload.choices?.[0]?.message?.content ?? '';
      return finalize(text, fallback, 'openai');
    }

    return { ok: true, translation: fallback };
  } catch (error) {
    return {
      ok: false,
      error: `${error instanceof Error ? error.message : 'Network error'}. Using local compiler.`,
      translation: fallback,
    };
  }
}

function finalize(
  raw: string,
  fallback: NlTranslation,
  source: 'gemini' | 'openai',
): ByokEnhanceResult {
  const cleaned = raw
    .replace(/^```(?:cypher|sql)?\s*/i, '')
    .replace(/```$/i, '')
    .trim();
  if (!cleaned || !/match|create|merge|unwind|with|return/i.test(cleaned)) {
    return {
      ok: false,
      error: 'Model returned no usable Cypher. Using local compiler.',
      translation: fallback,
    };
  }
  return {
    ok: true,
    translation: {
      cypher: cleaned,
      rationale: `Generated by ${source === 'gemini' ? 'Gemini' : 'OpenAI'} with the live schema injected. Review before running; the local compiler is always available as a fallback.`,
      matchedIntent: 'byok',
      confidence: 0.8,
      source,
      examplePrompts: fallback.examplePrompts,
    },
  };
}

/** Node type convenience re-export used by the UI layer. */
export type { GraphSnapshot };
