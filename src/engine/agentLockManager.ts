import type {
  AgentDefinition,
  AgentLock,
  EdgeType,
  GraphSnapshot,
  LockCandidate,
  LockConflict,
  LockResult,
} from '@/types/graph';
import { PropertyGraph } from './propertyGraph';

export const DEFAULT_LOCK_TTL_MS = 15 * 60 * 1000;

/**
 * Relationships that represent real code coupling. Policy edges (GOVERNS,
 * FORBIDS_DEPENDENCY) and lock edges are excluded: they create graph proximity
 * without any shared runtime behaviour, so they must not inflate a collision.
 */
const COUPLING_TYPES = new Set<EdgeType>([
  'CALLS',
  'IMPORTS',
  'DEFINES',
  'EXPOSES',
  'DEPENDS_ON',
  'HAS_VULNERABILITY',
  'AFFECTS',
]);

/**
 * The roster is shared by every scenario, but the demo graphs do not share a
 * file layout: `handleStripeWebhook` only exists on FinCore, `beginCheckout`
 * and `commitLedger` only on the swarm. A `defaultTargetId` is therefore a hint,
 * resolved per graph by {@link agentTarget} rather than a promise.
 */
export const DEFAULT_AGENTS: AgentDefinition[] = [
  {
    id: 'agent:security',
    name: 'Agent-Security',
    color: '#EF4444',
    intent: 'Harden the fraud-review and webhook surface',
    defaultTargetId: 'sym:handleStripeWebhook',
  },
  {
    id: 'agent:payments',
    name: 'Agent-Payments',
    color: '#06B6D4',
    intent: 'Add idempotency keys to checkout',
    defaultTargetId: 'sym:beginCheckout',
  },
  {
    id: 'agent:ledger',
    name: 'Agent-Ledger',
    color: '#F59E0B',
    intent: 'Migrate double-entry invariants',
    defaultTargetId: 'sym:commitLedger',
  },
];

/**
 * Resolve the symbol each agent should claim on *this* graph.
 *
 * The roster is shared across scenarios but the graphs are not: `handleStripeWebhook`
 * only exists on FinCore, `beginCheckout`/`commitLedger` only on the swarm. A
 * declared target wins when it exists; the remaining agents then take the
 * highest-criticality symbols that no other agent already claimed, so two agents
 * never open on the same node by accident.
 *
 * Without this, opening the War Room on a scenario that lacked `handleStripeWebhook`
 * left the target picker pointing at an id that was not in the graph: "Acquire
 * Graph Lock" failed and the notice read "collides with undefined".
 */
export function agentTargets(graph: PropertyGraph): Map<string, string> {
  const resolved = new Map<string, string>();
  const claimed = new Set<string>();

  // Pass 1 — honour every declared target that actually exists on this graph.
  for (const agent of DEFAULT_AGENTS) {
    if (agent.defaultTargetId && graph.hasNode(agent.defaultTargetId)) {
      resolved.set(agent.id, agent.defaultTargetId);
      claimed.add(agent.defaultTargetId);
    }
  }

  // Pass 2 — rank the remaining symbols once, then hand them out in roster order.
  const ranked = graph
    .nodesByLabel('Symbol')
    .filter((node) => node.properties.kind !== 'endpoint' && node.properties.public !== true)
    .filter((node) => !claimed.has(node.id))
    .sort(
      (a, b) => graph.nodeCriticality(b) - graph.nodeCriticality(a) || a.name.localeCompare(b.name),
    );

  let cursor = 0;
  for (const agent of DEFAULT_AGENTS) {
    if (resolved.has(agent.id)) continue;
    const fallback = ranked[cursor] ?? ranked[ranked.length - 1];
    cursor += 1;
    if (fallback) {
      resolved.set(agent.id, fallback.id);
      claimed.add(fallback.id);
    }
  }

  return resolved;
}

/** Single-agent convenience wrapper over {@link agentTargets}. */
export function agentTarget(agent: AgentDefinition, graph: PropertyGraph): string {
  return agentTargets(graph).get(agent.id) ?? graph.nodes[0]?.id ?? '';
}

interface LockRecord {
  lock: AgentLock;
  expiresAt: number;
}

