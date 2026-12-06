import { describe, expect, it } from 'vitest';
import { PropertyGraph, edgeId, isPublicEndpoint } from '@/engine/propertyGraph';
import { getScenario } from '@/data/demoScenarios';
import type { GraphSnapshot } from '@/types/graph';

const fincore = () => new PropertyGraph(getScenario('fincore').graph);

describe('PropertyGraph — construction', () => {
  it('builds indexed nodes and edges from a snapshot', () => {
    const graph = fincore();
    expect(graph.nodeCount).toBe(36);
    expect(graph.edgeCount).toBeGreaterThan(30);
    expect(graph.getNode('sym:processPayment')?.name).toBe('processPayment');
  });

  it('mirrors the display name into properties.name', () => {
    const graph = new PropertyGraph({
      nodes: [{ id: 'n1', label: 'Symbol', name: 'doWork', properties: {} }],
      edges: [],
    });
    expect(graph.getNode('n1')?.properties.name).toBe('doWork');
  });

  it('rejects edges whose endpoints do not exist', () => {
    const graph = new PropertyGraph();
    graph.addNode({ id: 'a', label: 'Symbol', name: 'a', properties: {} });
    expect(() =>
      graph.addEdge({ id: 'e', type: 'CALLS', from: 'a', to: 'missing', properties: {} }),
    ).toThrow(/missing endpoint/);
  });

  it('returns independent snapshots and clones', () => {
    const graph = fincore();
    const snapshot = graph.snapshot();
    snapshot.nodes[0].properties.mutated = true;
    expect(graph.getNode(snapshot.nodes[0].id)?.properties.mutated).toBeUndefined();

    const clone = graph.clone();
    clone.removeNode('sym:processPayment');
    expect(graph.hasNode('sym:processPayment')).toBe(true);
  });

  it('removes a node together with its incident edges', () => {
    const graph = fincore();
    const incident = graph.inEdges('sym:signPayload').length + graph.outEdges('sym:signPayload').length;
    expect(incident).toBeGreaterThan(0);
    graph.removeNode('sym:signPayload');
    expect(graph.edgeCount).toBe(fincore().edgeCount - incident);
  });
});

describe('PropertyGraph — impact-aware traversal', () => {
  it('walks a CVE forward into the exposed public endpoints', () => {
    const graph = fincore();
    const groups = graph.traverse('cve:CVE-2026-4189', 'downstream', 5);
    const endpoints = groups
      .flatMap((group) => group.entries)
      .filter((entry) => entry.isEndpoint)
      .map((entry) => entry.name);

    expect(endpoints).toContain('POST /api/webhooks/stripe');
    const exposed = groups
      .flatMap((group) => group.entries)
      .find((entry) => entry.name === 'POST /api/webhooks/stripe');
    expect(exposed?.hop).toBe(4);
  });

  it('reverses CALLS so callers see callees as downstream impact', () => {
    const graph = fincore();
    const firstHop = graph.traverse('sym:signPayload', 'downstream', 3)[0];
    expect(firstHop.entries.map((entry) => entry.name)).toEqual(
      expect.arrayContaining(['processPayment', 'authorizePayment']),
    );
    // A leaf callee has no downstream impact of its own.
    expect(graph.traverse('sym:seedDatabase', 'downstream', 3)).toEqual([]);
  });

  it('upstream traversal answers "what does this rely on"', () => {
    const graph = fincore();
    const upstream = graph
      .traverse('sym:signPayload', 'upstream', 2)
      .flatMap((group) => group.entries)
      .map((entry) => entry.name);
    expect(upstream).toEqual(expect.arrayContaining(['crypto/sign.ts', 'stripe-sdk@9.4.1']));
    // A governance rule constrains a symbol; it is never a code dependency.
    expect(upstream).not.toContain('ADR-004');
  });

  it('returns nothing for unknown nodes or a zero hop budget', () => {
    const graph = fincore();
    expect(graph.traverse('missing', 'downstream', 3)).toEqual([]);
    expect(graph.traverse('sym:signPayload', 'downstream', 0)).toEqual([]);
  });

  it('computes coupled closures in both directions', () => {
    const graph = fincore();
    const closure = graph.coupledClosure('sym:signPayload', 2);
    expect(closure).toEqual(expect.arrayContaining(['sym:processPayment', 'file:crypto/sign.ts']));
    expect(new Set(closure).size).toBe(closure.length);
  });

  it('finds shortest directed paths and returns [] when unreachable', () => {
    const graph = fincore();
    expect(graph.findPath('sym:handleStripeWebhook', 'sym:signPayload')).toEqual([
      'sym:handleStripeWebhook',
      'sym:signPayload',
    ]);
    expect(graph.findPath('sym:signPayload', 'sym:handleStripeWebhook')).toEqual([]);
  });

  it('does not traverse a superseded ADR\'s forbidden edge as impact', () => {
    const graph = fincore();
    const downstream = graph.traverse('sym:loadLegacyConfig', 'downstream', 2);
    expect(downstream.flatMap((group) => group.entries).map((entry) => entry.name)).not.toContain(
      'ADR-007',
    );
  });
});

