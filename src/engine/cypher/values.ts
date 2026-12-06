import type {
  Properties,
  RelateColumnType,
  RelateNodeProjection,
  RelateRelationshipProjection,
  RelateRowValue,
} from '@/types/graph';

/** A node value as returned to the envelope. */
export type NodeValue = RelateNodeProjection;
/** A relationship value as returned to the envelope. */
export type RelValue = RelateRelationshipProjection;

export interface PathValue {
  __kind: 'path';
  nodes: NodeValue[];
  relationships: RelValue[];
  length: number;
}

export type MapValue = { [key: string]: Value };

export type Value =
  | string
  | number
  | boolean
  | null
  | Value[]
  | MapValue
  | NodeValue
  | RelValue
  | PathValue;

export type Row = Record<string, Value>;

export function isNodeValue(value: unknown): value is NodeValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { __kind?: string }).__kind === 'node'
  );
}

export function isRelValue(value: unknown): value is RelValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { __kind?: string }).__kind === 'relationship'
  );
}

export function isPathValue(value: unknown): value is PathValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { __kind?: string }).__kind === 'path'
  );
}

export function isMapValue(value: unknown): value is MapValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !isNodeValue(value) &&
    !isRelValue(value) &&
    !isPathValue(value)
  );
}

/** Anything that is not a graph entity is a plain scalar/map/list value. */
export function toRowValue(value: Value): RelateRowValue {
  if (isNodeValue(value) || isRelValue(value)) {
    return value as RelateRowValue;
  }
  if (isPathValue(value)) {
    return {
      __kind: 'path',
      length: value.length,
      nodes: value.nodes,
      relationships: value.relationships,
    } as unknown as RelateRowValue;
  }
  if (Array.isArray(value)) {
    return value.map(toRowValue) as RelateRowValue;
  }
  if (isMapValue(value)) {
    const out: Record<string, RelateRowValue> = {};
    for (const [key, item] of Object.entries(value)) out[key] = toRowValue(item);
    return out;
  }
  return value as RelateRowValue;
}

/** Map an arbitrary stored property into an envelope-safe scalar. */
export function propertyValue(value: unknown): Value {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) return value.map(propertyValue);
  if (typeof value === 'object') {
    const out: MapValue = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = propertyValue(item);
    }
    return out;
  }
  return String(value);
}

export function nodeValue(
  id: string,
  label: string,
  name: string,
  properties: Properties,
): NodeValue {
  return {
    __kind: 'node',
    id,
    labels: [label],
    properties: { ...properties, name: properties.name ?? name },
  };
}

export function relValue(
  id: string,
  type: string,
  startNode: string,
  endNode: string,
  properties: Properties,
): RelValue {
  return { __kind: 'relationship', id, type, startNode, endNode, properties: { ...properties } };
}

/* ------------------------------------------------------------------ */
/* Coercion + comparison                                               */
/* ------------------------------------------------------------------ */

export function isNumeric(value: Value): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function numeric(value: Value): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof value === 'boolean') return value ? 1 : 0;
  return null;
}

/** Total ordering used by ORDER BY; nulls sort last in ascending order. */
export function compareValues(a: Value, b: Value): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return a === b ? 0 : a ? 1 : -1;
  if (typeof a === 'string' && typeof b === 'string') return a.localeCompare(b);
  return stringifyValue(a).localeCompare(stringifyValue(b));
}

export function stringifyValue(value: Value): string {
  if (value === null) return 'null';
  if (isNodeValue(value)) return `(${value.labels.join(':')} ${value.properties.name ?? value.id})`;
  if (isRelValue(value)) return `-[:${value.type}]->`;
  if (isPathValue(value)) {
    return value.nodes.map((node) => `(${String(node.properties.name ?? node.id)})`).join(' -> ');
  }
  if (Array.isArray(value)) return `[${value.map(stringifyValue).join(', ')}]`;
  if (isMapValue(value)) {
    return `{${Object.entries(value)
      .map(([key, item]) => `${key}: ${stringifyValue(item)}`)
      .join(', ')}}`;
  }
  if (typeof value === 'string') return value;
  return String(value);
}

