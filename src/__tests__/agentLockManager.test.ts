import { describe, expect, it } from 'vitest';
import { AgentLockManager, DEFAULT_AGENTS, agentTargets, conflictQuery } from '@/engine/agentLockManager';
import { GovernanceAuditor } from '@/engine/adrAndCveAuditor';
import { PropertyGraph } from '@/engine/propertyGraph';
import { getScenario, cloneSnapshot } from '@/data/demoScenarios';
import { AgentDefinition } from '@/types/graph';

const swarm = () => new AgentLockManager(getScenario('swarm').graph);
const fincore = () => getScenario('fincore').graph;

const agent = (index: number) => DEFAULT_AGENTS[index];

function request(
  target: string,
  definition: AgentDefinition = agent(0),
  overrides: Partial<Parameters<AgentLockManager['acquire']>[0]> = {},
) {
  return {
    agentId: definition.id,
    agentName: definition.name,
    agentColor: definition.color,
    nodeId: target,
    intent: definition.intent,
    ...overrides,
  };
}

describe('AgentLockManager — acquisition', () => {
  it('acquires a lock and exposes its semantic closure', () => {
    const manager = swarm();
    const result = manager.acquire(request('sym:sendFraudAlert'));

    expect(result.ok).toBe(true);
    expect(result.lock?.nodeName).toBe('sendFraudAlert');
    expect(result.lock?.ttlMs).toBe(15 * 60 * 1000);
    expect(result.candidate.closure).toContain('sym:sendFraudAlert');
    expect(result.candidate.closure).toContain('sym:reverseLedger');
    expect(result.candidate.closure).not.toContain('sym:applyDiscounts');
    expect(manager.activeLocks()).toHaveLength(1);
  });

  it('locks both directions: calling and being called counts as coupling', () => {
    const manager = swarm();
    const result = manager.acquire(request('sym:commitLedger'));
    expect(result.candidate.closure).toEqual(
      expect.arrayContaining([
        'sym:beginCheckout',
        'sym:authorizeCard',
        'sym:reverseLedger',
        'sym:sendReceipt',
        'file:services/ledger.ts',
      ]),
    );
  });

  it('excludes policy edges from the lock footprint', () => {
    const manager = new AgentLockManager(fincore());
    const result = manager.acquire(request('sym:authorizePayment'));
    expect(result.candidate.closure).not.toContain('adr:ADR-004');
    expect(result.candidate.closure).toContain('sym:signPayload');
  });

  it('rejects a lock on a node that does not exist', () => {
    const manager = swarm();
    const result = manager.acquire(request('sym:nope'));
    expect(result.ok).toBe(false);
    expect(result.lock).toBeUndefined();
    expect(result.conflict).toBeUndefined();
    expect(manager.activeLocks()).toHaveLength(0);
  });

  it('clamps hops into the supported 1–4 range', () => {
    const manager = swarm();
    expect(manager.candidateFor('sym:commitLedger', 0).hops).toBe(2);
    expect(manager.acquire(request('sym:commitLedger', agent(0), { hops: 99 })).candidate.hops).toBe(4);
  });
});

