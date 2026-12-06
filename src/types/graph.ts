/**
 * Core type contracts for RippleGraph.
 *
 * The graph model mirrors the openCypher property-graph model used by Relate:
 * nodes carry a single primary label plus typed properties, relationships carry
 * a type and their own properties. Everything serialises to plain JSON so the
 * same payload can be replayed by the native `relate` CLI.
 */

export type NodeLabel = 'File' | 'Symbol' | 'ADR' | 'Package' | 'CVE' | 'AgentSession';

export type EdgeType =
  | 'DEFINES'
  | 'CALLS'
  | 'IMPORTS'
  | 'HAS_VULNERABILITY'
  | 'GOVERNS'
  | 'FORBIDS_DEPENDENCY'
  | 'HOLDS_LOCK'
  | 'EXPOSES'
  | 'DEPENDS_ON'
  | 'AFFECTS';

export type PropertyValue = string | number | boolean | null;

export type Properties = Record<string, PropertyValue>;

export interface GraphNode {
  id: string;
  label: NodeLabel;
  /** Human readable primary name; also mirrored into properties.name. */
  name: string;
  properties: Properties;
  /** Optional layout hint from the source scenario. */
  position?: { x: number; y: number };
}

export interface GraphEdge {
  id: string;
  type: EdgeType;
  from: string;
  to: string;
  properties: Properties;
}

