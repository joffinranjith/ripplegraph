import { tokenize, CypherSyntaxError, type Token } from './lexer';
import type {
  Clause,
  CreateClause,
  DeleteClause,
  Expression,
  ListLiteral,
  MapLiteral,
  MatchClause,
  MergeClause,
  NodePattern,
  OrderItem,
  Pattern,
  PatternChain,
  PatternComprehension,
  PatternPredicate,
  RelPattern,
  RemoveClause,
  ReturnClause,
  ReturnItem,
  SetClause,
  Statement,
  UnwindClause,
  WithClause,
} from './ast';

const RESERVED = new Set([
  'MATCH',
  'OPTIONAL',
  'WHERE',
  'RETURN',
  'CREATE',
  'MERGE',
  'DELETE',
  'DETACH',
  'SET',
  'REMOVE',
  'UNWIND',
  'WITH',
  'AS',
  'ORDER',
  'BY',
  'ASC',
  'DESC',
  'ASCENDING',
  'DESCENDING',
  'SKIP',
  'LIMIT',
  'AND',
  'OR',
  'XOR',
  'NOT',
  'IN',
  'IS',
  'NULL',
  'TRUE',
  'FALSE',
  'CASE',
  'WHEN',
  'THEN',
  'ELSE',
  'END',
  'DISTINCT',
  'ON',
  'CONTAINS',
  'STARTS',
  'ENDS',
  'UNION',
]);

/**
 * Recursive-descent parser for the openCypher subset RippleGraph executes.
 * Every unsupported construct throws a CypherSyntaxError with an offset so the
 * console can point at the offending token.
 */
export class CypherParser {
  private tokens: Token[];
  private index = 0;

  constructor(private readonly source: string) {
    this.tokens = tokenize(source);
  }

  static parse(source: string): Statement {
    return new CypherParser(source).parseStatement();
  }