describe('AgentLockManager — conflict proof', () => {
  it('blocks a write whose neighbourhood overlaps a held lock, with a multi-hop proof', () => {
    const manager = swarm();
    expect(manager.acquire(request('sym:sendFraudAlert')).ok).toBe(true);

    const blocked = manager.acquire(request('sym:commitLedger', agent(1)));
    expect(blocked.ok).toBe(false);
    expect(blocked.lock).toBeUndefined();
    expect(blocked.conflict?.lock.nodeName).toBe('sendFraudAlert');
    expect(blocked.conflict!.hops).toBeGreaterThanOrEqual(2);
    expect(blocked.conflict!.path[0]).toBe('sym:sendFraudAlert');
    expect(blocked.conflict!.path[blocked.conflict!.path.length - 1]).toBe('sym:commitLedger');
    expect(blocked.conflict!.pathNames).toContain('reverseLedger');
    expect(blocked.conflict!.overlapNodeIds.length).toBeGreaterThan(0);
  });

  it('is transactional: a rejected acquire leaves state untouched', () => {
    const manager = swarm();
    manager.acquire(request('sym:sendFraudAlert'));
    const before = manager.activeLocks();

    const blocked = manager.acquire(request('sym:commitLedger', agent(1)));
    expect(blocked.ok).toBe(false);
    expect(manager.activeLocks().map((lock) => lock.id)).toEqual(before.map((lock) => lock.id));
    expect(manager.locksForAgent(agent(1).id)).toEqual([]);
  });

  it('allows a write outside the held neighbourhood', () => {
    const manager = swarm();
    manager.acquire(request('sym:applyDiscounts'));
    // sendFraudAlert sits on the notification side of the graph; its two-hop
    // coupling closure is disjoint from the pricing hold.
    const allowed = manager.acquire(request('sym:sendFraudAlert', agent(1)));
    expect(allowed.ok).toBe(true);
    expect(manager.activeLocks()).toHaveLength(2);
  });

  it('treats re-acquiring your own node as idempotent', () => {
    const manager = swarm();
    const first = manager.acquire(request('sym:beginCheckout'));
    const again = manager.acquire(request('sym:beginCheckout'));
    expect(again.ok).toBe(true);
    expect(again.lock?.id).toBe(first.lock?.id);
    expect(manager.activeLocks()).toHaveLength(1);
  });

  it('emits a runnable Cypher proof for the collision', () => {
    const manager = swarm();
    manager.acquire(request('sym:sendFraudAlert'));
    const blocked = manager.acquire(request('sym:commitLedger', agent(1)));
    const query = blocked.conflict!.cypher;

    expect(query).toContain('shortestPath');
    expect(query).toContain('sym:sendFraudAlert');
    expect(query).toContain('sym:commitLedger');
    expect(conflictQuery('a', 'b')).toContain('MATCH p = shortestPath');
  });
});

describe('AgentLockManager — expiry and release', () => {
  it('expires locks by TTL against the injected clock', () => {
    let clock = 1_000;
    const manager = new AgentLockManager(getScenario('swarm').graph, { clock: () => clock });
    manager.acquire(request('sym:sendFraudAlert', agent(0), { ttlMs: 100 }));
    expect(manager.activeLocks()).toHaveLength(1);

    clock += 50;
    expect(manager.activeLocks()).toHaveLength(1);

    clock += 60;
    expect(manager.activeLocks()).toHaveLength(0);

    const freed = manager.acquire(request('sym:commitLedger', agent(1)));
    expect(freed.ok).toBe(true);
  });

  it('releases a single lock and all locks for an agent', () => {
    const manager = swarm();
    const first = manager.acquire(request('sym:sendReceipt'));
    const second = manager.acquire(request('sym:applyDiscounts', agent(0), { hops: 1 }));

    expect(manager.release(first.lock!.id)).toBe(true);
    expect(manager.release(first.lock!.id)).toBe(false);
    expect(manager.activeLocks()).toHaveLength(second.ok ? 1 : 0);

    // Agent 1's only writable node here is outside the remaining hold.
    const other = manager.acquire(request('sym:sendFraudAlert', agent(1)));
    expect(other.ok).toBe(true);
    expect(manager.releaseAgent(agent(1).id)).toBe(1);
    expect(manager.locksForAgent(agent(1).id)).toEqual([]);

    manager.clear();
    expect(manager.activeLocks()).toEqual([]);
  });

  it('reports evaluated edges and runtime', () => {
    const manager = swarm();
    const result = manager.acquire(request('sym:commitLedger'));
    expect(result.evaluatedEdges).toBeGreaterThanOrEqual(0);
    expect(result.executionMs).toBeGreaterThanOrEqual(0);
  });
});