/**
 * Transactional multi-agent semantic lock coordinator.
 *
 * A lock is not a file lock: it claims a symbol *and its two-hop semantic
 * neighbourhood* in both directions. Two agents writing symbols that are
 * mutually reachable through the call/import graph will collide even if the
 * files never overlap — which is exactly the failure mode that makes parallel
 * coding agents produce silently broken merges.
 */
export class AgentLockManager {
  private graph: PropertyGraph;
  private locks = new Map<string, LockRecord>();
  private clock: () => number;
  /** Recorded holds are replayed at most once per manager instance. */
  private hydrated = false;

  constructor(
    snapshot: GraphSnapshot | PropertyGraph,
    options: { clock?: () => number } = {},
  ) {
    this.graph = snapshot instanceof PropertyGraph ? snapshot : new PropertyGraph(snapshot);
    this.clock = options.clock ?? (() => Date.now());
  }

  setGraph(snapshot: GraphSnapshot | PropertyGraph): void {
    this.graph = snapshot instanceof PropertyGraph ? snapshot : new PropertyGraph(snapshot);
    // A new graph means the recorded holds describe a different session.
    this.hydrated = false;
  }

  getGraph(): PropertyGraph {
    return this.graph;
  }

  /** Active (non-expired) locks, sorted by acquisition time. */
  activeLocks(): AgentLock[] {
    this.sweep();
    return [...this.locks.values()]
      .map((record) => record.lock)
      .sort((a, b) => a.acquiredAt - b.acquiredAt);
  }

  getLock(lockId: string): AgentLock | undefined {
    this.sweep();
    return this.locks.get(lockId)?.lock;
  }

  locksForAgent(agentId: string): AgentLock[] {
    return this.activeLocks().filter((lock) => lock.agentId === agentId);
  }

  /** Node ids an agent would be allowed to write after acquiring this lock. */
  candidateFor(nodeId: string, hops = 2): LockCandidate {
    const node = this.graph.getNode(nodeId);
    const clamped = clampHops(hops);
    return {
      nodeId,
      nodeName: node?.name ?? nodeId,
      hops: clamped,
      closure: couplingClosure(this.graph, nodeId, clamped),
    };
  }

  /**
   * Attempt to acquire a lock. This is the transactional core: it never
   * mutates state when a conflict is found, so the caller can retry safely.
   */
  acquire(input: {
    agentId: string;
    agentName: string;
    agentColor: string;
    nodeId: string;
    intent: string;
    hops?: number;
    ttlMs?: number;
  }): LockResult {
    const started = now();
    const hops = clampHops(input.hops ?? 2);
    const candidate = this.candidateFor(input.nodeId, hops);
    if (!this.graph.hasNode(input.nodeId)) {
      return {
        ok: false,
        candidate,
        agentName: input.agentName,
        evaluatedEdges: this.graph.edgeCount,
        executionMs: round(now() - started),
        conflict: undefined,
      };
    }

    this.sweep();
    const candidateSet = new Set(candidate.closure);
    let evaluatedEdges = 0;

    for (const record of this.locks.values()) {
      evaluatedEdges += record.lock.closure.length;
      const overlap = record.lock.closure.filter((id) => candidateSet.has(id));
      if (!overlap.length) continue;

      // Re-acquiring your own node is idempotent.
      if (record.lock.agentId === input.agentId && record.lock.nodeId === input.nodeId) {
        return {
          ok: true,
          lock: record.lock,
          candidate,
          agentName: input.agentName,
          evaluatedEdges,
          executionMs: round(now() - started),
        };
      }

      const conflict = this.buildConflict(record.lock, candidate, overlap);
      return {
        ok: false,
        candidate,
        conflict,
        agentName: input.agentName,
        evaluatedEdges,
        executionMs: round(now() - started),
      };
    }

    const lock: AgentLock = {
      id: `lock:${input.agentId}:${input.nodeId}:${this.clock()}`,
      agentId: input.agentId,
      agentName: input.agentName,
      agentColor: input.agentColor,
      nodeId: input.nodeId,
      nodeName: candidate.nodeName,
      acquiredAt: this.clock(),
      ttlMs: input.ttlMs ?? DEFAULT_LOCK_TTL_MS,
      closure: candidate.closure,
      intent: input.intent,
    };
    this.locks.set(lock.id, {
      lock,
      expiresAt: lock.acquiredAt + lock.ttlMs,
    });

    return {
      ok: true,
      lock,
      candidate,
      agentName: input.agentName,
      evaluatedEdges,
      executionMs: round(now() - started),
    };
  }

