import { describe, expect, it } from 'vitest';
import { CypherEngine, CypherSyntaxError, CypherRuntimeError } from '@/engine/cypherEngine';
import { PRESET_QUERIES } from '@/components/CypherConsole';
import { getScenario } from '@/data/demoScenarios';
import { buildCypherExport } from '@/engine/exporter';
import { toRelateCliEnvelope, toRelateCliJson } from '@/engine/relateEnvelope';
import type { CypherEnvelope, GraphSnapshot, RelateNodeProjection } from '@/types/graph';

const engine = () => new CypherEngine(getScenario('fincore').graph);

function rows(query: string) {
  const result = engine().run(query);
  expect(result.ok, result.error?.message).toBe(true);
  return result.envelope.rows;
}

describe('CypherEngine — Relate envelope contract', () => {
  it('emits exactly the relate --mode envelope shape', () => {
    const result = engine().run('MATCH (n) RETURN count(n) AS total');
    const envelope: CypherEnvelope = result.envelope;

    expect(Object.keys(envelope).sort()).toEqual(
      ['columnTypes', 'columns', 'executionMs', 'notifications', 'rows', 'truncated'].sort(),
    );
    expect(envelope.columns).toEqual(['total']);
    expect(envelope.columnTypes).toEqual([{ name: 'total', type: 'Integer' }]);
    expect(envelope.rows).toEqual([{ total: 36 }]);
    expect(envelope.truncated).toBe(false);
    expect(envelope.notifications).toEqual([]);
    expect(envelope.executionMs).toBeGreaterThanOrEqual(0);
  });

  it('infers column types from the returned values', () => {
    const result = engine().run(
      'MATCH (n:Symbol {name: "signPayload"}) RETURN n.name AS name, n.complexity AS complexity',
    );
    expect(result.envelope.columnTypes).toEqual([
      { name: 'name', type: 'String' },
      { name: 'complexity', type: 'Integer' },
    ]);
  });

  it('projects nodes as Relate node values with labels and properties', () => {
    const result = engine().run('MATCH (n:Package {name: "lodash"}) RETURN n LIMIT 1');
    const value = result.envelope.rows[0].n as RelateNodeProjection;
    expect(value.__kind).toBe('node');
    expect(value.labels).toEqual(['Package']);
    expect(value.properties.name).toBe('lodash');
    expect(value.properties.version).toBe('4.17.19');
  });

  it('reports an empty query as a syntax error envelope', () => {
    const result = engine().run('   ');
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('SyntaxError');
    expect(result.envelope.rows).toEqual([]);
    expect(result.envelope.notifications[0].severity).toBe('WARNING');
  });

  it('reports syntax errors with a source position', () => {
    const result = engine().run('MATCH (n RETURN n');
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('SyntaxError');
    expect(result.error?.position).toBeGreaterThan(0);
    expect(result.envelope.notifications[0].code).toBe('Neo.ClientError.Statement.SyntaxError');
  });

  it('throws typed errors from the low-level parser', () => {
    expect(() => engine().queryRows('MATCH (n')).toThrow(CypherSyntaxError);
    expect(CypherSyntaxError.prototype).toBeInstanceOf(Error);
    expect(CypherRuntimeError.prototype).toBeInstanceOf(Error);
  });

  it('truncates long results and adds an INFORMATION notification', () => {
    const result = engine().run('MATCH (n) RETURN n.name AS name', { limit: 5 });
    expect(result.envelope.rows).toHaveLength(5);
    expect(result.envelope.truncated).toBe(true);
    expect(result.envelope.notifications.map((n) => n.code)).toContain(
      'Neo.ClientNotification.Result.Truncated',
    );
  });

  it('honours explicit SKIP and LIMIT over the context limit', () => {
    const result = engine().run('MATCH (n:Symbol) RETURN n.name AS name ORDER BY name SKIP 2 LIMIT 3', {
      limit: 1,
    });
    expect(result.envelope.rows).toHaveLength(3);
    expect(result.envelope.truncated).toBe(false);
  });
});

