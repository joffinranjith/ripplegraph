/**
 * Minimal, dependency-free openCypher tokenizer.
 * Handles comments, quoted strings, backtick identifiers, parameters,
 * integers/floats and the multi-character operators the engine supports.
 */

export type TokenType = 'ident' | 'number' | 'string' | 'param' | 'punct' | 'eof';

export interface Token {
  type: TokenType;
  value: string;
  upper: string;
  /** Offset of the first character of the token in the source query. */
  position: number;
  /** Offset just past the last character of the token. */
  end: number;
}

const MULTI_CHAR_PUNCT = ['<=', '>=', '<>', '!=', '=~', '..', '+=', '::'];

export class CypherSyntaxError extends Error {
  readonly position: number;
  constructor(message: string, position = 0) {
    super(`${message} (at offset ${position})`);
    this.name = 'CypherSyntaxError';
    this.position = position;
  }
}

const ESCAPES: Record<string, string> = {
  n: '\n',
  t: '\t',
  r: '\r',
  '\\': '\\',
  "'": "'",
  '"': '"',
  '`': '`',
};

export function tokenize(query: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const length = query.length;

  const push = (type: TokenType, value: string, start: number, end: number) => {
    tokens.push({ type, value, upper: value.toUpperCase(), position: start, end });
  };

  while (i < length) {
    const char = query[i];

    if (/\s/.test(char)) {
      i += 1;
      continue;
    }

    // line comment
    if (char === '/' && query[i + 1] === '/') {
      while (i < length && query[i] !== '\n') i += 1;
      continue;
    }

    // block comment
    if (char === '/' && query[i + 1] === '*') {
      const close = query.indexOf('*/', i + 2);
      i = close === -1 ? length : close + 2;
      continue;
    }

    // quoted string
    if (char === "'" || char === '"') {
      const start = i;
      const quote = char;
      let value = '';
      i += 1;
      while (i < length) {
        const current = query[i];
        if (current === '\\') {
          const escaped = query[i + 1];
          value += ESCAPES[escaped] ?? escaped ?? '';
          i += 2;
          continue;
        }
        if (current === quote) {
          i += 1;
          break;
        }
        value += current;
        i += 1;
      }
      push('string', value, start, i);
      continue;
    }

    // backtick identifier
    if (char === '`') {
      const start = i;
      let value = '';
      i += 1;
      while (i < length && query[i] !== '`') {
        value += query[i];
        i += 1;
      }
      i += 1;
      push('ident', value, start, i);
      continue;
    }

    // parameter
    if (char === '$') {
      const start = i;
      let value = '';
      i += 1;
      while (i < length && /[A-Za-z0-9_]/.test(query[i])) {
        value += query[i];
        i += 1;
      }
      push('param', value, start, i);
      continue;
    }

    // number
    if (/[0-9]/.test(char) || (char === '.' && /[0-9]/.test(query[i + 1] ?? ''))) {
      const start = i;
      let raw = '';
      while (i < length && /[0-9]/.test(query[i])) {
        raw += query[i];
        i += 1;
      }
      if (query[i] === '.' && query[i + 1] !== '.') {
        raw += '.';
        i += 1;
        while (i < length && /[0-9]/.test(query[i])) {
          raw += query[i];
          i += 1;
        }
      }
      if (query[i] === 'e' || query[i] === 'E') {
        raw += query[i];
        i += 1;
        if (query[i] === '-' || query[i] === '+') {
          raw += query[i];
          i += 1;
        }
        while (i < length && /[0-9]/.test(query[i])) {
          raw += query[i];
          i += 1;
        }
      }
      push('number', raw, start, i);
      continue;
    }

    // identifier / keyword
    if (/[A-Za-z_]/.test(char)) {
      const start = i;
      let value = '';
      while (i < length && /[A-Za-z0-9_]/.test(query[i])) {
        value += query[i];
        i += 1;
      }
      push('ident', value, start, i);
      continue;
    }

    // multi-character punctuation
    const pair = query.slice(i, i + 2);
    if (MULTI_CHAR_PUNCT.includes(pair)) {
      push('punct', pair, i, i + 2);
      i += 2;
      continue;
    }

    if ('()[]{}.,:*+-/<>|=;'.includes(char)) {
      push('punct', char, i, i + 1);
      i += 1;
      continue;
    }

    throw new CypherSyntaxError(`Unexpected character "${char}"`, i);
  }

  push('eof', '', length, length);
  return tokens;
}