  release(lockId: string): boolean {
    return this.locks.delete(lockId);
  }

  releaseAgent(agentId: string): number {
    let released = 0;
    for (const [id, record] of [...this.locks.entries()]) {
      if (record.lock.agentId === agentId) {
        this.locks.delete(id);
        released += 1;
      }
    }
    return released;
  }

  clear(): void {
    this.locks.clear();
  }

  /**
   * Replay the snapshot's recorded `HOLDS_LOCK` edges as live locks.
   *
   * A recorded hold is a fact of the snapshot, not a new request, so it is
   * inserted directly rather than negotiated. The Swarm graph declares two holds
   * whose write surfaces already overlap — that is not a bug to paper over, it is
   * the snapshot telling us the session is *already* mid-conflict. The overlapping
   * lock names are returned so the panel can say so, instead of silently showing a
   * tidy list that hides the contradiction.
   *
   * Calling it twice is a no-op.
   */
  hydrateFromGraph(): { added: number; overlapping: string[] } {
    // Once a session has been hydrated, its holds are the live state. Replaying
    // them again after the user pressed "Reset" or "Release all" would restore
    // what they just removed, so later calls only re-report the overlap.
    if (this.hydrated) {
      return { added: 0, overlapping: this.overlappingHoldNames() };
    }
    this.hydrated = true;

    let added = 0;
    const base = this.clock();

    for (const edge of this.graph.edges) {
      if (edge.type !== 'HOLDS_LOCK') continue;
      const agent = this.graph.getNode(edge.from);
      const symbol = this.graph.getNode(edge.to);
      if (!agent || !symbol) continue;

      const alreadyHeld = [...this.locks.values()].some(
        (record) => record.lock.agentId === edge.from && record.lock.nodeId === edge.to,
      );
      if (alreadyHeld) continue;

      const ttlMs =
        typeof edge.properties.ttlMs === 'number'
          ? edge.properties.ttlMs
          : DEFAULT_LOCK_TTL_MS;
      const acquiredAt = base + added;
      const lock: AgentLock = {
        id: `lock:${edge.from}:${edge.to}:${acquiredAt}`,
        agentId: edge.from,
        agentName:
          typeof agent.properties.agent === 'string' ? agent.properties.agent : agent.name,
        agentColor: typeof agent.properties.color === 'string' ? agent.properties.color : '#06B6D4',
        nodeId: edge.to,
        nodeName: symbol.name,
        acquiredAt,
        ttlMs,
        closure: couplingClosure(this.graph, edge.to, 2),
        intent:
          typeof edge.properties.intent === 'string'
            ? edge.properties.intent
            : typeof agent.properties.intent === 'string'
              ? agent.properties.intent
              : '',
      };
      this.locks.set(lock.id, { lock, expiresAt: acquiredAt + ttlMs });
      added += 1;
    }

    return { added, overlapping: this.overlappingHoldNames() };
  }

  /** Names of recorded holds whose surfaces intersect another live hold. */
  private overlappingHoldNames(): string[] {
    const locks = [...this.locks.values()].map((record) => record.lock);
    const names = new Set<string>();
    for (let i = 0; i < locks.length; i += 1) {
      for (let j = i + 1; j < locks.length; j += 1) {
        if (locks[i].closure.some((id) => locks[j].closure.includes(id))) {
          names.add(locks[i].nodeName);
          names.add(locks[j].nodeName);
        }
      }
    }
    return [...names];
  }

