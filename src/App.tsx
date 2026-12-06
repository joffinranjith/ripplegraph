import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Flame,
  Network,
  ShieldCheck,
  Terminal,
  Bot,
  PanelRightClose,
  PanelRightOpen,
  Info,
  CircleDot,
  Activity,
  X,
} from 'lucide-react';
import type {
  CypherEnvelope,
  GraphSnapshot,
  GovernanceReport,
  IngestResult,
  ScenarioId,
} from '@/types/graph';
import { DEMO_SCENARIOS, DEFAULT_SCENARIO_ID, cloneSnapshot, getScenario } from '@/data/demoScenarios';
import { PropertyGraph } from '@/engine/propertyGraph';
import { CypherEngine } from '@/engine/cypherEngine';
import { GovernanceAuditor } from '@/engine/adrAndCveAuditor';
import { AgentLockManager, DEFAULT_AGENTS } from '@/engine/agentLockManager';
import { TopNavBar } from '@/components/TopNavBar';
import { GraphCanvas, blastHighlights } from '@/components/GraphCanvas';
import { BlastRadiusPanel } from '@/components/BlastRadiusPanel';
import { CypherConsole } from '@/components/CypherConsole';
import { AgentWarRoom } from '@/components/AgentWarRoom';
import { GovernanceAuditTab } from '@/components/GovernanceAuditTab';
import { IngestModal } from '@/components/IngestModal';
import { ByokSettingsModal, BYOK_STORAGE_KEY, type StoredByok } from '@/components/ByokSettingsModal';
import { Badge } from '@/components/ui/primitives';
import { formatNumber } from '@/components/ui/tokens';

type Tab = 'blast' | 'cypher' | 'agents' | 'governance';

const TABS: Array<{ id: Tab; label: string; icon: React.ReactNode; hint: string }> = [
  { id: 'blast', label: 'Blast Radius', icon: <Flame className="h-3.5 w-3.5" />, hint: 'Multi-hop impact & remediation order' },
  { id: 'cypher', label: 'Cypher Console', icon: <Terminal className="h-3.5 w-3.5" />, hint: 'Run openCypher, inspect Relate envelopes' },
  { id: 'agents', label: 'War Room', icon: <Bot className="h-3.5 w-3.5" />, hint: 'Multi-agent conflict coordination' },
  { id: 'governance', label: 'ADR & CVE', icon: <ShieldCheck className="h-3.5 w-3.5" />, hint: 'Drift and reachability governance' },
];

