import type { GraphEdge, GraphNode } from '@/types/graph';
import type {
  Expression,
  MatchClause,
  NodePattern,
  Pattern,
  PatternChain,
  RelPattern,
  ReturnClause,
  ReturnItem,
  SetClause,
  Statement,
  UnwindClause,
  WithClause,
} from './ast';
import {
  aggregate,
  callScalarFunction,
  compareValues,
  isMapValue,
  isNodeValue,
  isPathValue,
  isRelValue,
  looseEquals,
  nodeValue,
  numeric,
  relValue,
  stringifyValue,
  truthy,
  type FunctionContext,
  type MapValue,
  type NodeValue,
  type PathValue,
  type Row,
  type Value,
} from './values';
import { PropertyGraph } from '../propertyGraph';

export class CypherRuntimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CypherRuntimeError';
  }
}

export interface RunOptions {
  parameters?: Record<string, unknown>;
  /** Wall clock used by timestamp() so tests stay deterministic. */
  now?: number;
  defaultLimit?: number;
}

export interface EvaluatedResult {
  columns: string[];
  rows: Row[];
  notifications: Array<{ severity: 'INFORMATION' | 'WARNING'; code: string; title: string; description: string }>;
  mutated: boolean;
  truncated: boolean;
}

const MAX_ROWS = 2000;
const MAX_INTERMEDIATE = 40000;

type Env = Map<string, Value>;

export class Evaluator {
  private parameters: Record<string, Value>;
  private now: number;
  private defaultLimit: number;
  private mutated = false;
  private notifications: EvaluatedResult['notifications'] = [];

  constructor(private graph: PropertyGraph, options: RunOptions = {}) {
    this.parameters = {};
    for (const [key, raw] of Object.entries(options.parameters ?? {})) {
      this.parameters[key] = toValue(raw);
    }
    this.now = options.now ?? Date.now();
    this.defaultLimit = options.defaultLimit ?? MAX_ROWS;
  }

  run(statement: Statement): EvaluatedResult {
    let rows: Row[] = [{}];
    let columns: string[] = [];
    let lastReturn: ReturnClause | null = null;

    for (const clause of statement.clauses) {
      switch (clause.type) {
        case 'MATCH':
          rows = this.applyMatch(rows, clause);
          break;
        case 'OPTIONAL MATCH':
          rows = this.applyOptionalMatch(rows, clause);
          break;
        case 'CREATE':
          rows = this.applyCreate(rows, clause.pattern);
          break;
        case 'MERGE':
          rows = this.applyMerge(rows, clause.pattern, clause.onCreate, clause.onMatch);
          break;
        case 'SET':
          rows = this.applySet(rows, clause);
          break;
        case 'REMOVE':
          rows = this.applyRemove(rows, clause.targets);
          break;
        case 'DELETE':
        case 'DETACH DELETE':
          rows = this.applyDelete(rows, clause.expressions, clause.type === 'DETACH DELETE');
          break;
        case 'UNWIND':
          rows = this.applyUnwind(rows, clause);
          break;
        case 'WITH':
          rows = this.applyWith(rows, clause);
          break;
        case 'RETURN':
          lastReturn = clause;
          break;
        default:
          break;
      }
      if (rows.length > MAX_INTERMEDIATE) {
        rows = rows.slice(0, MAX_INTERMEDIATE);
        this.notify('WARNING', 'IntermediateRowsTruncated', 'Intermediate result truncated');
      }
    }

    let outRows: Row[] = [];
    if (lastReturn) {
      const projection = this.project(rows, lastReturn);
      columns = projection.columns;
      outRows = projection.rows;
    }

    const limit = lastReturn?.limit
      ? Number(this.evaluate(lastReturn.limit, new Map(), [])) || this.defaultLimit
      : this.defaultLimit;
    let truncated = false;
    if (outRows.length > limit) {
      outRows = outRows.slice(0, limit);
      truncated = true;
    }

    return {
      columns,
      rows: outRows,
      notifications: this.notifications,
      mutated: this.mutated,
      truncated,
    };
  }

  /* ---------------------------------------------------------------- */
  /* Expressions                                                       */
  /* ---------------------------------------------------------------- */

  private functionContext(): FunctionContext {
    return {
      now: this.now,
      lookupNode: (id) => {
        const node = this.graph.getNode(id);
        return node ? nodeValue(node.id, node.label, node.name, node.properties) : undefined;
      },
    };
  }

