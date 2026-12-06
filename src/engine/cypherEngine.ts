import type {
  CypherEnvelope,
  GraphSnapshot,
  RelateColumn,
  RelateRowValue,
} from '@/types/graph';
import { PropertyGraph } from './propertyGraph';
import { CypherParser } from './cypher/parser';
import { CypherSyntaxError } from './cypher/lexer';
import { CypherRuntimeError, Evaluator, type RunOptions } from './cypher/evaluator';
import { inferColumnType, toRowValue, type Row } from './cypher/values';

export { CypherSyntaxError, CypherRuntimeError };

export interface CypherExecutionContext {
  parameters?: Record<string, unknown>;
  now?: number;
  limit?: number;
}

export interface CypherErrorEnvelope {
  error: true;
  message: string;
  position: number;
  code: 'SyntaxError' | 'RuntimeError' | 'InternalError';
  executionMs: number;
}

export interface ExecuteResult {
  ok: boolean;
  envelope: CypherEnvelope;
  graph: GraphSnapshot;
  mutated: boolean;
  error?: CypherErrorEnvelope;
}

/**
 * Executes openCypher over a PropertyGraph and formats results exactly like
 * `relate --mode envelope`:
 *   { columnTypes, columns, notifications, rows, truncated, executionMs }
 */
export class CypherEngine {
  private graph: PropertyGraph;

  constructor(snapshot: GraphSnapshot | PropertyGraph) {
    this.graph = snapshot instanceof PropertyGraph ? snapshot : new PropertyGraph(snapshot);
  }

  getGraph(): PropertyGraph {
    return this.graph;
  }

  setGraph(snapshot: GraphSnapshot): void {
    this.graph = new PropertyGraph(snapshot);
  }

  run(query: string, context: CypherExecutionContext = {}): ExecuteResult {
    const started = nowMs();
    const source = query.trim();
    if (!source) {
      return failureResult(
        this.graph.snapshot(),
        started,
        'Query is empty. Write openCypher, e.g. MATCH (n) RETURN n LIMIT 25',
        0,
        'SyntaxError',
      );
    }

    try {
      const statement = CypherParser.parse(source);
      const options: RunOptions = {
        parameters: context.parameters,
        now: context.now,
        defaultLimit: context.limit ?? 500,
      };
      const evaluator = new Evaluator(this.graph, options);
      const result = evaluator.run(statement);
      const envelope = buildEnvelope(result, started);
      return {
        ok: true,
        envelope,
        graph: this.graph.snapshot(),
        mutated: result.mutated,
      };
    } catch (error) {
      const isSyntax = error instanceof CypherSyntaxError;
      const isRuntime = error instanceof CypherRuntimeError;
      const message =
        error instanceof Error ? error.message : 'Unknown Cypher execution error';
      return failureResult(
        this.graph.snapshot(),
        started,
        message,
        isSyntax ? error.position : 0,
        isSyntax ? 'SyntaxError' : isRuntime ? 'RuntimeError' : 'InternalError',
      );
    }
  }

  /** Convenience for tests and internal features; throws typed errors on failure. */
  queryRows(query: string, context: CypherExecutionContext = {}): Row[] {
    const result = this.run(query, context);
    if (!result.ok) {
      const message = stripOffset(result.error?.message ?? 'Cypher execution failed');
      const position = result.error?.position ?? 0;
      if (result.error?.code === 'SyntaxError') throw new CypherSyntaxError(message, position);
      throw new CypherRuntimeError(message);
    }
    return result.envelope.rows as Row[];
  }
}

function failureResult(
  graph: GraphSnapshot,
  started: number,
  message: string,
  position: number,
  code: CypherErrorEnvelope['code'],
): ExecuteResult {
  const executionMs = roundMs(nowMs() - started);
  return {
    ok: false,
    envelope: {
      columnTypes: [],
      columns: [],
      notifications: [
        {
          severity: 'WARNING',
          code:
            code === 'SyntaxError'
              ? 'Neo.ClientError.Statement.SyntaxError'
              : 'Neo.ClientError.Statement.ArgumentError',
          title: code === 'SyntaxError' ? 'Syntax error' : 'Runtime error',
          description: message,
        },
      ],
      rows: [],
      truncated: false,
      executionMs,
    },
    graph,
    mutated: false,
    error: { error: true, message, position, code, executionMs },
  };
}

/** `CypherSyntaxError` appends the offset; keep it out of re-thrown messages. */
function stripOffset(message: string): string {
  return message.replace(/\s*\(at offset \d+\)$/, '');
}

function buildEnvelope(
  result: {
    columns: string[];
    rows: Row[];
    notifications: CypherEnvelope['notifications'];
    truncated: boolean;
  },
  started: number,
): CypherEnvelope {
  const columnTypes: RelateColumn[] = result.columns.map((name) => ({
    name,
    type: inferColumnType(result.rows.map((row) => row[name] ?? null)),
  }));
  const rows: Array<Record<string, RelateRowValue>> = result.rows.map((row) => {
    const out: Record<string, RelateRowValue> = {};
    for (const column of result.columns) {
      out[column] = toRowValue(row[column] ?? null);
    }
    return out;
  });
  const notifications: CypherEnvelope['notifications'] = [...result.notifications];
  if (result.truncated) {
    notifications.push({
      severity: 'INFORMATION',
      code: 'Neo.ClientNotification.Result.Truncated',
      title: 'Result truncated',
      description: 'The result exceeded the configured limit and was truncated.',
    });
  }
  return {
    columnTypes,
    columns: result.columns,
    notifications,
    rows,
    truncated: result.truncated,
    executionMs: roundMs(nowMs() - started),
  };
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function roundMs(value: number): number {
  return Math.max(0, Math.round(value * 100) / 100);
}