  /**
   * Deterministic 1-click collision built from the demo's own recorded holds.
   *
   * When the graph already records holds, the collision is a *new* write from a
   * different agent that lands inside one of those closures. When it does not,
   * the canonical two-agent hand-off is synthesised so the button always
   * demonstrates a real blocked write.
   */
  simulateCollision(): LockResult | null {
    this.sweep();
    if (this.locks.size > 0) {
      const blocked = this.findBlockedWrite();
      if (blocked) return blocked;
    }

    const scenario = seededCollisionPair(this.graph);
    if (!scenario) return null;
    for (const nodeId of scenario.setup) {
      this.acquire({
        agentId: scenario.holder.id,
        agentName: scenario.holder.name,
        agentColor: scenario.holder.color,
        nodeId,
        intent: scenario.holder.intent,
      });
    }

    // Now that a hold exists, let the shared resolver choose the blocked write:
    // it prefers the requester's own declared beat over an arbitrary symbol.
    const blocked = this.findBlockedWrite();
    if (blocked) return blocked;

    return this.acquire({
      agentId: scenario.requester.id,
      agentName: scenario.requester.name,
      agentColor: scenario.requester.color,
      nodeId: scenario.target,
      intent: `${scenario.requester.intent} (simulated concurrent write)`,
    });
  }

  /**
   * Find a write that is genuinely blocked, preferring a multi-hop proof.
   *
   * Enumerates every (agent, symbol) pair and keeps the ones whose neighbourhood
   * intersects a lock held by *someone else* at two to four hops. An agent's own
   * declared beat wins over an arbitrary symbol, because "Agent-Security tried to
   * write the webhook it owns" is the situation the feature is about. Then the
   * shortest blocked distance wins, then the higher-criticality write. Zero- and
   * one-hop hits are discarded: writing the same node another agent already holds
   * proves nothing about the hidden coupling this feature exists to show.
   */
  private findBlockedWrite(): LockResult | null {
    const symbols = this.graph
      .nodesByLabel('Symbol')
      .filter((node) => node.properties.kind !== 'endpoint' && node.properties.public !== true);
    const beats = agentTargets(this.graph);

    const best = {
      agent: null as AgentDefinition | null,
      target: null as string | null,
      ownBeat: false,
      hops: Infinity,
      risk: -Infinity,
    };

    for (const agent of DEFAULT_AGENTS) {
      const beatId = beats.get(agent.id);
      for (const node of symbols) {
        const closure = couplingClosure(this.graph, node.id, 2);
        if (!this.conflictsFor(agent.id, closure)) continue;

        const hops = this.shortestSemanticHops(node.id);
        if (hops < 2 || hops > 4) continue;

        const ownBeat = node.id === beatId;
        const risk = this.graph.nodeCriticality(node);
        const better =
          (ownBeat && !best.ownBeat) ||
          (ownBeat === best.ownBeat &&
            (hops < best.hops || (hops === best.hops && risk > best.risk)));
        if (better) {
          best.agent = agent;
          best.target = node.id;
          best.ownBeat = ownBeat;
          best.hops = hops;
          best.risk = risk;
        }
      }
    }

    if (!best.agent || !best.target) return null;
    const agent = best.agent;
    return this.acquire({
      agentId: agent.id,
      agentName: agent.name,
      agentColor: agent.color,
      nodeId: best.target,
      intent: `${agent.intent} (simulated concurrent write)`,
    });
  }
  /** Shortest coupling distance from `nodeId` to any foreign-held lock target. */
  private shortestSemanticHops(nodeId: string): number {
    let shortest = Number.POSITIVE_INFINITY;
    for (const record of this.locks.values()) {
      const path = this.semanticPath(record.lock.nodeId, nodeId, 6);
      if (!path) continue;
      shortest = Math.min(shortest, path.length - 1);
    }
    return shortest;
  }

  /** First foreign-held lock whose closure intersects `closure`, if any. */
  private conflictsFor(
    agentId: string,
    closure: string[],
  ): { nodeId: string; overlap: string[] } | null {
    const wanted = new Set(closure);
    for (const record of this.locks.values()) {
      if (record.lock.agentId === agentId) continue;
      const overlap = record.lock.closure.filter((id) => wanted.has(id));
      if (overlap.length) return { nodeId: record.lock.nodeId, overlap };
    }
    return null;
  }

