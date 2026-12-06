/** AST node definitions for the supported openCypher subset. */

export interface Identifier {
  kind: 'identifier';
  name: string;
}

export interface Literal {
  kind: 'literal';
  value: string | number | boolean | null;
}

export interface Parameter {
  kind: 'parameter';
  name: string;
}

export interface ListLiteral {
  kind: 'list';
  items: Expression[];
}

export interface MapLiteral {
  kind: 'map';
  entries: Array<{ key: string; value: Expression }>;
}

export interface PropertyAccess {
  kind: 'property';
  target: Expression;
  key: string;
}

export interface IndexAccess {
  kind: 'index';
  target: Expression;
  index: Expression;
  /** Set for `list[a..b]` slices. */
  endIndex?: Expression;
}

export interface FunctionCall {
  kind: 'function';
  name: string;
  args: Expression[];
  distinct: boolean;
}

export interface BinaryOp {
  kind: 'binary';
  operator: string;
  left: Expression;
  right: Expression;
}

export interface UnaryOp {
  kind: 'unary';
  operator: string;
  operand: Expression;
}

export interface IsNullCheck {
  kind: 'isNull';
  operand: Expression;
  negated: boolean;
}

export interface CaseExpression {
  kind: 'case';
  subject?: Expression;
  branches: Array<{ when: Expression; then: Expression }>;
  otherwise?: Expression;
}

export interface PatternPredicate {
  kind: 'patternPredicate';
  pattern: Pattern;
}

export interface ListComprehension {
  kind: 'listComprehension';
  variable: string;
  list: Expression;
  predicate?: Expression;
  projection?: Expression;
}

export interface PatternComprehension {
  kind: 'patternComprehension';
  pattern: PatternChain;
  predicate?: Expression;
  projection: Expression;
}

export type Expression =
  | Identifier
  | Literal
  | Parameter
  | ListLiteral
  | MapLiteral
  | PropertyAccess
  | IndexAccess
  | FunctionCall
  | BinaryOp
  | UnaryOp
  | IsNullCheck
  | CaseExpression
  | PatternPredicate
  | ListComprehension
  | PatternComprehension;

/* ------------------------------------------------------------------ */
/* Pattern pieces                                                      */
/* ------------------------------------------------------------------ */

export interface NodePattern {
  variable?: string;
  labels: string[];
  properties?: MapLiteral;
  anonymous: boolean;
}

export interface RelPattern {
  variable?: string;
  types: string[];
  direction: 'out' | 'in' | 'both';
  minHops: number;
  maxHops: number;
  variableLength: boolean;
  properties?: MapLiteral;
}

export interface PatternChain {
  start: NodePattern;
  segments: Array<{ rel: RelPattern; node: NodePattern }>;
  /** `MATCH p = (a)-[:CALLS]->(b)` binds the whole path to `p`. */
  pathVariable?: string;
  /** `shortestPath(...)` / `allShortestPaths(...)` pattern form. */
  shortest?: boolean;
}

export interface Pattern {
  chains: PatternChain[];
}

/* ------------------------------------------------------------------ */
/* Clauses                                                             */
/* ------------------------------------------------------------------ */

export type OrderDirection = 'ASC' | 'DESC';

export interface MatchClause {
  type: 'MATCH' | 'OPTIONAL MATCH';
  pattern: Pattern;
  where?: Expression;
}

export interface CreateClause {
  type: 'CREATE';
  pattern: Pattern;
}

export interface MergeClause {
  type: 'MERGE';
  pattern: Pattern;
  onMatch?: SetClause;
  onCreate?: SetClause;
}

export interface SetClause {
  type: 'SET';
  assignments: Array<{
    target: Expression;
    operator: '=' | '+=';
    value: Expression;
  }>;
}

export interface DeleteClause {
  type: 'DELETE' | 'DETACH DELETE';
  expressions: Expression[];
}

export interface RemoveClause {
  type: 'REMOVE';
  targets: Expression[];
}

export interface UnwindClause {
  type: 'UNWIND';
  expression: Expression;
  variable: string;
}

export interface WithClause {
  type: 'WITH';
  distinct: boolean;
  items: ReturnItem[];
  where?: Expression;
  orderBy: OrderItem[];
  skip?: Expression;
  limit?: Expression;
}

export interface ReturnItem {
  expression: Expression;
  alias?: string;
  text: string;
}

export interface OrderItem {
  expression: Expression;
  direction: OrderDirection;
  text: string;
}

export interface ReturnClause {
  type: 'RETURN';
  distinct: boolean;
  items: ReturnItem[];
  orderBy: OrderItem[];
  skip?: Expression;
  limit?: Expression;
  /** Star projection: RETURN * */
  star?: boolean;
}

export type Clause =
  | MatchClause
  | CreateClause
  | MergeClause
  | SetClause
  | DeleteClause
  | RemoveClause
  | UnwindClause
  | WithClause
  | ReturnClause;

export interface Statement {
  clauses: Clause[];
  /** Original text, useful for notifications/echo. */
  source: string;
}
