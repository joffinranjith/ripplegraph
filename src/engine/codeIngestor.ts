import type {
  GraphEdge,
  GraphNode,
  GraphSnapshot,
  IngestFile,
  IngestResult,
  Properties,
} from '@/types/graph';

export interface IngestOptions {
  /** Maximum bytes of source to read per file. Defaults to 256 KiB. */
  maxFileBytes?: number;
  /** Hard cap on files parsed in a single ingest. */
  maxFiles?: number;
  /** Prefix stripped from uploaded paths (e.g. the chosen root folder). */
  namespace?: string;
}

const TS_EXT = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;
const PY_EXT = /\.py$/i;
const MD_EXT = /\.(md|mdx)$/i;

const IGNORED_DIRS = [
  'node_modules/',
  'dist/',
  'build/',
  '.next/',
  'coverage/',
  '.git/',
  'vendor/',
  '__pycache__/',
  '.venv/',
  'venv/',
];

const STOPWORDS = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'function',
  'return',
  'typeof',
  'require',
  'import',
  'export',
  'const',
  'let',
  'var',
  'new',
  'of',
  'in',
  'do',
  'else',
  'try',
  'await',
  'async',
  'yield',
  'super',
  'this',
  'constructor',
  'then',
  'catch',
  'map',
  'filter',
  'reduce',
  'forEach',
  'push',
  'log',
  'toString',
  'valueOf',
  'print',
  'len',
  'range',
  'str',
  'int',
  'float',
  'dict',
  'list',
  'set',
  'tuple',
  'isinstance',
  'type',
  'self',
  'cls',
  'main',
]);

interface ParsedImport {
  source: string;
  symbols: string[];
}

interface ParsedFile {
  path: string;
  language: 'typescript' | 'javascript' | 'python' | 'markdown';
  imports: ParsedImport[];
  calls: Array<{ from: string; to: string; line: number }>;
  defines: string[];
  complexity: Record<string, number>;
  loc: number;
  adrs: ParsedAdr[];
  packages: string[];
  endpoints: Array<{ symbol: string; route: string; method: string }>;
}

interface ParsedAdr {
  id: string;
  title: string;
  status: string;
  rule: string;
  owner: string;
  forbids: string[];
  governs: string[];
}

/**
 * Static ingestor for real repositories.
 *
 * Parses TypeScript/JavaScript exports + imports + call-sites, Python defs +
 * imports + calls, and Markdown ADRs. It is deliberately conservative: every
 * emitted edge is backed by a syntactic match in the source, so the graph is
 * auditable against the code rather than invented.
 */