  evaluate(expression: Expression, env: Env, group: Row[]): Value {
    switch (expression.kind) {
      case 'literal':
        return expression.value;
      case 'parameter': {
        if (!(expression.name in this.parameters)) {
          throw new CypherRuntimeError(`Missing parameter $${expression.name}`);
        }
        return this.parameters[expression.name];
      }
      case 'identifier':
        return env.get(expression.name) ?? null;
      case 'list':
        return expression.items.map((item) => this.evaluate(item, env, group));
      case 'map': {
        const out: MapValue = {};
        for (const entry of expression.entries) {
          out[entry.key] = this.evaluate(entry.value, env, group);
        }
        return out;
      }
      case 'property': {
        const target = this.evaluate(expression.target, env, group);
        return this.readProperty(target, expression.key);
      }
      case 'index': {
        const target = this.evaluate(expression.target, env, group);
        const index = this.evaluate(expression.index, env, group);
        if (Array.isArray(target)) {
          const position = numeric(index);
          if (position === null) return null;
          if (expression.endIndex) {
            const end = numeric(this.evaluate(expression.endIndex, env, group));
            if (end === null) return null;
            // openCypher list slices are half-open: list[0..2] is two items.
            const start = position < 0 ? target.length + position : position;
            const stop = end < 0 ? target.length + end : end;
            return target.slice(Math.max(0, start), Math.max(0, stop));
          }
          const start = position < 0 ? target.length + position : position;
          return target[start] ?? null;
        }
        if (isMapValue(target)) return target[stringifyValue(index)] ?? null;
        return null;
      }
      case 'isNull': {
        const value = this.evaluate(expression.operand, env, group);
        return expression.negated ? value !== null : value === null;
      }
      case 'unary': {
        const value = this.evaluate(expression.operand, env, group);
        if (expression.operator === 'NOT') return value === null ? null : !truthy(value);
        const number = numeric(value);
        if (number === null) return null;
        return expression.operator === '-' ? -number : number;
      }
      case 'binary':
        return this.evaluateBinary(expression.operator, expression.left, expression.right, env, group);
      case 'case': {
        if (expression.subject) {
          const subject = this.evaluate(expression.subject, env, group);
          for (const branch of expression.branches) {
            const when = this.evaluate(branch.when, env, group);
            if (looseEquals(subject, when) === true) return this.evaluate(branch.then, env, group);
          }
        } else {
          for (const branch of expression.branches) {
            if (truthy(this.evaluate(branch.when, env, group))) {
              return this.evaluate(branch.then, env, group);
            }
          }
        }
        return expression.otherwise ? this.evaluate(expression.otherwise, env, group) : null;
      }
      case 'function': {
        const name = expression.name.toLowerCase();
        if (name === 'count' && expression.args.length === 1) {
          const arg = expression.args[0];
          if (arg.kind === 'identifier' && arg.name === '*') return group.length;
        }
        if (isAggregate(name)) {
          const values: Value[] = [];
          const entries: Env[] = group.length ? group.map(toEnv) : [env];
          for (const row of entries) {
            if (expression.args.length === 1) {
              const arg = expression.args[0];
              if (arg.kind === 'identifier' && arg.name === '*') {
                values.push(1);
                continue;
              }
              const value = this.evaluate(arg, row, []);
              if (name === 'count' && value === null) continue;
              values.push(value);
            } else if (expression.args.length === 0) {
              values.push(1);
            }
          }
          const collected = expression.distinct ? dedupe(values) : values;
          if (name === 'count' && expression.args.length === 0) return group.length;
          return aggregate(name, collected);
        }
        const args = expression.args.map((arg) => this.evaluate(arg, env, group));
        const { found, value } = callScalarFunction(name, args, this.functionContext());
        if (!found) {
          throw new CypherRuntimeError(`Unknown function ${expression.name}()`);
        }
        return value;
      }
      case 'patternPredicate': {
        const matches = this.matchPattern(expression.pattern, env, false);
        return matches.length > 0;
      }
      case 'listComprehension': {
        const list = this.evaluate(expression.list, env, group);
        if (!Array.isArray(list)) return [];
        const out: Value[] = [];
        for (const item of list) {
          const inner = new Map(env);
          inner.set(expression.variable, item);
          if (expression.predicate && !truthy(this.evaluate(expression.predicate, inner, []))) {
            continue;
          }
          out.push(expression.projection ? this.evaluate(expression.projection, inner, []) : item);
        }
        return out;
      }
      case 'patternComprehension': {
        const out: Value[] = [];
        for (const matched of this.matchChain(expression.pattern, new Map(env), false)) {
          if (expression.predicate && !truthy(this.evaluate(expression.predicate, matched, []))) {
            continue;
          }
          out.push(this.evaluate(expression.projection, matched, []));
        }
        return out;
      }
      default:
        throw new CypherRuntimeError('Unsupported expression');
    }
  }

  private readProperty(target: Value, key: string): Value {
    if (target === null) return null;
    if (isNodeValue(target) || isRelValue(target)) {
      if (key === 'id') return target.properties.id ?? target.id;
      if (key === 'type' && isRelValue(target)) return target.properties.type ?? target.type;
      return target.properties[key] ?? null;
    }
    if (isMapValue(target)) return target[key] ?? null;
    if (isPathValue(target)) {
      if (key === 'length') return target.length;
      return null;
    }
    return null;
  }

