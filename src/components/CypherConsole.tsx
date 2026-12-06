import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Table2,
  Braces,
  Sparkles,
  Wand2,
  AlertTriangle,
  CheckCircle2,
  Timer,
  Rows3,
  Trash2,
  KeyRound,
  Loader2,
  ChevronRight,
  TerminalSquare,
} from 'lucide-react';
import type { CypherEnvelope, NlTranslation, RelateRowValue } from '@/types/graph';
import type { PropertyGraph } from '@/engine/propertyGraph';
import { compileNl, enhanceWithByok, examplePrompts, type ByokConfig } from '@/engine/nlToCypher';
import { toRelateCliJson } from '@/engine/relateEnvelope';
import { Badge, CopyButton, EmptyState, InlineNotice, JsonBlock, Segmented } from './ui/primitives';
import { formatMs } from './ui/tokens';

const PRESET_QUERIES: Array<{ id: string; label: string; description: string; cypher: string }> = [
  {
    id: 'cve-endpoints',
    label: 'CVE → public endpoints',
    description: 'Find every route reachable from CVE-2026-4189',
    cypher: `MATCH (cve:CVE {cve: "CVE-2026-4189"})<-[:HAS_VULNERABILITY]-(pkg:Package)
MATCH (pkg)<-[:IMPORTS]-(file:File)-[:DEFINES]->(symbol:Symbol)
MATCH p = (symbol)<-[:CALLS*1..4]-(handler:Symbol)-[:EXPOSES]->(endpoint:Symbol)
WHERE handler <> symbol
RETURN DISTINCT cve.cve AS cve, cve.cvss AS cvss, pkg.name AS package,
       file.path AS file, symbol.name AS symbol, handler.name AS handler,
       endpoint.route AS endpoint, length(p) - 1 AS hops
ORDER BY cvss DESC, hops ASC, endpoint LIMIT 50`,
  },
  {
    id: 'adr-drift',
    label: 'ADR drift',
    description: 'Detect ADR-004 architectural drift with proof path',
    cypher: `MATCH (adr:ADR {adr: "ADR-004"})
OPTIONAL MATCH (adr)-[:GOVERNS]->(governed)
OPTIONAL MATCH (adr)-[:FORBIDS_DEPENDENCY]->(offender)
RETURN adr.adr AS adr, adr.title AS title, adr.status AS status, adr.rule AS rule,
       collect(DISTINCT governed.name) AS governed,
       collect(DISTINCT offender.name) AS forbidden`,
  },
  {
    id: 'agent-locks',
    label: 'Agent locks',
    description: 'Show active AI agent locks & overlapping blast zones',
    cypher: `MATCH (agent:AgentSession)-[:HOLDS_LOCK]->(symbol:Symbol)
OPTIONAL MATCH (symbol)<-[:CALLS*1..3]-(caller:Symbol)
RETURN agent.agent AS agent, symbol.name AS lockedSymbol,
       count(DISTINCT caller) AS overlappingCallers,
       collect(DISTINCT caller.name)[0..5] AS sampleCallers
ORDER BY overlappingCallers DESC LIMIT 50`,
  },
  {
    id: 'bottlenecks',
    label: 'Bottlenecks',
    description: 'Rank the top 5 highest-centrality bottleneck functions',
    cypher: `MATCH (s:Symbol)
OPTIONAL MATCH (s)<-[:CALLS]-(caller:Symbol)
WITH s, count(DISTINCT caller) AS directCallers
OPTIONAL MATCH (s)<-[:CALLS*1..3]-(reachable:Symbol)
RETURN s.name AS symbol, s.file AS file, s.complexity AS complexity,
       directCallers, count(DISTINCT reachable) AS transitiveCallers
ORDER BY transitiveCallers DESC, directCallers DESC LIMIT 5`,
  },
  {
    id: 'vuln-inventory',
    label: 'Vulnerability inventory',
    description: 'Every package, its advisories, and importer count',
    cypher: `MATCH (pkg:Package)
OPTIONAL MATCH (pkg)-[:HAS_VULNERABILITY]->(cve:CVE)
OPTIONAL MATCH (pkg)<-[:IMPORTS]-(file:File)
RETURN pkg.name AS package, pkg.version AS version,
       collect(DISTINCT cve.cve) AS advisories,
       collect(DISTINCT cve.cvss) AS cvssScores,
       count(DISTINCT file) AS importers
ORDER BY importers DESC LIMIT 100`,
  },
  {
    id: 'variable-length',
    label: 'Variable-length reach',
    description: '4-hop CALLS reach from the most-called symbol',
    cypher: `MATCH (origin:Symbol {name: "signPayload"})<-[:CALLS*1..4]-(caller:Symbol)
RETURN DISTINCT caller.name AS caller, caller.file AS file,
       size([(caller)-[:CALLS]->(next:Symbol) | next]) AS callees
ORDER BY caller LIMIT 100`,
  },
];

