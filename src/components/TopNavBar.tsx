import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Waves,
  Sparkles,
  KeyRound,
  Download,
  Upload,
  ChevronDown,
  ShieldCheck,
  ShieldAlert,
  Loader2,
} from 'lucide-react';
import type { Scenario, ScenarioId } from '@/types/graph';
import { DEMO_SCENARIOS, cloneSnapshot, getScenario } from '@/data/demoScenarios';
import { Badge, Modal, CopyButton } from './ui/primitives';
import { buildExportBundle, downloadText, downloadZip } from '@/engine/exporter';

interface TopNavBarProps {
  scenarioId: ScenarioId;
  onScenarioChange: (id: ScenarioId) => void;
  onOpenIngest: () => void;
  onOpenByok: () => void;
  byokActive: boolean;
  byokProvider: string | null;
  governanceScore: number | null;
  nodeCount: number;
  edgeCount: number;
  snapshotForExport: () => ReturnType<typeof cloneSnapshot>;
  onExportComplete: (message: string) => void;
}

export function TopNavBar({
  scenarioId,
  onScenarioChange,
  onOpenIngest,
  onOpenByok,
  byokActive,
  byokProvider,
  governanceScore,
  nodeCount,
  edgeCount,
  snapshotForExport,
  onExportComplete,
}: TopNavBarProps) {
  const [scenarioOpen, setScenarioOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [busy, setBusy] = useState<'zip' | 'cypher' | 'json' | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!scenarioOpen) return;
    const handler = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setScenarioOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [scenarioOpen]);

  const active = getScenario(scenarioId);
  const bundle = useMemo(() => buildExportBundle(snapshotForExport(), active), [active, snapshotForExport]);

  const handleZip = async () => {
    setBusy('zip');
    try {
      await downloadZip(bundle);
      onExportComplete('Bundle downloaded: .cypher + .json + import helpers + governance report.');
      setExportOpen(false);
    } finally {
      setBusy(null);
    }
  };

  const handleCypher = () => {
    downloadText(bundle.cypher, 'ripplegraph.cypher', 'text/plain');
    onExportComplete('ripplegraph.cypher downloaded — replay it with the relate CLI.');
  };

  const handleJson = () => {
    downloadText(bundle.json, 'ripplegraph-export.json', 'application/json');
    onExportComplete('Envelope-format graph export downloaded.');
  };

  return (
    <header className="sticky top-0 z-30 border-b border-[#1F2937] bg-[#0B0F19]/95 backdrop-blur">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2.5">
        <div className="flex items-center gap-2.5">
          <div className="relative flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-500/40 bg-gradient-to-br from-emerald-500/25 to-cyan-500/10">
            <Waves className="h-5 w-5 text-emerald-300" />
            <span className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full bg-emerald-400 ring-2 ring-[#0B0F19]" />
          </div>
          <div className="leading-tight">
            <h1 className="text-[15px] font-extrabold tracking-tight text-slate-50">
              RippleGraph
            </h1>
            <div className="flex items-center gap-1.5">
              <span className="text-[9px] font-semibold uppercase tracking-[0.14em] text-slate-500">
                Powered by Relate
              </span>
              <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1 text-[8px] font-bold text-emerald-300">
                .rl
              </span>
            </div>
          </div>
        </div>

        <div className="ml-1 hidden items-center gap-1.5 rounded-lg border border-[#1F2937] bg-[#0F1626] px-2 py-1 text-[10px] text-slate-400 lg:flex">
          <span className="inline-flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            {nodeCount} nodes
          </span>
          <span className="text-slate-700">/</span>
          <span>{edgeCount} rels</span>
          {governanceScore !== null && (
            <>
              <span className="text-slate-700">/</span>
              <span
                className={
                  governanceScore >= 85
                    ? 'text-emerald-300'
                    : governanceScore >= 60
                      ? 'text-amber-300'
                      : 'text-red-300'
                }
              >
                governance {governanceScore}
              </span>
            </>
          )}
        </div>

        {/* Scenario switcher */}
        <div className="relative ml-auto" ref={dropdownRef}>
          <button
            type="button"
            onClick={() => setScenarioOpen((previous) => !previous)}
            className="btn btn-primary px-3 py-2"
            aria-expanded={scenarioOpen}
            aria-haspopup="menu"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Load Winning Demo Scenario</span>
            <span className="sm:hidden">Scenarios</span>
            <ChevronDown className={`h-3 w-3 transition-transform ${scenarioOpen ? 'rotate-180' : ''}`} />
          </button>

          {scenarioOpen && (
            <div
              role="menu"
              className="animate-fade-in absolute right-0 z-40 mt-1.5 w-[340px] overflow-hidden rounded-xl border border-[#243044] bg-[#0F1626] shadow-2xl"
            >
              <div className="border-b border-[#1F2937] px-3 py-2">
                <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">
                  Curated judge scenarios
                </div>
              </div>
              {DEMO_SCENARIOS.map((scenario) => (
                <ScenarioRow
                  key={scenario.id}
                  scenario={scenario}
                  active={scenario.id === scenarioId}
                  onSelect={() => {
                    onScenarioChange(scenario.id);
                    setScenarioOpen(false);
                  }}
                />
              ))}
              <div className="border-t border-[#1F2937] px-3 py-2">
                <button
                  type="button"
                  onClick={() => {
                    setScenarioOpen(false);
                    onOpenIngest();
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-1 py-1.5 text-[11px] font-semibold text-slate-300 hover:text-emerald-300"
                >
                  <Upload className="h-3.5 w-3.5" />
                  Ingest your own codebase instead
                </button>
              </div>
            </div>
          )}
        </div>

        <button type="button" onClick={onOpenIngest} className="btn px-2.5 py-2" title="Ingest codebase">
          <Upload className="h-3.5 w-3.5" />
          <span className="hidden md:inline">Ingest Codebase</span>
        </button>

        <button type="button" onClick={() => setExportOpen(true)} className="btn px-2.5 py-2" title="Export .rl / .cypher">
          <Download className="h-3.5 w-3.5" />
          <span className="hidden md:inline">Export .rl / .cypher</span>
        </button>

        <button
          type="button"
          onClick={onOpenByok}
          className={`btn px-2.5 py-2 ${byokActive ? 'btn-agent' : ''}`}
          title="AI settings (BYOK)"
        >
          <KeyRound className="h-3.5 w-3.5" />
          <span className="hidden md:inline">AI Settings (BYOK)</span>
          {byokActive ? (
            <Badge tone="cyan">{byokProvider ?? 'BYOK'}</Badge>
          ) : (
            <Badge tone="emerald">Zero-Key Local</Badge>
          )}
        </button>
      </div>

      <Modal
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        title="Export the graph as a portable Relate bundle"
        subtitle="Everything is generated locally — no server round-trip, no key required."
        icon={<Download className="h-4 w-4" />}
        footer={
          <>
            <button type="button" onClick={() => setExportOpen(false)} className="btn btn-ghost">
              Cancel
            </button>
            <button type="button" onClick={handleZip} className="btn btn-primary" disabled={busy !== null}>
              {busy === 'zip' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              Download bundle (.zip)
            </button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <ExportStat label="Nodes" value={bundleJsonStats(bundle.json).nodes} />
            <ExportStat label="Relationships" value={bundleJsonStats(bundle.json).edges} />
            <ExportStat label="Cypher statements" value={bundle.cypher.split('\n').filter((line) => /^(MATCH|MERGE|CREATE)/.test(line)).length} />
            <ExportStat label="Size" value={`${Math.max(1, Math.round(bundle.cypher.length / 1024))} KiB`} />
          </div>

          <div className="rounded-lg border border-[#1F2937] bg-[#0B0F19] p-3">
            <div className="flex items-center justify-between">
              <span className="label">Bundle contents</span>
              <CopyButton value={bundle.cypher} label="Copy Cypher" />
            </div>
            <ul className="mt-2 space-y-1 text-[11px] text-slate-400">
              <li>
                <code className="text-emerald-300">ripplegraph.cypher</code> — schema constraints + every
                node/relationship as replayable MERGE statements
              </li>
              <li>
                <code className="text-sky-300">ripplegraph-export.json</code> — envelope-format graph payload
              </li>
              <li>
                <code className="text-amber-300">governance-report.md</code> — ADR drift + CVE reachability with proof queries
              </li>
              <li>
                <code className="text-cyan-300">relate-import.sh / .ps1</code> — CLI replay helpers
              </li>
            </ul>
          </div>

          <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-3">
            <div className="label mb-1">Native CLI</div>
            <pre className="mono overflow-x-auto text-emerald-200/90 scroll-thin">{`relate query --database ./ripplegraph.rl --mode envelope \\
  < ripplegraph.cypher

relate --database ./ripplegraph.rl --read-only --mode table \\
  "MATCH (cve:CVE)<-[:HAS_VULNERABILITY]-(p:Package) \\
   RETURN cve.cve AS cve, p.name AS package"`}</pre>
          </div>

          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={handleCypher} className="btn px-2.5 py-1.5">
              <Download className="h-3 w-3" /> .cypher only
            </button>
            <button type="button" onClick={handleJson} className="btn px-2.5 py-1.5">
              <Download className="h-3 w-3" /> export JSON only
            </button>
          </div>
        </div>
      </Modal>
    </header>
  );
}

function ExportStat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-lg border border-[#1F2937] bg-[#0F1626] px-2.5 py-2">
      <div className="label">{label}</div>
      <div className="mt-0.5 text-sm font-bold tabular-nums text-slate-100">{value}</div>
    </div>
  );
}

function bundleJsonStats(json: string): { nodes: number; edges: number } {
  try {
    const parsed = JSON.parse(json) as {
      graph?: { nodes?: unknown[]; relationships?: unknown[] };
    };
    return {
      nodes: parsed.graph?.nodes?.length ?? 0,
      edges: parsed.graph?.relationships?.length ?? 0,
    };
  } catch {
    return { nodes: 0, edges: 0 };
  }
}

function ScenarioRow({
  scenario,
  active,
  onSelect,
}: {
  scenario: Scenario;
  active: boolean;
  onSelect: () => void;
}) {
  const tones = {
    danger: { text: 'text-red-300', bg: 'bg-red-500/10', border: 'border-red-500/40', icon: <ShieldAlert className="h-3.5 w-3.5" /> },
    agent: { text: 'text-cyan-300', bg: 'bg-cyan-500/10', border: 'border-cyan-500/40', icon: <Waves className="h-3.5 w-3.5" /> },
    healthy: { text: 'text-emerald-300', bg: 'bg-emerald-500/10', border: 'border-emerald-500/40', icon: <ShieldCheck className="h-3.5 w-3.5" /> },
  }[scenario.accent];

  return (
    <button
      type="button"
      role="menuitem"
      onClick={onSelect}
      className={`flex w-full items-start gap-2.5 border-b border-[#1F2937] px-3 py-2.5 text-left transition-colors hover:bg-[#151d2e] ${
        active ? 'bg-[#151d2e]' : ''
      }`}
    >
      <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${tones.border} ${tones.bg} ${tones.text}`}>
        {tones.icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="text-xs font-bold text-slate-100">{scenario.name}</span>
          {active && <Badge tone="emerald">active</Badge>}
        </span>
        <span className={`mt-0.5 block text-[10px] font-semibold ${tones.text}`}>{scenario.tagline}</span>
        <span className="mt-1 block text-[10px] leading-snug text-slate-500">{scenario.description}</span>
      </span>
    </button>
  );
}

