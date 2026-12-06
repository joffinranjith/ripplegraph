import type {
  BlastResult,
  EdgeType,
  GraphEdge,
  GraphNode,
  GraphSnapshot,
  HopEntry,
  HopGroup,
  NodeLabel,
  Properties,
} from '@/types/graph';

export interface GraphStats {
  nodes: number;
  edges: number;
  byLabel: Record<string, number>;
  byType: Record<string, number>;
  totalLoc: number;
}

export interface Bottleneck {
  id: string;
  name: string;
  label: NodeLabel;
  file: string;
  downstreamReach: number;
  inDegree: number;
  betweenness: number;
  score: number;
  rank: number;
}

const RISK_BAND = (score: number): BlastResult['riskBand'] => {
  if (score >= 75) return 'critical';
  if (score >= 50) return 'high';
  if (score >= 25) return 'moderate';
  return 'low';
};

/**
 * Which way "impact" flows across each relationship type.
 * `forward`  — a change to the start node affects the end node.
 * `reverse`  — a change to the end node affects the start node.
 * `both`     — semantic coupling works in both directions (agent locks).
 */
const IMPACT_FLOW: Record<string, 'forward' | 'reverse' | 'both' | 'none'> = {
  DEFINES: 'forward',
  EXPOSES: 'forward',
  HAS_VULNERABILITY: 'both',
  GOVERNS: 'forward',
  FORBIDS_DEPENDENCY: 'forward',
  AFFECTS: 'forward',
  IMPORTS: 'reverse',
  CALLS: 'reverse',
  DEPENDS_ON: 'forward',
  HOLDS_LOCK: 'both',
};

const INVERT_FLOW: Record<'forward' | 'reverse' | 'both' | 'none', 'forward' | 'reverse' | 'both' | 'none'> = {
  forward: 'reverse',
  reverse: 'forward',
  both: 'both',
  none: 'none',
};

/**
 * Governance relationships constrain a node; they are not a code dependency.
 * Upstream ("what does this rely on?") ignores them so an ADR never appears as
 * a caller. ADR conflict risk is scored separately in `blastRadius`.
 */
const POLICY_EDGES = new Set<EdgeType>(['GOVERNS', 'FORBIDS_DEPENDENCY']);

/**
 * In-memory property graph with directed traversal, deterministic risk scoring
 * and degree/betweenness centrality. Immutable-ish: callers receive snapshots.
 */
export class PropertyGraph {
  private nodeMap = new Map<string, GraphNode>();
  private edgeMap = new Map<string, GraphEdge>();
  private outIndex = new Map<string, GraphEdge[]>();
  private inIndex = new Map<string, GraphEdge[]>();

