import type {
  AdrRuleViolation,
  CveReachability,
  GraphPatch,
  GraphSnapshot,
  GovernanceReport,
  NodeLabel,
} from '@/types/graph';
import { PropertyGraph } from './propertyGraph';

export interface AuditOptions {
  /** Extra statements to record as evidence in the report footer. */
  maxCvePaths?: number;
}

/**
 * Governance auditor.
 *
 * Two deterministic detectors run over the property graph:
 *
 *  1. ADR drift — an ADR `GOVERNS` a protected node, and a `FORBIDS_DEPENDENCY`
 *     edge points at a concrete offender that is still reachable from the
 *     governed surface. The proof is the shortest directed path from the
 *     governing ADR (or its governed file) to the offending symbol.
 *
 *  2. CVE reachability — CVE ← HAS_VULNERABILITY ← Package ← IMPORTS ← File
 *     → DEFINES → Symbol ← CALLS* → handler → EXPOSES → public endpoint.
 *     A CVE is only "reachable" if a public endpoint is in that closure; a
 *     dormant CVE on an unimported package stays disarmed.
 */
export class GovernanceAuditor {
  private graph: PropertyGraph;

  constructor(snapshot: GraphSnapshot | PropertyGraph) {
    this.graph = snapshot instanceof PropertyGraph ? snapshot : new PropertyGraph(snapshot);
  }

  audit(options: AuditOptions = {}): GovernanceReport {
    const violations = this.detectAdrDrift();
    const cves = this.detectCves(options.maxCvePaths ?? 6);
    const adrHealth =
      violations.length === 0
        ? 100
        : Math.max(
            0,
            100 -
              violations.reduce((total, violation) => {
                const weight =
                  violation.severity === 'critical'
                    ? 26
                    : violation.severity === 'high'
                      ? 16
                      : violation.severity === 'medium'
                        ? 9
                        : 4;
                return total + weight;
              }, 0),
          );
    const reachable = cves.filter((entry) => entry.reachable);
    const cveHealth =
      reachable.length === 0
        ? 100
        : Math.max(
            0,
            100 -
              reachable.reduce((total, entry) => {
                return total + (entry.severity === 'critical' ? 34 : entry.severity === 'high' ? 22 : 12);
              }, 0),
          );
    const adrCount = this.graph.nodesByLabel('ADR').length;
    const exposedEndpoints = new Set(
      reachable.flatMap((entry) => entry.exposedEndpoints),
    ).size;

    return {
      violations,
      cves,
      adrHealth,
      cveHealth,
      governanceScore: Math.round((adrHealth + cveHealth) / 2),
      counts: {
        adrs: adrCount,
        adrViolations: violations.length,
        criticalViolations: violations.filter((violation) => violation.severity === 'critical').length,
        cves: cves.length,
        reachableCves: reachable.length,
        exposedEndpoints,
      },
    };
  }

  /* ---------------------------------------------------------------- */
  /* ADR drift                                                        */
  /* ---------------------------------------------------------------- */