/** SQL/Cypher-like "equal with null propagation": null compared to anything is null. */
export function looseEquals(a: Value, b: Value): boolean | null {
  if (a === null || b === null) return null;
  if (isNodeValue(a) && isNodeValue(b)) return a.id === b.id;
  if (isRelValue(a) && isRelValue(b)) return a.id === b.id;
  if (typeof a === 'number' || typeof b === 'number') {
    const left = numeric(a);
    const right = numeric(b);
    if (left === null || right === null) return false;
    return left === right;
  }
  if (typeof a === 'boolean' || typeof b === 'boolean') {
    return Boolean(a) === Boolean(b);
  }
  return a === b;
}

export function truthy(value: Value): boolean {
  return value !== null && value !== false && value !== 0 && value !== '';
}

export function inferColumnType(values: Value[]): RelateColumnType {
  const present = values.filter((value) => value !== null && value !== undefined);
  if (!present.length) return 'Null';
  const first = present[0];
  if (isNodeValue(first)) return 'Node';
  if (isRelValue(first)) return 'Relationship';
  if (isPathValue(first)) return 'Path';
  if (Array.isArray(first)) return 'List';
  if (isMapValue(first)) return 'Map';
  if (typeof first === 'boolean') return 'Boolean';
  if (typeof first === 'number') return Number.isInteger(first) ? 'Integer' : 'Float';
  return 'String';
}

/* ------------------------------------------------------------------ */
/* Scalar function registry                                            */
/* ------------------------------------------------------------------ */

export interface FunctionContext {
  /** Resolves a node id to a node value, used by graph helpers. */
  lookupNode?: (id: string) => NodeValue | undefined;
  now: number;
}

type ScalarFunction = (args: Value[], ctx: FunctionContext) => Value;