describe('CypherEngine — query language', () => {
  it('filters on node properties and relationship patterns', () => {
    const result = rows(
      'MATCH (h:Symbol)-[:EXPOSES]->(e:Symbol) WHERE e.public = true RETURN h.name AS handler ORDER BY handler',
    );
    expect(result.map((row) => row.handler)).toEqual([
      'handleCreatePayment',
      'handleStripeWebhook',
      'refundPayment',
    ]);
  });

  it('supports variable-length path traversal', () => {
    const result = rows(
      'MATCH (origin:Symbol {name: "signPayload"})<-[:CALLS*1..4]-(caller:Symbol) RETURN DISTINCT caller.name AS caller ORDER BY caller',
    );
    expect(result.map((row) => row.caller)).toEqual(
      expect.arrayContaining(['handleStripeWebhook', 'handleCreatePayment', 'authorizePayment']),
    );
    expect(result.length).toBe(9);
  });

  it('supports OPTIONAL MATCH, WITH and aggregation', () => {
    const result = rows(
      'MATCH (s:Symbol) OPTIONAL MATCH (s)<-[:CALLS]-(caller:Symbol) WITH s, count(DISTINCT caller) AS directCallers RETURN s.name AS symbol, directCallers ORDER BY directCallers DESC LIMIT 3',
    );
    expect(result[0]).toEqual({ symbol: 'signPayload', directCallers: 5 });
  });

  it('returns null for unmatched optional patterns instead of dropping rows', () => {
    const result = rows(
      'MATCH (pkg:Package) OPTIONAL MATCH (pkg)-[:HAS_VULNERABILITY]->(cve:CVE) RETURN pkg.name AS package, cve.cve AS advisory ORDER BY package',
    );
    const express = result.find((row) => row.package === 'express');
    expect(express).toBeDefined();
    expect(express?.advisory).toBeNull();
  });

  it('supports collect, list slicing and size()', () => {
    const result = rows(
      'MATCH (n:Symbol) RETURN collect(n.name)[0..2] AS sample, size(collect(n.name)) AS total',
    );
    expect(Array.isArray(result[0].sample)).toBe(true);
    expect((result[0].sample as string[]).length).toBe(2);
    expect(result[0].total).toBe(14);
  });

  it('preselects the highest-scoring preset query result', () => {
    const preset = PRESET_QUERIES[0].cypher;
    const result = rows(preset);
    expect(result.length).toBeGreaterThan(0);
    expect(result[0].cve).toBe('CVE-2026-4189');
    // Shortest exploit route: webhook handler calls the XML parser directly.
    expect(result[0].endpoint).toBe('POST /api/webhooks/stripe');
    expect(result[0].handler).toBe('handleStripeWebhook');
    expect(result[0].hops).toBe(1);
    // The handler that is itself the vulnerable symbol is not a call path.
    expect(result.every((row) => row.handler !== row.symbol)).toBe(true);
  });

  it('formats presets with a stable alias for every projected column', () => {
    for (const preset of PRESET_QUERIES) {
      const result = engine().run(preset.cypher);
      expect(result.ok, `${preset.id}: ${result.error?.message}`).toBe(true);
      for (const column of result.envelope.columnTypes) {
        expect(column.name.trim()).not.toBe('');
        expect(column.name).not.toMatch(/\s{2,}/);
      }
    }
  });

  it('runs the ADR drift preset', () => {
    const result = rows(`MATCH (adr:ADR {adr: "ADR-004"})
OPTIONAL MATCH (adr)-[:GOVERNS]->(governed)
OPTIONAL MATCH (adr)-[:FORBIDS_DEPENDENCY]->(offender)
RETURN adr.adr AS adr, collect(DISTINCT governed.name) AS governed,
       collect(DISTINCT offender.name) AS forbidden`);
    expect(result[0].adr).toBe('ADR-004');
    expect(result[0].forbidden).toContain('authorizePayment');
  });

  it('supports CASE expressions over properties', () => {
    const result = rows(
      'MATCH (s:Symbol {name: "processPayment"}) RETURN s.name AS name, CASE WHEN s.complexity > 30 THEN "hot" ELSE "cold" END AS heat',
    );
    expect(result).toEqual([{ name: 'processPayment', heat: 'hot' }]);
  });

  it('supports STARTS WITH and regex predicates', () => {
    const starts = rows('MATCH (s:Symbol) WHERE s.name STARTS WITH "sign" RETURN s.name AS name');
    expect(starts).toEqual([{ name: 'signPayload' }]);

    const regex = rows('MATCH (s:Symbol) WHERE s.name =~ ".*Pay.*" RETURN s.name AS name');
    expect(regex.length).toBe(6);
  });

  it('binds and measures a path with MATCH p = ... and shortestPath', () => {
    const result = rows(
      'MATCH (a:File {path: "api/webhooks.ts"})-[:DEFINES]->(s:Symbol) MATCH p = (a)-[:DEFINES]->(s) RETURN length(p) AS len, [n IN nodes(p) | n.name] AS names',
    );
    expect(result[0].len).toBe(1);
    expect(result[0].names).toEqual(['api/webhooks.ts', 'handleStripeWebhook']);

    const shortest = rows(
      'MATCH (held {id: "sym:handleStripeWebhook"}) MATCH p = shortestPath((held)-[*1..4]-(requested:Symbol {name: "signPayload"})) RETURN length(p) AS hops, [n IN nodes(p) | n.name] AS names',
    );
    expect(shortest[0].hops).toBe(1);
    expect(shortest[0].names).toEqual(['handleStripeWebhook', 'signPayload']);
  });

  it('evaluates pattern comprehensions', () => {
    const result = rows(
      'MATCH (s:Symbol {name: "handleStripeWebhook"}) RETURN [(s)-[:CALLS]->(n:Symbol) | n.name] AS callees',
    );
    expect(result[0].callees).toEqual(['processPayment', 'signPayload', 'parseXmlInvoice']);

    const filtered = rows(
      'MATCH (s:Symbol {name: "handleStripeWebhook"}) RETURN [(s)-[:CALLS]->(n:Symbol) WHERE n.complexity > 10 | n.name] AS hot',
    );
    expect(filtered[0].hot).toEqual(['processPayment', 'parseXmlInvoice']);
  });
});