export default function App() {
  const [scenarioId, setScenarioId] = useState<ScenarioId>(DEFAULT_SCENARIO_ID);
  const [snapshot, setSnapshot] = useState<GraphSnapshot>(() => cloneSnapshot(getScenario(DEFAULT_SCENARIO_ID).graph));
  const [graphVersion, setGraphVersion] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(
    () => getScenario(DEFAULT_SCENARIO_ID).focusNodeId,
  );
  const [hopDepth, setHopDepth] = useState(3);
  const [tab, setTab] = useState<Tab>('blast');
  const [workbenchOpen, setWorkbenchOpen] = useState(true);

  const [envelope, setEnvelope] = useState<CypherEnvelope | null>(null);
  const [cypherError, setCypherError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const [ingestOpen, setIngestOpen] = useState(false);
  const [byokOpen, setByokOpen] = useState(false);
  const [byok, setByok] = useState<StoredByok | null>(null);
  const [toast, setToast] = useState<{ id: number; message: string; tone: 'ok' | 'info' } | null>(null);
  const [lastFix, setLastFix] = useState<string | null>(null);
  const [lockedIds, setLockedIds] = useState<Set<string>>(new Set());
  const [lockVersion, setLockVersion] = useState(0);
  const toastTimer = useRef<number | null>(null);

  /* ---------------- graph instances (rebuilt on version bump) ---------------- */

  const graph = useMemo(() => new PropertyGraph(snapshot), [snapshot, graphVersion]);
  const engine = useMemo(() => new CypherEngine(graph), [graph]);
  const auditor = useMemo(() => new GovernanceAuditor(graph), [graph]);
  const lockManager = useMemo(() => new AgentLockManager(graph), [graph]);

  const governance: GovernanceReport = useMemo(() => auditor.audit(), [auditor, graphVersion]);
  const blast = useMemo(
    () => (selectedId ? graph.blastRadius(selectedId, hopDepth) : null),
    [graph, selectedId, hopDepth],
  );
  const highlights = useMemo(
    () => blastHighlights(graph, selectedId, hopDepth),
    [graph, selectedId, hopDepth],
  );

  /* ---------------- BYOK restore ---------------- */

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(BYOK_STORAGE_KEY);
      if (raw) setByok(JSON.parse(raw) as StoredByok);
      else if (import.meta.env.VITE_GEMINI_API_KEY) {
        setByok({ provider: 'gemini', apiKey: import.meta.env.VITE_GEMINI_API_KEY });
      } else if (import.meta.env.VITE_OPENAI_API_KEY) {
        setByok({ provider: 'openai', apiKey: import.meta.env.VITE_OPENAI_API_KEY });
      }
    } catch {
      sessionStorage.removeItem(BYOK_STORAGE_KEY);
    }
  }, []);

  /* ---------------- lock overlays ---------------- */

  useEffect(() => {
    const sync = () => {
      try {
        const locks = lockManager.activeLocks();
        setLockedIds(new Set(locks.map((lock) => lock.nodeId)));
      } catch {
        setLockedIds(new Set());
      }
    };
    sync();
    const interval = window.setInterval(sync, 2000);
    return () => window.clearInterval(interval);
    // `lockVersion` is a shell-side nudge so a local lock change redraws the
    // overlay immediately. It deliberately does not touch `graphVersion`, which
    // would rebuild the graph and the lock manager and undo that change.
  }, [lockManager, lockVersion]);

  const notify = useCallback((message: string) => {
    setToast({ id: Date.now(), message, tone: 'ok' });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 5000);
  }, []);

  useEffect(
    () => () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    },
    [],
  );

  /* ---------------- scenario switching ---------------- */

  const loadScenario = useCallback((id: ScenarioId) => {
    const scenario = getScenario(id);
    setScenarioId(id);
    setSnapshot(cloneSnapshot(scenario.graph));
    setGraphVersion((previous) => previous + 1);
    setSelectedId(scenario.focusNodeId);
    setEnvelope(null);
    setCypherError(null);
    setLastFix(null);
    setLockedIds(new Set());
    lockManager.clear();
    setTab(id === 'swarm' ? 'agents' : 'blast');
    setToast({
      id: Date.now(),
      message: `Loaded “${scenario.name}” — ${scenario.tagline}`,
      tone: 'info',
    });
  }, [lockManager]);

  const snapshotForExport = useCallback(() => cloneSnapshot(snapshot), [snapshot]);

  /* ---------------- cypher ---------------- */

  const runQuery = useCallback(
    (query: string) => {
      setRunning(true);
      try {
        const result = engine.run(query, { limit: 500 });
        setEnvelope(result.envelope);
        setCypherError(result.error?.message ?? null);
        if (result.mutated) {
          setSnapshot(result.graph);
          setGraphVersion((previous) => previous + 1);
        }
      } catch (error) {
        setCypherError(error instanceof Error ? error.message : 'Unknown execution error');
      } finally {
        setRunning(false);
      }
    },
    [engine],
  );

  const resetGraph = useCallback(() => {
    setSnapshot(cloneSnapshot(getScenario(scenarioId).graph));
    setGraphVersion((previous) => previous + 1);
    setEnvelope(null);
    setCypherError(null);
    notify('Graph reset to the scenario baseline.');
  }, [scenarioId, notify]);

  /* ---------------- governance fixes ---------------- */

  const applyFix = useCallback(
    (kind: 'adr' | 'cve', id: string) => {
      const list = kind === 'adr' ? governance.violations : governance.cves;
      const target = list.find((entry) => entry.id === id);
      if (!target) return;
      const patched = GovernanceAuditor.applyPatch(snapshot, target.fixPatch);
      setSnapshot(patched);
      setGraphVersion((previous) => previous + 1);
      setLastFix(
        kind === 'adr'
          ? `Applied ${target.fixPatch.description} Re-auditing the graph…`
          : `Patched ${(target as { cveId?: string }).cveId ?? 'advisory'} and disarmed the reachable path. Re-auditing…`,
      );
      setEnvelope(null);
      notify(`Graph patch applied: ${target.fixPatch.description}`);
    },
    [governance, snapshot, notify],
  );

  /* ---------------- ingest ---------------- */

  const handleIngest = useCallback(
    (result: IngestResult) => {
      setSnapshot(result.graph);
      setGraphVersion((previous) => previous + 1);
      const firstSymbol = result.graph.nodes.find((node) => node.label === 'Symbol');
      setSelectedId(firstSymbol?.id ?? result.graph.nodes[0]?.id ?? null);
      setEnvelope(null);
      setCypherError(null);
      setLastFix(null);
      lockManager.clear();
      setLockedIds(new Set());
      notify(
        `Ingested ${result.filesParsed} files → ${result.nodesCreated} nodes, ${result.edgesCreated} relationships.`,
      );
    },
    [lockManager, notify],
  );

  const selectedNode = selectedId ? graph.getNode(selectedId) : undefined;
  const scenario = getScenario(scenarioId);
  const stats = useMemo(() => graph.stats(), [graph, graphVersion]);

  return (
    <div className="flex h-screen flex-col overflow-hidden">
      <TopNavBar
        scenarioId={scenarioId}
        onScenarioChange={loadScenario}
        onOpenIngest={() => setIngestOpen(true)}
        onOpenByok={() => setByokOpen(true)}
        byokActive={Boolean(byok?.apiKey)}
        byokProvider={byok?.provider ?? null}
        governanceScore={governance.governanceScore}
        nodeCount={stats.nodes}
        edgeCount={stats.edges}
        snapshotForExport={snapshotForExport}
        onExportComplete={notify}
      />

      <main className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Graph column */}
        <section className="flex min-h-0 min-w-0 flex-1 flex-col border-b border-[#1F2937] lg:border-b-0 lg:border-r">
          <div className="flex flex-wrap items-center gap-2 border-b border-[#1F2937] bg-[#0F1626]/60 px-3 py-1.5">
            <span className="flex items-center gap-1.5 text-[10px] font-semibold text-slate-400">
              <CircleDot className="h-3 w-3 text-emerald-400" />
              {scenario.name}
            </span>
            <Badge tone={scenario.accent === 'danger' ? 'red' : scenario.accent === 'agent' ? 'cyan' : 'emerald'}>
              {scenario.tagline}
            </Badge>
            <span className="hidden text-[10px] text-slate-600 md:inline">{scenario.description}</span>
            <div className="ml-auto flex items-center gap-2 text-[10px] text-slate-500">
              <span className="inline-flex items-center gap-1">
                <Activity className="h-3 w-3" />
                {formatNumber(stats.nodes)} nodes
              </span>
              <span>{formatNumber(stats.edges)} rels</span>
              {lockedIds.size > 0 && <Badge tone="cyan">{lockedIds.size} locked</Badge>}
            </div>
          </div>

          <div className="min-h-0 flex-1">
            <GraphCanvas
              graph={graph}
              selectedId={selectedId}
              onSelect={setSelectedId}
              hopDepth={hopDepth}
              onHopDepthChange={setHopDepth}
              blastIds={highlights.nodes}
              blastEdges={highlights.edges}
              onOpenWarRoom={() => {
                setTab('agents');
                setWorkbenchOpen(true);
              }}
            />
          </div>

          {/* Scenario quick stats */}
          <div className="flex flex-wrap items-center gap-2 border-t border-[#1F2937] bg-[#0F1626]/60 px-3 py-1.5 text-[10px]">
            <span className="text-slate-500">
              ADR drift <b className="text-amber-300">{governance.counts.adrViolations}</b>
            </span>
            <span className="text-slate-700">|</span>
            <span className="text-slate-500">
              Reachable CVEs <b className="text-red-300">{governance.counts.reachableCves}</b>
            </span>
            <span className="text-slate-700">|</span>
            <span className="text-slate-500">
              Exposed endpoints <b className="text-red-300">{governance.counts.exposedEndpoints}</b>
            </span>
            <span className="text-slate-700">|</span>
            <span className="text-slate-500">
              Governance <b className={governance.governanceScore >= 85 ? 'text-emerald-300' : 'text-amber-300'}>{governance.governanceScore}</b>
            </span>
            <button
              type="button"
              onClick={() => setTab('governance')}
              className="ml-auto inline-flex items-center gap-1 font-semibold text-emerald-300 hover:text-emerald-200"
            >
              <Info className="h-3 w-3" />
              audit details
            </button>
          </div>
        </section>

        {/* Workbench */}
        <aside
          className={`flex min-h-0 flex-col bg-[#0B0F19] transition-all ${
            workbenchOpen ? 'w-full lg:w-[480px] xl:w-[520px]' : 'w-full lg:w-11'
          }`}
        >
          <div className="flex items-center gap-1 border-b border-[#1F2937] bg-[#0F1626]/60 px-1.5 py-1.5">
            {workbenchOpen ? (
              <>
                {TABS.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => setTab(entry.id)}
                    title={entry.hint}
                    className={`flex flex-1 items-center justify-center gap-1 rounded-md px-1.5 py-1.5 text-[10px] font-bold transition-colors ${
                      tab === entry.id
                        ? 'bg-[#1F2937] text-slate-100'
                        : 'text-slate-500 hover:bg-[#151d2e] hover:text-slate-300'
                    }`}
                  >
                    {entry.icon}
                    <span className="hidden sm:inline">{entry.label}</span>
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setWorkbenchOpen(false)}
                  className="btn btn-ghost ml-0.5 px-1 py-1"
                  aria-label="Collapse workbench"
                >
                  <PanelRightClose className="h-3.5 w-3.5" />
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setWorkbenchOpen(true)}
                className="btn btn-ghost mx-auto px-1 py-1"
                aria-label="Expand workbench"
              >
                <PanelRightOpen className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {workbenchOpen && (
            <div className="min-h-0 flex-1 overflow-hidden">
              {tab === 'blast' && (
                <BlastRadiusPanel
                  graph={graph}
                  blast={blast}
                  selectedId={selectedId}
                  hopDepth={hopDepth}
                  onSelect={setSelectedId}
                  onHopDepthChange={setHopDepth}
                />
              )}
              {tab === 'cypher' && (
                <CypherConsole
                  graph={graph}
                  envelope={envelope}
                  running={running}
                  error={cypherError}
                  onRun={runQuery}
                  onReset={resetGraph}
                  byok={byok}
                  onOpenByok={() => setByokOpen(true)}
                />
              )}
              {tab === 'agents' && (
                <AgentWarRoom
                  manager={lockManager}
                  graph={graph}
                  agents={DEFAULT_AGENTS}
                  onGraphMutated={() => setLockVersion((previous) => previous + 1)}
                />
              )}
              {tab === 'governance' && (
                <GovernanceAuditTab
                  graph={graph}
                  report={governance}
                  onApplyFix={applyFix}
                  onSelectNode={setSelectedId}
                  lastFix={lastFix}
                />
              )}
            </div>
          )}
        </aside>
      </main>

      {/* Status bar */}
      <footer className="flex flex-wrap items-center gap-2 border-t border-[#1F2937] bg-[#0F1626] px-3 py-1 text-[9.5px] text-slate-500">
        <span className="inline-flex items-center gap-1">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
          local-first engine
        </span>
        <span className="text-slate-700">·</span>
        <span className="inline-flex items-center gap-1">
          <Network className="h-2.5 w-2.5" /> openCypher in-browser + native Relate CLI parity
        </span>
        <span className="text-slate-700">·</span>
        <span>{byok?.apiKey ? `${byok.provider} BYOK active` : 'zero API keys required'}</span>
        {selectedNode && (
          <>
            <span className="text-slate-700">·</span>
            <span className="inline-flex items-center gap-1 truncate">
              selected: <b className="text-slate-300">{selectedNode.name}</b>
            </span>
          </>
        )}
        <span className="ml-auto hidden items-center gap-1 sm:flex">
          <Terminal className="h-2.5 w-2.5" />
          ⌘/Ctrl+↵ runs Cypher · 1–5 hops · +/− zoom
        </span>
      </footer>

      {/* Toast */}
      {toast && (
        <div className="pointer-events-auto fixed bottom-8 left-1/2 z-50 flex max-w-[92vw] -translate-x-1/2 animate-rise items-start gap-2 rounded-lg border border-emerald-500/40 bg-[#0F1626] px-3 py-2 shadow-2xl">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
          <p className="text-[11px] leading-snug text-slate-200">{toast.message}</p>
          <button type="button" onClick={() => setToast(null)} className="ml-1 shrink-0 text-slate-500 hover:text-slate-200" aria-label="Dismiss notification">
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      <IngestModal open={ingestOpen} onClose={() => setIngestOpen(false)} onIngest={handleIngest} />
      <ByokSettingsModal
        open={byokOpen}
        onClose={() => setByokOpen(false)}
        current={byok}
        onSave={(config) => {
          setByok(config);
          notify(config ? 'AI settings saved for this session.' : 'Reverted to Zero-Key Local Mode.');
        }}
      />
    </div>
  );
}

export { DEMO_SCENARIOS };