  detectAdrDrift(): AdrRuleViolation[] {
    const violations: AdrRuleViolation[] = [];

    for (const adr of this.graph.nodesByLabel('ADR')) {
      const status = String(adr.properties.status ?? 'accepted');
      // Superseded records are retained for audit history but no longer bind.
      if (status === 'superseded') continue;
      const forbids = this.graph.outEdges(adr.id, 'FORBIDS_DEPENDENCY');
      for (const forbidden of forbids) {
        const offender = this.graph.getNode(forbidden.to);
        if (!offender) continue;

        // Proof of drift: the offender is still coupled to a protected surface.
        const governed = this.graph
          .outEdges(adr.id, 'GOVERNS')
          .map((edge) => this.graph.getNode(edge.to))
          .filter((node): node is NonNullable<typeof node> => Boolean(node));

        const evidence = governed
          .map((node) => {
            const path =
              node.id === offender.id
                ? [node.id]
                : this.impactPath(node.id, offender.id, 6);
            return { node, path };
          })
          .filter((entry) => entry.path.length > 0)
          .sort((a, b) => a.path.length - b.path.length)[0];

        const evidencePath = evidence ? evidence.path : [offender.id];
        const evidenceLabel = evidence
          ? pathLabel(this.graph, evidencePath)
          : offender.name;

        const severity = severityForAdr(adr.properties, offender, {
          exposesPublicEndpoint: this.graph.outEdges(offender.id, 'EXPOSES').length > 0,
          touchesEndpoint: evidencePath.some((id) => {
            const node = this.graph.getNode(id);
            return node ? node.properties.public === true : false;
          }),
        });
        violations.push({
          id: `adr-drift:${adr.id}:${offender.id}`,
          adrId: String(adr.properties.adr ?? adr.name),
          adrTitle: String(adr.properties.title ?? adr.name),
          status: String(adr.properties.status ?? 'accepted'),
          rule: String(adr.properties.rule ?? ''),
          violation: describeViolation(adr.properties, offender, forbidden.properties),
          severity,
          offendingNodeId: offender.id,
          offendingNodeName: offender.name,
          evidencePath,
          evidenceLabel,
          cypher: adrDriftQuery(String(adr.properties.adr ?? adr.name), offender.id),
          remediation: remediationForAdr(adr.properties, offender),
          fixPatch: fixPatchForAdr(adr, offender, evidencePath),
        });
      }
    }

    const order: Record<AdrRuleViolation['severity'], number> = {
      critical: 0,
      high: 1,
      medium: 2,
      low: 3,
    };
    return violations.sort(
      (a, b) => order[a.severity] - order[b.severity] || a.adrId.localeCompare(b.adrId),
    );
  }

  /**
   * Shortest path along the architectural impact relation, so a proof can hop
   * from a governed file to its symbols and back up the caller chain.
   */
  private impactPath(fromId: string, toId: string, maxHops: number): string[] {
    if (fromId === toId) return [fromId];
    for (const group of this.graph.traverse(fromId, 'downstream', maxHops)) {
      const hit = group.entries.find((entry) => entry.id === toId);
      if (hit) return hit.path;
    }
    return [];
  }

  /* ---------------------------------------------------------------- */
  /* CVE reachability                                                 */
  /* ---------------------------------------------------------------- */