describe('CypherEngine — mutations', () => {
  it('CREATEs a node, persists it, then DELETEs it', () => {
    const db = engine();
    const created = db.run('CREATE (s:Symbol {name: "probeFn", complexity: 4, file: "scratch.ts"}) RETURN s.name AS name');
    expect(created.ok).toBe(true);
    expect(created.mutated).toBe(true);
    expect(created.envelope.rows).toEqual([{ name: 'probeFn' }]);

    const persisted = db.run('MATCH (s:Symbol {name: "probeFn"}) RETURN count(s) AS c');
    expect(persisted.envelope.rows[0].c).toBe(1);

    const deleted = db.run('MATCH (s:Symbol {name: "probeFn"}) DELETE s RETURN count(s) AS remaining');
    expect(deleted.envelope.rows[0].remaining).toBe(0);
    expect(db.getGraph().findNodes((n) => n.name === 'probeFn')).toHaveLength(0);
  });

  it('SETs properties and keeps the snapshot in sync', () => {
    const db = engine();
    const result = db.run(
      'MATCH (a:ADR {adr: "ADR-002"}) SET a.status = "enforced" RETURN a.status AS status',
    );
    expect(result.envelope.rows).toEqual([{ status: 'enforced' }]);
    expect(db.getGraph().getNode('adr:ADR-002')?.properties.status).toBe('enforced');
  });

  it('MERGEs idempotently', () => {
    const db = engine();
    db.run('MERGE (p:Package {name: "probe-pkg"}) RETURN p.name AS name');
    db.run('MERGE (p:Package {name: "probe-pkg"}) RETURN p.name AS name');
    expect(db.getGraph().findNodes((n) => n.name === 'probe-pkg')).toHaveLength(1);
  });

  it('does not mutate the graph when a statement fails', () => {
    const db = engine();
    const before = db.getGraph().edgeCount;
    const result = db.run('MATCH (n:Missing) DELETE n');
    expect(result.ok).toBe(true);
    expect(result.mutated).toBe(false);
    expect(db.getGraph().edgeCount).toBe(before);
  });

  it('rejects deleting a node that still has relationships', () => {
    const db = engine();
    const result = db.run('MATCH (s:Symbol {name: "signPayload"}) DELETE s');
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('RuntimeError');
    expect(db.getGraph().hasNode('sym:signPayload')).toBe(true);
  });

  it('setGraph swaps in a new snapshot', () => {
    const db = engine();
    db.setGraph(getScenario('swarm').graph);
    expect(db.getGraph().nodeCount).toBe(21);
    expect(db.run('MATCH (n) RETURN count(n) AS c').envelope.rows[0].c).toBe(21);
  });
});