describe('AgentLockManager — one-click collision demo', () => {
  it('produces a real blocked write from an empty manager', () => {
    const manager = getScenario('swarm').graph;
    const simulation = new AgentLockManager(manager).simulateCollision();

    expect(simulation).not.toBeNull();
    expect(simulation!.ok).toBe(false);
    expect(simulation!.conflict).toBeDefined();
    expect(simulation!.conflict!.hops).toBeGreaterThanOrEqual(2);
    expect(simulation!.conflict!.lock.nodeName.length).toBeGreaterThan(0);
  });

  it('works on FinCore too and never mutates on the failed request', () => {
    const runner = new AgentLockManager(fincore());
    const simulation = runner.simulateCollision();
    expect(simulation?.conflict?.pathNames.length).toBeGreaterThanOrEqual(3);
    expect(runner.activeLocks()).toHaveLength(1);
  });

  it('is deterministic for the same graph', () => {
    const a = new AgentLockManager(getScenario('swarm').graph).simulateCollision();
    const b = new AgentLockManager(getScenario('swarm').graph).simulateCollision();
    expect(a?.conflict?.pathNames).toEqual(b?.conflict?.pathNames);
  });

  it('finds a collision target only outside the held closure', () => {
    const manager = swarm();
    const lock = manager.acquire(request('sym:commitLedger')).lock!;
    const target = manager.findCollisionTarget(lock);
    if (target) {
      expect(lock.closure).not.toContain(target);
      expect(manager.getGraph().getNode(target)?.label).toBe('Symbol');
    }
  });
});

describe('AgentLockManager — agent targets and recorded holds', () => {
  it('never points an agent at a symbol its scenario does not define', () => {
    for (const id of ['fincore', 'swarm', 'verified'] as const) {
      const graph = new PropertyGraph(getScenario(id).graph);
      const targets = agentTargets(graph);
      expect(targets.size).toBe(DEFAULT_AGENTS.length);
      for (const [, nodeId] of targets) {
        expect(graph.hasNode(nodeId), `${id}: ${nodeId}`).toBe(true);
        expect(graph.getNode(nodeId)?.label).toBe('Symbol');
        expect(graph.getNode(nodeId)?.properties.kind).not.toBe('endpoint');
      }
      // No two agents open on the same node by accident.
      expect(new Set(targets.values()).size).toBe(DEFAULT_AGENTS.length);
    }
  });

  it('hydrates the scenario’s recorded HOLDS_LOCK edges, idempotently', () => {
    const manager = new AgentLockManager(getScenario('swarm').graph);
    const first = manager.hydrateFromGraph();
    expect(first.added).toBe(2);
    // The snapshot already records two holds whose write surfaces intersect.
    expect(first.overlapping.sort()).toEqual(['beginCheckout', 'commitLedger']);

    const held = manager.activeLocks().map((lock) => `${lock.agentId}->${lock.nodeId}`).sort();
    expect(held).toEqual(['agent:ledger->sym:commitLedger', 'agent:payments->sym:beginCheckout']);

    const second = manager.hydrateFromGraph();
    expect(second.added).toBe(0);
    expect(manager.activeLocks()).toHaveLength(2);
  });

  it('hydrates an ADR-governed symbol without pulling policy edges into the lock', () => {
    const manager = new AgentLockManager(fincore());
    expect(manager.hydrateFromGraph().added).toBe(0);
    expect(manager.activeLocks()).toEqual([]);
  });

  it('does not restore recorded holds after the user clears them', () => {
    const manager = new AgentLockManager(getScenario('swarm').graph);
    manager.hydrateFromGraph();
    expect(manager.activeLocks()).toHaveLength(2);

    // "Reset" / "Release all" clears the live session.
    manager.clear();
    expect(manager.activeLocks()).toEqual([]);

    // Re-rendering the panel must not quietly re-seat the holds the user removed.
    expect(manager.hydrateFromGraph().added).toBe(0);
    expect(manager.activeLocks()).toEqual([]);
  });

  it('re-hydrates only when pointed at a different graph', () => {
    const manager = new AgentLockManager(getScenario('swarm').graph);
    expect(manager.hydrateFromGraph().added).toBe(2);
    manager.clear();

    manager.setGraph(getScenario('swarm').graph);
    expect(manager.hydrateFromGraph().added).toBe(2);
    expect(manager.activeLocks()).toHaveLength(2);
  });

  it('attributes the seeded collision to the agent that owns the held symbol', () => {
    const result = new AgentLockManager(getScenario('swarm').graph).simulateCollision();
    expect(result?.ok).toBe(false);
    // commitLedger is Agent-Ledger's beat, not Agent-Security's.
    expect(result?.conflict?.lock.agentName).toBe('Agent-Ledger');
    expect(result?.conflict?.lock.nodeName).toBe('commitLedger');
    expect(result?.conflict?.pathNames[0]).toBe('commitLedger');
  });

  it('never lets an agent block itself on any scenario', () => {
    for (const id of ['fincore', 'swarm', 'verified'] as const) {
      const manager = new AgentLockManager(getScenario(id).graph);
      manager.hydrateFromGraph();
      const result = manager.simulateCollision();
      expect(result, id).not.toBeNull();
      expect(result!.ok, id).toBe(false);
      // A collision needs two parties. Same-agent means the demo is lying.
      expect(result!.agentName, id).toBeDefined();
      expect(result!.agentName, id).not.toBe(result!.conflict!.lock.agentName);
      // The failed write is never recorded, so lock count cannot grow from it.
      expect(manager.activeLocks().map((lock) => lock.nodeId)).not.toContain(
        result!.candidate.nodeId,
      );
    }
  });

  it('writes at a different symbol from the one already held', () => {
    for (const id of ['fincore', 'swarm', 'verified'] as const) {
      const manager = new AgentLockManager(getScenario(id).graph);
      manager.hydrateFromGraph();
      const result = manager.simulateCollision()!;
      const conflict = result.conflict!;

      // The block is a real neighbourhood intersection, not the same node.
      expect(conflict.lock.nodeId, id).not.toBe(result.candidate.nodeId);
      expect(conflict.overlapNodeIds.length, id).toBeGreaterThan(0);

      // The proof path is internally consistent with the reported hop count.
      expect(conflict.hops, id).toBeGreaterThanOrEqual(1);
      expect(conflict.path.length, id).toBe(conflict.hops + 1);
      expect(conflict.path[0], id).toBe(conflict.lock.nodeId);
      expect(conflict.path[conflict.path.length - 1], id).toBe(result.candidate.nodeId);
      // Every hop is a real coupling edge — no fabricated shortcuts.
      for (let i = 0; i < conflict.path.length - 1; i += 1) {
        const from = conflict.path[i];
        const to = conflict.path[i + 1];
        const linked =
          manager.getGraph().outEdges(from).some((edge) => edge.to === to) ||
          manager.getGraph().inEdges(from).some((edge) => edge.from === to);
        expect(linked, `${id}: ${from} → ${to}`).toBe(true);
      }
    }
  });

  it('prefers a multi-hop proof over a direct call when holds already exist', () => {
    const manager = new AgentLockManager(getScenario('swarm').graph);
    manager.hydrateFromGraph();
    const before = manager.activeLocks().length;
    const result = manager.simulateCollision();

    expect(result?.ok).toBe(false);
    expect(result?.conflict).toBeDefined();
    const held = result!.conflict!.lock;
    const path = result!.conflict!.path;

    // The proof is multi-hop and runs from the held write surface to the request.
    expect(path.length - 1).toBeGreaterThanOrEqual(2);
    expect(path[0]).toBe(held.nodeId);
    expect(path[path.length - 1]).toBe(result!.candidate.nodeId);
    expect(held.nodeId).not.toBe(result!.candidate.nodeId);
    // Policy edges are not part of a lock footprint.
    for (const id of held.closure) {
      expect(manager.getGraph().getNode(id)?.label).not.toBe('ADR');
    }
    // The rejected request never becomes a lock.
    expect(manager.activeLocks()).toHaveLength(before);
  });
});

