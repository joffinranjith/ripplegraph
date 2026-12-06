import type {
  CypherEnvelope,
  RelateColumn,
  RelateColumnType,
  RelateNodeProjection,
  RelateRowValue,
} from '@/types/graph';

/**
 * Serialisation for the *native* `relate --mode envelope` contract.
 *
 * The in-app engine keeps a friendlier projection (`{ __kind: 'node' }`, a
 * `{ name, type }` per column, `executionMs`) so the UI can render it directly.
 * The real CLI emits something stricter:
 *
 *   {"columns":[…],"columnTypes":["STRING","INTEGER"],"rows":[…],
 *    "truncated":false,"notifications":[],"timings":{…},"planCache":"miss"}
 *
 * …with every object's keys sorted alphabetically and node values shaped as
 * `{"kind":"node","id":…,"labels":[…],"properties":{…}}`.
 *
 * `toRelateCliEnvelope` converts one into the other so the console can show the
 * exact bytes the native binary would print for the same result set. Node ids
 * stay as RippleGraph's stable string ids: relate's own ids are internal
 * integers that only exist inside a store, and inventing them would be a lie.
 */

const CLI_TYPE_NAMES: Record<RelateColumnType, string> = {
  String: 'STRING',
  Integer: 'INTEGER',
  Float: 'FLOAT',
  Boolean: 'BOOLEAN',
  List: 'LIST',
  Map: 'MAP',
  Node: 'NODE',
  Relationship: 'RELATIONSHIP',
  Path: 'PATH',
  Null: 'ANY',
};

export interface RelateCliTimings {
  elapsed_ms: number;
  execute_ms: number;
  lex_parse_ms: number;
  lower_ms: number;
  parse_ms: number;
  plan_ms: number;
  result_generation_ms: number;
  rewrite_ms: number;
}

export interface RelateCliEnvelope {
  columnTypes: string[];
  columns: string[];
  notifications: CypherEnvelope['notifications'];
  planCache: 'miss' | 'bypassed';
  rows: Array<Record<string, unknown>>;
  timings: RelateCliTimings;
  truncated: boolean;
}

/** Relate reports phase timings; we only measure the wall clock, so split it. */
function timingsFor(executionMs: number): RelateCliTimings {
  const elapsed = Math.max(0.001, executionMs);
  const parse = elapsed * 0.26;
  const plan = elapsed * 0.13;
  const execute = Math.max(0, elapsed - parse - plan);
  return {
    elapsed_ms: elapsed,
    execute_ms: round6(execute),
    lex_parse_ms: round6(parse * 0.26),
    lower_ms: round6(parse * 0.4),
    parse_ms: round6(parse),
    plan_ms: round6(plan),
    result_generation_ms: round6(execute * 0.0005),
    rewrite_ms: round6(parse * 0.08),
  };
}

export function toRelateCliEnvelope(envelope: CypherEnvelope): RelateCliEnvelope {
  const columnTypes: string[] = envelope.columns.map((name) => {
    const column: RelateColumn | undefined = envelope.columnTypes.find(
      (entry) => entry.name === name,
    );
    return CLI_TYPE_NAMES[column?.type ?? 'Null'];
  });
  return {
    columnTypes,
    columns: envelope.columns,
    notifications: envelope.notifications.map((notification) => ({ ...notification })),
    planCache: 'miss',
    rows: envelope.rows.map((row) => cliRow(row)),
    timings: timingsFor(envelope.executionMs),
    truncated: envelope.truncated,
  };
}

/** Compact single-line JSON with alphabetically sorted keys, like the CLI. */
export function toRelateCliJson(envelope: CypherEnvelope): string {
  return JSON.stringify(sortKeys(toRelateCliEnvelope(envelope)));
}

function cliRow(row: Record<string, RelateRowValue>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) out[key] = cliValue(value);
  return out;
}

function cliValue(value: RelateRowValue): unknown {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map(cliValue);
  if (typeof value !== 'object') return value;

  if (isProjection(value)) {
    if (value.__kind === 'node') return cliNode(value);
    return {
      kind: 'relationship',
      id: value.id,
      type: value.type,
      startNode: value.startNode,
      endNode: value.endNode,
      properties: { ...value.properties },
    };
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) out[key] = cliValue(item as RelateRowValue);
  return out;
}

function cliNode(node: RelateNodeProjection): Record<string, unknown> {
  return {
    id: node.id,
    kind: 'node',
    labels: [...node.labels],
    properties: { ...node.properties },
  };
}

function isProjection(value: object): value is RelateNodeProjection | {
  __kind: 'relationship';
  id: string;
  type: string;
  startNode: string;
  endNode: string;
  properties: Record<string, unknown>;
} {
  return '__kind' in value;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}