  /** A node just outside the held neighbourhood but within collision range. */
  findCollisionTarget(lock: AgentLock): string | null {
    const near = new Set(couplingClosure(this.graph, lock.nodeId, 4));
    const candidates = [...near].filter((id) => {
      if (lock.closure.includes(id)) return false;
      const node = this.graph.getNode(id);
      return node ? node.label === 'Symbol' : false;
    });
    if (!candidates.length) return null;
    const scored = candidates
      .map((id) => ({
        id,
        distance: this.semanticPath(lock.nodeId, id, 8)?.length ?? 99,
        risk: this.graph.nodeCriticality(this.graph.getNode(id)!),
      }))
      .filter((entry) => entry.distance >= 3 && entry.distance <= 4)
      .sort((a, b) => a.distance - b.distance || b.risk - a.risk);
    return scored[0]?.id ?? null;
  }

  /* ---------------------------------------------------------------- */
  /* Conflict proof                                                   */
  /* ---------------------------------------------------------------- */

  private buildConflict(
    held: AgentLock,
    candidate: LockCandidate,
    overlap: string[],
  ): LockConflict {
    // Prove the collision on the union of both semantic neighbourhoods using
    // an undirected walk, so the path is readable even when the relationship
    // direction flips between CALLS (downstream) and IMPORTS.
    const path = this.semanticPath(held.nodeId, candidate.nodeId) ?? [held.nodeId, ...overlap, candidate.nodeId];
    const uniquePath = dedupePath(path);
    return {
      lock: held,
      path: uniquePath,
      pathNames: uniquePath.map((id) => this.graph.getNode(id)?.name ?? id),
      overlapNodeIds: overlap,
      hops: Math.max(0, uniquePath.length - 1),
      cypher: conflictQuery(held.nodeId, candidate.nodeId),
    };
  }

  /** Shortest undirected path across code-coupling relationships only. */
  semanticPath(fromId: string, toId: string, maxHops = 8): string[] | null {
    if (fromId === toId) return [fromId];
    const queue: Array<{ id: string; path: string[] }> = [{ id: fromId, path: [fromId] }];
    const seen = new Set<string>([fromId]);
    while (queue.length) {
      const current = queue.shift()!;
      if (current.path.length > maxHops + 1) continue;
      const neighbours = [
        ...this.graph
          .outEdges(current.id)
          .filter((edge) => COUPLING_TYPES.has(edge.type))
          .map((edge) => edge.to),
        ...this.graph
          .inEdges(current.id)
          .filter((edge) => COUPLING_TYPES.has(edge.type))
          .map((edge) => edge.from),
      ];
      for (const next of neighbours) {
        if (seen.has(next)) continue;
        const path = [...current.path, next];
        if (next === toId) return path;
        seen.add(next);
        queue.push({ id: next, path });
      }
    }
    return null;
  }

  private sweep(): void {
    const now = this.clock();
    for (const [id, record] of [...this.locks.entries()]) {
      if (record.expiresAt <= now) this.locks.delete(id);
    }
  }
}

function clampHops(hops: number): number {
  if (!Number.isFinite(hops) || hops < 1) return 2;
  return Math.min(4, Math.round(hops));
}

/**
 * Undirected closure over code-coupling relationships only. Policy edges are
 * excluded so an ADR never enlarges an agent's write footprint.
 */
function couplingClosure(graph: PropertyGraph, nodeId: string, hops: number): string[] {
  if (!graph.hasNode(nodeId) || hops < 1) return [nodeId];
  const seen = new Set<string>([nodeId]);
  let frontier = [nodeId];
  for (let hop = 0; hop < hops; hop += 1) {
    const next: string[] = [];
    for (const id of frontier) {
      const neighbours = [
        ...graph
          .outEdges(id)
          .filter((edge) => COUPLING_TYPES.has(edge.type))
          .map((edge) => edge.to),
        ...graph
          .inEdges(id)
          .filter((edge) => COUPLING_TYPES.has(edge.type))
          .map((edge) => edge.from),
      ];
      for (const neighbour of neighbours) {
        if (seen.has(neighbour)) continue;
        seen.add(neighbour);
        next.push(neighbour);
      }
    }
    frontier = next;
    if (!frontier.length) break;
  }
  return [...seen];
}

/**
 * Canonical seeded collision: hold the highest-fan-in symbol, then request a
 * write two hops away whose own semantic neighbourhood still overlaps the
 * hold. The write is blocked and the proof shows a real multi-hop path.
 */
