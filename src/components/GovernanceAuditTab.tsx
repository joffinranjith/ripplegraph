import { useMemo, useState } from 'react';
import {
  ShieldCheck,
  ShieldAlert,
  Sparkles,
  Wrench,
  FileWarning,
  Bug,
  Route,
  ChevronDown,
  Filter,
} from 'lucide-react';
import type { AdrRuleViolation, CveReachability, GovernanceReport } from '@/types/graph';
import type { PropertyGraph } from '@/engine/propertyGraph';
import { Badge, CopyButton, EmptyState, InlineNotice, Segmented } from './ui/primitives';
import { SEVERITY_STYLE } from './ui/tokens';

interface GovernanceAuditTabProps {
  graph: PropertyGraph;
  report: GovernanceReport;
  onApplyFix: (kind: 'adr' | 'cve', id: string) => void;
  onSelectNode: (id: string) => void;
  lastFix: string | null;
}

type FilterKind = 'all' | 'adr' | 'cve' | 'critical';

export function GovernanceAuditTab({
  graph,
  report,
  onApplyFix,
  onSelectNode,
  lastFix,
}: GovernanceAuditTabProps) {
  const [filter, setFilter] = useState<FilterKind>('all');
  const [expanded, setExpanded] = useState<string | null>(
    report.violations[0]?.id ?? report.cves[0]?.id ?? null,
  );

  const violations = useMemo(
    () =>
      report.violations.filter((violation) =>
        filter === 'critical' ? violation.severity === 'critical' : true,
      ),
    [report.violations, filter],
  );
  const cves = useMemo(
    () => report.cves.filter((cve) => (filter === 'cve' || filter === 'all' ? true : cve.severity === 'critical')),
    [report.cves, filter],
  );

  const showAdr = filter === 'all' || filter === 'adr' || filter === 'critical';
  const showCve = filter === 'all' || filter === 'cve' || filter === 'critical';

  return (
    <div className="flex h-full flex-col overflow-y-auto scroll-thin">
      {/* Score header */}
      <div className="border-b border-[#1F2937] px-3 py-2.5">
        <div className="flex items-center gap-3">
          <GovernanceDial score={report.governanceScore} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-bold text-slate-100">Governance audit</span>
              <Badge tone={report.governanceScore >= 85 ? 'emerald' : report.governanceScore >= 60 ? 'amber' : 'red'}>
                {report.governanceScore >= 85 ? 'compliant' : report.governanceScore >= 60 ? 'drifting' : 'at risk'}
              </Badge>
            </div>
            <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-[9.5px] text-slate-400">
              <span>ADR health <b className="text-amber-300">{report.adrHealth}</b></span>
              <span>CVE health <b className="text-red-300">{report.cveHealth}</b></span>
              <span>{report.counts.adrViolations} ADR violations</span>
              <span>{report.counts.reachableCves}/{report.counts.cves} CVEs reachable</span>
            </div>
          </div>
        </div>

        {lastFix && (
          <div className="mt-2">
            <InlineNotice kind="success">{lastFix}</InlineNotice>
          </div>
        )}

        <div className="mt-2 flex items-center gap-1.5">
          <Filter className="h-3 w-3 text-slate-500" />
          <Segmented
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: `All ${report.violations.length + report.cves.length}` },
              { value: 'adr', label: `ADR ${report.violations.length}` },
              { value: 'cve', label: `CVE ${report.cves.length}` },
              { value: 'critical', label: 'Critical' },
            ]}
          />
        </div>
      </div>

      {/* ADR drift */}
      {showAdr && (
        <section className="px-3 py-2.5">
          <div className="mb-1.5 flex items-center gap-1.5">
            <FileWarning className="h-3.5 w-3.5 text-amber-400" />
            <span className="text-[11px] font-bold text-slate-100">ADR drift</span>
            <span className="text-[9px] text-slate-500">
              architectural rules broken by live code
            </span>
          </div>
          {violations.length === 0 ? (
            <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-2.5 py-2">
              <div className="flex items-center gap-1.5 text-[10.5px] font-semibold text-emerald-200">
                <ShieldCheck className="h-3.5 w-3.5" />
                Every governed decision is satisfied
              </div>
              <p className="mt-0.5 text-[10px] text-slate-500">
                No ADR has a FORBIDS_DEPENDENCY edge onto reachable code.
              </p>
            </div>
          ) : (
            <div className="space-y-1.5">
              {violations.map((violation) => (
                <ViolationCard
                  key={violation.id}
                  violation={violation}
                  graph={graph}
                  expanded={expanded === violation.id}
                  onToggle={() => setExpanded(expanded === violation.id ? null : violation.id)}
                  onApplyFix={() => onApplyFix('adr', violation.id)}
                  onSelectNode={onSelectNode}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {/* CVE reachability */}
      {showCve && (
        <section className="px-3 py-2.5">
          <div className="mb-1.5 flex items-center gap-1.5">
            <Bug className="h-3.5 w-3.5 text-red-400" />
            <span className="text-[11px] font-bold text-slate-100">CVE reachability</span>
            <span className="text-[9px] text-slate-500">CVE → Package → File → Symbol → Endpoint</span>
          </div>
          {cves.length === 0 ? (
            <EmptyState
              icon={<ShieldCheck className="h-5 w-5" />}
              title="No advisories in this graph"
              body="Ingest a package-lock.json-bearing repository or load the FinCore demo to see transitive CVE tracing."
            />
          ) : (
            <div className="space-y-1.5">
              {cves.map((cve) => (
                <CveCard
                  key={cve.id}
                  cve={cve}
                  graph={graph}
                  expanded={expanded === cve.id}
                  onToggle={() => setExpanded(expanded === cve.id ? null : cve.id)}
                  onApplyFix={() => onApplyFix('cve', cve.id)}
                  onSelectNode={onSelectNode}
                />
              ))}
            </div>
          )}
        </section>
      )}

      <div className="mt-auto border-t border-[#1F2937] px-3 py-2">
        <p className="text-[9.5px] leading-relaxed text-slate-500">
          Every finding is produced locally by <code className="text-slate-400">adrAndCveAuditor.ts</code>. The
          &quot;Simulate Fix&quot; buttons apply a real graph patch, then the audit, blast radius and governance
          score are recomputed from the mutated graph.
        </p>
      </div>
    </div>
  );
}

function GovernanceDial({ score }: { score: number }) {
  const color = score >= 85 ? '#10B981' : score >= 60 ? '#F59E0B' : '#EF4444';
  const circumference = 2 * Math.PI * 20;
  const offset = circumference - (score / 100) * circumference;
  return (
    <div className="relative h-14 w-14 shrink-0">
      <svg viewBox="0 0 52 52" className="h-full w-full -rotate-90">
        <circle cx="26" cy="26" r="20" fill="none" stroke="#1F2937" strokeWidth="4.5" />
        <circle
          cx="26"
          cy="26"
          r="20"
          fill="none"
          stroke={color}
          strokeWidth="4.5"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          style={{ transition: 'stroke-dashoffset 400ms ease' }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-sm font-extrabold tabular-nums" style={{ color }}>
          {score}
        </span>
        <span className="text-[6.5px] font-bold uppercase tracking-wider text-slate-500">score</span>
      </div>
    </div>
  );
}

function ViolationCard({
  violation,
  graph,
  expanded,
  onToggle,
  onApplyFix,
  onSelectNode,
}: {
  violation: AdrRuleViolation;
  graph: PropertyGraph;
  expanded: boolean;
  onToggle: () => void;
  onApplyFix: () => void;
  onSelectNode: (id: string) => void;
}) {
  const severity = SEVERITY_STYLE[violation.severity];
  return (
    <div className={`rounded-lg border ${severity.border} bg-[#0F1626]`}>
      <button type="button" onClick={onToggle} className="flex w-full items-start gap-2 px-2.5 py-2 text-left" aria-expanded={expanded}>
        <span className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full`} style={{ background: severity.color }} />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10.5px] font-bold text-slate-100">{violation.adrId}</span>
            <Badge tone={violation.severity === 'critical' ? 'red' : violation.severity === 'high' ? 'amber' : 'sky'}>
              {violation.severity}
            </Badge>
            <Badge tone="slate">{violation.status}</Badge>
          </span>
          <span className="mt-0.5 block truncate text-[10px] text-slate-400">{violation.adrTitle}</span>
          <span className="mt-0.5 block text-[10px] text-amber-200/80">
            offender: <b>{violation.offendingNodeName}</b>
          </span>
        </span>
        <ChevronDown className={`mt-1 h-3 w-3 shrink-0 text-slate-500 transition-transform ${expanded ? 'rotate-180' : ''}`} />
      </button>

      {expanded && (
        <div className="space-y-1.5 border-t border-[#1F2937] px-2.5 py-2">
          <div>
            <div className="label">Rule</div>
            <p className="text-[10px] leading-snug text-slate-400">{violation.rule}</p>
          </div>
          <div>
            <div className="label">Violation</div>
            <p className="text-[10px] leading-snug text-slate-300">{violation.violation}</p>
          </div>
          <div>
            <div className="label">Evidence path</div>
            <div className="mt-0.5 flex flex-wrap gap-1">
              {violation.evidencePath.map((id, index) => {
                const node = graph.getNode(id);
                return (
                  <span key={`${id}-${index}`} className="flex items-center gap-1">
                    {index > 0 && <span className="text-[9px] text-slate-600">→</span>}
                    <button
                      type="button"
                      onClick={() => onSelectNode(id)}
                      className="rounded border border-[#243044] bg-[#0B0F19] px-1.5 py-0.5 text-[9.5px] text-slate-300 hover:text-emerald-300"
                    >
                      {node?.name ?? id}
                    </button>
                  </span>
                );
              })}
            </div>
          </div>
          <div>
            <div className="flex items-center justify-between">
              <span className="label">Detecting Cypher</span>
              <CopyButton value={violation.cypher} label="Copy" />
            </div>
            <pre className="mono mt-0.5 max-h-32 overflow-auto rounded border border-[#1F2937] bg-[#0B0F19] p-2 text-[9.5px] text-amber-200/90 scroll-thin">
              {violation.cypher}
            </pre>
          </div>
          <div className="rounded border border-[#243044] bg-[#0B0F19] px-2 py-1.5">
            <div className="label">Remediation</div>
            <p className="text-[10px] leading-snug text-slate-400">{violation.remediation}</p>
          </div>
          <button type="button" onClick={onApplyFix} className="btn btn-primary w-full px-2 py-1.5">
            <Wrench className="h-3 w-3" />
            Simulate Fix · apply graph patch
          </button>
        </div>
      )}
    </div>
  );
}

function CveCard({
  cve,
  graph,
  expanded,
  onToggle,
  onApplyFix,
  onSelectNode,
}: {
  cve: CveReachability;
  graph: PropertyGraph;
  expanded: boolean;
  onToggle: () => void;
  onApplyFix: () => void;
  onSelectNode: (id: string) => void;
}) {
  const severity = SEVERITY_STYLE[cve.severity];
  return (
    <div className={`rounded-lg border ${cve.reachable ? severity.border : 'border-[#243044]'} bg-[#0F1626]`}>
      <button type="button" onClick={onToggle} className="flex w-full items-start gap-2 px-2.5 py-2 text-left" aria-expanded={expanded}>
        <span className="mt-0.5 shrink-0">
          {cve.reachable ? (
            <ShieldAlert className="h-3.5 w-3.5 text-red-400" />
          ) : (
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10.5px] font-bold text-slate-100">{cve.cveId}</span>
            <Badge tone={cve.severity === 'critical' ? 'red' : cve.severity === 'high' ? 'amber' : 'sky'}>
              CVSS {cve.cvss}
            </Badge>
            <Badge tone={cve.reachable ? 'red' : 'emerald'}>
              {cve.reachable ? 'reachable' : 'dormant'}
            </Badge>
          </span>
          <span className="mt-0.5 block text-[10px] text-slate-400">
            {cve.packageName} · {cve.reachable ? `${cve.hops} hops to a public route` : 'no path to a public route'}
          </span>
          {cve.exposedEndpoints.length > 0 && (
            <span className="mt-0.5 flex flex-wrap gap-1">
              {cve.exposedEndpoints.map((endpoint) => (
                <span key={endpoint} className="rounded bg-red-500/10 px-1 py-0.5 text-[9px] font-semibold text-red-200">
                  {endpoint}
                </span>
              ))}
            </span>
          )}
        </span>
        <ChevronDown className={`mt-1 h-3 w-3 shrink-0 text-slate-500 transition-transform ${expanded ? 'rotate-180' : ''}`} />
      </button>

      {expanded && (
        <div className="space-y-1.5 border-t border-[#1F2937] px-2.5 py-2">
          <p className="text-[10px] leading-snug text-slate-400">{cve.summary}</p>
          <div>
            <div className="flex items-center gap-1.5">
              <Route className="h-3 w-3 text-red-400" />
              <span className="label">Transitive exploit path</span>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-1">
              {cve.exploitPath.map((id, index) => {
                const node = graph.getNode(id);
                return (
                  <span key={`${id}-${index}`} className="flex items-center gap-1">
                    {index > 0 && <span className="text-[9px] text-slate-600">→</span>}
                    <button
                      type="button"
                      onClick={() => onSelectNode(id)}
                      className="rounded border border-[#243044] bg-[#0B0F19] px-1.5 py-0.5 text-[9.5px] text-slate-300 hover:text-red-300"
                    >
                      {node?.name ?? id}
                    </button>
                  </span>
                );
              })}
            </div>
          </div>
          <div>
            <div className="flex items-center justify-between">
              <span className="label">Reachability Cypher</span>
              <CopyButton value={cve.cypher} label="Copy" />
            </div>
            <pre className="mono mt-0.5 max-h-32 overflow-auto rounded border border-[#1F2937] bg-[#0B0F19] p-2 text-[9.5px] text-red-200/90 scroll-thin">
              {cve.cypher}
            </pre>
          </div>
          <div className="rounded border border-[#243044] bg-[#0B0F19] px-2 py-1.5">
            <div className="label">Remediation</div>
            <p className="text-[10px] leading-snug text-slate-400">{cve.remediation}</p>
          </div>
          <button type="button" onClick={onApplyFix} className="btn btn-danger w-full px-2 py-1.5">
            <Sparkles className="h-3 w-3" />
            Simulate Fix · patch package + re-audit
          </button>
        </div>
      )}
    </div>
  );
}
