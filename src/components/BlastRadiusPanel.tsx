import { useMemo } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Crosshair,
  Gauge,
  ListOrdered,
  Route,
  ShieldAlert,
} from 'lucide-react';
import type { BlastResult, HopEntry } from '@/types/graph';
import type { PropertyGraph } from '@/engine/propertyGraph';
import { LABEL_STYLES, RISK_STYLE, formatNumber } from './ui/tokens';
import { Badge, Collapsible, EmptyState, Stat, Tooltip } from './ui/primitives';

interface BlastRadiusPanelProps {
  graph: PropertyGraph;
  blast: BlastResult | null;
  selectedId: string | null;
  hopDepth: number;
  onSelect: (id: string) => void;
  onHopDepthChange: (depth: number) => void;
}

export function BlastRadiusPanel({
  graph,
  blast,
  selectedId,
  hopDepth,
  onSelect,
  onHopDepthChange,
}: BlastRadiusPanelProps) {
  const node = selectedId ? graph.getNode(selectedId) : undefined;

  const risk = blast ? RISK_STYLE[blast.riskBand] : null;

  const endpoints = useMemo(() => blast?.affectedEndpoints ?? [], [blast]);
  const cvesInRange = useMemo(() => {
    if (!blast) return [];
    const ids = new Set(blast.downstream.flatMap((group) => group.entries.map((entry) => entry.id)));
    return graph.nodes.filter((candidate) => candidate.label === 'CVE' && ids.has(candidate.id));
  }, [blast, graph]);

  if (!node || !blast) {
    return (
      <div className="flex h-full flex-col gap-3 p-4">
        <EmptyState
          icon={<Crosshair className="h-7 w-7" />}
          title="Select a node to compute its ripple"
          body="Click any node in the canvas — a file, symbol, package, CVE, or agent — and RippleGraph walks the property graph up to 5 hops in both directions to score the real blast radius."
        />
        <div className="panel-flat p-3">
          <div className="label mb-2">How the score is computed</div>
          <ul className="space-y-1 text-[11px] leading-relaxed text-slate-400">
            <li>• reachable node count, weighted by hop distance</li>
            <li>• public endpoints exposed downstream (×14 each)</li>
            <li>• reachable CVE severity (CVSS weighted)</li>
            <li>• upstream caller fan-in and ADR conflicts</li>
          </ul>
        </div>
      </div>
    );
  }

  const style = LABEL_STYLES[node.label];

  return (
    <div className="flex h-full flex-col overflow-y-auto scroll-thin">
      {/* Header */}
      <div className="border-b border-[#1F2937] px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span
                className="rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider"
                style={{ background: style.soft, color: style.text }}
              >
                {node.label}
              </span>
              {node.properties.public === true && <Badge tone="sky">public</Badge>}
              {node.properties.kind && <Badge tone="slate">{String(node.properties.kind)}</Badge>}
            </div>
            <h2 className="mt-1 break-words text-sm font-bold text-slate-50">{node.name}</h2>
            <p className="mt-0.5 truncate text-[10px] text-slate-500" title={String(node.properties.file ?? node.properties.path ?? node.id)}>
              {String(node.properties.file ?? node.properties.path ?? node.id)}
            </p>
          </div>
          <RiskGauge score={blast.riskScore} band={blast.riskBand} />
        </div>

        <div className="mt-2.5 flex items-center gap-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Hop depth</span>
          <input
            type="range"
            min={1}
            max={5}
            value={hopDepth}
            onChange={(event) => onHopDepthChange(Number(event.target.value))}
            className="flex-1"
            aria-label="Hop depth"
          />
          <span className="w-3 text-[11px] font-bold text-emerald-300">{hopDepth}</span>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 gap-2 px-4 py-3 sm:grid-cols-4">
        <Stat label="Affected" value={formatNumber(blast.totalAffected)} sub="nodes in range" />
        <Stat label="Downstream" value={formatNumber(blast.directCallees)} sub="direct" tone="cyan" />
        <Stat label="Callers" value={formatNumber(blast.directCallers)} sub="direct" tone="amber" />
        <Stat
          label="Endpoints"
          value={formatNumber(endpoints.length)}
          sub="public"
          tone={endpoints.length ? 'red' : 'emerald'}
        />
      </div>

      {/* Critical path */}
      <div className="mx-4 mb-3 rounded-lg border border-[#243044] bg-[#0B0F19] p-2.5">
        <div className="flex items-center gap-1.5">
          <Route className="h-3 w-3 text-emerald-400" />
          <span className="label">Shortest critical path</span>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          {blast.criticalPath.map((name, index) => (
            <span key={`${name}-${index}`} className="flex items-center gap-1">
              {index > 0 && <span className="text-[9px] text-slate-600">→</span>}
              <span className="rounded border border-[#243044] bg-[#111827] px-1.5 py-0.5 text-[10px] font-medium text-slate-300">
                {name}
              </span>
            </span>
          ))}
          {!blast.criticalPath.length && <span className="text-[10px] text-slate-500">No downstream path.</span>}
        </div>
      </div>

      {/* Flags */}
      <div className="flex flex-wrap gap-1.5 px-4 pb-3">
        {cvesInRange.map((cve) => (
          <span
            key={cve.id}
            className="inline-flex items-center gap-1 rounded-md border border-red-500/40 bg-red-500/10 px-1.5 py-0.5 text-[10px] font-bold text-red-300"
          >
            <ShieldAlert className="h-3 w-3" />
            {String(cve.properties.cve)} · CVSS {String(cve.properties.cvss)}
          </span>
        ))}
        {risk && (
          <span className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-bold uppercase ${risk.border} ${risk.bg} ${risk.text}`}>
            <Gauge className="h-3 w-3" />
            {blast.riskBand} risk
          </span>
        )}
      </div>

      {/* Affected endpoints */}
      {endpoints.length > 0 && (
        <div className="mx-4 mb-3 rounded-lg border border-red-500/25 bg-red-500/5 p-2.5">
          <div className="flex items-center gap-1.5">
            <AlertTriangle className="h-3 w-3 text-red-400" />
            <span className="label text-red-300/80">Affected public endpoints</span>
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1">
            {endpoints.map((endpoint) => (
              <button
                key={endpoint.id}
                type="button"
                onClick={() => onSelect(endpoint.id)}
                className="rounded border border-red-500/40 bg-red-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-red-200 hover:bg-red-500/20"
              >
                {endpoint.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Trees */}
      <div className="space-y-2 px-4 pb-4">
        <HopTree
          title="Downstream impact"
          subtitle="what breaks if this changes"
          icon={<ArrowDownRight className="h-3.5 w-3.5 text-emerald-400" />}
          groups={blast.downstream}
          onSelect={onSelect}
          tone="emerald"
          defaultOpen
        />
        <HopTree
          title="Upstream callers"
          subtitle="what depends on this"
          icon={<ArrowUpRight className="h-3.5 w-3.5 text-amber-400" />}
          groups={blast.upstream}
          onSelect={onSelect}
          tone="amber"
        />
        <Collapsible
          title={
            <span className="flex items-center gap-1.5 text-[11px] font-bold text-slate-200">
              <ListOrdered className="h-3.5 w-3.5 text-cyan-400" />
              Safe refactoring order
            </span>
          }
          meta={<Badge tone="cyan">{blast.remediationOrder.length}</Badge>}
          defaultOpen
        >
          {blast.remediationOrder.length === 0 ? (
            <p className="text-[11px] text-slate-500">Nothing downstream — this node is a leaf.</p>
          ) : (
            <ol className="space-y-1.5">
              {blast.remediationOrder.map((step) => (
                <li key={step.nodeId} className="flex gap-2">
                  <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-[#243044] bg-[#111827] text-[9px] font-bold text-slate-400">
                    {step.step}
                  </span>
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onSelect(step.nodeId)}
                      className="text-[11px] font-semibold text-slate-200 hover:text-emerald-300"
                    >
                      {step.name}
                    </button>
                    <span className="ml-1 text-[9px] text-slate-500">hop {step.hop}</span>
                    <p className="text-[10px] leading-snug text-slate-500">{step.action}</p>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </Collapsible>
      </div>

      {/* Metadata */}
      <div className="mt-auto border-t border-[#1F2937] px-4 py-3">
        <div className="label mb-1.5">Node properties</div>
        {/* Long values wrap instead of clipping: an advisory description cut to
            "xml-parse < 1.4.3 deserialises untrusted" hides the whole point. */}
        <dl className="space-y-1">
          {Object.entries(node.properties)
            .filter(([key]) => key !== 'name')
            .slice(0, 10)
            .map(([key, value]) => (
              <div key={key} className="flex min-w-0 items-baseline gap-x-1.5">
                <dt className="shrink-0 text-[9px] uppercase tracking-wide text-slate-600">{key}</dt>
                <dd className="min-w-0 flex-1 break-words text-[10px] font-medium leading-snug text-slate-300">
                  {String(value)}
                </dd>
              </div>
            ))}
        </dl>
      </div>
    </div>
  );
}

function RiskGauge({ score, band }: { score: number; band: string }) {
  const style = RISK_STYLE[band] ?? RISK_STYLE.low;
  const circumference = 2 * Math.PI * 22;
  const offset = circumference - (score / 100) * circumference;
  return (
    <Tooltip content="Deterministic 0–100 blast risk: reach, endpoint exposure, CVE severity, caller fan-in, ADR conflicts.">
      <div className="relative h-[58px] w-[58px] shrink-0">
        <svg viewBox="0 0 56 56" className="h-full w-full -rotate-90">
          <circle cx="28" cy="28" r="22" fill="none" stroke="#1F2937" strokeWidth="5" />
          <circle
            cx="28"
            cy="28"
            r="22"
            fill="none"
            stroke={style.color}
            strokeWidth="5"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            style={{ transition: 'stroke-dashoffset 400ms ease' }}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-sm font-extrabold tabular-nums" style={{ color: style.color }}>
            {score}
          </span>
          <span className="text-[7px] font-bold uppercase tracking-wider text-slate-500">risk</span>
        </div>
      </div>
    </Tooltip>
  );
}

function HopTree({
  title,
  subtitle,
  icon,
  groups,
  onSelect,
  tone,
  defaultOpen = false,
}: {
  title: string;
  subtitle: string;
  icon: React.ReactNode;
  groups: BlastResult['downstream'];
  onSelect: (id: string) => void;
  tone: 'emerald' | 'amber';
  defaultOpen?: boolean;
}) {
  const total = groups.reduce((sum, group) => sum + group.entries.length, 0);
  if (!groups.length) {
    return (
      <div className="rounded-lg border border-[#1F2937] bg-[#0F1626] px-3 py-2.5">
        <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-300">
          {icon}
          {title}
        </div>
        <p className="mt-1 text-[10px] text-slate-500">No nodes in range.</p>
      </div>
    );
  }

  return (
    <Collapsible
      defaultOpen={defaultOpen}
      title={
        <span className="flex flex-col">
          <span className="flex items-center gap-1.5 text-[11px] font-bold text-slate-200">
            {icon}
            {title}
          </span>
          <span className="ml-5 text-[9px] text-slate-500">{subtitle}</span>
        </span>
      }
      meta={<Badge tone={tone}>{total}</Badge>}
    >
      <div className="space-y-2">
        {groups.map((group) => (
          <div key={group.hop}>
            <div className="mb-1 flex items-center gap-1.5">
              <span className="text-[9px] font-bold uppercase tracking-wider text-slate-600">
                Hop {group.hop}
              </span>
              <span className="h-px flex-1 bg-[#1F2937]" />
              <span className="text-[9px] text-slate-600">{group.entries.length}</span>
            </div>
            <div className="space-y-0.5">
              {group.entries.map((entry) => (
                <HopRow key={entry.id} entry={entry} onSelect={onSelect} highlight={entry.isEndpoint} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </Collapsible>
  );
}

function HopRow({
  entry,
  onSelect,
  highlight,
}: {
  entry: HopEntry;
  onSelect: (id: string) => void;
  highlight: boolean;
}) {
  const style = LABEL_STYLES[entry.label];
  return (
    <button
      type="button"
      onClick={() => onSelect(entry.id)}
      className={`flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors hover:bg-[#151d2e] ${
        highlight ? 'bg-red-500/5' : ''
      }`}
    >
      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: style.color }} />
      <span className={`min-w-0 flex-1 truncate text-[10.5px] ${highlight ? 'font-semibold text-red-200' : 'text-slate-300'}`}>
        {entry.name}
      </span>
      <span className="shrink-0 text-[8.5px] uppercase tracking-wide text-slate-600">{entry.via}</span>
      {highlight && <span className="shrink-0 text-[8px] font-bold uppercase text-red-400">api</span>}
    </button>
  );
}