describe('GovernanceAuditor — ADR drift', () => {
  it('detects both live violations and ignores the superseded ADR', () => {
    const report = new GovernanceAuditor(fincore()).audit();
    const ids = report.violations.map((violation) => violation.adrId).sort();
    expect(ids).toEqual(['ADR-002', 'ADR-004']);
    expect(report.counts.adrs).toBe(3);
    expect(report.counts.adrViolations).toBe(2);
    expect(report.counts.criticalViolations).toBe(1);
  });

  it('escalates a violation that exposes a public endpoint', () => {
    const report = new GovernanceAuditor(fincore()).audit();
    const webhook = report.violations.find((violation) => violation.offendingNodeName === 'handleStripeWebhook');
    expect(webhook?.severity).toBe('critical');
    expect(webhook?.evidencePath.length).toBeGreaterThan(1);
    expect(webhook?.evidenceLabel).toContain('handleStripeWebhook');
  });

  it('emits a runnable proof query and a remediation for each violation', () => {
    const report = new GovernanceAuditor(fincore()).audit();
    for (const violation of report.violations) {
      expect(violation.cypher).toContain('FORBIDS_DEPENDENCY');
      expect(violation.remediation.length).toBeGreaterThan(20);
      expect(violation.fixPatch.removeEdges?.length).toBeGreaterThan(0);
    }
  });
});