  detectCves(maxPaths = 6): CveReachability[] {
    const results: CveReachability[] = [];

    for (const cve of this.graph.nodesByLabel('CVE')) {
      const cvss = Number(cve.properties.cvss ?? 0);
      const severity = cveSeverity(cvss);
      const allPackages = this.graph
        .inEdges(cve.id, 'HAS_VULNERABILITY')
        .map((edge) => this.graph.getNode(edge.from))
        .filter((node): node is NonNullable<typeof node> => Boolean(node));
      const mitigated = cve.properties.mitigated === true;
      // A package bumped to the patched range no longer ships the vulnerable
      // code path, so it cannot carry the advisory into production. A mitigated
      // advisory is disarmed everywhere, even if an old import line survives.
      const packages = mitigated
        ? []
        : allPackages.filter((node) => node.properties.patched !== true);

      const paths: Array<{ path: string[]; endpoint: string | null }> = [];

      for (const pkg of packages) {
        const importers = this.graph
          .inEdges(pkg.id, 'IMPORTS')
          .map((edge) => this.graph.getNode(edge.from))
          .filter((node): node is NonNullable<typeof node> => Boolean(node));

        for (const file of importers) {
          const definedSymbols = this.graph
            .outEdges(file.id, 'DEFINES')
            .map((edge) => this.graph.getNode(edge.to))
            .filter(
              (node): node is NonNullable<typeof node> =>
                Boolean(node) && node!.label === 'Symbol',
            );

          const symbolPool =
            definedSymbols.length > 0
              ? definedSymbols
              : this.graph
                  .inEdges(file.id, 'IMPORTS')
                  .map((edge) => this.graph.getNode(edge.from))
                  .filter(
                    (node): node is NonNullable<typeof node> =>
                      Boolean(node) && node!.label === 'Symbol',
                  );

          for (const symbol of symbolPool) {
            const handlers = this.endpointHandlersFor(symbol.id);
            if (handlers.length) {
              for (const handler of handlers) {
                const pathNodes = [
                  cve.id,
                  pkg.id,
                  file.id,
                  symbol.id,
                  ...handler.path.slice(1),
                ];
                paths.push({ path: pathNodes, endpoint: handler.endpoint });
              }
            } else {
        paths.push({
          path: [cve.id, pkg.id, file.id, ...(symbol ? [symbol.id] : [])],
          endpoint: null,
        });
            }
          }

          if (!definedSymbols.length && !symbolPool.length) {
            paths.push({ path: [cve.id, pkg.id, file.id], endpoint: null });
          }
        }

        if (!importers.length) {
          paths.push({ path: [cve.id, pkg.id], endpoint: null });
        }
      }

      if (!paths.length) {
        paths.push({ path: [cve.id], endpoint: null });
      }

      const sorted = [...paths].sort((a, b) => {
        const aExposed = a.endpoint ? 1 : 0;
        const bExposed = b.endpoint ? 1 : 0;
        return bExposed - aExposed || a.path.length - b.path.length;
      });

      const primary = sorted[0];
      const reachable = sorted.some((entry) => entry.endpoint !== null);
      const exposedEndpoints = [
        ...new Set(
          sorted
            .map((entry) => entry.endpoint)
            .filter((value): value is string => Boolean(value)),
        ),
      ];
      const extraPaths = sorted
        .filter((entry) => entry.endpoint && entry.endpoint !== primary.endpoint)
        .slice(0, maxPaths);

      results.push({
        id: `cve-reach:${cve.id}`,
        cveId: String(cve.properties.cve ?? cve.name),
        packageName:
          allPackages[0]?.name ?? String(cve.properties.package ?? 'unknown'),
        cvss,
        severity,
        summary: String(cve.properties.summary ?? ''),
        reachable,
        exploitPath: primary.path,
        exploitPathNames: primary.path.map(
          (id) => this.graph.getNode(id)?.name ?? id,
        ),
        exposedEndpoints,
        hops: Math.max(0, primary.path.length - 1),
        cypher: cveReachabilityQuery(String(cve.properties.cve ?? cve.name)),
        remediation: mitigated
          ? `Mitigated: ${allPackages.map((pkg) => pkg.name).join(', ') || 'the package'} sits on a patched range and the advisory is disarmed. Re-run "MATCH (c:CVE {cve: '${String(cve.properties.cve ?? cve.name)}'})<-[:HAS_VULNERABILITY]-(p)" to confirm no unpatched importer.`
          : reachable
            ? `Upgrade ${allPackages.map((pkg) => pkg.name).join(', ') || 'the vulnerable package'} to ${String(cve.properties.fixedIn ?? 'the patched range')}, then re-run the reachability proof.`
            : `Not reachable from any public endpoint today. Still patch to ${String(cve.properties.fixedIn ?? 'the patched range')} before the dependency becomes live.`,
        fixPatch: fixPatchForCve(
          cve.id,
          cve.properties,
          allPackages.map((pkg) => pkg.id),
          extraPaths,
        ),
      });
    }

    const order: Record<CveReachability['severity'], number> = {
      critical: 0,
      high: 1,
      medium: 2,
      low: 3,
    };
    return results.sort(
      (a, b) =>
        Number(b.reachable) - Number(a.reachable) ||
        order[a.severity] - order[b.severity] ||
        b.cvss - a.cvss,
    );
  }