  /* ---------------------------------------------------------------- */
  /* Token helpers                                                    */
  /* ---------------------------------------------------------------- */

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.index + offset, this.tokens.length - 1)];
  }

  private next(): Token {
    const token = this.tokens[this.index];
    if (this.index < this.tokens.length - 1) this.index += 1;
    return token;
  }

  private atEnd(): boolean {
    return this.peek().type === 'eof';
  }

  private checkKeyword(...keywords: string[]): boolean {
    const token = this.peek();
    return token.type === 'ident' && keywords.includes(token.upper);
  }

  private matchKeyword(...keywords: string[]): boolean {
    if (this.checkKeyword(...keywords)) {
      this.next();
      return true;
    }
    return false;
  }

  private expectKeyword(keyword: string): void {
    if (!this.matchKeyword(keyword)) {
      throw new CypherSyntaxError(`Expected ${keyword}`, this.peek().position);
    }
  }

  private checkPunct(value: string): boolean {
    const token = this.peek();
    return token.type === 'punct' && token.value === value;
  }

  private matchPunct(...values: string[]): boolean {
    const token = this.peek();
    if (token.type !== 'punct') return false;
    if (!values.includes(token.value)) return false;
    this.next();
    return true;
  }

  private expectPunct(value: string): void {
    if (!this.matchPunct(value)) {
      throw new CypherSyntaxError(`Expected "${value}"`, this.peek().position);
    }
  }

  private expectIdentifier(what = 'identifier'): string {
    const token = this.peek();
    if (token.type !== 'ident') {
      throw new CypherSyntaxError(`Expected ${what}`, token.position);
    }
    if (RESERVED.has(token.upper) && !this.isSoftKeywordUse(token)) {
      throw new CypherSyntaxError(`Expected ${what} but found keyword ${token.upper}`, token.position);
    }
    this.next();
    return token.value;
  }

  private isSoftKeywordUse(token: Token): boolean {
    // Keyword tokens are still valid names when immediately followed by a dot.
    return token.type === 'ident' && this.peek(1).type === 'punct' && this.peek(1).value === '.';
  }

  private sliceFrom(startIndex: number): string {
    const startToken = this.tokens[startIndex];
    if (!startToken) return '';
    const endToken = this.index > startIndex ? this.tokens[this.index - 1] : startToken;
    return this.source.slice(startToken.position, endToken.end).trim();
  }

  /* ---------------------------------------------------------------- */
  /* Statement                                                        */
  /* ---------------------------------------------------------------- */

  parseStatement(): Statement {
    const clauses: Clause[] = [];
    while (!this.atEnd()) {
      if (this.matchPunct(';')) continue;
      const clause = this.parseClause();
      clauses.push(clause);
      if (this.atEnd()) break;
    }
    if (!clauses.length) {
      throw new CypherSyntaxError('Empty statement', 0);
    }
    return { clauses, source: this.source };
  }

  private parseClause(): Clause {
    const token = this.peek();
    if (token.type !== 'ident') {
      throw new CypherSyntaxError(`Unexpected token "${token.value}"`, token.position);
    }
    switch (token.upper) {
      case 'OPTIONAL':
        this.next();
        this.expectKeyword('MATCH');
        return this.parseMatch('OPTIONAL MATCH');
      case 'MATCH':
        this.next();
        return this.parseMatch('MATCH');
      case 'CREATE':
        this.next();
        return this.parseCreate();
      case 'MERGE':
        this.next();
        return this.parseMerge();
      case 'SET':
        this.next();
        return this.parseSet();
      case 'REMOVE':
        this.next();
        return this.parseRemove();
      case 'DELETE':
        this.next();
        return this.parseDelete('DELETE');
      case 'DETACH':
        this.next();
        this.expectKeyword('DELETE');
        return this.parseDelete('DETACH DELETE');
      case 'UNWIND':
        this.next();
        return this.parseUnwind();
      case 'WITH':
        this.next();
        return this.parseWith();
      case 'RETURN':
        this.next();
        return this.parseReturn();
      default:
        throw new CypherSyntaxError(`Unsupported clause ${token.upper}`, token.position);
    }
  }

  /* ---------------------------------------------------------------- */
  /* MATCH / patterns                                                 */
  /* ---------------------------------------------------------------- */

  private parseMatch(type: 'MATCH' | 'OPTIONAL MATCH'): MatchClause {
    const pattern = this.parsePattern();
    let where: Expression | undefined;
    if (this.matchKeyword('WHERE')) {
      where = this.parseExpression();
    }
    return { type, pattern, where };
  }

  private parsePattern(): Pattern {
    const chains: PatternChain[] = [this.parsePatternChain()];
    while (this.matchPunct(',')) {
      chains.push(this.parsePatternChain());
    }
    return { chains };
  }

  private parsePatternChain(): PatternChain {
    let pathVariable: string | undefined;
    let shortest = false;

    // `p = (...)` or `shortestPath(...)` bind or wrap the whole chain.
    if (this.peek().type === 'ident' && this.peek(1).type === 'punct' && this.peek(1).value === '=') {
      pathVariable = this.next().value;
      this.next();
    }
    if (
      this.peek().type === 'ident' &&
      ['SHORTESTPATH', 'ALLSHORTESTPATHS'].includes(this.peek().upper) &&
      this.peek(1).type === 'punct' &&
      this.peek(1).value === '('
    ) {
      shortest = true;
      this.next();
      this.expectPunct('(');
    }

    const start = this.parseNodePattern();
    const segments: PatternChain['segments'] = [];
    for (;;) {
      if (this.checkPunct('-') || this.checkPunct('<')) {
        const rel = this.parseRelPattern();
        const node = this.parseNodePattern();
        segments.push({ rel, node });
        continue;
      }
      break;
    }
    if (shortest) this.expectPunct(')');
    return { start, segments, ...(pathVariable ? { pathVariable } : {}), ...(shortest ? { shortest } : {}) };
  }

  private parseNodePattern(): NodePattern {
    this.expectPunct('(');
    let variable: string | undefined;
    if (this.peek().type === 'ident' && !this.checkPunct(':')) {
      // A bare keyword can still be a variable name inside a node pattern.
      variable = this.next().value;
    }
    const labels: string[] = [];
    while (this.matchPunct(':')) {
      labels.push(this.expectIdentifier('label'));
    }
    let properties: MapLiteral | undefined;
    if (this.checkPunct('{')) {
      properties = this.parseMapLiteral();
    }
    this.expectPunct(')');
    return { variable, labels, properties, anonymous: !variable && labels.length === 0 };
  }

  private parseRelPattern(): RelPattern {
    let direction: RelPattern['direction'] = 'out';
    if (this.matchPunct('<')) {
      direction = 'in';
    }
    this.expectPunct('-');
    this.expectPunct('[');

    let variable: string | undefined;
    if (this.peek().type === 'ident' && !this.checkPunct(':') && !this.checkPunct('*')) {
      variable = this.next().value;
    }

    const types: string[] = [];
    if (this.matchPunct(':')) {
      types.push(this.expectIdentifier('relationship type'));
      while (this.matchPunct('|')) {
        this.matchPunct(':');
        types.push(this.expectIdentifier('relationship type'));
      }
    }

    let minHops = 1;
    let maxHops = 1;
    let variableLength = false;
    if (this.matchPunct('*')) {
      variableLength = true;
      if (this.peek().type === 'number') {
        minHops = Number(this.next().value);
      } else {
        minHops = 1;
      }
      if (this.matchPunct('..')) {
        if (this.peek().type === 'number') {
          maxHops = Number(this.next().value);
        } else {
          maxHops = 6;
        }
      } else {
        maxHops = minHops;
      }
      if (!Number.isFinite(minHops) || !Number.isFinite(maxHops)) {
        throw new CypherSyntaxError('Invalid variable-length bounds', this.peek().position);
      }
      if (minHops < 1 || maxHops < minHops || maxHops > 12) {
        throw new CypherSyntaxError(
          `Unsupported hop range *${minHops}..${maxHops} (supported: 1..12)`,
          this.peek().position,
        );
      }
    }

    let properties: MapLiteral | undefined;
    if (this.checkPunct('{')) {
      properties = this.parseMapLiteral();
    }

    this.expectPunct(']');
    this.expectPunct('-');
    if (direction === 'in') {
      // already consumed leading '<'
    } else if (this.matchPunct('>')) {
      direction = 'out';
    } else {
      direction = 'both';
    }

    return { variable, types, direction, minHops, maxHops, variableLength, properties };
  }

  /* ---------------------------------------------------------------- */
  /* Writes                                                           */
  /* ---------------------------------------------------------------- */

  private parseCreate(): CreateClause {
    return { type: 'CREATE', pattern: this.parsePattern() };
  }

  private parseMerge(): MergeClause {
    const pattern = this.parsePattern();
    const clause: MergeClause = { type: 'MERGE', pattern };
    if (this.matchKeyword('ON')) {
      const which = this.expectIdentifier('ON CREATE or ON MATCH');
      const normalised = which.toUpperCase();
      const set = this.parseSet();
      if (normalised === 'CREATE') clause.onCreate = set;
      else if (normalised === 'MATCH') clause.onMatch = set;
      else throw new CypherSyntaxError(`Unsupported MERGE hook ON ${which}`, this.peek().position);
    }
    return clause;
  }

  private parseSet(): SetClause {
    const assignments: SetClause['assignments'] = [];
    do {
      const target = this.parseUnary();
      let operator: '=' | '+=' = '=';
      if (this.matchPunct('+=')) {
        operator = '+=';
      } else if (this.matchPunct('=')) {
        operator = '=';
      } else {
        throw new CypherSyntaxError('Expected = or += in SET', this.peek().position);
      }
      const value = this.parseExpression();
      assignments.push({ target, operator, value });
    } while (this.matchPunct(','));
    return { type: 'SET', assignments };
  }

  private parseRemove(): RemoveClause {
    const targets: Expression[] = [];
    do {
      const target = this.parseUnary();
      targets.push(target);
    } while (this.matchPunct(','));
    return { type: 'REMOVE', targets };
  }

  private parseDelete(type: 'DELETE' | 'DETACH DELETE'): DeleteClause {
    const expressions: Expression[] = [];
    do {
      expressions.push(this.parseExpression());
    } while (this.matchPunct(','));
    return { type, expressions };
  }

  private parseUnwind(): UnwindClause {
    const expression = this.parseExpression();
    this.expectKeyword('AS');
    const variable = this.expectIdentifier('variable name');
    return { type: 'UNWIND', expression, variable };
  }

  private parseWith(): WithClause {
    const distinct = this.matchKeyword('DISTINCT');
    const items = this.parseReturnItems();
    let where: Expression | undefined;
    if (this.matchKeyword('WHERE')) {
      where = this.parseExpression();
    }
    const { orderBy, skip, limit } = this.parseTailModifiers();
    return { type: 'WITH', distinct, items, where, orderBy, skip, limit };
  }

  private parseReturn(): ReturnClause {
    const distinct = this.matchKeyword('DISTINCT');
    let star = false;
    if (this.checkPunct('*')) {
      this.next();
      star = true;
      const { orderBy, skip, limit } = this.parseTailModifiers();
      return { type: 'RETURN', distinct, items: [], orderBy, skip, limit, star };
    }
    const items = this.parseReturnItems();
    const { orderBy, skip, limit } = this.parseTailModifiers();
    return { type: 'RETURN', distinct, items, orderBy, skip, limit };
  }

  private parseReturnItems(): ReturnItem[] {
    const items: ReturnItem[] = [];
    do {
      const start = this.index;
      const expression = this.parseExpression();
      const text = this.sliceFrom(start);
      let alias: string | undefined;
      if (this.matchKeyword('AS')) {
        alias = this.expectIdentifier('alias');
      }
      items.push({ expression, alias, text });
    } while (this.matchPunct(','));
    return items;
  }

  private parseTailModifiers(): {
    orderBy: OrderItem[];
    skip?: Expression;
    limit?: Expression;
  } {
    const orderBy: OrderItem[] = [];
    if (this.matchKeyword('ORDER')) {
      this.expectKeyword('BY');
      do {
        const start = this.index;
        const expression = this.parseExpression();
        const text = this.sliceFrom(start);
        let direction: OrderItem['direction'] = 'ASC';
        if (this.matchKeyword('DESC', 'DESCENDING')) direction = 'DESC';
        else this.matchKeyword('ASC', 'ASCENDING');
        orderBy.push({ expression, direction, text });
      } while (this.matchPunct(','));
    }
    let skip: Expression | undefined;
    let limit: Expression | undefined;
    if (this.matchKeyword('SKIP')) skip = this.parseExpression();
    if (this.matchKeyword('LIMIT')) limit = this.parseExpression();
    return { orderBy, skip, limit };
  }

  /* ---------------------------------------------------------------- */
  /* Expressions                                                      */
  /* ---------------------------------------------------------------- */

  parseExpression(): Expression {
    return this.parseOr();
  }

  private parseOr(): Expression {
    let left = this.parseXor();
    while (this.matchKeyword('OR')) {
      const right = this.parseXor();
      left = { kind: 'binary', operator: 'OR', left, right };
    }
    return left;
  }

  private parseXor(): Expression {
    let left = this.parseAnd();
    while (this.matchKeyword('XOR')) {
      const right = this.parseAnd();
      left = { kind: 'binary', operator: 'XOR', left, right };
    }
    return left;
  }

  private parseAnd(): Expression {
    let left = this.parseNot();
    while (this.matchKeyword('AND')) {
      const right = this.parseNot();
      left = { kind: 'binary', operator: 'AND', left, right };
    }
    return left;
  }

  private parseNot(): Expression {
    if (this.matchKeyword('NOT')) {
      return { kind: 'unary', operator: 'NOT', operand: this.parseNot() };
    }
    return this.parseComparison();
  }

  private parseComparison(): Expression {
    let left = this.parseAdditive();
    for (;;) {
      if (this.matchPunct('=', '<=', '>=', '<>', '!=')) {
        const operator = this.tokens[this.index - 1].value;
        const right = this.parseAdditive();
        left = { kind: 'binary', operator: operator === '!=' ? '<>' : operator, left, right };
        continue;
      }
      if (this.matchPunct('<')) {
        const right = this.parseAdditive();
        left = { kind: 'binary', operator: '<', left, right };
        continue;
      }
      if (this.matchPunct('>')) {
        const right = this.parseAdditive();
        left = { kind: 'binary', operator: '>', left, right };
        continue;
      }
      if (this.matchPunct('=~')) {
        const right = this.parseAdditive();
        left = { kind: 'binary', operator: '=~', left, right };
        continue;
      }
      if (this.checkKeyword('IN')) {
        this.next();
        const right = this.parseAdditive();
        left = { kind: 'binary', operator: 'IN', left, right };
        continue;
      }
      if (this.checkKeyword('IS')) {
        this.next();
        const negated = this.matchKeyword('NOT');
        this.expectKeyword('NULL');
        left = { kind: 'isNull', operand: left, negated };
        continue;
      }
      if (this.checkKeyword('STARTS', 'ENDS', 'CONTAINS')) {
        const keyword = this.next().upper;
        const operator = keyword === 'CONTAINS' ? 'CONTAINS' : `${keyword} WITH`;
        if (keyword !== 'CONTAINS') this.expectKeyword('WITH');
        const right = this.parseAdditive();
        left = { kind: 'binary', operator, left, right };
        continue;
      }
      break;
    }
    return left;
  }

  private parseAdditive(): Expression {
    let left = this.parseMultiplicative();
    for (;;) {
      if (this.matchPunct('+')) {
        left = { kind: 'binary', operator: '+', left, right: this.parseMultiplicative() };
        continue;
      }
      if (this.matchPunct('-')) {
        left = { kind: 'binary', operator: '-', left, right: this.parseMultiplicative() };
        continue;
      }
      if (this.checkPunct('+=')) break;
      break;
    }
    return left;
  }

  private parseMultiplicative(): Expression {
    let left = this.parseUnary();
    for (;;) {
      if (this.matchPunct('*')) {
        left = { kind: 'binary', operator: '*', left, right: this.parseUnary() };
        continue;
      }
      if (this.matchPunct('/')) {
        left = { kind: 'binary', operator: '/', left, right: this.parseUnary() };
        continue;
      }
      if (this.matchPunct('%')) {
        left = { kind: 'binary', operator: '%', left, right: this.parseUnary() };
        continue;
      }
      break;
    }
    return left;
  }

  private parseUnary(): Expression {
    if (this.matchPunct('-')) {
      return { kind: 'unary', operator: '-', operand: this.parseUnary() };
    }
    if (this.matchPunct('+')) {
      return { kind: 'unary', operator: '+', operand: this.parseUnary() };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): Expression {
    let expression = this.parseAtom();
    for (;;) {
      if (this.checkPunct('.') && this.peek(1).type === 'ident') {
        this.next();
        const key = this.next().value;
        expression = { kind: 'property', target: expression, key };
        continue;
      }
      if (this.checkPunct('[')) {
        this.next();
        const index = this.parseExpression();
        let endIndex: Expression | undefined;
        if (this.matchPunct('..')) {
          endIndex = this.parseExpression();
        }
        this.expectPunct(']');
        expression = endIndex
          ? { kind: 'index', target: expression, index, endIndex }
          : { kind: 'index', target: expression, index };
        continue;
      }
      break;
    }
    return expression;
  }

  private parseAtom(): Expression {
    const token = this.peek();

    if (token.type === 'punct' && token.value === '(') {
      // Could be a parenthesised expression or a pattern predicate.
      if (this.looksLikePatternPredicate()) {
        const pattern = this.parsePattern();
        return { kind: 'patternPredicate', pattern } satisfies PatternPredicate;
      }
      this.next();
      const expression = this.parseExpression();
      this.expectPunct(')');
      return expression;
    }

    if (token.type === 'number') {
      this.next();
      return { kind: 'literal', value: Number(token.value) };
    }

    if (token.type === 'string') {
      this.next();
      return { kind: 'literal', value: token.value };
    }

    if (token.type === 'param') {
      this.next();
      return { kind: 'parameter', name: token.value };
    }

    if (token.type === 'punct' && token.value === '[') {
      return this.parseList();
    }

    if (token.type === 'punct' && token.value === '{') {
      return this.parseMapLiteral();
    }

    if (token.type === 'ident') {
      switch (token.upper) {
        case 'TRUE':
          this.next();
          return { kind: 'literal', value: true };
        case 'FALSE':
          this.next();
          return { kind: 'literal', value: false };
        case 'NULL':
          this.next();
          return { kind: 'literal', value: null };
        case 'CASE':
          return this.parseCase();
        default:
          break;
      }

      // function call
      if (this.peek(1).type === 'punct' && this.peek(1).value === '(') {
        return this.parseFunctionCall();
      }

      // list comprehension: [x IN list WHERE ... | expr]
      this.next();
      return { kind: 'identifier', name: token.value };
    }

    throw new CypherSyntaxError(`Unexpected token "${token.value || token.type}"`, token.position);
  }

  private looksLikePatternPredicate(): boolean {
    // A pattern predicate starts with '(' followed by an identifier/label then ')'...
    // and then a relationship dash. We detect by scanning for ')' followed by '-'.
    let depth = 0;
    for (let offset = 0; offset < 40; offset += 1) {
      const token = this.peek(offset);
      if (token.type === 'eof') return false;
      if (token.type === 'punct' && token.value === '(') depth += 1;
      if (token.type === 'punct' && token.value === ')') {
        depth -= 1;
        if (depth === 0) {
          const after = this.peek(offset + 1);
          return after.type === 'punct' && (after.value === '-' || after.value === '<');
        }
      }
    }
    return false;
  }

  private parseFunctionCall(): Expression {
    const name = this.next().value;
    this.expectPunct('(');
    const distinct = this.matchKeyword('DISTINCT');
    const args: Expression[] = [];
    if (!this.checkPunct(')')) {
      if (this.checkPunct('*')) {
        this.next();
        args.push({ kind: 'identifier', name: '*' });
      } else {
        do {
          args.push(this.parseExpression());
        } while (this.matchPunct(','));
      }
    }
    this.expectPunct(')');
    return { kind: 'function', name, args, distinct };
  }

  private parseList(): ListLiteral | PatternComprehension {
    this.expectPunct('[');
    if (this.checkPunct(']')) {
      this.next();
      return { kind: 'list', items: [] };
    }

    // lenient list literal: [x, y, z]
    // list comprehension: [x IN expr WHERE pred | projection]
    if (this.peek().type === 'ident' && this.peek(1).type === 'ident' && this.peek(1).upper === 'IN') {
      const variable = this.next().value;
      this.next();
      const list = this.parseExpression();
      let predicate: Expression | undefined;
      if (this.matchKeyword('WHERE')) predicate = this.parseExpression();
      let projection: Expression | undefined;
      if (this.matchPunct('|')) projection = this.parseExpression();
      this.expectPunct(']');
      return {
        kind: 'listComprehension',
        variable,
        list,
        predicate,
        projection,
      } as unknown as ListLiteral;
    }

    // pattern comprehension: [(a)-[:CALLS]->(b) WHERE a.x | b.name]
    if (this.checkPunct('(') && this.looksLikePatternPredicate()) {
      const pattern = this.parsePatternChain();
      let predicate: Expression | undefined;
      if (this.matchKeyword('WHERE')) predicate = this.parseExpression();
      this.expectPunct('|');
      const projection = this.parseExpression();
      this.expectPunct(']');
      return { kind: 'patternComprehension', pattern, predicate, projection };
    }

    const items: Expression[] = [];
    do {
      items.push(this.parseExpression());
    } while (this.matchPunct(','));
    this.expectPunct(']');
    return { kind: 'list', items };
  }

  private parseMapLiteral(): MapLiteral {
    this.expectPunct('{');
    const entries: MapLiteral['entries'] = [];
    if (!this.checkPunct('}')) {
      do {
        const keyToken = this.peek();
        let key: string;
        if (keyToken.type === 'ident' || keyToken.type === 'string') {
          key = this.next().value;
        } else {
          throw new CypherSyntaxError('Expected map key', keyToken.position);
        }
        this.expectPunct(':');
        entries.push({ key, value: this.parseExpression() });
      } while (this.matchPunct(','));
    }
    this.expectPunct('}');
    return { kind: 'map', entries };
  }

  private parseCase(): Expression {
    this.expectKeyword('CASE');
    let subject: Expression | undefined;
    if (!this.checkKeyword('WHEN')) {
      subject = this.parseExpression();
    }
    const branches: Array<{ when: Expression; then: Expression }> = [];
    while (this.matchKeyword('WHEN')) {
      const when = this.parseExpression();
      this.expectKeyword('THEN');
      const then = this.parseExpression();
      branches.push({ when, then });
    }
    let otherwise: Expression | undefined;
    if (this.matchKeyword('ELSE')) {
      otherwise = this.parseExpression();
    }
    this.expectKeyword('END');
    return { kind: 'case', subject, branches, otherwise };
  }
}

export function parseCypher(source: string): Statement {
  return CypherParser.parse(source);
}

export { CypherSyntaxError };