const scalarFunctions: Record<string, ScalarFunction> = {
  toupper: ([value]) => (value === null ? null : stringifyValue(value).toUpperCase()),
  tolower: ([value]) => (value === null ? null : stringifyValue(value).toLowerCase()),
  trim: ([value]) => (value === null ? null : stringifyValue(value).trim()),
  ltrim: ([value]) => (value === null ? null : stringifyValue(value).replace(/^\s+/, '')),
  rtrim: ([value]) => (value === null ? null : stringifyValue(value).replace(/\s+$/, '')),
  tostring: ([value]) => (value === null ? null : stringifyValue(value)),
  tointeger: ([value]) => {
    const parsed = numeric(value ?? null);
    return parsed === null ? null : Math.trunc(parsed);
  },
  tofloat: ([value]) => numeric(value ?? null),
  size: ([value]) => {
    if (value === null) return null;
    if (Array.isArray(value)) return value.length;
    if (isMapValue(value)) return Object.keys(value).length;
    if (isPathValue(value)) return value.length;
    return stringifyValue(value).length;
  },
  length: ([value]) => {
    if (value === null) return null;
    if (isPathValue(value)) return value.length;
    if (Array.isArray(value)) return value.length;
    return stringifyValue(value).length;
  },
  keys: ([value]) => {
    if (value === null) return null;
    if (isNodeValue(value) || isRelValue(value)) return Object.keys(value.properties);
    if (isMapValue(value)) return Object.keys(value);
    return [];
  },
  coalesce: (args) => args.find((arg) => arg !== null) ?? null,
  head: ([value]) => (Array.isArray(value) ? (value[0] ?? null) : null),
  last: ([value]) => (Array.isArray(value) ? (value[value.length - 1] ?? null) : null),
  abs: ([value]) => {
    const parsed = numeric(value ?? null);
    return parsed === null ? null : Math.abs(parsed);
  },
  ceil: ([value]) => {
    const parsed = numeric(value ?? null);
    return parsed === null ? null : Math.ceil(parsed);
  },
  floor: ([value]) => {
    const parsed = numeric(value ?? null);
    return parsed === null ? null : Math.floor(parsed);
  },
  round: ([value]) => {
    const parsed = numeric(value ?? null);
    return parsed === null ? null : Math.round(parsed);
  },
  replace: ([source, search, replacement]) =>
    source === null
      ? null
      : stringifyValue(source)
          .split(stringifyValue(search ?? ''))
          .join(stringifyValue(replacement ?? '')),
  split: ([source, delimiter]) =>
    source === null ? null : stringifyValue(source).split(stringifyValue(delimiter ?? ',')),
  substring: ([source, start, length]) => {
    if (source === null) return null;
    const text = stringifyValue(source);
    const from = numeric(start ?? 0) ?? 0;
    if (length === undefined || length === null) return text.slice(from);
    return text.slice(from, from + (numeric(length) ?? 0));
  },
  left: ([source, count]) =>
    source === null ? null : stringifyValue(source).slice(0, numeric(count ?? 0) ?? 0),
  right: ([source, count]) => {
    if (source === null) return null;
    const text = stringifyValue(source);
    const amount = numeric(count ?? 0) ?? 0;
    return amount <= 0 ? '' : text.slice(-amount);
  },
  range: ([start, end, step]) => {
    const from = numeric(start ?? 0) ?? 0;
    const to = numeric(end ?? 0) ?? 0;
    const stride = numeric(step ?? 1) ?? 1;
    if (stride === 0) return [];
    const out: number[] = [];
    if (stride > 0) for (let i = from; i <= to; i += stride) out.push(i);
    else for (let i = from; i >= to; i += stride) out.push(i);
    return out;
  },
  id: ([value]) => {
    if (isNodeValue(value) || isRelValue(value)) return value.id;
    return null;
  },
  elementid: ([value]) => {
    if (isNodeValue(value) || isRelValue(value)) return value.id;
    return null;
  },
  labels: ([value]) => (isNodeValue(value) ? value.labels : null),
  type: ([value]) => (isRelValue(value) ? value.type : null),
  properties: ([value]) => {
    if (isNodeValue(value) || isRelValue(value)) return { ...value.properties };
    if (isMapValue(value)) return value;
    return null;
  },
  startnode: ([value], ctx) => {
    if (!isRelValue(value)) return null;
    return ctx.lookupNode?.(value.startNode) ?? null;
  },
  endnode: ([value], ctx) => {
    if (!isRelValue(value)) return null;
    return ctx.lookupNode?.(value.endNode) ?? null;
  },
  nodes: ([value]) => (isPathValue(value) ? value.nodes : null),
  relationships: ([value]) => (isPathValue(value) ? value.relationships : null),
  exists: ([value]) => value !== null && value !== undefined,
  isnull: ([value]) => value === null,
  timestamp: (_args, ctx) => ctx.now,
  datetime: (_args, ctx) => new Date(ctx.now).toISOString(),
  date: (_args, ctx) => new Date(ctx.now).toISOString().slice(0, 10),
  sign: ([value]) => {
    const parsed = numeric(value ?? null);
    return parsed === null ? null : Math.sign(parsed);
  },
  reverse: ([value]) => {
    if (Array.isArray(value)) return [...value].reverse();
    if (value === null) return null;
    return stringifyValue(value).split('').reverse().join('');
  },
  buildpath: () => null,
};

export function callScalarFunction(
  name: string,
  args: Value[],
  ctx: FunctionContext,
): { found: boolean; value: Value } {
  const fn = scalarFunctions[name.toLowerCase()];
  if (!fn) return { found: false, value: null };
  return { found: true, value: fn(args, ctx) };
}

export const AGGREGATE_FUNCTIONS = new Set(['count', 'collect', 'sum', 'avg', 'min', 'max']);

export function aggregate(name: string, values: Value[]): Value {
  switch (name.toLowerCase()) {
    case 'count':
      return values.length;
    case 'collect':
      return values;
    case 'sum':
      return values.reduce<number>((total, value) => total + (numeric(value) ?? 0), 0);
    case 'avg': {
      const numbers = values.map(numeric).filter((value): value is number => value !== null);
      if (!numbers.length) return null;
      return numbers.reduce((total, value) => total + value, 0) / numbers.length;
    }
    case 'min':
      return values.length ? [...values].sort(compareValues)[0] : null;
    case 'max':
      return values.length ? [...values].sort(compareValues)[values.length - 1] : null;
    default:
      return null;
  }
}