  /** Handlers that expose a public route and depend on `symbolId`. */
  private endpointHandlersFor(
    symbolId: string,
  ): Array<{ endpoint: string; handlerId: string; path: string[] }> {
    const results: Array<{ endpoint: string; handlerId: string; path: string[] }> = [];
    const direct = this.graph.outEdges(symbolId, 'EXPOSES');
    for (const edge of direct) {
      const endpoint = this.graph.getNode(edge.to);
      if (!endpoint) continue;
      results.push({
        endpoint: String(endpoint.properties.route ?? endpoint.name),
        handlerId: symbolId,
        path: [symbolId, endpoint.id],
      });
    }

    // Walk callers upward until a handler exposes a route.
    const visited = new Set<string>([symbolId]);
    const queue: Array<{ id: string; path: string[] }> = [{ id: symbolId, path: [symbolId] }];
    while (queue.length) {
      const current = queue.shift()!;
      if (current.path.length > 6) continue;
      for (const edge of this.graph.inEdges(current.id, 'CALLS')) {
        if (visited.has(edge.from)) continue;
        visited.add(edge.from);
        const path = [...current.path, edge.from];
        const exposes = this.graph.outEdges(edge.from, 'EXPOSES');
        for (const expose of exposes) {
          const endpoint = this.graph.getNode(expose.to);
          if (!endpoint) continue;
          results.push({
            endpoint: String(endpoint.properties.route ?? endpoint.name),
            handlerId: edge.from,
            path: [...path, endpoint.id],
          });
        }
        queue.push({ id: edge.from, path });
      }
    }

    const seen = new Set<string>();
    return results.filter((entry) => {
      const key = `${entry.endpoint}|${entry.handlerId}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  /* ---------------------------------------------------------------- */
  /* Patch application                                                */
  /* ---------------------------------------------------------------- */

  /**
   * Apply a remediation patch and return the new snapshot. This is what the
   * "Simulate Fix" buttons call, so it must be a real mutation, not a mock.
   */
  static applyPatch(snapshot: GraphSnapshot, patch: GraphPatch): GraphSnapshot {
    const graph = new PropertyGraph(snapshot);
    for (const removal of patch.removeEdges ?? []) {
      const candidate = graph
        .outEdges(removal.from)
        .find((edge) => edge.to === removal.to && edge.type === removal.type);
      if (candidate) graph.removeEdge(candidate.id);
    }
    for (const addition of patch.addEdges ?? []) {
      const id = addition.id ?? `${addition.type}:${addition.from}->${addition.to}`;
      if (graph.getEdge(id)) continue;
      if (!graph.hasNode(addition.from) || !graph.hasNode(addition.to)) continue;
      graph.addEdge({ ...addition, id, properties: addition.properties ?? {} });
    }
    for (const node of patch.addNodes ?? []) {
      if (!graph.hasNode(node.id)) graph.addNode(node);
    }
    for (const update of patch.setNodeProperties ?? []) {
      graph.updateNodeProperties(update.id, update.properties);
    }
    return graph.snapshot();
  }
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function cveSeverity(cvss: number): CveReachability['severity'] {
  if (cvss >= 9) return 'critical';
  if (cvss >= 7) return 'high';
  if (cvss >= 4) return 'medium';
  return 'low';
}

function severityForAdr(
  adr: Record<string, string | number | boolean | null>,
  offender: { properties: Record<string, string | number | boolean | null> },
  context: { exposesPublicEndpoint: boolean; touchesEndpoint: boolean } = {
    exposesPublicEndpoint: false,
    touchesEndpoint: false,
  },
): AdrRuleViolation['severity'] {
  const status = String(adr.status ?? 'accepted');
  // A superseded decision is history, not drift; callers filter those out.
  if (status === 'proposed') return 'medium';
  if (status === 'deprecated') return 'low';
  if (context.exposesPublicEndpoint || String(offender.properties.criticality ?? '') === 'critical') {
    return 'critical';
  }
  if (context.touchesEndpoint || offender.properties.public === true) return 'critical';
  if (String(offender.properties.criticality ?? '') === 'high') return 'high';
  return 'high';
}

function describeViolation(
  adr: Record<string, string | number | boolean | null>,
  offender: { name: string; properties: Record<string, string | number | boolean | null> },
  edgeProps: Record<string, string | number | boolean | null>,
): string {
  const reason = String(edgeProps.reason ?? adr.rule ?? 'forbidden dependency');
  const kind = String(offender.properties.kind ?? 'symbol');
  return `${offender.name} (${kind}) breaches the rule: ${reason}.`;
}

function remediationForAdr(
  adr: Record<string, string | number | boolean | null>,
  offender: { name: string },
): string {
  const id = String(adr.adr ?? 'ADR');
  return `Remove the FORBIDS_DEPENDENCY edge after refactoring ${offender.name} behind the compliant seam. Re-run "MATCH (a:ADR)-[:FORBIDS_DEPENDENCY]->(s) RETURN a.adr, s.name" and confirm zero rows for ${id}.`;
}

function fixPatchForAdr(
  adr: { id: string; properties: Record<string, string | number | boolean | null> },
  offender: { id: string },
  evidencePath: string[],
): GraphPatch {
  const removeEdges: NonNullable<GraphPatch['removeEdges']> = [
    { from: adr.id, to: offender.id, type: 'FORBIDS_DEPENDENCY' },
  ];
  // If the drift proof runs through a legacy importer, cut that import too.
  const intermediate = evidencePath.slice(1, -1).filter((id) => id.startsWith('file:'));
  for (const fileId of intermediate) {
    removeEdges.push({ from: fileId, to: offender.id, type: 'IMPORTS' });
  }
  return {
    description: `Satisfy ${String(adr.properties.adr ?? 'ADR')} by removing the forbidden dependency on ${offender.id}.`,
    removeEdges,
    setNodeProperties: [
      {
        id: adr.id,
        properties: { status: 'enforced', lastVerified: 'simulated-fix' },
      },
    ],
  };
}

function fixPatchForCve(
  cveId: string,
  cveProps: Record<string, string | number | boolean | null>,
  packageIds: string[],
  extraPaths: Array<{ path: string[]; endpoint: string | null }>,
): GraphPatch {
  const fixedIn = String(cveProps.fixedIn ?? '');
  const setNodeProperties: NonNullable<GraphPatch['setNodeProperties']> = packageIds.map((id) => ({
    id,
    properties: {
      patched: true,
      patchedTo: fixedIn || 'latest',
      advisory: String(cveProps.cve ?? cveId),
    },
  }));
  // Record the disarmed advisory by moving the CVE to a mitigated state.
  setNodeProperties.push({
    id: cveId,
    properties: { mitigated: true, reachable: false },
  });
  // Cut any residual direct CALLS edges into the vulnerable parser if present.
  const removeEdges: GraphPatch['removeEdges'] = [];
  for (const entry of extraPaths) {
    for (let i = 0; i < entry.path.length - 1; i += 1) {
      const from = entry.path[i];
      const to = entry.path[i + 1];
      if (from.startsWith('sym:') && to.startsWith('sym:')) {
        removeEdges.push({ from, to, type: 'CALLS' });
      }
    }
  }
  return {
    description: `Patch ${String(cveProps.cve ?? cveId)} to ${fixedIn || 'latest'} and mark the advisory mitigated.`,
    setNodeProperties,
    removeEdges,
  };
}

function pathLabel(graph: PropertyGraph, path: string[]): string {
  return path
    .map((id) => {
      const node = graph.getNode(id);
      if (!node) return id;
      const labels: Record<NodeLabel, string> = {
        File: 'file',
        Symbol: 'symbol',
        ADR: 'ADR',
        Package: 'package',
        CVE: 'CVE',
        AgentSession: 'agent',
      };
      return `${labels[node.label]} ${node.name}`;
    })
    .join(' → ');
}

export function adrDriftQuery(adrId: string, offenderId: string): string {
  return [
    `MATCH (a:ADR {adr: "${adrId}"})-[:FORBIDS_DEPENDENCY]->(offender)`,
    `WHERE offender.id = "${offenderId}"`,
    `OPTIONAL MATCH p = shortestPath((governed)<-[:GOVERNS]-(a))`,
    `RETURN a.adr AS adr, a.rule AS rule, offender.name AS offender,`,
    `       [n IN nodes(p) | n.name] AS proofPath`,
  ].join('\n');
}

export function cveReachabilityQuery(cveId: string): string {
  return [
    `MATCH (cve:CVE {cve: "${cveId}"})<-[:HAS_VULNERABILITY]-(pkg:Package)`,
    `MATCH (pkg)<-[:IMPORTS]-(file:File)-[:DEFINES]->(symbol:Symbol)`,
    `MATCH (symbol)<-[:CALLS*1..4]-(handler:Symbol)-[:EXPOSES]->(endpoint:Symbol)`,
    `RETURN DISTINCT cve.cve AS cve, pkg.name AS package, file.path AS file,`,
    `       symbol.name AS symbol, handler.name AS handler, endpoint.route AS endpoint`,
  ].join('\n');
}