describe('native relate CLI envelope serializer', () => {
  it('emits uppercase column types, sorted keys, kind:"node" and phase timings', () => {
    const result = engine().run(
      'MATCH (s:Symbol {name: "signPayload"}) RETURN s AS symbol, s.complexity AS complexity',
    );
    expect(result.ok, result.error?.message).toBe(true);

    const native = toRelateCliEnvelope(result.envelope);
    expect(native.columnTypes).toEqual(['NODE', 'INTEGER']);
    expect(native.columns).toEqual(['symbol', 'complexity']);
    expect(native.truncated).toBe(false);
    expect(native.planCache).toBe('miss');
    expect(Object.keys(native.timings).sort()).toEqual(
      [
        'elapsed_ms',
        'execute_ms',
        'lex_parse_ms',
        'lower_ms',
        'parse_ms',
        'plan_ms',
        'result_generation_ms',
        'rewrite_ms',
      ].sort(),
    );

    const node = native.rows[0].symbol as Record<string, unknown>;
    expect(node.kind).toBe('node');
    expect(node).not.toHaveProperty('__kind');
    expect(node.labels).toEqual(['Symbol']);
    expect(native.rows[0].complexity).toBe(9);

    const json = toRelateCliJson(result.envelope);
    const parsed = JSON.parse(json);
    // The CLI prints alphabetically sorted keys at every level.
    expect(Object.keys(parsed)).toEqual([...Object.keys(parsed)].sort());
    expect(Object.keys(node).sort()).toEqual(['id', 'kind', 'labels', 'properties']);
    expect(json).not.toContain('__kind');
    expect(json).not.toContain('executionMs');
  });

  it('round-trips every preset through the native contract', () => {
    for (const preset of PRESET_QUERIES) {
      const result = engine().run(preset.cypher);
      expect(result.ok, `${preset.id}: ${result.error?.message}`).toBe(true);
      const native = toRelateCliEnvelope(result.envelope);
      expect(native.columns).toHaveLength(native.columnTypes.length);
      expect(native.rows).toHaveLength(result.envelope.rows.length);
      for (const type of native.columnTypes) expect(type).toMatch(/^[A-Z]+$/);
      expect(() => JSON.parse(toRelateCliJson(result.envelope))).not.toThrow();
    }
  });
});

describe('portable Cypher export', () => {
  it('replays the demo graph into an identical snapshot', () => {
    const scenario = getScenario('fincore');
    const db = replay(buildCypherExport(scenario.graph, scenario));

    const replayed = db.getGraph().snapshot();
    expect(replayed.nodes).toHaveLength(scenario.graph.nodes.length);
    expect(replayed.edges).toHaveLength(scenario.graph.edges.length);
    for (const node of scenario.graph.nodes) {
      const match = replayed.nodes.find((candidate) => candidate.id === node.id);
      expect(match, node.id).toBeDefined();
      // `id` is a real Relate property (MERGE needs it to be idempotent), so it
      // is the one key the replay adds to the in-app property map.
      for (const [key, value] of Object.entries(node.properties)) {
        expect(match?.properties[key], `${node.id}.${key}`).toEqual(value);
      }
      expect(match?.properties.id).toBe(node.id);
    }
    const missingEdges = scenario.graph.edges.filter(
      (edge) =>
        !replayed.edges.some(
          (candidate) =>
            candidate.type === edge.type && candidate.from === edge.from && candidate.to === edge.to,
        ),
    );
    expect(missingEdges).toEqual([]);
  });

  it('escapes free text so quotes, newlines and backslashes survive replay', () => {
    const nasty = 'line one\nline "two"\ttabbed \\ backslash \r carriage';
    const snapshot: GraphSnapshot = {
      nodes: [
        {
          id: 'adr:ADR-999',
          label: 'ADR',
          name: 'Quoted "name"',
          properties: { status: 'accepted', rule: nasty, owner: "o'brien" },
        },
      ],
      edges: [],
    };
    const db = replay(buildCypherExport(snapshot));
    const node = db.getGraph().snapshot().nodes[0];
    expect(node?.name).toBe('Quoted "name"');
    expect(node?.properties.rule).toBe(nasty);
    expect(node?.properties.owner).toBe("o'brien");
  });
});

/** Replay an exported script (minus constraints) into a fresh in-memory engine. */
function replay(script: string): CypherEngine {
  const db = new CypherEngine({ nodes: [], edges: [] });
  for (const statement of splitStatements(script)) {
    if (statement.startsWith('CREATE CONSTRAINT')) continue;
    const result = db.run(statement);
    expect(result.ok, `${result.error?.message}\n${statement.slice(0, 180)}`).toBe(true);
  }
  return db;
}

/** Split a Cypher script on top-level semicolons, ignoring strings and comments. */
function splitStatements(script: string): string[] {
  const statements: string[] = [];
  let buffer = '';
  let quote: string | null = null;
  for (let index = 0; index < script.length; index += 1) {
    const char = script[index];
    if (quote) {
      buffer += char;
      if (char === '\\') {
        buffer += script[index + 1] ?? '';
        index += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === '/' && script[index + 1] === '/') {
      const newline = script.indexOf('\n', index);
      index = newline === -1 ? script.length : newline;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      buffer += char;
      continue;
    }
    if (char === ';') {
      if (buffer.trim()) statements.push(buffer.trim());
      buffer = '';
      continue;
    }
    buffer += char;
  }
  if (buffer.trim()) statements.push(buffer.trim());
  return statements;
}

