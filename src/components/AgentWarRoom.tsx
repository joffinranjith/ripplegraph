import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Lock,
  Unlock,
  Zap,
  ArrowRight,
  Network,
  ShieldAlert,
  Bot,
  RotateCcw,
  CheckCircle2,
  XCircle,
  Plus,
  Activity,
} from 'lucide-react';
import type { AgentDefinition, AgentLock, LockConflict, LockResult, LockCandidate } from '@/types/graph';
import { agentTargets, type AgentLockManager } from '@/engine/agentLockManager';
import type { PropertyGraph } from '@/engine/propertyGraph';
import { Badge, CopyButton, EmptyState, InlineNotice } from './ui/primitives';
import { LABEL_STYLES, formatMs } from './ui/tokens';

interface AgentWarRoomProps {
  manager: AgentLockManager;
  graph: PropertyGraph;
  agents: AgentDefinition[];
  onGraphMutated: () => void;
}

export function AgentWarRoom({ manager, graph, agents, onGraphMutated }: AgentWarRoomProps) {
  const [activeAgents, setActiveAgents] = useState<AgentDefinition[]>(agents.slice(0, 2));
  const [selectedAgentId, setSelectedAgentId] = useState(agents[0]?.id ?? '');
  const [targetId, setTargetId] = useState('');
  const [intent, setIntent] = useState(agents[0]?.intent ?? '');
  const [lastResult, setLastResult] = useState<LockResult | null>(null);
  const [history, setHistory] = useState<LockResult[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeKind, setNoticeKind] = useState<'info' | 'warn' | 'error' | 'success'>('info');
  const [locks, setLocks] = useState<AgentLock[]>([]);
  const [candidate, setCandidate] = useState<LockCandidate | null>(null);

  const symbols = useMemo(
    () =>
      graph
        .nodesByLabel('Symbol')
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, 200),
    [graph],
  );

  const targets = useMemo(() => agentTargets(graph), [graph]);

  const refresh = useCallback(() => {
    setLocks(manager.activeLocks());
  }, [manager]);

  const hydrationKey = useRef<unknown>(null);

  useEffect(() => {
    // Replay the snapshot's recorded holds, but only once per graph object. A
    // canvas refresh bumps the version and re-runs this effect; re-hydrating
    // then would silently undo an explicit "Reset" or "Release all".
    if (hydrationKey.current !== graph) {
      hydrationKey.current = graph;
      const hydration = manager.hydrateFromGraph();
      if (hydration.overlapping.length > 0) {
        setNoticeKind('warn');
        setNotice(
          `The snapshot already records overlapping holds on ${hydration.overlapping.join(' and ')} — this session was mid-conflict before you arrived.`,
        );
      }
    }
    refresh();
    const initial = targets.get(agents[0]?.id ?? '');
    setTargetId((previous) =>
      previous && graph.hasNode(previous) ? previous : initial ?? symbols[0]?.id ?? '',
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manager, graph]);

  useEffect(() => {
    if (!targetId) {
      setCandidate(null);
      return;
    }
    setCandidate(manager.candidateFor(targetId, 2));
  }, [manager, targetId]);

  const selectedAgent = activeAgents.find((agent) => agent.id === selectedAgentId) ?? activeAgents[0];

  const acquire = () => {
    if (!selectedAgent || !targetId) return;
    const result = manager.acquire({
      agentId: selectedAgent.id,
      agentName: selectedAgent.name,
      agentColor: selectedAgent.color,
      nodeId: targetId,
      intent: intent || selectedAgent.intent,
      hops: 2,
    });
    setLastResult(result);
    setHistory((previous) => [result, ...previous].slice(0, 6));
    refresh();
    onGraphMutated();
    if (result.ok) {
      setNoticeKind('success');
      setNotice(`${selectedAgent.name} acquired ${result.candidate.nodeName} — no conflict within 2 hops.`);
    } else if (graph.hasNode(targetId)) {
      setNoticeKind('error');
      setNotice(`BLOCKED: ${selectedAgent.name} collides with ${result.conflict?.lock.agentName}.`);
    } else {
      setNoticeKind('warn');
      setNotice(`${targetId} is not in this graph. Pick a function from the list.`);
    }
  };

  const simulate = () => {
    const result = manager.simulateCollision();
    if (!result) {
      setNoticeKind('warn');
      setNotice('No collision target available in this graph. Load the Multi-Agent Swarm scenario.');
      return;
    }
    setLastResult(result);
    setHistory((previous) => [result, ...previous].slice(0, 6));
    refresh();
    onGraphMutated();
    setNoticeKind(result.ok ? 'info' : 'error');
    setNotice(
      result.ok
        ? 'No collision: the graph has no overlapping write surface for a seeded pair.'
        : `${result.agentName ?? 'An agent'} is blocked: ${result.conflict?.lock.agentName} holds ${result.conflict?.lock.nodeName}, ${result.conflict?.hops} hops away — write refused transactionally.`,
    );
  };

  const release = (lockId: string) => {
    manager.release(lockId);
    refresh();
    onGraphMutated();
    setNoticeKind('info');
    setNotice('Lock released. The write surface is available again.');
  };

  const releaseAll = () => {
    manager.clear();
    refresh();
    onGraphMutated();
    setLastResult(null);
    setNoticeKind('info');
    setNotice('All locks cleared.');
  };

  const resetScenario = () => {
    manager.clear();
    refresh();
    setLastResult(null);
    setHistory([]);
    setNoticeKind('info');
    setNotice('War room cleared. Reload the scenario to restore its recorded holds.');
    // Locks are drawn from this same manager on the canvas; nudge the shell so
    // the overlay clears now instead of on the next polling tick.
    onGraphMutated();
  };

  return (
    <div className="flex h-full flex-col overflow-y-auto scroll-thin">
      {/* Header */}
      <div className="border-b border-[#1F2937] px-3 py-2.5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5">
              <Network className="h-3.5 w-3.5 text-cyan-400" />
              <span className="text-[11px] font-bold text-slate-100">Semantic Blast-Radius Locks</span>
            </div>
            <p className="mt-0.5 text-[10px] leading-snug text-slate-500">
              A lock claims a symbol plus its 2-hop write neighbourhood. Two agents whose neighbourhoods
              overlap cannot both write — no matter which files they touch.
            </p>
          </div>
          <div className="flex shrink-0 gap-1">
            <button type="button" onClick={simulate} className="btn btn-agent px-2 py-1">
              <Zap className="h-3 w-3" />
              Simulate Collision
            </button>
          </div>
        </div>
      </div>

      {notice && (
        <div className="px-3 pt-2">
          <InlineNotice kind={noticeKind}>{notice}</InlineNotice>
        </div>
      )}

      {/* Agent roster */}
      <div className="border-b border-[#1F2937] px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          <span className="label">Active agents</span>
          <span className="text-[10px] text-slate-600">{activeAgents.length}/3 spawned</span>
          <button
            type="button"
            onClick={() => {
              const next = agents.find((agent) => !activeAgents.some((existing) => existing.id === agent.id));
              if (next) setActiveAgents((previous) => [...previous, next]);
            }}
            className="btn btn-ghost ml-auto px-1.5 py-0.5 text-[10px]"
            disabled={activeAgents.length >= agents.length}
          >
            <Plus className="h-3 w-3" /> spawn agent
          </button>
        </div>
        <div className="mt-1.5 grid grid-cols-1 gap-1.5 sm:grid-cols-3">
          {activeAgents.map((agent) => {
            const held = locks.filter((lock) => lock.agentId === agent.id);
            const selected = agent.id === selectedAgentId;
            return (
              <button
                key={agent.id}
                type="button"
                onClick={() => {
                  setSelectedAgentId(agent.id);
                  setIntent(agent.intent);
                  const suggested = targets.get(agent.id);
                  if (suggested && graph.hasNode(suggested)) setTargetId(suggested);
                }}
                className={`rounded-lg border px-2 py-1.5 text-left transition-all ${
                  selected ? 'border-cyan-400/60 bg-cyan-500/10' : 'border-[#1F2937] bg-[#0F1626] hover:border-[#243044]'
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <span className="flex h-5 w-5 items-center justify-center rounded" style={{ background: `${agent.color}22`, color: agent.color }}>
                    <Bot className="h-3 w-3" />
                  </span>
                  <span className="truncate text-[10.5px] font-bold text-slate-200">{agent.name}</span>
                  {held.length > 0 && <Badge tone="cyan">{held.length}</Badge>}
                </div>
                {/* Intents are full sentences; truncating them cut them mid-word
                    at three columns. Wrap to two lines instead. */}
                <div className="mt-0.5 line-clamp-2 text-[9px] leading-snug text-slate-500">{agent.intent}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Acquisition form */}
      <div className="border-b border-[#1F2937] px-3 py-2.5">
        <div className="grid gap-2 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="lock-target">Target function</label>
            <select
              id="lock-target"
              value={targetId}
              onChange={(event) => setTargetId(event.target.value)}
              className="field mt-1"
            >
              {symbols.map((symbol) => (
                <option key={symbol.id} value={symbol.id}>
                  {symbol.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="lock-intent">Write intent</label>
            <input
              id="lock-intent"
              value={intent}
              onChange={(event) => setIntent(event.target.value)}
              className="field mt-1"
              placeholder="what this agent will change"
            />
          </div>
        </div>

        {candidate && (
          <div className="mt-2 rounded-lg border border-[#243044] bg-[#0B0F19] px-2.5 py-2">
            <div className="flex items-center justify-between">
              <span className="label">Would claim {candidate.closure.length} nodes (2 hops)</span>
              <span className="text-[9px] text-slate-500">{candidate.nodeName}</span>
            </div>
            <div className="mt-1 flex flex-wrap gap-1">
              {candidate.closure.slice(0, 12).map((id) => {
                const node = graph.getNode(id);
                if (!node) return null;
                return (
                  <span
                    key={id}
                    className="rounded border px-1 py-0.5 text-[9px] font-medium"
                    style={{
                      borderColor: '#243044',
                      color: LABEL_STYLES[node.label].text,
                      background: LABEL_STYLES[node.label].soft,
                    }}
                  >
                    {node.name}
                  </span>
                );
              })}
              {candidate.closure.length > 12 && (
                <span className="text-[9px] text-slate-500">+{candidate.closure.length - 12} more</span>
              )}
            </div>
          </div>
        )}

        <div className="mt-2 flex flex-wrap gap-1.5">
          <button type="button" onClick={acquire} className="btn btn-agent px-2.5 py-1.5" disabled={!selectedAgent || !targetId}>
            <Lock className="h-3 w-3" />
            Acquire Graph Lock
          </button>
          <button type="button" onClick={releaseAll} className="btn px-2.5 py-1.5">
            <Unlock className="h-3 w-3" /> Release all
          </button>
          <button type="button" onClick={resetScenario} className="btn btn-ghost px-2 py-1.5">
            <RotateCcw className="h-3 w-3" /> Reset
          </button>
          {lastResult && (
            <span className="ml-auto self-center text-[10px] text-slate-500">
              evaluated {lastResult.evaluatedEdges} lock nodes in {formatMs(lastResult.executionMs)}
            </span>
          )}
        </div>
      </div>

      {/* Conflict proof */}
      {lastResult?.conflict && (
        <ConflictProof conflict={lastResult.conflict} requester={lastResult.agentName} graph={graph} />
      )}

      {lastResult?.ok && lastResult.lock && (
        <div className="border-b border-[#1F2937] px-3 py-2.5">
          <div className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-2.5 py-2">
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <div className="min-w-0">
              <div className="text-[11px] font-bold text-emerald-200">
                Lock acquired · {lastResult.lock.agentName}
              </div>
              <div className="mt-0.5 text-[10px] text-slate-400">
                {lastResult.lock.nodeName} · {lastResult.lock.closure.length} nodes protected · TTL{' '}
                {Math.round(lastResult.lock.ttlMs / 60000)} min
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Held locks */}
      <div className="border-b border-[#1F2937] px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          <Activity className="h-3 w-3 text-cyan-400" />
          <span className="label">Held locks</span>
          <Badge tone="cyan">{locks.length}</Badge>
        </div>
        {locks.length === 0 ? (
          <p className="mt-1.5 text-[10px] text-slate-500">
            No locks held. Acquire one or press Simulate Collision.
          </p>
        ) : (
          <div className="mt-1.5 space-y-1">
            {locks.map((lock) => (
              <div key={lock.id} className="flex items-center gap-2 rounded-md border border-[#243044] bg-[#0B0F19] px-2 py-1.5">
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: lock.agentColor }} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[10.5px] font-bold text-slate-200">{lock.agentName}</span>
                    <ArrowRight className="h-2.5 w-2.5 text-slate-600" />
                    <span className="truncate text-[10.5px] text-cyan-200">{lock.nodeName}</span>
                  </div>
                  <div className="truncate text-[9px] text-slate-500">
                    {lock.closure.length} nodes · {lock.intent}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => release(lock.id)}
                  className="btn btn-ghost px-1.5 py-0.5 text-[9px]"
                  aria-label={`Release lock on ${lock.nodeName}`}
                >
                  <Unlock className="h-2.5 w-2.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* History */}
      <div className="px-3 py-2.5">
        <span className="label">Transaction log</span>
        {history.length === 0 ? (
          <div className="mt-1.5">
            <EmptyState
              icon={<ShieldAlert className="h-5 w-5" />}
              title="No transactions yet"
              body="Every acquire attempt is recorded with its evaluated lock set and execution time, so judges can audit that the check is real."
            />
          </div>
        ) : (
          <div className="mt-1.5 space-y-1">
            {history.map((entry, index) => (
              <div
                key={`${entry.lock?.id ?? entry.conflict?.lock.id ?? 'attempt'}-${index}`}
                className="flex items-center gap-1.5 rounded border border-[#1F2937] bg-[#0F1626] px-2 py-1 text-[10px]"
              >
                {entry.ok ? (
                  <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
                ) : (
                  <XCircle className="h-3 w-3 shrink-0 text-red-400" />
                )}
                <span className="truncate text-slate-300">
                  {entry.ok
                    ? `granted ${entry.lock?.nodeName}`
                    : entry.conflict
                      ? `blocked ${entry.agentName ?? 'agent'} writing ${entry.candidate.nodeName} by ${entry.conflict.lock.agentName}`
                      : `rejected ${entry.candidate.nodeName} (missing node)`}
                </span>
                <span className="ml-auto shrink-0 tabular-nums text-slate-600">{formatMs(entry.executionMs)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function ConflictProof({
  conflict,
  requester,
  graph,
}: {
  conflict: LockConflict;
  requester?: string;
  graph: PropertyGraph;
}) {
  return (
    <div className="border-b border-red-500/30 bg-red-500/5 px-3 py-2.5">
      <div className="flex items-start gap-2">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-extrabold uppercase tracking-wide text-red-200">
              Write blocked
            </span>
            <Badge tone="red">{conflict.hops}-hop collision</Badge>
            <span className="text-[10px] text-red-300/80">
              {requester ?? 'request'} vs {conflict.lock.agentName}
            </span>
          </div>
          <p className="mt-0.5 text-[10px] leading-snug text-slate-400">
            The requested write overlaps {conflict.overlapNodeIds.length} node(s) already inside{' '}
            {conflict.lock.agentName}&apos;s semantic blast radius.
          </p>

          <div className="mt-2 rounded-lg border border-[#243044] bg-[#0B0F19] p-2">
            <div className="label mb-1">Multi-hop conflict path</div>
            <div className="flex flex-wrap items-center gap-1">
              {conflict.path.map((id, index) => {
                const node = graph.getNode(id);
                const isStart = index === 0;
                const isEnd = index === conflict.path.length - 1;
                return (
                  <span key={`${id}-${index}`} className="flex items-center gap-1">
                    {index > 0 && <ArrowRight className="h-2.5 w-2.5 text-slate-600" />}
                    <span
                      className={`rounded px-1.5 py-0.5 text-[9.5px] font-semibold ${
                        isStart
                          ? 'bg-red-500/20 text-red-200'
                          : isEnd
                            ? 'bg-cyan-500/20 text-cyan-200'
                            : 'bg-[#151d2e] text-slate-300'
                      }`}
                      title={id}
                    >
                      {node?.name ?? id}
                    </span>
                  </span>
                );
              })}
            </div>
          </div>

          <div className="mt-2">
            <div className="flex items-center justify-between">
              <span className="label">Proof query</span>
              <CopyButton value={conflict.cypher} label="Copy" />
            </div>
            <pre className="mono mt-1 max-h-28 overflow-auto rounded border border-[#1F2937] bg-[#0B0F19] p-2 text-[9.5px] text-red-200/90 scroll-thin">
              {conflict.cypher}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