  constructor(snapshot?: GraphSnapshot) {
    if (snapshot) {
      for (const node of snapshot.nodes) this.addNode(node);
      for (const edge of snapshot.edges) this.addEdge(edge);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Basics                                                           */
  /* ---------------------------------------------------------------- */

  get nodeCount(): number {
    return this.nodeMap.size;
  }

  get edgeCount(): number {
    return this.edgeMap.size;
  }

  get nodes(): GraphNode[] {
    return [...this.nodeMap.values()];
  }

  get edges(): GraphEdge[] {
    return [...this.edgeMap.values()];
  }

  hasNode(id: string): boolean {
    return this.nodeMap.has(id);
  }

  getNode(id: string): GraphNode | undefined {
    return this.nodeMap.get(id);
  }

  getEdge(id: string): GraphEdge | undefined {
    return this.edgeMap.get(id);
  }

  addNode(node: GraphNode): GraphNode {
    const normalized: GraphNode = {
      ...node,
      properties: { ...node.properties, name: node.properties.name ?? node.name },
    };
    if (node.position) normalized.position = { ...node.position };
    this.nodeMap.set(normalized.id, normalized);
    if (!this.outIndex.has(normalized.id)) this.outIndex.set(normalized.id, []);
    if (!this.inIndex.has(normalized.id)) this.inIndex.set(normalized.id, []);
    return normalized;
  }

  addEdge(edge: GraphEdge): GraphEdge {
    if (!this.nodeMap.has(edge.from) || !this.nodeMap.has(edge.to)) {
      throw new Error(
        `Cannot create ${edge.type} relationship: missing endpoint ${!this.nodeMap.has(edge.from) ? edge.from : edge.to}`,
      );
    }
    const normalized: GraphEdge = {
      ...edge,
      id: edge.id || `${edge.type}:${edge.from}->${edge.to}`,
      properties: { ...edge.properties },
    };
    this.edgeMap.set(normalized.id, normalized);
    this.outIndex.get(normalized.from)!.push(normalized);
    this.inIndex.get(normalized.to)!.push(normalized);
    return normalized;
  }

  removeEdge(id: string): boolean {
    const edge = this.edgeMap.get(id);
    if (!edge) return false;
    this.edgeMap.delete(id);
    this.outIndex.set(
      edge.from,
      (this.outIndex.get(edge.from) ?? []).filter((candidate) => candidate.id !== id),
    );
    this.inIndex.set(
      edge.to,
      (this.inIndex.get(edge.to) ?? []).filter((candidate) => candidate.id !== id),
    );
    return true;
  }

  removeNode(id: string): boolean {
    if (!this.nodeMap.has(id)) return false;
    for (const edge of [...(this.outIndex.get(id) ?? []), ...(this.inIndex.get(id) ?? [])]) {
      this.removeEdge(edge.id);
    }
    this.nodeMap.delete(id);
    this.outIndex.delete(id);
    this.inIndex.delete(id);
    return true;
  }

  updateNodeProperties(id: string, properties: Properties): GraphNode | undefined {
    const node = this.nodeMap.get(id);
    if (!node) return undefined;
    node.properties = { ...node.properties, ...properties };
    if (typeof properties.name === 'string') node.name = properties.name;
    return node;
  }

  outEdges(id: string, type?: EdgeType): GraphEdge[] {
    const edges = this.outIndex.get(id) ?? [];
    return type ? edges.filter((edge) => edge.type === type) : edges;
  }

  inEdges(id: string, type?: EdgeType): GraphEdge[] {
    const edges = this.inIndex.get(id) ?? [];
    return type ? edges.filter((edge) => edge.type === type) : edges;
  }

  degree(id: string): { in: number; out: number } {
    return { in: this.inEdges(id).length, out: this.outEdges(id).length };
  }

  nodesByLabel(label: NodeLabel): GraphNode[] {
    return this.nodes.filter((node) => node.label === label);
  }

  findNodes(predicate: (node: GraphNode) => boolean): GraphNode[] {
    return this.nodes.filter(predicate);
  }

  snapshot(): GraphSnapshot {
    return {
      nodes: this.nodes.map((node) => ({
        ...node,
        properties: { ...node.properties },
        ...(node.position ? { position: { ...node.position } } : {}),
      })),
      edges: this.edges.map((edge) => ({ ...edge, properties: { ...edge.properties } })),
    };
  }

  clone(): PropertyGraph {
    return new PropertyGraph(this.snapshot());
  }

  clear(): void {
    this.nodeMap.clear();
    this.edgeMap.clear();
    this.outIndex.clear();
    this.inIndex.clear();
  }

  replace(snapshot: GraphSnapshot): void {
    this.clear();
    for (const node of snapshot.nodes) this.addNode(node);
    for (const edge of snapshot.edges) this.addEdge(edge);
  }

  /* ---------------------------------------------------------------- */
  /* Traversal                                                        */
  /* ---------------------------------------------------------------- */

  /** Shortest directed path (BFS) between two nodes; [] when unreachable. */
  findPath(fromId: string, toId: string, maxHops = 12): string[] {
    if (fromId === toId) return [fromId];
    const queue: Array<{ id: string; path: string[] }> = [{ id: fromId, path: [fromId] }];
    const seen = new Set<string>([fromId]);
    while (queue.length) {
      const current = queue.shift()!;
      if (current.path.length > maxHops + 1) continue;
      for (const edge of this.outEdges(current.id)) {
        if (seen.has(edge.to)) continue;
        const path = [...current.path, edge.to];
        if (edge.to === toId) return path;
        seen.add(edge.to);
        queue.push({ id: edge.to, path });
      }
    }
    return [];
  }

  /**
   * BFS over the architectural impact relation, grouped by hop distance.
   *
   * Impact propagation is edge-type aware — a CVE reaches its package through
   * HAS_VULNERABILITY, the package reaches importers through IMPORTS, the file
   * reaches its symbols through DEFINES, a vulnerable symbol reaches its callers
   * through CALLS, and a handler reaches its routes through EXPOSES. `invert`
   * walks the dependency direction instead, which answers "what does this node
   * rely on?".
   */
  traverse(originId: string, direction: 'downstream' | 'upstream', maxHops: number): HopGroup[] {
    if (!this.nodeMap.has(originId) || maxHops < 1) return [];
    const invert = direction === 'upstream';
    const groups = new Map<number, HopEntry[]>();
    const seen = new Set<string>([originId]);
    let frontier: Array<{ id: string; path: string[] }> = [{ id: originId, path: [originId] }];

    for (let hop = 1; hop <= maxHops; hop += 1) {
      const nextFrontier: Array<{ id: string; path: string[] }> = [];
      const entries: HopEntry[] = [];
      for (const current of frontier) {
        for (const step of this.impactSteps(current.id, invert)) {
          if (seen.has(step.nodeId)) continue;
          seen.add(step.nodeId);
          const node = this.nodeMap.get(step.nodeId);
          if (!node) continue;
          const path = [...current.path, step.nodeId];
          entries.push({
            id: step.nodeId,
            name: node.name,
            label: node.label,
            via: step.type,
            hop,
            path,
            risk: this.nodeCriticality(node),
            isEndpoint: isPublicEndpoint(node),
          });
          nextFrontier.push({ id: step.nodeId, path });
        }
      }
      if (!entries.length) break;
      groups.set(hop, entries);
      frontier = nextFrontier;
    }

    return [...groups.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([hop, entries]) => ({
        hop,
        entries: entries.sort((a, b) => b.risk - a.risk || a.name.localeCompare(b.name)),
      }));
  }

  /** One hop of impact propagation from `id`. */
  impactSteps(id: string, invert = false): Array<{ nodeId: string; type: EdgeType }> {
    const steps: Array<{ nodeId: string; type: EdgeType }> = [];
    const resolve = (type: EdgeType): 'forward' | 'reverse' | 'both' | 'none' => {
      if (invert && POLICY_EDGES.has(type)) return 'none';
      const flow = IMPACT_FLOW[type] ?? 'forward';
      return invert ? INVERT_FLOW[flow] : flow;
    };
    for (const edge of this.outEdges(id)) {
      const flow = resolve(edge.type);
      if (flow === 'forward' || flow === 'both') steps.push({ nodeId: edge.to, type: edge.type });
    }
    for (const edge of this.inEdges(id)) {
      const flow = resolve(edge.type);
      if (flow === 'reverse' || flow === 'both') steps.push({ nodeId: edge.from, type: edge.type });
    }
    return steps;
  }

  /** All node ids reachable downstream within maxHops (excluding origin). */
  downstreamClosure(originId: string, maxHops: number): string[] {
    return this.traverse(originId, 'downstream', maxHops).flatMap((group) =>
      group.entries.map((entry) => entry.id),
    );
  }

  /** All nodes semantically coupled to `originId` (impact in both directions). */
  coupledClosure(originId: string, maxHops: number): string[] {
    return ['downstream', 'upstream'].flatMap((direction) =>
      this.traverse(originId, direction as 'downstream' | 'upstream', maxHops).flatMap((group) =>
        group.entries.map((entry) => entry.id),
      ),
    );
  }

  /* ---------------------------------------------------------------- */
  /* Risk + blast radius                                              */
  /* ---------------------------------------------------------------- */

  /** Intrinsic criticality of a single node, 0–100. */
  nodeCriticality(node: GraphNode): number {
    if (node.label === 'CVE') return clamp(Number(node.properties.cvss ?? 5) * 10);
    if (isPublicEndpoint(node)) return 92;
    if (node.label === 'AgentSession') return 30;
    if (node.label === 'ADR') return 40;
    if (node.label === 'Package') return 35;
    if (node.label === 'File') {
      const loc = Number(node.properties.loc ?? 100);
      return clamp(20 + Math.min(40, loc / 12));
    }
    const complexity = Number(node.properties.complexity ?? 10);
    const inDegree = this.inEdges(node.id).length;
    return clamp(18 + Math.min(40, complexity) + Math.min(18, inDegree * 4));
  }

  blastRadius(originId: string, maxHops = 3): BlastResult {
    const origin = this.nodeMap.get(originId);
    if (!origin) {
      return emptyBlast(originId, maxHops);
    }
    const downstream = this.traverse(originId, 'downstream', maxHops);
    const upstream = this.traverse(originId, 'upstream', maxHops);
    const downstreamEntries = downstream.flatMap((group) => group.entries);
    const upstreamEntries = upstream.flatMap((group) => group.entries);
    const affectedEndpoints = downstreamEntries.filter((entry) => entry.isEndpoint);

    const closureIds = [...downstreamEntries.map((entry) => entry.id), originId];
    const reachableCves = this.nodes.filter(
      (node) => node.label === 'CVE' && closureIds.includes(node.id),
    );
    const reachableCveImpact = reachableCves.reduce(
      (total, node) => total + Number(node.properties.cvss ?? 0) * 3.1,
      0,
    );
    const adrConflicts = this.countForbiddenEdges(closureIds);

    const exposure =
      Math.min(28, downstreamEntries.length * 1.5) +
      Math.min(38, affectedEndpoints.length * 14) +
      Math.min(46, reachableCveImpact) +
      Math.min(15, upstreamEntries.length * 2) +
      Math.min(14, adrConflicts * 7) +
      this.nodeCriticality(origin) * 0.14;

    const riskScore = clamp(Math.round(exposure));
    const directCallees = downstream[0]?.entries.length ?? 0;
    const directCallers = upstream[0]?.entries.length ?? 0;

    const criticalEntry =
      affectedEndpoints[0] ??
      downstreamEntries.find((entry) => entry.label === 'CVE') ??
      downstreamEntries[0];
    const criticalPath = criticalEntry
      ? criticalEntry.path.map((id) => this.nodeMap.get(id)?.name ?? id)
      : [origin.name];

    const remediationOrder = remediationOrderFor(downstream, this);

    return {
      originId,
      originName: origin.name,
      originLabel: origin.label,
      maxHops,
      downstream,
      upstream,
      affectedEndpoints,
      riskScore,
      riskBand: RISK_BAND(riskScore),
      remediationOrder,
      totalAffected: downstreamEntries.length + upstreamEntries.length,
      directCallers,
      directCallees,
      criticalPath,
    };
  }

  private countForbiddenEdges(nodeIds: string[]): number {
    let count = 0;
    for (const node of this.nodes) {
      if (node.label !== 'ADR') continue;
      for (const edge of this.outEdges(node.id, 'FORBIDS_DEPENDENCY')) {
        if (nodeIds.includes(edge.to)) count += 1;
      }
    }
    return count;
  }

  /* ---------------------------------------------------------------- */
  /* Centrality                                                       */
  /* ---------------------------------------------------------------- */

  /** Brandes betweenness over directed edges, plus fan-in and reach. */
  bottleneckRanking(limit = 5): Bottleneck[] {
    const nodes = this.nodes.filter((node) => node.label === 'Symbol' || node.label === 'File');
    const betweenness = this.betweennessCentrality();
    const ranked = nodes.map((node) => {
      const reach = this.downstreamClosure(node.id, 4).length;
      const inDegree = this.inEdges(node.id).length;
      const score = Number(
        (betweenness.get(node.id) ?? 0) * 40 + reach * 2.4 + inDegree * 6,
      );
      return {
        id: node.id,
        name: node.name,
        label: node.label,
        file: String(node.properties.file ?? node.properties.path ?? '—'),
        downstreamReach: reach,
        inDegree,
        betweenness: Number((betweenness.get(node.id) ?? 0).toFixed(3)),
        score: Math.round(score * 10) / 10,
        rank: 0,
      } satisfies Bottleneck;
    });
    return ranked
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
      .slice(0, limit)
      .map((entry, index) => ({ ...entry, rank: index + 1 }));
  }

  private betweennessCentrality(): Map<string, number> {
    const cb = new Map<string, number>();
    for (const node of this.nodes) cb.set(node.id, 0);

    for (const source of this.nodes) {
      const stack: string[] = [];
      const predecessors = new Map<string, string[]>();
      const sigma = new Map<string, number>();
      const distance = new Map<string, number>();
      for (const node of this.nodes) {
        predecessors.set(node.id, []);
        sigma.set(node.id, 0);
        distance.set(node.id, -1);
      }
      sigma.set(source.id, 1);
      distance.set(source.id, 0);

      const queue: string[] = [source.id];
      while (queue.length) {
        const v = queue.shift()!;
        stack.push(v);
        for (const edge of this.outEdges(v)) {
          const w = edge.to;
          if ((distance.get(w) ?? -1) < 0) {
            distance.set(w, (distance.get(v) ?? 0) + 1);
            queue.push(w);
          }
          if ((distance.get(w) ?? 0) === (distance.get(v) ?? 0) + 1) {
            sigma.set(w, (sigma.get(w) ?? 0) + (sigma.get(v) ?? 0));
            predecessors.get(w)!.push(v);
          }
        }
      }

      const delta = new Map<string, number>();
      for (const node of this.nodes) delta.set(node.id, 0);
      while (stack.length) {
        const w = stack.pop()!;
        for (const v of predecessors.get(w) ?? []) {
          const contribution =
            ((sigma.get(v) ?? 0) / Math.max(1, sigma.get(w) ?? 1)) * (1 + (delta.get(w) ?? 0));
          delta.set(v, (delta.get(v) ?? 0) + contribution);
        }
        if (w !== source.id) cb.set(w, (cb.get(w) ?? 0) + (delta.get(w) ?? 0));
      }
    }

    const n = Math.max(1, this.nodes.length);
    const normaliser = n > 2 ? 1 / ((n - 1) * (n - 2)) : 1;
    for (const [id, value] of cb) cb.set(id, value * normaliser);
    return cb;
  }

  /* ---------------------------------------------------------------- */
  /* Misc                                                             */
  /* ---------------------------------------------------------------- */

  stats(): GraphStats {
    const byLabel: Record<string, number> = {};
    const byType: Record<string, number> = {};
    let totalLoc = 0;
    for (const node of this.nodes) {
      byLabel[node.label] = (byLabel[node.label] ?? 0) + 1;
      if (node.label === 'File') totalLoc += Number(node.properties.loc ?? 0);
    }
    for (const edge of this.edges) {
      byType[edge.type] = (byType[edge.type] ?? 0) + 1;
    }
    return { nodes: this.nodeCount, edges: this.edgeCount, byLabel, byType, totalLoc };
  }

  /** All nodes touching the given symbol within `hops` in either direction. */
  semanticClosure(nodeId: string, hops = 2): string[] {
    const downstream = this.downstreamClosure(nodeId, hops);
    const upstream = this.traverse(nodeId, 'upstream', hops).flatMap((group) =>
      group.entries.map((entry) => entry.id),
    );
    return [...new Set([nodeId, ...downstream, ...upstream])];
  }
}

export function isPublicEndpoint(node: GraphNode): boolean {
  return node.label === 'Symbol' && node.properties.public === true;
}

function clamp(value: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

function emptyBlast(originId: string, maxHops: number): BlastResult {
  return {
    originId,
    originName: originId,
    originLabel: 'Symbol',
    maxHops,
    downstream: [],
    upstream: [],
    affectedEndpoints: [],
    riskScore: 0,
    riskBand: 'low',
    remediationOrder: [],
    totalAffected: 0,
    directCallers: 0,
    directCallees: 0,
    criticalPath: [],
  };
}

function remediationOrderFor(
  downstream: HopGroup[],
  graph: PropertyGraph,
): BlastResult['remediationOrder'] {
  const entries = downstream.flatMap((group) => group.entries);
  const ordered = [...entries].sort(
    (a, b) =>
      b.hop - a.hop ||
      b.risk - a.risk ||
      a.name.localeCompare(b.name),
  );
  return ordered.map((entry, index) => {
    const node = graph.getNode(entry.id);
    const kind = String(node?.properties.kind ?? '');
    let action: string;
    if (entry.isEndpoint) {
      action = 'Add contract test + feature flag, then migrate the client last';
    } else if (entry.label === 'CVE') {
      action = 'Upgrade the vulnerable package, regenerate the lockfile, then re-run reachability';
    } else if (entry.label === 'Package') {
      action = 'Bump to the patched range and pin the transitive dependency';
    } else if (entry.label === 'File') {
      action = 'Introduce an interface seam so callers stop importing concrete internals';
    } else if (entry.label === 'ADR') {
      action = 'Re-read the decision record before changing the governed symbol';
    } else if (kind === 'endpoint') {
      action = 'Lock the public contract with a snapshot test before refactor';
    } else {
      action = 'Extract pure behaviour, characterise with tests, then change the call site';
    }
    return {
      step: index + 1,
      nodeId: entry.id,
      name: entry.name,
      label: entry.label,
      hop: entry.hop,
      action,
    };
  });
}

export function edgeId(type: string, from: string, to: string): string {
  return `${type}:${from}->${to}`;
}