export interface GraphSnapshot {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/* ------------------------------------------------------------------ */
/* Cypher / Relate envelope                                            */
/* ------------------------------------------------------------------ */

export type RelateColumnType =
  | 'String'
  | 'Integer'
  | 'Float'
  | 'Boolean'
  | 'List'
  | 'Map'
  | 'Node'
  | 'Relationship'
  | 'Path'
  | 'Null';

export interface RelateColumn {
  name: string;
  type: RelateColumnType;
}

export type RelateRowValue =
  | string
  | number
  | boolean
  | null
  | RelateRowValue[]
  | { [key: string]: RelateRowValue }
  | RelateNodeProjection
  | RelateRelationshipProjection;

export interface RelateNodeProjection {
  __kind: 'node';
  id: string;
  labels: string[];
  properties: Properties;
}

export interface RelateRelationshipProjection {
  __kind: 'relationship';
  id: string;
  type: string;
  startNode: string;
  endNode: string;
  properties: Properties;
}

export interface RelateNotification {
  severity: 'INFORMATION' | 'WARNING';
  code: string;
  title: string;
  description: string;
}

/**
 * The exact shape emitted by `relate --mode envelope`.
 * RippleGraph renders this verbatim in the Cypher console.
 */
export interface CypherEnvelope {
  columnTypes: RelateColumn[];
  columns: string[];
  notifications: RelateNotification[];
  rows: Array<Record<string, RelateRowValue>>;
  truncated: boolean;
  executionMs: number;
}

export interface CypherRunResult {
  envelope: CypherEnvelope;
  /** Working graph after the statement (mutations persist). */
  graph: GraphSnapshot;
  /** True when the statement wrote to the graph. */
  mutated: boolean;
}

/* ------------------------------------------------------------------ */
/* Blast radius                                                        */
/* ------------------------------------------------------------------ */

export interface HopEntry {
  id: string;
  name: string;
  label: NodeLabel;
  /** Short label of the connecting relationship, e.g. CALLS. */
  via: string;
  hop: number;
  /** Ordered node ids from origin to this node. */
  path: string[];
  risk: number;
  isEndpoint: boolean;
}

export interface HopGroup {
  hop: number;
  entries: HopEntry[];
}

export interface BlastResult {
  originId: string;
  originName: string;
  originLabel: NodeLabel;
  maxHops: number;
  downstream: HopGroup[];
  upstream: HopGroup[];
  affectedEndpoints: HopEntry[];
  /** 0–100 deterministic impact score. */
  riskScore: number;
  riskBand: 'low' | 'moderate' | 'high' | 'critical';
  /** Safe refactoring order, shallowest first. */
  remediationOrder: Array<{
    step: number;
    nodeId: string;
    name: string;
    label: NodeLabel;
    hop: number;
    action: string;
  }>;
  totalAffected: number;
  directCallers: number;
  directCallees: number;
  criticalPath: string[];
}

/* ------------------------------------------------------------------ */
/* Governance                                                          */
/* ------------------------------------------------------------------ */

export interface AdrRuleViolation {
  id: string;
  adrId: string;
  adrTitle: string;
  status: string;
  rule: string;
  violation: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  offendingNodeId: string;
  offendingNodeName: string;
  evidencePath: string[];
  evidenceLabel: string;
  cypher: string;
  remediation: string;
  fixPatch: GraphPatch;
}

export interface CveReachability {
  id: string;
  cveId: string;
  packageName: string;
  cvss: number;
  severity: 'low' | 'medium' | 'high' | 'critical';
  summary: string;
  reachable: boolean;
  exploitPath: string[];
  exploitPathNames: string[];
  exposedEndpoints: string[];
  hops: number;
  cypher: string;
  remediation: string;
  fixPatch: GraphPatch;
}

export interface GraphPatch {
  description: string;
  removeEdges?: Array<{ from: string; to: string; type: EdgeType }>;
  addEdges?: Array<Omit<GraphEdge, 'id'> & { id?: string }>;
  setNodeProperties?: Array<{ id: string; properties: Properties }>;
  addNodes?: GraphNode[];
}

export interface GovernanceReport {
  violations: AdrRuleViolation[];
  cves: CveReachability[];
  adrHealth: number;
  cveHealth: number;
  governanceScore: number;
  counts: {
    adrs: number;
    adrViolations: number;
    criticalViolations: number;
    cves: number;
    reachableCves: number;
    exposedEndpoints: number;
  };
}

/* ------------------------------------------------------------------ */
/* Multi-agent coordination                                            */
/* ------------------------------------------------------------------ */

export interface LockCandidate {
  nodeId: string;
  nodeName: string;
  hops: number;
  closure: string[];
}

export interface AgentLock {
  id: string;
  agentId: string;
  agentName: string;
  agentColor: string;
  nodeId: string;
  nodeName: string;
  acquiredAt: number;
  ttlMs: number;
  /** Transitive closure of nodes this agent may write to. */
  closure: string[];
  intent: string;
}

export interface LockConflict {
  lock: AgentLock;
  /** Exact multi-hop path proving the collision, e.g. Agent -> A -> B -> C. */
  path: string[];
  pathNames: string[];
  overlapNodeIds: string[];
  hops: number;
  cypher: string;
}

export interface LockResult {
  ok: boolean;
  lock?: AgentLock;
  conflict?: LockConflict;
  candidate: LockCandidate;
  /** Agent that made the request, so a blocked write can be attributed. */
  agentName?: string;
  evaluatedEdges: number;
  executionMs: number;
}

export interface AgentDefinition {
  id: string;
  name: string;
  color: string;
  intent: string;
  defaultTargetId: string;
}

/* ------------------------------------------------------------------ */
/* Ingestion                                                           */
/* ------------------------------------------------------------------ */

export interface IngestFile {
  path: string;
  content: string;
}

export interface IngestResult {
  graph: GraphSnapshot;
  filesParsed: number;
  nodesCreated: number;
  edgesCreated: number;
  adrsFound: number;
  packagesFound: number;
  warnings: string[];
  languageBreakdown: Record<string, number>;
}

/* ------------------------------------------------------------------ */
/* Scenarios                                                           */
/* ------------------------------------------------------------------ */

export type ScenarioId = 'fincore' | 'swarm' | 'verified';

export interface Scenario {
  id: ScenarioId;
  name: string;
  tagline: string;
  description: string;
  /** Node id selected on load so the demo opens with impact in view. */
  focusNodeId: string;
  accent: 'danger' | 'agent' | 'healthy';
  graph: GraphSnapshot;
}

/* ------------------------------------------------------------------ */
/* NL → Cypher                                                         */
/* ------------------------------------------------------------------ */

export interface NlTranslation {
  cypher: string;
  rationale: string;
  matchedIntent: string;
  confidence: number;
  source: 'deterministic' | 'gemini' | 'openai';
  examplePrompts: string[];
}