describe('GovernanceAuditor — CVE reachability', () => {
  it('distinguishes reachable from dormant advisories', () => {
    const report = new GovernanceAuditor(fincore()).audit();
    const byId = new Map(report.cves.map((entry) => [entry.cveId, entry]));

    expect(byId.get('CVE-2026-4189')?.reachable).toBe(true);
    expect(byId.get('CVE-2026-4189')?.exposedEndpoints).toContain('POST /api/webhooks/stripe');
    expect(byId.get('CVE-2026-7077')?.reachable).toBe(false);
    expect(byId.get('CVE-2026-7077')?.exploitPathNames).toContain('seedDatabase');
    expect(report.counts.reachableCves).toBe(2);
  });

  it('scores the vulnerable scenario far below the remediated one', () => {
    const vulnerable = new GovernanceAuditor(fincore()).audit();
    const verified = new GovernanceAuditor(getScenario('verified').graph).audit();

    expect(vulnerable.governanceScore).toBeLessThan(70);
    expect(verified.governanceScore).toBe(100);
    expect(verified.violations).toEqual([]);
    expect(verified.cves.every((entry) => !entry.reachable)).toBe(true);
  });
});

describe('GovernanceAuditor — simulated fixes', () => {
  it('an ADR fix removes the violation and raises the score', () => {
    const snapshot = cloneSnapshot(fincore());
    const before = new GovernanceAuditor(snapshot).audit();
    const target = before.violations.find((violation) => violation.severity === 'critical')!;

    const patched = GovernanceAuditor.applyPatch(snapshot, target.fixPatch);
    const after = new GovernanceAuditor(patched).audit();

    expect(after.violations.map((violation) => violation.adrId)).not.toContain(target.adrId);
    expect(after.governanceScore).toBeGreaterThan(before.governanceScore);
    expect(after.counts.adrViolations).toBe(before.counts.adrViolations - 1);
  });

  it('a CVE fix clears reachability and raises the score', () => {
    const snapshot = cloneSnapshot(fincore());
    const before = new GovernanceAuditor(snapshot).audit();
    const target = before.cves.find((entry) => entry.reachable && entry.severity === 'critical')!;

    const patched = GovernanceAuditor.applyPatch(snapshot, target.fixPatch);
    const after = new GovernanceAuditor(patched).audit();
    const fixed = after.cves.find((entry) => entry.cveId === target.cveId)!;

    expect(fixed.reachable).toBe(false);
    expect(fixed.exposedEndpoints).toEqual([]);
    expect(after.governanceScore).toBeGreaterThan(before.governanceScore);
    expect(after.counts.reachableCves).toBe(before.counts.reachableCves - 1);
  });

  it('does not mutate the input snapshot', () => {
    const snapshot = cloneSnapshot(fincore());
    const target = new GovernanceAuditor(snapshot).audit().cves.find((entry) => entry.reachable)!;
    const originalEdgeCount = snapshot.edges.length;

    GovernanceAuditor.applyPatch(snapshot, target.fixPatch);
    expect(snapshot.edges.length).toBe(originalEdgeCount);
    expect(new GovernanceAuditor(snapshot).audit().counts.reachableCves).toBe(2);
  });

  it('applying both fixes reaches a compliant graph', () => {
    let snapshot = cloneSnapshot(fincore());
    for (;;) {
      const report = new GovernanceAuditor(snapshot).audit();
      const next = report.violations[0]?.fixPatch ?? report.cves.find((entry) => entry.reachable)?.fixPatch;
      if (!next) break;
      snapshot = GovernanceAuditor.applyPatch(snapshot, next);
    }
    const finalReport = new GovernanceAuditor(snapshot).audit();
    expect(finalReport.counts.adrViolations).toBe(0);
    expect(finalReport.counts.reachableCves).toBe(0);
    expect(finalReport.governanceScore).toBe(100);
  });
});