  private evaluateBinary(
    operator: string,
    leftExpr: Expression,
    rightExpr: Expression,
    env: Env,
    group: Row[],
  ): Value {
    if (operator === 'AND') {
      const left = this.evaluate(leftExpr, env, group);
      if (left !== null && !truthy(left)) return false;
      const right = this.evaluate(rightExpr, env, group);
      if (right !== null && !truthy(right)) return false;
      if (left === null || right === null) return left === false || right === false ? false : null;
      return true;
    }
    if (operator === 'OR') {
      const left = this.evaluate(leftExpr, env, group);
      if (truthy(left)) return true;
      const right = this.evaluate(rightExpr, env, group);
      if (truthy(right)) return true;
      if (left === null || right === null) return null;
      return false;
    }
    if (operator === 'XOR') {
      const left = truthy(this.evaluate(leftExpr, env, group));
      const right = truthy(this.evaluate(rightExpr, env, group));
      return left !== right;
    }

    const left = this.evaluate(leftExpr, env, group);
    const right = this.evaluate(rightExpr, env, group);

    switch (operator) {
      case '=':
        return looseEquals(left, right);
      case '<>':
        return looseEquals(left, right) === null ? null : !looseEquals(left, right);
      case '<':
      case '>':
      case '<=':
      case '>=': {
        if (left === null || right === null) return null;
        if (typeof left === 'number' || typeof right === 'number') {
          const a = numeric(left);
          const b = numeric(right);
          if (a === null || b === null) return null;
          if (operator === '<') return a < b;
          if (operator === '>') return a > b;
          if (operator === '<=') return a <= b;
          return a >= b;
        }
        const comparison = compareValues(left, right);
        if (operator === '<') return comparison < 0;
        if (operator === '>') return comparison > 0;
        if (operator === '<=') return comparison <= 0;
        return comparison >= 0;
      }
      case '+': {
        if (left === null || right === null) return null;
        if (Array.isArray(left) && Array.isArray(right)) return [...left, ...right];
        if (typeof left === 'number' || typeof right === 'number') {
          const a = numeric(left);
          const b = numeric(right);
          if (a === null || b === null) return null;
          return a + b;
        }
        return stringifyValue(left) + stringifyValue(right);
      }
      case '-':
      case '*':
      case '/':
      case '%': {
        const a = numeric(left);
        const b = numeric(right);
        if (a === null || b === null) return null;
        if (operator === '-') return a - b;
        if (operator === '*') return a * b;
        if (operator === '/') return b === 0 ? null : a / b;
        return b === 0 ? null : a % b;
      }
      case 'IN': {
        if (right === null) return null;
        if (!Array.isArray(right)) return false;
        if (left === null) return null;
        return right.some((item) => looseEquals(item, left) === true);
      }
      case 'CONTAINS':
        return left === null || right === null
          ? null
          : stringifyValue(left).toLowerCase().includes(stringifyValue(right).toLowerCase());
      case 'STARTS WITH':
        return left === null || right === null
          ? null
          : stringifyValue(left).toLowerCase().startsWith(stringifyValue(right).toLowerCase());
      case 'ENDS WITH':
        return left === null || right === null
          ? null
          : stringifyValue(left).toLowerCase().endsWith(stringifyValue(right).toLowerCase());
      case '=~': {
        if (left === null || right === null) return null;
        try {
          return new RegExp(stringifyValue(right), 'i').test(stringifyValue(left));
        } catch {
          throw new CypherRuntimeError(`Invalid regular expression ${stringifyValue(right)}`);
        }
      }
      default:
        throw new CypherRuntimeError(`Unsupported operator ${operator}`);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Pattern matching                                                  */
  /* ---------------------------------------------------------------- */

  private applyMatch(rows: Row[], clause: MatchClause): Row[] {
    const out: Row[] = [];
    for (const row of rows) {
      const env = toEnv(row);
      const matches = this.matchPattern(clause.pattern, env, false);
      for (const match of matches) {
        if (clause.where && !truthy(this.evaluate(clause.where, match, []))) continue;
        out.push(fromEnv(match));
      }
    }
    return out;
  }

  private applyOptionalMatch(rows: Row[], clause: MatchClause): Row[] {
    const out: Row[] = [];
    const introduced = collectPatternVariables(clause.pattern);
    for (const row of rows) {
      const env = toEnv(row);
      const matches = this.matchPattern(clause.pattern, env, false);
      const filtered = matches.filter(
        (match) => !clause.where || truthy(this.evaluate(clause.where!, match, [])),
      );
      if (!filtered.length) {
        const nullRow = fromEnv(new Map(env));
        for (const variable of introduced) {
          if (!(variable in nullRow)) nullRow[variable] = null;
        }
        out.push(nullRow);
      } else {
        for (const match of filtered) out.push(fromEnv(match));
      }
    }
    return out;
  }

  private matchPattern(pattern: Pattern, env: Env, creating: boolean): Env[] {
    let results: Env[] = [new Map(env)];
    for (const chain of pattern.chains) {
      const next: Env[] = [];
      for (const current of results) {
        next.push(...this.matchChain(chain, current, creating));
      }
      results = next;
    }
    return results;
  }

  private matchChain(chain: PatternChain, env: Env, creating: boolean): Env[] {
    const startCandidates = this.candidateNodes(chain.start, env, creating);
    const results: Env[] = [];

    for (const candidate of startCandidates) {
      let frontier: Array<{ env: Env; nodeId: string; nodes: string[]; edges: GraphEdge[] }> = [];
      const startEnv = this.bindNode(chain.start, candidate, env);
      if (!startEnv) continue;
      frontier.push({ env: startEnv, nodeId: candidate.id, nodes: [candidate.id], edges: [] });

      for (const segment of chain.segments) {
        const next: Array<{ env: Env; nodeId: string; nodes: string[]; edges: GraphEdge[] }> = [];
        for (const state of frontier) {
          for (const expansion of this.expandSegment(state.env, state.nodeId, segment.rel, segment.node)) {
            next.push({
              env: expansion.env,
              nodeId: expansion.nodeId,
              nodes: [...state.nodes, ...expansion.pathNodes],
              edges: [...state.edges, ...expansion.pathEdges],
            });
          }
        }
        frontier = next;
        if (!frontier.length) break;
      }

      // `shortestPath(...)` keeps only the shortest trail per end node.
      let terminals = frontier;
      if (chain.shortest) {
        const ordered = frontier.slice().sort((a, b) => a.edges.length - b.edges.length);
        const seenEnds = new Set<string>();
        terminals = [];
        for (const state of ordered) {
          if (seenEnds.has(state.nodeId)) continue;
          seenEnds.add(state.nodeId);
          terminals.push(state);
        }
      }

      for (const state of terminals) {
        if (chain.pathVariable) {
          const path: PathValue = {
            __kind: 'path',
            nodes: state.nodes.map((id) => {
              const node = this.graph.getNode(id)!;
              return nodeValue(node.id, node.label, node.name, node.properties);
            }),
            relationships: state.edges.map((edge) =>
              relValue(edge.id, edge.type, edge.from, edge.to, edge.properties),
            ),
            length: state.edges.length,
          };
          state.env.set(chain.pathVariable, path);
        }
        results.push(state.env);
      }
    }

    return results;
  }

  private candidateNodes(pattern: NodePattern, env: Env, creating: boolean): GraphNode[] {    if (pattern.variable) {
      const bound = env.get(pattern.variable);
      if (isNodeValue(bound)) {
        const node = this.graph.getNode(bound.id);
        return node ? [node] : [];
      }
    }
    const props = pattern.properties ? this.evaluateMap(pattern.properties, env) : undefined;
    if (creating && !pattern.labels.length) {
      throw new CypherRuntimeError('CREATE/MERGE requires a label, e.g. (:Symbol {name: "x"})');
    }
    return this.graph.nodes.filter((node) => {
      if (pattern.labels.length && !pattern.labels.includes(node.label)) return false;
      if (props) {
        for (const [key, value] of Object.entries(props)) {
          if (looseEquals(readNodeProperty(node, key), value) !== true) return false;
        }
      }
      return true;
    });
  }

  private bindNode(pattern: NodePattern, node: GraphNode, env: Env): Env | null {
    const next = new Map(env);
    if (pattern.variable) {
      const existing = next.get(pattern.variable);
      if (isNodeValue(existing) && existing.id !== node.id) return null;
      next.set(pattern.variable, nodeValue(node.id, node.label, node.name, node.properties));
    }
    if (pattern.properties && !pattern.variable) {
      const props = this.evaluateMap(pattern.properties, env);
      for (const [key, value] of Object.entries(props)) {
        if (looseEquals(readNodeProperty(node, key), value) !== true) return null;
      }
    }
    return next;
  }

  private expandSegment(
    env: Env,
    fromNodeId: string,
    rel: RelPattern,
    node: NodePattern,
  ): Array<{ env: Env; nodeId: string; pathNodes: string[]; pathEdges: GraphEdge[] }> {
    const edgeFilter = (edge: GraphEdge): boolean => {
      if (rel.types.length && !rel.types.includes(edge.type)) return false;
      if (rel.properties) {
        const props = this.evaluateMap(rel.properties, env);
        for (const [key, value] of Object.entries(props)) {
          if (looseEquals(edge.properties[key] ?? null, value) !== true) return false;
        }
      }
      return true;
    };

    const results: Array<{ env: Env; nodeId: string; pathNodes: string[]; pathEdges: GraphEdge[] }> = [];

    if (!rel.variableLength) {
      const edges =
        rel.direction === 'out'
          ? this.graph.outEdges(fromNodeId)
          : rel.direction === 'in'
            ? this.graph.inEdges(fromNodeId)
            : [...this.graph.outEdges(fromNodeId), ...this.graph.inEdges(fromNodeId)];
      for (const edge of edges) {
        if (!edgeFilter(edge)) continue;
        const nextNodeId = rel.direction === 'in' ? edge.from : edge.to;
        if (rel.direction === 'both') {
          if (edge.from !== fromNodeId && edge.to !== fromNodeId) continue;
        }
        const targetNode = this.graph.getNode(nextNodeId);
        if (!targetNode) continue;
        if (node.properties) {
          const props = this.evaluateMap(node.properties, env);
          let ok = true;
          for (const [key, value] of Object.entries(props)) {
            if (looseEquals(readNodeProperty(targetNode, key), value) !== true) {
              ok = false;
              break;
            }
          }
          if (!ok) continue;
        }
        if (node.labels.length && !node.labels.includes(targetNode.label)) continue;
        const bound = this.bindNode(node, targetNode, env);
        if (!bound) continue;
        if (rel.variable) bound.set(rel.variable, relValue(edge.id, edge.type, edge.from, edge.to, edge.properties));
        results.push({ env: bound, nodeId: targetNode.id, pathNodes: [targetNode.id], pathEdges: [edge] });
      }
      return results;
    }

    // Variable-length traversal
    const seenPaths = new Set<string>();
    const walk = (
      currentId: string,
      pathNodeIds: string[],
      pathEdges: GraphEdge[],
      visited: Set<string>,
    ): void => {
      const hops = pathEdges.length;
      if (hops >= rel.minHops) {
        const targetNode = this.graph.getNode(currentId);
        if (targetNode) {
          const matchesNode =
            (!node.labels.length || node.labels.includes(targetNode.label)) &&
            (!node.properties ||
              Object.entries(this.evaluateMap(node.properties, env)).every(
                ([key, value]) => looseEquals(readNodeProperty(targetNode, key), value) === true,
              ));
          const signature = pathNodeIds.join('>');
          if (matchesNode && !seenPaths.has(signature)) {
            const bound = this.bindNode(node, targetNode, env);
            if (bound) {
              if (rel.variable) {
                bound.set(
                  rel.variable,
                  pathEdges.map((edge) => relValue(edge.id, edge.type, edge.from, edge.to, edge.properties)),
                );
              }
              seenPaths.add(signature);
              results.push({
                env: bound,
                nodeId: targetNode.id,
                pathNodes: pathNodeIds.slice(1),
                pathEdges,
              });
            }
          }
        }
      }
      if (hops >= rel.maxHops) return;
      const edges =
        rel.direction === 'out'
          ? this.graph.outEdges(currentId)
          : rel.direction === 'in'
            ? this.graph.inEdges(currentId)
            : [...this.graph.outEdges(currentId), ...this.graph.inEdges(currentId)];
      for (const edge of edges) {
        if (!edgeFilter(edge)) continue;
        let nextId: string;
        if (rel.direction === 'out') nextId = edge.to;
        else if (rel.direction === 'in') nextId = edge.from;
        else nextId = edge.from === currentId ? edge.to : edge.from;
        if (visited.has(nextId)) continue;
        const nextVisited = new Set(visited);
        nextVisited.add(nextId);
        walk(nextId, [...pathNodeIds, nextId], [...pathEdges, edge], nextVisited);
      }
    };

    walk(fromNodeId, [fromNodeId], [], new Set([fromNodeId]));
    return results;
  }

  private evaluateMap(expression: Extract<Expression, { kind: 'map' }>, env: Env): MapValue {
    const out: MapValue = {};
    for (const entry of expression.entries) {
      out[entry.key] = this.evaluate(entry.value, env, []);
    }
    return out;
  }

  /* ---------------------------------------------------------------- */
  /* Writes                                                            */
  /* ---------------------------------------------------------------- */

  private applyCreate(rows: Row[], pattern: Pattern): Row[] {
    this.mutated = true;
    const out: Row[] = [];
    for (const row of rows) {
      let currentEnvs: Env[] = [toEnv(row)];
      for (const chain of pattern.chains) {
        const nextEnvs: Env[] = [];
        for (const env of currentEnvs) {
          nextEnvs.push(...this.createChain(chain, env));
        }
        currentEnvs = nextEnvs;
      }
      for (const env of currentEnvs) out.push(fromEnv(env));
    }
    return out;
  }

  private createChain(chain: PatternChain, env: Env): Env[] {
    const state = new Map(env);
    const node = this.createNode(chain.start, state);
    let previousNodeId = node.id;
    for (const segment of chain.segments) {
      const target = this.createNode(segment.node, state);
      const edge = this.createEdge(segment.rel, previousNodeId, target.id, state);
      if (segment.rel.variable) {
        state.set(
          segment.rel.variable,
          relValue(edge.id, edge.type, edge.from, edge.to, edge.properties),
        );
      }
      previousNodeId = target.id;
    }
    return [state];
  }

  private createNode(pattern: NodePattern, env: Env): GraphNode {
    if (pattern.variable) {
      const bound = env.get(pattern.variable);
      if (isNodeValue(bound)) {
        const existing = this.graph.getNode(bound.id);
        if (existing) return existing;
      }
    }
    if (!pattern.labels.length) {
      throw new CypherRuntimeError('CREATE requires at least one label');
    }
    const props = pattern.properties ? this.evaluateMap(pattern.properties, env) : {};
    const name =
      String(props.name ?? props.id ?? `${pattern.labels[0]}_${this.graph.nodeCount + 1}`);
    const id = String(props.id ?? uniqueId(pattern.labels[0].toLowerCase(), name, (candidate) =>
      this.graph.hasNode(candidate),
    ));
    const node: GraphNode = {
      id,
      label: pattern.labels[0] as GraphNode['label'],
      name,
      properties: { ...toProperties(props), name },
    };
    this.graph.addNode(node);
    if (pattern.variable) {
      env.set(pattern.variable, nodeValue(node.id, node.label, node.name, node.properties));
    }
    return node;
  }

  private createEdge(rel: RelPattern, fromId: string, toId: string, env: Env): GraphEdge {
    const type = rel.types[0];
    if (!type) {
      throw new CypherRuntimeError('CREATE relationship requires a type, e.g. -[:CALLS]->');
    }
    const props = rel.properties ? this.evaluateMap(rel.properties, env) : {};
    const edge: GraphEdge = {
      id: uniqueId('rel', `${type}_${fromId}_${toId}`, (candidate) => Boolean(this.graph.getEdge(candidate))),
      type: type as GraphEdge['type'],
      from: fromId,
      to: toId,
      properties: toProperties(props),
    };
    this.graph.addEdge(edge);
    return edge;
  }

  private applyMerge(
    rows: Row[],
    pattern: Pattern,
    onCreate?: SetClause,
    onMatch?: SetClause,
  ): Row[] {
    this.mutated = true;
    const out: Row[] = [];
    for (const row of rows) {
      const env = toEnv(row);
      const matches = this.matchPattern(pattern, env, false);
      if (matches.length) {
        for (const match of matches) {
          if (onMatch) this.applySet([fromEnv(match)], onMatch);
          out.push(fromEnv(match));
        }
        continue;
      }
      const created = this.applyCreate([fromEnv(env)], pattern);
      if (onCreate) {
        for (const createdRow of created) this.applySet([createdRow], onCreate);
      }
      out.push(...created);
    }
    return dedupeRows(out);
  }

  private applySet(rows: Row[], clause: SetClause): Row[] {
    for (const assignment of clause.assignments) {
      const { target, operator, value } = assignment;
      if (target.kind === 'identifier') {
        const mapValue = this.evaluate(value, new Map(), []);
        if (!isMapValue(mapValue)) {
          throw new CypherRuntimeError('SET variable = value requires a map or node');
        }
        for (const row of rows) {
          const env = toEnv(row);
          const entity = env.get(target.name);
          if (isNodeValue(entity)) {
            this.graph.updateNodeProperties(entity.id, toProperties(mapValue));
            this.mutated = true;
            refreshBinding(row, target.name, this.graph);
          }
        }
        continue;
      }
      if (target.kind === 'property') {
        if (target.target.kind !== 'identifier') {
          throw new CypherRuntimeError('SET requires a bound variable on the left-hand side');
        }
        const variableName = target.target.name;
        for (const row of rows) {
          const env = toEnv(row);
          const entity = env.get(variableName);
          const evaluated = this.evaluate(value, env, []);
          if (isNodeValue(entity)) {
            const patch =
              operator === '+=' && isMapValue(evaluated)
                ? toProperties(evaluated)
                : { [target.key]: scalarProperty(evaluated) };
            this.graph.updateNodeProperties(entity.id, patch);
            this.mutated = true;
            refreshBinding(row, variableName, this.graph);
          } else if (isRelValue(entity)) {
            const edge = this.graph.getEdge(entity.id);
            if (edge) {
              edge.properties = { ...edge.properties, [target.key]: scalarProperty(evaluated) };
              this.mutated = true;
              const updated = relValue(edge.id, edge.type, edge.from, edge.to, edge.properties);
              row[variableName] = updated;
            }
          }
        }
        continue;
      }
      throw new CypherRuntimeError('Unsupported SET target');
    }
    return rows;
  }

  private applyRemove(rows: Row[], targets: Expression[]): Row[] {
    for (const target of targets) {
      if (target.kind !== 'property' || target.target.kind !== 'identifier') {
        throw new CypherRuntimeError('REMOVE requires property access, e.g. REMOVE n.legacy');
      }
      for (const row of rows) {
        const env = toEnv(row);
        const entity = env.get(target.target.name);
        if (isNodeValue(entity)) {
          const node = this.graph.getNode(entity.id);
          if (node && target.key in node.properties) {
            delete node.properties[target.key];
            if (target.key === 'name') node.name = node.id;
            this.mutated = true;
            refreshBinding(row, target.target.name, this.graph);
          }
        }
      }
    }
    return rows;
  }

  private applyDelete(rows: Row[], expressions: Expression[], detach: boolean): Row[] {
    const nodeIds = new Set<string>();
    const edgeIds = new Set<string>();
    for (const expression of expressions) {
      for (const row of rows) {
        const value = this.evaluate(expression, toEnv(row), []);
        if (isNodeValue(value)) nodeIds.add(value.id);
        else if (isRelValue(value)) edgeIds.add(value.id);
      }
    }
    // A DELETE that matches nothing is a no-op, not a mutation.
    for (const nodeId of nodeIds) {
      if (!this.graph.hasNode(nodeId)) nodeIds.delete(nodeId);
    }
    for (const edgeId of edgeIds) {
      if (!this.graph.getEdge(edgeId)) edgeIds.delete(edgeId);
    }
    if (!nodeIds.size && !edgeIds.size) return [{}];
    for (const edgeId of edgeIds) this.graph.removeEdge(edgeId);
    for (const nodeId of nodeIds) {
      if (!detach) {
        const attached = this.graph.inEdges(nodeId).length + this.graph.outEdges(nodeId).length;
        if (attached > 0) {
          throw new CypherRuntimeError(
            `Cannot delete node ${nodeId}: still has ${attached} relationship(s). Use DETACH DELETE.`,
          );
        }
      }
      this.graph.removeNode(nodeId);
    }
    this.mutated = true;
    return [{}];
  }

  private applyUnwind(rows: Row[], clause: UnwindClause): Row[] {
    const out: Row[] = [];
    for (const row of rows) {
      const env = toEnv(row);
      const list = this.evaluate(clause.expression, env, []);
      if (list === null) continue;
      const items = Array.isArray(list) ? list : [list];
      for (const item of items) {
        const next = new Map(env);
        next.set(clause.variable, item);
        out.push(fromEnv(next));
      }
    }
    return out;
  }

  private applyWith(rows: Row[], clause: WithClause): Row[] {
    let projected = this.project(rows, {
      type: 'RETURN',
      distinct: clause.distinct,
      items: clause.items,
      orderBy: clause.orderBy,
      skip: clause.skip,
      limit: clause.limit,
    });
    let out = projected.rows;
    if (clause.where) {
      out = out.filter((row) => truthy(this.evaluate(clause.where!, toEnv(row), [])));
    }
    return out;
  }

  /* ---------------------------------------------------------------- */
  /* Projection                                                        */
  /* ---------------------------------------------------------------- */

  private project(
    rows: Row[],
    clause: ReturnClause,
  ): { columns: string[]; rows: Row[] } {
    if (clause.star) {
      const columns = new Set<string>();
      const out: Row[] = [];
      for (const row of rows) {
        const item: Row = {};
        for (const [key, value] of Object.entries(row)) {
          columns.add(key);
          item[key] = value;
        }
        out.push(item);
      }
      return this.applyOrderAndPaging([...columns], out, clause, []);
    }

    const items = clause.items;
    const columns = items.map((item) => item.alias ?? defaultColumnName(item));
    const hasAggregate = items.some((item) => containsAggregate(item.expression));

    let projected: Row[];
    if (hasAggregate) {
      const groupItems = items.filter((item) => !containsAggregate(item.expression));
      const groups = new Map<string, Row[]>();
      for (const row of rows) {
        const key = JSON.stringify(
          groupItems.map((item) => serialiseForGrouping(this.evaluate(item.expression, toEnv(row), []))),
        );
        const bucket = groups.get(key);
        if (bucket) bucket.push(row);
        else groups.set(key, [row]);
      }
      if (!groups.size && rows.length === 0 && groupItems.length === 0) {
        groups.set('[]', []);
      }
      projected = [];
      for (const group of groups.values()) {
        const env = group.length ? toEnv(group[0]) : new Map();
        const outRow: Row = {};
        items.forEach((item, index) => {
          outRow[columns[index]] = this.evaluate(item.expression, env, group);
        });
        projected.push(outRow);
      }
    } else {
      projected = rows.map((row) => {
        const env = toEnv(row);
        const outRow: Row = {};
        items.forEach((item, index) => {
          outRow[columns[index]] = this.evaluate(item.expression, env, []);
        });
        return outRow;
      });
    }

    if (clause.distinct) {
      projected = dedupeRows(projected);
    }

    return this.applyOrderAndPaging(columns, projected, clause, items);
  }

  private applyOrderAndPaging(
    columns: string[],
    rows: Row[],
    clause: ReturnClause,
    items: ReturnItem[],
  ): { columns: string[]; rows: Row[] } {
    let out = rows;
    if (clause.orderBy.length) {
      const aliasMap = new Map<string, string>();
      items.forEach((item, index) => {
        if (item.alias) aliasMap.set(item.alias, columns[index]);
      });
      out = [...out].sort((a, b) => {
        for (const order of clause.orderBy) {
          const key = resolveOrderKey(order.expression, columns, aliasMap);
          const comparison = compareValues(a[key] ?? null, b[key] ?? null);
          if (comparison !== 0) return order.direction === 'DESC' ? -comparison : comparison;
        }
        return 0;
      });
    }
    if (clause.skip) {
      const skip = Number(this.evaluate(clause.skip, new Map(), [])) || 0;
      out = out.slice(skip);
    }
    if (clause.limit) {
      const limit = Number(this.evaluate(clause.limit, new Map(), []));
      if (Number.isFinite(limit) && limit >= 0) out = out.slice(0, limit);
    }
    return { columns, rows: out };
  }

  private notify(severity: 'INFORMATION' | 'WARNING', code: string, title: string): void {
    if (this.notifications.some((entry) => entry.code === code)) return;
    this.notifications.push({
      severity,
      code,
      title,
      description: title,
    });
  }
}

function resolveOrderKey(
  expression: Expression,
  columns: string[],
  aliasMap: Map<string, string>,
): string {
  if (expression.kind === 'identifier') {
    if (aliasMap.has(expression.name)) return aliasMap.get(expression.name)!;
    if (columns.includes(expression.name)) return expression.name;
    return expression.name;
  }
  if (expression.kind === 'function' && expression.name.toLowerCase() === 'count') {
    return columns.find((column) => /count/i.test(column)) ?? columns[0] ?? '';
  }
  if (expression.kind === 'property' && expression.target.kind === 'identifier') {
    return expression.target.name;
  }
  return columns[0] ?? '';
}

function defaultColumnName(item: ReturnItem): string {
  if (item.alias) return item.alias;
  const text = item.text.trim();
  if (!text) return 'column';
  if (text.length <= 60) return text;
  return `${text.slice(0, 57)}...`;
}

function containsAggregate(expression: Expression): boolean {
  switch (expression.kind) {
    case 'function':
      if (isAggregate(expression.name.toLowerCase())) return true;
      return expression.args.some(containsAggregate);
    case 'binary':
      return containsAggregate(expression.left) || containsAggregate(expression.right);
    case 'unary':
      return containsAggregate(expression.operand);
    case 'property':
      return containsAggregate(expression.target);
    case 'index':
      return containsAggregate(expression.target) || containsAggregate(expression.index);
    case 'list':
      return expression.items.some(containsAggregate);
    case 'map':
      return expression.entries.some((entry) => containsAggregate(entry.value));
    case 'case':
      return (
        (expression.subject ? containsAggregate(expression.subject) : false) ||
        expression.branches.some(
          (branch) => containsAggregate(branch.when) || containsAggregate(branch.then),
        ) ||
        (expression.otherwise ? containsAggregate(expression.otherwise) : false)
      );
    default:
      return false;
  }
}

function isAggregate(name: string): boolean {
  return ['count', 'collect', 'sum', 'avg', 'min', 'max'].includes(name.toLowerCase());
}

function collectPatternVariables(pattern: Pattern): string[] {
  const variables = new Set<string>();
  for (const chain of pattern.chains) {
    if (chain.start.variable) variables.add(chain.start.variable);
    for (const segment of chain.segments) {
      if (segment.node.variable) variables.add(segment.node.variable);
      if (segment.rel.variable) variables.add(segment.rel.variable);
    }
  }
  return [...variables];
}

/** `id` is a synthetic property on every node, alongside its stored properties. */
function readNodeProperty(node: GraphNode, key: string): Value {
  if (key === 'id') return node.properties.id ?? node.id;
  return node.properties[key] ?? null;
}

/** After a write, rebind the row so RETURN sees the mutated value. */
function refreshBinding(row: Row, variable: string, graph: PropertyGraph): void {
  const current = row[variable];
  if (!isNodeValue(current)) return;
  const node = graph.getNode(current.id);
  if (!node) return;
  row[variable] = nodeValue(node.id, node.label, node.name, node.properties);
}

function toEnv(row: Row): Env {
  const env: Env = new Map();
  for (const [key, value] of Object.entries(row)) env.set(key, value);
  return env;
}

function fromEnv(env: Env): Row {
  const row: Row = {};
  for (const [key, value] of env) row[key] = value;
  return row;
}

function dedupeRows(rows: Row[]): Row[] {
  const seen = new Set<string>();
  const out: Row[] = [];
  for (const row of rows) {
    const key = JSON.stringify(row, (_key, value) => {
      if (isNodeValue(value)) return `node:${value.id}`;
      if (isRelValue(value)) return `rel:${value.id}`;
      if (isPathValue(value)) return `path:${value.nodes.map((node) => node.id).join('>')}`;
      return value;
    });
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

function dedupe<T>(values: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const value of values) {
    const key = JSON.stringify(value);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

function toProperties(map: MapValue): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(map)) out[key] = scalarProperty(value);
  return out;
}

function scalarProperty(value: Value): string | number | boolean | null {
  if (value === null) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stringifyValue(item)).join(', ');
  }
  return stringifyValue(value);
}

function serialiseForGrouping(value: Value): unknown {
  if (isNodeValue(value)) return `node:${value.id}`;
  if (isRelValue(value)) return `rel:${value.id}`;
  return value;
}

function uniqueId(prefix: string, base: string, exists: (candidate: string) => boolean): string {
  const slug = `${prefix}:${base}`
    .toLowerCase()
    .replace(/[^a-z0-9:_@/.-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  let candidate = slug || `${prefix}:item`;
  let counter = 2;
  while (exists(candidate)) {
    candidate = `${slug}-${counter}`;
    counter += 1;
  }
  return candidate;
}

function toValue(raw: unknown): Value {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') return raw;
  if (Array.isArray(raw)) return raw.map(toValue);
  const out: MapValue = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    out[key] = toValue(value);
  }
  return out;
}

export type { NodeValue, PathValue };