interface CypherConsoleProps {
  graph: PropertyGraph;
  envelope: CypherEnvelope | null;
  running: boolean;
  error: string | null;
  onRun: (query: string) => void;
  onReset: () => void;
  byok: ByokConfig | null;
  onOpenByok: () => void;
}

export function CypherConsole({
  graph,
  envelope,
  running,
  error,
  onRun,
  onReset,
  byok,
  onOpenByok,
}: CypherConsoleProps) {
  const [query, setQuery] = useState(PRESET_QUERIES[0].cypher);
  const [view, setView] = useState<'table' | 'json' | 'cli'>('table');
  const [nlPrompt, setNlPrompt] = useState('');
  const [translation, setTranslation] = useState<NlTranslation | null>(null);
  const [translating, setTranslating] = useState(false);
  const [nlError, setNlError] = useState<string | null>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);

  const prompts = useMemo(() => examplePrompts(graph), [graph]);

  useEffect(() => {
    setQuery(PRESET_QUERIES[0].cypher);
    setTranslation(null);
    setNlError(null);
  }, [graph]);

  // Grow the editor to fit its own wrapped content. Guessing from line count
  // fails when a line wraps, so measure `scrollHeight` after every render that
  // can change the text or the panel width.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const fit = () => {
      editor.style.height = 'auto'; // collapse first, or scrollHeight keeps the old value
      editor.style.height = `${Math.min(340, Math.max(150, editor.scrollHeight))}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(editor);
    return () => observer.disconnect();
  }, [query, graph]);

  const run = useCallback(() => {
    onRun(query);
    setView('table');
  }, [onRun, query]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      run();
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      const target = event.currentTarget;
      const start = target.selectionStart;
      const next = `${query.slice(0, start)}  ${query.slice(target.selectionEnd)}`;
      setQuery(next);
      requestAnimationFrame(() => {
        target.selectionStart = start + 2;
        target.selectionEnd = start + 2;
      });
    }
  };

  const translate = async () => {    if (!nlPrompt.trim()) return;
    setTranslating(true);
    setNlError(null);
    try {
      if (byok && byok.apiKey.trim()) {
        const result = await enhanceWithByok(nlPrompt, graph, byok);
        // A provider failure still ships the deterministic translation, so the
        // console never goes blank just because a key was wrong or expired.
        const translationOut = result.translation ?? compileNl(nlPrompt, graph);
        setTranslation(translationOut);
        setQuery(translationOut.cypher);
        if (!result.ok && result.error) setNlError(result.error);
      } else {
        const result = compileNl(nlPrompt, graph);
        setTranslation(result);
        setQuery(result.cypher);
      }
    } finally {
      setTranslating(false);
    }
  };

  const columns = envelope?.columns ?? [];
  const cliJson = useMemo(() => (envelope ? toRelateCliJson(envelope) : ''), [envelope]);

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* NL bar */}
      <div className="border-b border-[#1F2937] px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 text-cyan-400" />
          <span className="label">Ask in English</span>
          <span className="ml-auto flex items-center gap-1">
            {byok?.apiKey ? (
              <Badge tone="cyan">
                <KeyRound className="h-2.5 w-2.5" />
                {byok.provider} BYOK
              </Badge>
            ) : (
              <Badge tone="emerald">deterministic compiler</Badge>
            )}
            <button type="button" onClick={onOpenByok} className="text-[10px] font-semibold text-slate-500 hover:text-cyan-300">
              configure
            </button>
          </span>
        </div>
        <div className="mt-1.5 flex gap-2">
          <input
            value={nlPrompt}
            onChange={(event) => setNlPrompt(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') translate();
            }}
            placeholder="e.g. which public endpoints can CVE-2026-4189 reach?"
            className="field flex-1"
            aria-label="Natural language question"
          />
          <button type="button" onClick={translate} className="btn btn-agent px-2.5" disabled={translating || !nlPrompt.trim()}>
            {translating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
            Translate
          </button>
        </div>
        <div className="mt-1.5 flex flex-wrap gap-1">
          {prompts.slice(0, 4).map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => setNlPrompt(prompt)}
              className="chip text-[9.5px] hover:border-cyan-500/40 hover:text-cyan-200"
            >
              {prompt}
            </button>
          ))}
        </div>
        {nlError && (
          <div className="mt-1.5">
            <InlineNotice kind="warn">{nlError}</InlineNotice>
          </div>
        )}
        {translation && (
          <div className="mt-1.5 rounded-lg border border-cyan-500/25 bg-cyan-500/5 px-2.5 py-2">
            <div className="flex items-center gap-1.5">
              <Badge tone="cyan">{translation.matchedIntent}</Badge>
              <span className="text-[10px] text-cyan-200/80">
                confidence {Math.round(translation.confidence * 100)}% · {translation.source}
              </span>
              <button
                type="button"
                onClick={run}
                className="ml-auto inline-flex items-center gap-1 text-[10px] font-bold text-cyan-200 hover:text-cyan-100"
              >
                run <ChevronRight className="h-3 w-3" />
              </button>
            </div>
            <p className="mt-1 text-[10px] leading-snug text-slate-400">{translation.rationale}</p>
          </div>
        )}
      </div>

      {/* Presets */}
      <div className="flex flex-wrap gap-1 border-b border-[#1F2937] px-3 py-1.5">
        {PRESET_QUERIES.map((preset) => (
          <button
            key={preset.id}
            type="button"
            onClick={() => {
              setQuery(preset.cypher);
              onRun(preset.cypher);
              setView('table');
            }}
            title={preset.description}
            className={`chip text-[9.5px] ${query === preset.cypher ? 'chip-active' : ''}`}
          >
            {preset.label}
          </button>
        ))}
      </div>

      {/* Editor. Height comes from `style`, set on input, so a long preset
          shows every line instead of hiding the tail under the Run button. */}
      <div className="relative border-b border-[#1F2937]">
        <textarea
          ref={editorRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
          spellCheck={false}
          aria-label="openCypher editor"
          className="mono w-full resize-none bg-[#0B0F19] px-3 py-2.5 pb-9 pr-28 text-emerald-100/90 outline-none placeholder:text-slate-600 focus:ring-1 focus:ring-inset focus:ring-emerald-500/30"
          placeholder="MATCH (n:Symbol) RETURN n.name LIMIT 25"
        />
        <div className="absolute bottom-2 right-2 flex items-center gap-1.5">
          <span className="text-[9px] text-slate-600">⌘/Ctrl + ↵</span>
          <button type="button" onClick={() => { setQuery(''); editorRef.current?.focus(); }} className="btn btn-ghost px-1.5 py-1" aria-label="Clear editor">
            <Trash2 className="h-3 w-3" />
          </button>
          <button type="button" onClick={run} className="btn btn-primary px-2.5 py-1" disabled={running}>
            {running ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
            Run
          </button>
        </div>
      </div>

      {/* Results toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[#1F2937] px-3 py-1.5">
        <Segmented
          value={view}
          onChange={setView}
          options={[
            { value: 'table', label: 'Table', icon: <Table2 className="h-3 w-3" /> },
            { value: 'json', label: 'Envelope JSON', icon: <Braces className="h-3 w-3" /> },
            { value: 'cli', label: 'relate CLI bytes', icon: <TerminalSquare className="h-3 w-3" /> },
          ]}
        />
        <div className="ml-auto flex items-center gap-2 text-[10px] text-slate-500">
          {envelope && (
            <>
              <span className="inline-flex items-center gap-1">
                <Rows3 className="h-3 w-3" /> {envelope.rows.length} rows
              </span>
              <span className="inline-flex items-center gap-1">
                <Timer className="h-3 w-3" /> {formatMs(envelope.executionMs)}
              </span>
              {envelope.rows.length > 0 && <CopyButton value={JSON.stringify(envelope, null, 2)} label="Copy" />}
            </>
          )}
          <button type="button" onClick={onReset} className="btn btn-ghost px-1.5 py-0.5 text-[10px]">
            reset graph
          </button>
        </div>
      </div>

      {/* Results */}
      <div className="min-h-0 flex-1 overflow-auto scroll-thin">
        {error && (
          <div className="p-3">
            <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/5 px-2.5 py-2">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />
              <div>
                <div className="text-[11px] font-bold text-red-200">Cypher error</div>
                <div className="mono mt-0.5 whitespace-pre-wrap text-red-300/90">{error}</div>
              </div>
            </div>
          </div>
        )}

        {!envelope && !error && (
          <div className="p-3">
            <EmptyState
              icon={<Play className="h-6 w-6" />}
              title="Run a query to see Relate envelope output"
              body="Every result is returned in the same shape as `relate --mode envelope`: columnTypes, columns, notifications, rows, truncated, executionMs."
            />
          </div>
        )}

        {envelope && view === 'json' && (
          <div className="p-3">
            <JsonBlock value={envelope} maxHeight={520} />
          </div>
        )}

        {envelope && view === 'cli' && (
          <div className="p-3">
            <div className="mb-2 flex items-start gap-1.5 rounded-lg border border-[#243044] bg-[#0F1626] px-2.5 py-2">
              <TerminalSquare className="mt-0.5 h-3 w-3 shrink-0 text-cyan-400" />
              <p className="text-[10px] leading-relaxed text-slate-400">
                Byte-compatible with{' '}
                <code className="mono text-slate-300">relate query --mode envelope</code>: uppercase{' '}
                <code className="mono text-slate-300">columnTypes</code>, alphabetically sorted keys,{' '}
                <code className="mono text-slate-300">kind: &quot;node&quot;</code> values, plus{' '}
                <code className="mono text-slate-300">timings</code> and{' '}
                <code className="mono text-slate-300">planCache</code>. Node ids are RippleGraph&apos;s stable
                string ids, not relate&apos;s store-local integers.
              </p>
            </div>
            <div className="relative">
              <div className="absolute right-2 top-2 z-10">
                <CopyButton value={cliJson} label="Copy stdout" />
              </div>
              <pre
                className="mono overflow-auto whitespace-pre-wrap break-all rounded-lg border border-[#1F2937] bg-[#0B0F19] p-3 pr-28 pt-9 text-[10.5px] leading-relaxed text-slate-300 scroll-thin"
                style={{ maxHeight: 520 }}
              >
                {cliJson}
              </pre>
            </div>
          </div>
        )}

        {envelope && view === 'table' && (
          <div className="p-3">
            {envelope.notifications.length > 0 && (
              <div className="mb-2 space-y-1">
                {envelope.notifications.map((notification) => (
                  <InlineNotice
                    key={`${notification.code}-${notification.title}`}
                    kind={notification.severity === 'WARNING' ? 'warn' : 'info'}
                  >
                    <strong>{notification.title}</strong> — {notification.description}
                  </InlineNotice>
                ))}
              </div>
            )}
            {envelope.rows.length === 0 ? (
              <div className="flex flex-col items-center gap-1 rounded-lg border border-dashed border-[#243044] px-4 py-8 text-center">
                <CheckCircle2 className="h-5 w-5 text-emerald-500/60" />
                <p className="text-[11px] font-semibold text-slate-300">Query succeeded with zero rows</p>
                <p className="text-[10px] text-slate-500">
                  That is a meaningful result: no path satisfies the pattern.
                </p>
              </div>
            ) : columns.length > 4 ? (
              // Eight columns cannot fit a 494px panel without breaking words
              // mid-token, so wide results render as one card per row: column
              // name left, value right, values allowed to wrap naturally.
              <div className="space-y-1.5">
                {envelope.rows.map((row, rowIndex) => (
                  <div key={rowIndex} className="rounded-lg border border-[#1F2937] bg-[#0B0F19] px-2.5 py-2">
                    <div className="mb-1 text-[9px] font-bold uppercase tracking-wider text-slate-500">
                      Row {rowIndex + 1}
                    </div>
                    <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1">
                      {columns.map((column) => (
                        <div key={column} className="contents">
                          <dt className="text-[9.5px] text-slate-500">{column.replace(/(String|Float|Integer)$/, '')}</dt>
                          <dd className="mono break-all text-[10px] leading-snug text-slate-200">
                            {renderCell(row[column])}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                ))}
              </div>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-[#1F2937]">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="bg-[#0F1626]">
                      {columns.map((column) => (
                        <th key={column} className="whitespace-nowrap border-b border-[#1F2937] px-2.5 py-1.5 text-[9.5px] font-bold uppercase tracking-wider text-slate-400">
                          {column.replace(/(String|Float|Integer)$/, '')}
                          <span className="ml-1 font-normal normal-case text-slate-600">
                            {envelope.columnTypes.find((entry) => entry.name === column)?.type}
                          </span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {envelope.rows.map((row, rowIndex) => (
                      <tr key={rowIndex} className="odd:bg-[#0B0F19] even:bg-[#0d1320] hover:bg-[#151d2e]">
                        {columns.map((column) => (
                          <td key={column} className="max-w-[220px] border-b border-[#151d2e] px-2.5 py-1.5 text-[11px] text-slate-300" title={cellText(row[column])}>
                            {renderCell(row[column])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {envelope.truncated && (
              <p className="mt-1.5 text-[10px] text-amber-300/80">
                Result truncated at the configured limit. Add a LIMIT or narrow the pattern.
              </p>
            )}
          </div>
        )}
      </div>

      {/* Schema footer */}
      <div className="border-t border-[#1F2937] px-3 py-1.5">
        <details className="group">
          <summary className="cursor-pointer list-none text-[10px] font-semibold text-slate-500 hover:text-slate-300">
            schema &amp; supported grammar
          </summary>
          <div className="mono mt-1.5 max-h-32 overflow-y-auto rounded border border-[#1F2937] bg-[#0B0F19] p-2 text-[10px] text-slate-400 scroll-thin">
            <div>(:File)-[:DEFINES]-&gt;(:Symbol) (:Symbol)-[:CALLS]-&gt;(:Symbol)</div>
            <div>(:File)-[:IMPORTS]-&gt;(:File|:Package) (:Package)-[:HAS_VULNERABILITY]-&gt;(:CVE)</div>
            <div>(:ADR)-[:GOVERNS|:FORBIDS_DEPENDENCY]-&gt;(:File|:Symbol)</div>
            <div>(:AgentSession)-[:HOLDS_LOCK]-&gt;(:Symbol) (:Symbol)-[:EXPOSES]-&gt;(:Symbol)</div>
            <div className="mt-1 text-slate-500">
              MATCH · OPTIONAL MATCH · WHERE · RETURN · WITH · UNWIND · CREATE · MERGE · SET · REMOVE · DELETE ·
              ORDER BY · SKIP · LIMIT · DISTINCT · COUNT/COLLECT/SUM/AVG/MIN/MAX · *1..12 paths · CASE · IN · CONTAINS
            </div>
          </div>
        </details>
      </div>
    </div>
  );
}

function renderCell(value: RelateRowValue | undefined) {
  if (value === null || value === undefined) {
    return <span className="text-slate-600">null</span>;
  }
  if (typeof value === 'boolean') {
    return <span className={value ? 'text-emerald-300' : 'text-red-300'}>{String(value)}</span>;
  }
  if (typeof value === 'number') {
    return <span className="tabular-nums text-cyan-200">{value}</span>;
  }
  if (Array.isArray(value)) {
    if (!value.length) return <span className="text-slate-600">[]</span>;
    return (
      <span className="inline-flex flex-wrap gap-1">
        {value.slice(0, 4).map((item, index) => (
          <span key={index} className="rounded bg-[#151d2e] px-1 py-0.5 text-[10px] text-slate-300">
            {typeof item === 'object' && item !== null ? JSON.stringify(item) : String(item)}
          </span>
        ))}
        {value.length > 4 && <span className="text-slate-500">+{value.length - 4}</span>}
      </span>
    );
  }
  if (typeof value === 'object') {
    if ('__kind' in value && value.__kind === 'node') {
      const props = (value as { properties?: Record<string, RelateRowValue> }).properties ?? {};
      return <span className="font-medium text-emerald-300">{String(props.name ?? (value as { id?: string }).id ?? 'node')}</span>;
    }
    return <span className="text-slate-400">{JSON.stringify(value)}</span>;
  }
  return <span>{value}</span>;
}

function cellText(value: RelateRowValue | undefined): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export { PRESET_QUERIES };