function seededCollisionPair(graph: PropertyGraph): {
  holder: AgentDefinition;
  requester: AgentDefinition;
  setup: string[];
  target: string;
} | null {
  const ranked = graph.bottleneckRanking(10).filter((entry) => entry.label === 'Symbol');
  const symbols = graph
    .nodesByLabel('Symbol')
    .filter((node) => node.properties.kind !== 'endpoint' && node.properties.public !== true);
  const distance = (fromId: string, toId: string): number => {
    const path = semanticPathIn(graph, fromId, toId, 6);
    return path ? path.length - 1 : Number.POSITIVE_INFINITY;
  };

  for (const hub of ranked) {
    const heldClosure = new Set(couplingClosure(graph, hub.id, 2));
    const candidates = symbols
      .filter((node) => node.id !== hub.id && !heldClosure.has(node.id))
      .map((node) => ({ node, hops: distance(hub.id, node.id) }))
      .filter((entry) => entry.hops >= 2 && entry.hops <= 3)
      .filter((entry) =>
        couplingClosure(graph, entry.node.id, 2).some((id) => heldClosure.has(id)),
      )
      .sort(
        (a, b) =>
          a.hops - b.hops ||
          graph.nodeCriticality(b.node) - graph.nodeCriticality(a.node),
      );

    const target = candidates[0]?.node;
    if (!target) continue;

    // Assign the agent that actually owns the held symbol as the holder, and the
    // agent whose own beat is nearest the write as the requester. Falling back to
    // roster order told the wrong story: Agent-Security "holding commitLedger".
    const holder =
      DEFAULT_AGENTS.find((agent) => agent.defaultTargetId === hub.id) ??
      [...DEFAULT_AGENTS].sort(
        (a, b) =>
          distance(agentTarget(a, graph), hub.id) - distance(agentTarget(b, graph), hub.id),
      )[0] ??
      DEFAULT_AGENTS[0];
    const requester =
      [...DEFAULT_AGENTS]
        .filter((agent) => agent.id !== holder.id)
        .sort(
          (a, b) =>
            distance(agentTarget(a, graph), target.id) - distance(agentTarget(b, graph), target.id),
        )[0] ?? DEFAULT_AGENTS[1];

    return {
      holder,
      requester,
      setup: [hub.id],
      target: target.id,
    };
  }
  return null;
}

function semanticPathIn(
  graph: PropertyGraph,
  fromId: string,
  toId: string,
  maxHops: number,
): string[] | null {
  if (fromId === toId) return [fromId];
  const queue: Array<{ id: string; path: string[] }> = [{ id: fromId, path: [fromId] }];
  const seen = new Set<string>([fromId]);
  while (queue.length) {
    const current = queue.shift()!;
    if (current.path.length > maxHops + 1) continue;
    const neighbours = [
      ...graph.outEdges(current.id).map((edge) => edge.to),
      ...graph.inEdges(current.id).map((edge) => edge.from),
    ];
    for (const next of neighbours) {
      if (seen.has(next)) continue;
      const path = [...current.path, next];
      if (next === toId) return path;
      seen.add(next);
      queue.push({ id: next, path });
    }
  }
  return null;
}

function dedupePath(path: string[]): string[] {
  const out: string[] = [];
  for (const id of path) {
    if (out[out.length - 1] === id) continue;
    if (out.includes(id)) {
      // Collapse cycles while keeping the shortest readable route.
      const pivot = out.indexOf(id);
      out.splice(pivot + 1);
      continue;
    }
    out.push(id);
  }
  return out;
}

export function conflictQuery(heldNodeId: string, requestedNodeId: string): string {
  return [
    `MATCH (held) WHERE held.id = "${heldNodeId}"`,
    `MATCH (requested) WHERE requested.id = "${requestedNodeId}"`,
    `MATCH p = shortestPath((held)-[*1..4]-(requested))`,
    `RETURN [n IN nodes(p) | n.name] AS conflictPath, length(p) AS hops,`,
    `       [r IN relationships(p) | type(r)] AS trail`,
  ].join('\n');
}

function now(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function round(value: number): number {
  return Math.max(0, Math.round(value * 100) / 100);
}