export function ingestFiles(files: IngestFile[], options: IngestOptions = {}): IngestResult {
  const maxFileBytes = options.maxFileBytes ?? 256 * 1024;
  const maxFiles = options.maxFiles ?? 1500;
  const namespace = options.namespace ?? '';

  const warnings: string[] = [];
  const languageBreakdown: Record<string, number> = {};
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const nodeIds = new Set<string>();

  const filtered = files
    .filter((file) => !isIgnored(file.path))
    .slice(0, maxFiles);

  if (files.length > maxFiles) {
    warnings.push(
      `Ingest capped at ${maxFiles} files (${files.length - maxFiles} skipped). Narrow the folder or raise maxFiles.`,
    );
  }

  const parsedFiles: ParsedFile[] = [];
  for (const file of filtered) {
    if (file.content.length > maxFileBytes) {
      warnings.push(`${file.path} skipped: exceeds ${Math.round(maxFileBytes / 1024)} KiB limit.`);
      continue;
    }
    const parsed = parseFile(file, namespace);
    if (!parsed) continue;
    parsedFiles.push(parsed);
    languageBreakdown[parsed.language] = (languageBreakdown[parsed.language] ?? 0) + 1;
  }

  if (!parsedFiles.length) {
    warnings.push('No TypeScript, JavaScript, Python, or Markdown files were found.');
  }

  /* ---------------------------------------------------------------- */
  /* Files + symbols                                                  */
  /* ---------------------------------------------------------------- */

  const symbolIdsByName = new Map<string, string[]>();
  const fileNodes = new Map<string, GraphNode>();

  for (const parsed of parsedFiles) {
    const fileId = `file:${parsed.path}`;
    const fileNode: GraphNode = {
      id: fileId,
      label: 'File',
      name: parsed.path,
      properties: {
        name: parsed.path,
        path: parsed.path,
        language: parsed.language,
        loc: parsed.loc,
        module: parsed.path.split('/')[0] ?? parsed.path,
      },
    };
    fileNodes.set(parsed.path, fileNode);
    pushNode(nodes, nodeIds, fileNode);

    for (const symbolName of parsed.defines) {
      const symbolId = `sym:${parsed.path}#${symbolName}`;
      if (nodeIds.has(symbolId)) continue;
      pushNode(nodes, nodeIds, {
        id: symbolId,
        label: 'Symbol',
        name: symbolName,
        properties: {
          name: symbolName,
          kind: 'function',
          file: parsed.path,
          complexity: parsed.complexity[symbolName] ?? 10,
        },
      });
      pushEdge(edges, {
        id: `DEFINES:${fileId}->${symbolId}`,
        type: 'DEFINES',
        from: fileId,
        to: symbolId,
        properties: {},
      });
      const list = symbolIdsByName.get(symbolName) ?? [];
      list.push(symbolId);
      symbolIdsByName.set(symbolName, list);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Endpoints                                                       */
  /* ---------------------------------------------------------------- */

  for (const parsed of parsedFiles) {
    for (const endpoint of parsed.endpoints) {
      const endpointId = `endpoint:${endpoint.method} ${endpoint.route}`;
      pushNode(nodes, nodeIds, {
        id: endpointId,
        label: 'Symbol',
        name: `${endpoint.method} ${endpoint.route}`,
        properties: {
          name: `${endpoint.method} ${endpoint.route}`,
          kind: 'endpoint',
          route: endpoint.route,
          method: endpoint.method,
          public: true,
        },
      });
      const symbolId = `sym:${parsed.path}#${endpoint.symbol}`;
      if (nodeIds.has(symbolId)) {
        pushEdge(edges, {
          id: `EXPOSES:${symbolId}->${endpointId}`,
          type: 'EXPOSES',
          from: symbolId,
          to: endpointId,
          properties: { framework: parsed.language },
        });
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* Imports + packages                                              */
  /* ---------------------------------------------------------------- */

  for (const parsed of parsedFiles) {
    const fileId = `file:${parsed.path}`;
    for (const imp of parsed.imports) {
      const resolved = resolveImport(parsed.path, imp.source, fileNodes);
      if (resolved) {
        const targetId = `file:${resolved}`;
        pushEdge(edges, {
          id: `IMPORTS:${fileId}->${targetId}`,
          type: 'IMPORTS',
          from: fileId,
          to: targetId,
          properties: { symbols: imp.symbols.join(',') },
        });
        continue;
      }
      const packageName = packageNameFromSpecifier(imp.source);
      if (!packageName) continue;
      const packageId = `pkg:${packageName}`;
      pushNode(nodes, nodeIds, {
        id: packageId,
        label: 'Package',
        name: packageName,
        properties: { name: packageName, version: 'unknown', ecosystem: 'npm' },
      });
      pushEdge(edges, {
        id: `IMPORTS:${fileId}->${packageId}`,
        type: 'IMPORTS',
        from: fileId,
        to: packageId,
        properties: { symbols: imp.symbols.join(',') },
      });
    }
  }

  /* ---------------------------------------------------------------- */
  /* Calls                                                            */
  /* ---------------------------------------------------------------- */

  for (const parsed of parsedFiles) {
    for (const call of parsed.calls) {
      const fromId = `sym:${parsed.path}#${call.from}`;
      const targets = symbolIdsByName.get(call.to) ?? [];
      // Prefer a target in another file so we capture cross-module coupling.
      const target =
        targets.find((id) => !id.startsWith(`sym:${parsed.path}#`)) ?? targets[0];
      if (!target || target === fromId) continue;
      pushEdge(edges, {
        id: `CALLS:${fromId}->${target}`,
        type: 'CALLS',
        from: fromId,
        to: target,
        properties: { line: call.line },
      });
    }
  }

  /* ---------------------------------------------------------------- */
  /* ADRs                                                             */
  /* ---------------------------------------------------------------- */

  let adrsFound = 0;
  let packagesFound = 0;
  const governed = new Set<string>();

  for (const parsed of parsedFiles) {
    for (const record of parsed.adrs) {
      adrsFound += 1;
      const adrId = `adr:${record.id}`;
      pushNode(nodes, nodeIds, {
        id: adrId,
        label: 'ADR',
        name: record.title,
        properties: {
          name: record.title,
          adr: record.id,
          title: record.title,
          status: record.status,
          rule: record.rule,
          owner: record.owner,
          source: parsed.path,
        },
      });

      for (const forbid of record.forbids) {
        const matches = matchSymbolOrFile(forbid, parsedFiles, symbolIdsByName, nodeIds);
        for (const match of matches) {
          pushEdge(edges, {
            id: `FORBIDS_DEPENDENCY:${adrId}->${match}`,
            type: 'FORBIDS_DEPENDENCY',
            from: adrId,
            to: match,
            properties: { reason: record.rule },
          });
          governed.add(match);
        }
      }

      for (const allow of record.governs) {
        const matches = matchSymbolOrFile(allow, parsedFiles, symbolIdsByName, nodeIds);
        for (const match of matches) {
          pushEdge(edges, {
            id: `GOVERNS:${adrId}->${match}`,
            type: 'GOVERNS',
            from: adrId,
            to: match,
            properties: { scope: 'declared' },
          });
          governed.add(match);
        }
      }
    }
  }

  for (const node of nodes) {
    if (node.label === 'Package') packagesFound += 1;
  }

  // Deduplicate edges by id (imports may be seen twice).
  const uniqueEdges = dedupeEdges(edges);

  const graph: GraphSnapshot = { nodes, edges: uniqueEdges };

  return {
    graph,
    filesParsed: parsedFiles.length,
    nodesCreated: nodes.length,
    edgesCreated: uniqueEdges.length,
    adrsFound,
    packagesFound,
    warnings,
    languageBreakdown,
  };
}

/* ------------------------------------------------------------------ */
/* Language parsers                                                    */
/* ------------------------------------------------------------------ */

function parseFile(file: IngestFile, namespace: string): ParsedFile | null {
  const path = normalizePath(file.path, namespace);
  if (isIgnored(path)) return null;
  const loc = file.content.split(/\r?\n/).length;

  if (TS_EXT.test(path)) return parseTypeScript(path, file.content, loc);
  if (PY_EXT.test(path)) return parsePython(path, file.content, loc);
  if (MD_EXT.test(path)) return parseMarkdown(path, file.content, loc);
  return null;
}

function parseTypeScript(path: string, content: string, loc: number): ParsedFile {
  const language: ParsedFile['language'] = path.endsWith('.js') || path.endsWith('.jsx')
    ? 'javascript'
    : 'typescript';

  const defines = new Set<string>();
  const complexity: Record<string, number> = {};
  const imports: ParsedImport[] = [];
  const packages = new Set<string>();

  const exportFn = /(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g;
  const arrowFn =
    /(?:export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g;
  const classDef = /(?:export\s+)?class\s+([A-Za-z_$][\w$]*)/g;
  const exportedNamed = /export\s+(?:default\s+)?(?:const|let|class|function)\s+([A-Za-z_$][\w$]*)/g;

  for (const regex of [exportFn, arrowFn, classDef, exportedNamed]) {
    for (const match of content.matchAll(regex)) {
      defines.add(match[1]);
    }
  }

  // Complexity = branch keywords inside each function body (best effort).
  for (const name of defines) {
    complexity[name] = estimateComplexity(content, name);
  }

  const importRegex =
    /import\s+(?:(?:type\s+)?([\s\S]*?)\s+from\s+)?['"]([^'"]+)['"]/g;
  for (const match of content.matchAll(importRegex)) {
    const clause = match[1] ?? '';
    const source = match[2];
    const symbols = extractImportedSymbols(clause);
    imports.push({ source, symbols });
    const pkg = packageNameFromSpecifier(source);
    if (pkg) packages.add(pkg);
  }
  const requireRegex = /(?:const|let|var)\s+([\w${}\s,:]+)\s*=\s*require\(['"]([^'"]+)['"]\)/g;
  for (const match of content.matchAll(requireRegex)) {
    imports.push({ source: match[2], symbols: extractImportedSymbols(match[1]) });
    const pkg = packageNameFromSpecifier(match[2]);
    if (pkg) packages.add(pkg);
  }

  const endpoints: ParsedFile['endpoints'] = detectHttpRoutes(path, content);

  const calls: ParsedFile['calls'] = [];
  const lines = content.split(/\r?\n/);
  let currentFunction: string | null = null;
  let depth = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const declaration = line.match(
      /(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(|(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\([^)]*\)\s*=>/,
    );
    if (declaration) {
      currentFunction = declaration[1] ?? declaration[2] ?? currentFunction;
    }
    if (currentFunction) {
      const callRegex = /(?:^|[^.\w$])([A-Za-z_$][\w$]*)\s*\(/g;
      for (const callMatch of line.matchAll(callRegex)) {
        const candidate = callMatch[1];
        if (STOPWORDS.has(candidate)) continue;
        if (candidate === currentFunction) continue;
        if (declaration && line.includes(`${candidate}(`)) continue;
        calls.push({ from: currentFunction, to: candidate, line: index + 1 });
      }
    }
    depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
    if (depth <= 0) {
      depth = 0;
      currentFunction = null;
    }
  }

  return {
    path,
    language,
    imports,
    calls: dedupeCalls(calls),
    defines: [...defines],
    complexity,
    loc,
    adrs: [],
    packages: [...packages],
    endpoints,
  };
}

function parsePython(path: string, content: string, loc: number): ParsedFile {
  const defines = new Set<string>();
  const complexity: Record<string, number> = {};
  const imports: ParsedImport[] = [];
  const packages = new Set<string>();

  for (const match of content.matchAll(/^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/gm)) {
    defines.add(match[1]);
  }
  for (const match of content.matchAll(/^class\s+([A-Za-z_]\w*)/gm)) {
    defines.add(match[1]);
  }

  for (const name of defines) {
    complexity[name] = estimatePythonComplexity(content, name);
  }

  for (const match of content.matchAll(/^from\s+([.\w]+)\s+import\s+([^\n]+)/gm)) {
    imports.push({
      source: match[1],
      symbols: match[2]
        .split(',')
        .map((part) => part.trim().split(/\s+as\s+/)[0])
        .filter(Boolean),
    });
    const pkg = pythonPackage(match[1]);
    if (pkg) packages.add(pkg);
  }
  for (const match of content.matchAll(/^import\s+([^\n]+)/gm)) {
    const names = match[1].split(',').map((part) => part.trim().split(/\s+as\s+/)[0]);
    for (const name of names) {
      if (!name) continue;
      imports.push({ source: name, symbols: [] });
      const pkg = pythonPackage(name);
      if (pkg) packages.add(pkg);
    }
  }

  const calls: ParsedFile['calls'] = [];
  const lines = content.split(/\r?\n/);
  let currentFunction: string | null = null;
  let indent = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();
    const currentIndent = line.length - line.trimStart().length;
    const declaration = trimmed.match(/^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/);
    if (declaration) {
      currentFunction = declaration[1];
      indent = currentIndent;
      continue;
    }
    if (currentFunction && trimmed && currentIndent <= indent && !trimmed.startsWith('#')) {
      currentFunction = null;
    }
    if (currentFunction && trimmed && !trimmed.startsWith('#')) {
      const code = trimmed.split('#')[0];
      for (const callMatch of code.matchAll(/([A-Za-z_]\w*)\s*\(/g)) {
        const candidate = callMatch[1];
        if (STOPWORDS.has(candidate)) continue;
        if (candidate === currentFunction) continue;
        calls.push({ from: currentFunction, to: candidate, line: index + 1 });
      }
    }
  }

  return {
    path,
    language: 'python',
    imports,
    calls: dedupeCalls(calls),
    defines: [...defines],
    complexity,
    loc,
    adrs: [],
    packages: [...packages],
    endpoints: detectHttpRoutes(path, content),
  };
}

function parseMarkdown(path: string, content: string, loc: number): ParsedFile {
  const adrs: ParsedAdr[] = [];
  const headings = [...content.matchAll(/^(#{1,6})\s+(.*)$/gm)];
  if (!headings.length) {
    return {
      path,
      language: 'markdown',
      imports: [],
      calls: [],
      defines: [],
      complexity: {},
      loc,
      adrs,
      packages: [],
      endpoints: [],
    };
  }

  for (let index = 0; index < headings.length; index += 1) {
    const heading = headings[index];
    const level = heading[1].length;
    const title = heading[2].trim();
    const start = (heading.index ?? 0) + heading[0].length;
    // A record owns everything until the next heading of the same or a
    // shallower level, so "## Rule" sections stay inside the ADR body.
    let end = content.length;
    for (let next = index + 1; next < headings.length; next += 1) {
      if (headings[next][1].length <= level) {
        end = headings[next].index ?? content.length;
        break;
      }
    }
    const body = content.slice(start, end);

    const idMatch =
      title.match(/\b(ADR[-_ ]?\d{2,4})\b/i) ??
      path.match(/\b(ADR[-_ ]?\d{2,4})\b/i) ??
      path.match(/(\d{3,4})[-_]/);
    if (!idMatch) continue;
    const id = normalizeAdrId(idMatch[1] ?? idMatch[0]);
    if (adrs.some((record) => record.id === id)) continue;

    const statusMatch = body.match(/\b(?:status|state)\b\s*[:=]\s*([A-Za-z][A-Za-z -]*)/i);
    const ownerMatch = body.match(/\b(?:owner|author|decided by)\b\s*[:=]\s*([^\n]+)/i);
    const rule =
      extractSection(body, ['rule', 'decision', 'policy', 'constraint', 'requirement']) ??
      firstParagraph(body) ??
      title;

    const forbids = new Set<string>();
    for (const match of body.matchAll(
      /\b(?:must not|may not|cannot|forbid(?:den)?|never|no)\b[^.\n]*?\b(?:call|import|use|depend on|reference)\s+(?:the\s+)?[`"']?([A-Za-z0-9_./@#-]+)[`"']?/gi,
    )) {
      forbids.add(cleanReference(match[1]));
    }
    for (const match of body.matchAll(/`([A-Za-z_][\w.-]*(?:\/[\w.-]+)*)`/g)) {
      const candidate = cleanReference(match[1]);
      if (candidate && /\b(?:forbidden|violation|offender|breach)\b/i.test(body)) {
        forbids.add(candidate);
      }
    }
    for (const match of body.matchAll(/^\s*[-*]\s*([A-Za-z_./-][\w./-]{2,})\s*$/gm)) {
      const candidate = cleanReference(match[1]);
      if (candidate) forbids.add(candidate);
    }

    const governs = new Set<string>();
    for (const match of body.matchAll(
      /\b(?:governs|protects|applies to|owner of|guards)\s+[`"']?([A-Za-z0-9_./@#-]+)[`"']?/gi,
    )) {
      governs.add(cleanReference(match[1]));
    }
    for (const match of body.matchAll(/`([A-Za-z_][\w./-]*)`/g)) {
      const candidate = cleanReference(match[1]);
      if (candidate && /\b(?:governs|protected|critical)\b/i.test(body)) governs.add(candidate);
    }

    adrs.push({
      id,
      title: title.replace(/^ADR[-_ ]?\d{2,4}\s*[:\-—]?\s*/i, '') || title,
      status: normalizeStatus(statusMatch?.[1] ?? 'accepted'),
      rule: rule.trim().slice(0, 400),
      owner: (ownerMatch?.[1] ?? 'architecture-guild').trim().slice(0, 80),
      forbids: [...forbids].filter(Boolean).slice(0, 8),
      governs: [...governs].filter(Boolean).slice(0, 8),
    });
  }

  return {
    path,
    language: 'markdown',
    imports: [],
    calls: [],
    defines: [],
    complexity: {},
    loc,
    adrs,
    packages: [],
    endpoints: detectHttpRoutes(path, content),
  };
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function pushNode(nodes: GraphNode[], ids: Set<string>, node: GraphNode): void {
  if (ids.has(node.id)) return;
  ids.add(node.id);
  nodes.push(node);
}

function pushEdge(edges: GraphEdge[], edge: GraphEdge): void {
  if (edges.some((candidate) => candidate.id === edge.id)) return;
  edges.push(edge);
}

function dedupeEdges(edges: GraphEdge[]): GraphEdge[] {
  const seen = new Set<string>();
  const out: GraphEdge[] = [];
  for (const edge of edges) {
    if (seen.has(edge.id)) continue;
    seen.add(edge.id);
    out.push(edge);
  }
  return out;
}

function dedupeCalls(calls: ParsedFile['calls']): ParsedFile['calls'] {
  const seen = new Set<string>();
  const out: ParsedFile['calls'] = [];
  for (const call of calls) {
    const key = `${call.from}->${call.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(call);
  }
  return out;
}

function isIgnored(path: string): boolean {
  const normalized = path.replace(/\\/g, '/');
  return IGNORED_DIRS.some((dir) => normalized.includes(dir));
}

function normalizePath(path: string, namespace: string): string {
  let normalized = path.replace(/\\/g, '/').replace(/^\.?\//, '');
  // Browser folder uploads prefix with the chosen root folder; strip it so the
  // graph matches the paths a developer sees in their editor.
  const segments = normalized.split('/');
  if (segments.length > 1 && namespace && segments[0] === namespace) {
    normalized = segments.slice(1).join('/');
  }
  return normalized;
}

function extractImportedSymbols(clause: string): string[] {
  const symbols = new Set<string>();
  const named = clause.match(/\{([^}]*)\}/);
  if (named) {
    for (const part of named[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/)[0].replace(/^type\s+/, '');
      if (name && name !== 'default') symbols.add(name);
    }
  }
  const namespace = clause.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/);
  if (namespace) symbols.add(namespace[1]);
  const defaultImport = clause.match(/^\s*([A-Za-z_$][\w$]*)\s*(?:,|$)/);
  if (defaultImport && !clause.trim().startsWith('{')) symbols.add(defaultImport[1]);
  return [...symbols];
}

function packageNameFromSpecifier(source: string): string | null {
  if (!source || source.startsWith('.') || source.startsWith('/') || source.startsWith('@/')) {
    return null;
  }
  if (/^[a-z]+:/i.test(source)) return null;
  const segments = source.split('/');
  if (source.startsWith('@')) return segments.slice(0, 2).join('/');
  return segments[0] || null;
}

function pythonPackage(source: string): string | null {
  if (!source) return null;
  if (source.startsWith('.')) return null;
  return source.split('.')[0] || null;
}

function resolveImport(
  fromPath: string,
  specifier: string,
  files: Map<string, GraphNode>,
): string | null {
  if (!specifier.startsWith('.')) return null;
  const fromDir = fromPath.split('/').slice(0, -1);
  const parts = [...fromDir, ...specifier.split('/')];
  const stack: string[] = [];
  for (const part of parts) {
    if (part === '.' || part === '') continue;
    if (part === '..') stack.pop();
    else stack.push(part);
  }
  const base = stack.join('/');
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.jsx`,
    `${base}.mjs`,
    `${base}.cjs`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
    `${base}/index.js`,
    `${base}/index.jsx`,
    `${base}/__init__.py`,
    `${base}.py`,
  ];
  for (const candidate of candidates) {
    if (files.has(candidate)) return candidate;
  }
  return null;
}

function matchSymbolOrFile(
  reference: string,
  parsedFiles: ParsedFile[],
  symbolIds: Map<string, string[]>,
  nodeIds: Set<string>,
): string[] {
  const cleaned = cleanReference(reference);
  if (!cleaned) return [];
  const matches: string[] = [];

  const symbols = symbolIds.get(cleaned);
  if (symbols) matches.push(...symbols);

  for (const parsed of parsedFiles) {
    if (
      parsed.path === cleaned ||
      parsed.path.endsWith(`/${cleaned}`) ||
      parsed.path.includes(`/${cleaned}.`)
    ) {
      const id = `file:${parsed.path}`;
      if (nodeIds.has(id)) matches.push(id);
      // A forbidden file must also forbid the symbols it defines, otherwise a
      // caller that reaches only the symbol would never be flagged as drift.
      for (const nodeId of nodeIds) {
        if (nodeId.startsWith(`sym:${parsed.path}#`)) matches.push(nodeId);
      }
    }
  }

  for (const id of nodeIds) {
    const hashIndex = id.lastIndexOf('#');
    const tail = hashIndex >= 0 ? id.slice(hashIndex + 1) : id.split(':').pop() ?? '';
    if (tail.toLowerCase() === cleaned.toLowerCase()) matches.push(id);
  }

  return [...new Set(matches)].slice(0, 8);
}

function cleanReference(reference: string): string {
  return reference
    .replace(/[`'"(),.;:]+$/g, '')
    .replace(/^[`'"]+/, '')
    .replace(/\(.*\)$/, '')
    .trim();
}

function normalizeAdrId(raw: string): string {
  const digits = raw.match(/\d{2,4}/)?.[0] ?? raw;
  return `ADR-${digits.padStart(3, '0')}`;
}

function normalizeStatus(raw: string): string {
  const value = raw.trim().toLowerCase();
  if (value.startsWith('superseded')) return 'superseded';
  if (value.startsWith('deprecated')) return 'deprecated';
  if (value.startsWith('proposed') || value.startsWith('draft')) return 'proposed';
  if (value.startsWith('rejected')) return 'rejected';
  return 'accepted';
}

function extractSection(body: string, names: string[]): string | null {
  for (const name of names) {
    const regex = new RegExp(`\\*\\*${name}\\*\\*\\s*[:\\-]?\\s*([^\\n]+(?:\\n(?!\\*\\*|#)[^\\n]+)*)`, 'i');
    const match = body.match(regex);
    if (match) return match[1].trim();
    const headingRegex = new RegExp(`#{2,6}\\s*${name}\\s*\\n+([\\s\\S]*?)(?=\\n#{1,6}\\s|$)`, 'i');
    const headingMatch = body.match(headingRegex);
    if (headingMatch) {
      const text = headingMatch[1].trim();
      if (text) return text;
    }
  }
  return null;
}

const ADR_METADATA_LINE = /^(?:status|state|owner|author|authors|deciders?|date|decided|supersedes)\s*:/i;

function firstParagraph(body: string): string | null {
  for (const raw of body.split(/\n{2,}/)) {
    const lines = raw
      .trim()
      .split('\n')
      .filter((line) => !ADR_METADATA_LINE.test(line.trim()));
    const line = lines.join('\n').trim();
    if (!line || line.startsWith('#') || line.startsWith('|') || line.startsWith('-')) continue;
    return line;
  }
  return null;
}

function estimateComplexity(content: string, name: string): number {
  const index = content.search(new RegExp(`(?:function|const|let|class)\\s+${escapeRegex(name)}\\b`));
  if (index < 0) return 8;
  const window = content.slice(index, index + 2400);
  const branches = (window.match(/\b(if|else|for|while|case|catch|switch|\?\?|&&|\|\|)\b/g) ?? [])
    .length;
  return Math.max(3, Math.min(60, 4 + branches * 2));
}

function estimatePythonComplexity(content: string, name: string): number {
  const index = content.search(new RegExp(`(?:def|class)\\s+${escapeRegex(name)}\\b`));
  if (index < 0) return 6;
  const window = content.slice(index, index + 2400);
  const branches = (window.match(/\b(if|elif|else|for|while|except|and|or)\b/g) ?? []).length;
  return Math.max(3, Math.min(60, 3 + branches * 2));
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function detectHttpRoutes(
  path: string,
  content: string,
): Array<{ symbol: string; route: string; method: string }> {
  const endpoints: Array<{ symbol: string; route: string; method: string }> = [];
  const lines = content.split(/\r?\n/);
  let currentSymbol = '';
  let currentIndent = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const tsDeclaration = line.match(
      /(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)|(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=/,
    );
    const pyDeclaration = line.match(/^(?:async\s+)?def\s+([A-Za-z_]\w*)/);
    if (tsDeclaration || pyDeclaration) {
      currentSymbol = tsDeclaration?.[1] ?? tsDeclaration?.[2] ?? pyDeclaration?.[1] ?? currentSymbol;
      currentIndent = line.length - line.trimStart().length;
    }

    const routePatterns: Array<{ regex: RegExp; handlerGroup?: number }> = [
      {
        regex:
          /\.(get|post|put|patch|delete|all|use)\s*\(\s*['"`]([^'"`]+)['"`]\s*,\s*(?:async\s*)?([A-Za-z_$][\w$]*)/i,
        handlerGroup: 3,
      },
      { regex: /\.(get|post|put|patch|delete|all|use)\s*\(\s*['"`]([^'"`]+)['"`]/i },
      { regex: /@(?:app|router|bp|blueprint)\.(get|post|put|patch|delete|route)\(\s*['"]([^'"]+)['"]/i },
      { regex: /\b(?:route|path)\s*[:=]\s*['"]([/][^'"]*)['"]/i },
    ];
    for (const { regex, handlerGroup } of routePatterns) {
      const match = line.match(regex);
      if (!match) continue;
      const method = (match[1] ?? 'GET').toUpperCase();
      const route = match[2];
      if (!route.startsWith('/')) continue;
      // Prefer the registered handler identifier over whichever symbol was
      // declared most recently — `router.post(path, handleX)` names handleX.
      const registered = handlerGroup ? match[handlerGroup] : undefined;
      const symbol =
        (registered && !/^(router|app|server|bp|blueprint)$/i.test(registered)
          ? registered
          : '') ||
        currentSymbol ||
        `${path.split('/').pop()?.replace(/\.[^.]+$/, '') ?? 'handler'}Handler`;
      if (!endpoints.some((entry) => entry.route === route && entry.method === method)) {
        endpoints.push({ symbol, route, method: method === 'ALL' ? 'GET' : method });
      }
    }

    // Reset the handler when indentation returns to file scope in Python.
    if (currentSymbol && line.trim() && !line.trimStart().startsWith('#') && index > 0) {
      const indent = line.length - line.trimStart().length;
      if (indent < currentIndent && /^(def|class)\b/.test(line.trim())) {
        currentSymbol = '';
      }
    }
  }

  return endpoints;
}

/** Properties helper retained for callers building custom nodes. */
export function siteProperties(extra: Properties = {}): Properties {
  return { ingested: true, ingestedAt: new Date().toISOString().slice(0, 10), ...extra };
}