describe('PropertyGraph — blast radius scoring', () => {
  it('scores a reachable critical CVE as a critical blast', () => {
    const graph = fincore();
    const blast = graph.blastRadius('cve:CVE-2026-4189', 5);
    expect(blast.riskScore).toBeGreaterThanOrEqual(75);
    expect(blast.riskBand).toBe('critical');
    expect(blast.affectedEndpoints.length).toBeGreaterThan(0);
    expect(blast.criticalPath.length).toBeGreaterThan(1);
  });

  it('scores a dormant CVE strictly lower than a reachable one', () => {
    const graph = fincore();
    const reachable = graph.blastRadius('cve:CVE-2026-4189', 5).riskScore;
    const dormant = graph.blastRadius('cve:CVE-2026-7077', 5).riskScore;
    expect(dormant).toBeLessThan(reachable);
    expect(graph.blastRadius('cve:CVE-2026-7077', 5).riskBand).not.toBe('critical');
  });

  it('produces a deterministic remediation order, deepest first', () => {
    const graph = fincore();
    const blast = graph.blastRadius('sym:signPayload', 4);
    expect(blast.remediationOrder.length).toBe(blast.downstream.flatMap((g) => g.entries).length);
    const hops = blast.remediationOrder.map((step) => step.hop);
    expect(hops).toEqual([...hops].sort((a, b) => b - a));
    expect(blast.remediationOrder.every((step) => step.action.length > 10)).toBe(true);
  });

  it('is stable across repeated runs', () => {
    const graph = fincore();
    expect(graph.blastRadius('sym:processPayment', 4)).toEqual(
      graph.blastRadius('sym:processPayment', 4),
    );
  });

  it('degrades gracefully for an unknown origin', () => {
    const blast = fincore().blastRadius('does-not-exist', 3);
    expect(blast.riskScore).toBe(0);
    expect(blast.riskBand).toBe('low');
    expect(blast.totalAffected).toBe(0);
  });

  it('escalates when an ADR forbids a node inside the blast', () => {
    const base: GraphSnapshot = {
      nodes: [
        { id: 'file:a.ts', label: 'File', name: 'a.ts', properties: { loc: 100 } },
        { id: 'sym:a', label: 'Symbol', name: 'a', properties: { complexity: 10 } },
        { id: 'sym:b', label: 'Symbol', name: 'b', properties: { complexity: 10 } },
      ],
      edges: [
        { id: 'd1', type: 'DEFINES', from: 'file:a.ts', to: 'sym:a', properties: {} },
        { id: 'd2', type: 'DEFINES', from: 'file:a.ts', to: 'sym:b', properties: {} },
        { id: 'c1', type: 'CALLS', from: 'sym:a', to: 'sym:b', properties: {} },
      ],
    };
    const plain = new PropertyGraph(base).blastRadius('file:a.ts', 2).riskScore;

    const governed: GraphSnapshot = {
      ...base,
      nodes: [
        ...base.nodes,
        {
          id: 'adr:ADR-001',
          label: 'ADR',
          name: 'Rule',
          properties: { status: 'accepted', rule: 'no b' },
        },
      ],
      edges: [
        ...base.edges,
        {
          id: 'f1',
          type: 'FORBIDS_DEPENDENCY',
          from: 'adr:ADR-001',
          to: 'sym:b',
          properties: {},
        },
      ],
    };
    const drift = new PropertyGraph(governed).blastRadius('file:a.ts', 2).riskScore;
    expect(drift).toBeGreaterThan(plain);
  });
});

describe('PropertyGraph — centrality and stats', () => {
  it('ranks the crypto hub first and labels every entry', () => {
    const ranking = fincore().bottleneckRanking(5);
    expect(ranking).toHaveLength(5);
    expect(ranking[0].name).toBe('signPayload');
    expect(ranking.map((entry) => entry.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(ranking.every((entry) => entry.score > 0)).toBe(true);
  });

  it('is deterministic across clones', () => {
    const a = fincore().bottleneckRanking(5).map((entry) => entry.name);
    const b = fincore().bottleneckRanking(5).map((entry) => entry.name);
    expect(a).toEqual(b);
  });

  it('summarises labels, relationships and total LOC', () => {
    const stats = fincore().stats();
    expect(stats.nodes).toBe(stats.byLabel.Symbol + stats.byLabel.File + stats.byLabel.CVE + stats.byLabel.ADR + stats.byLabel.Package);
    expect(stats.byLabel.CVE).toBe(3);
    expect(stats.byType.CALLS).toBeGreaterThan(10);
    expect(stats.totalLoc).toBeGreaterThan(1000);
  });

  it('recognises public endpoints only', () => {
    const graph = fincore();
    expect(isPublicEndpoint(graph.getNode('endpoint:POST /api/refunds')!)).toBe(true);
    expect(isPublicEndpoint(graph.getNode('sym:processPayment')!)).toBe(false);
  });

  it('builds stable relationship ids', () => {
    expect(edgeId('CALLS', 'a', 'b')).toBe('CALLS:a->b');
  });
});
