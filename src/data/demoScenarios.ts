import type {
  EdgeType,
  GraphEdge,
  GraphNode,
  GraphSnapshot,
  NodeLabel,
  Properties,
  Scenario,
} from '@/types/graph';

/** Terse node factory used by the curated demo scenarios. */
function n(
  id: string,
  label: NodeLabel,
  name: string,
  properties: Properties = {},
): GraphNode {
  return { id, label, name, properties: { name, ...properties } };
}

/** Terse relationship factory. */
function e(
  type: EdgeType,
  from: string,
  to: string,
  properties: Properties = {},
): GraphEdge {
  return { id: `${type}:${from}->${to}`, type, from, to, properties };
}

const file = (path: string, loc = 180, language = 'typescript') =>
  n(`file:${path}`, 'File', path, { path, loc, language, module: path.split('/')[0] });

const sym = (
  name: string,
  filePath: string,
  kind: string,
  extra: Properties = {},
) => n(`sym:${name}`, 'Symbol', name, { kind, file: filePath, ...extra });

const endpoint = (route: string) =>
  n(`endpoint:${route}`, 'Symbol', route, {
    kind: 'endpoint',
    route,
    public: true,
    method: route.split(' ')[0],
  });

const pkg = (name: string, version: string, license = 'MIT') =>
  n(`pkg:${name}@${version}`, 'Package', `${name}@${version}`, { name, version, license });

const cve = (
  id: string,
  cvss: number,
  severity: string,
  summary: string,
  fixedIn: string,
) => n(`cve:${id}`, 'CVE', id, { cve: id, cvss, severity, summary, fixedIn });

const adr = (
  id: string,
  title: string,
  status: string,
  rule: string,
  owner: string,
) => n(`adr:${id}`, 'ADR', title, { adr: id, title, status, rule, owner, decided: '2025-11-04' });

/* ------------------------------------------------------------------ */
/* Scenario 1 — FinCore Gateway                                        */
/* ------------------------------------------------------------------ */

const fincoreNodeList: GraphNode[] = [
  file('api/payments.ts', 412),
  file('api/webhooks.ts', 268),
  file('payments/process.ts', 386),
  file('payments/authorize.ts', 214),
  file('payments/refund.ts', 176),
  file('ledger/write.ts', 302),
  file('ledger/settle.ts', 244),
  file('crypto/sign.ts', 158),
  file('config/loader.ts', 96),
  file('packages/legacy-xml/index.js', 64, 'javascript'),
  file('scripts/seed.ts', 72),

  sym('handleCreatePayment', 'api/payments.ts', 'function', { complexity: 18 }),
  sym('handleStripeWebhook', 'api/webhooks.ts', 'function', { complexity: 22 }),
  sym('processPayment', 'payments/process.ts', 'function', { complexity: 34 }),
  sym('authorizePayment', 'payments/authorize.ts', 'function', { complexity: 21 }),
  sym('refundPayment', 'payments/refund.ts', 'function', { complexity: 12 }),
  sym('writeLedgerEntry', 'ledger/write.ts', 'function', { complexity: 16 }),
  sym('settleBatch', 'ledger/settle.ts', 'function', { complexity: 25 }),
  sym('signPayload', 'crypto/sign.ts', 'function', { complexity: 9 }),
  sym('loadLegacyConfig', 'config/loader.ts', 'function', { complexity: 7 }),
  sym('parseXmlInvoice', 'packages/legacy-xml/index.js', 'function', { complexity: 14 }),
  sym('seedDatabase', 'scripts/seed.ts', 'function', { complexity: 6 }),
  endpoint('POST /api/payments'),
  endpoint('POST /api/webhooks/stripe'),
  endpoint('POST /api/refunds'),

  pkg('express', '4.19.2'),
  pkg('stripe-sdk', '9.4.1'),
  pkg('xml-parse', '1.4.2', 'Apache-2.0'),
  pkg('lodash', '4.17.19'),
  pkg('minimist', '1.2.5'),

  cve(
    'CVE-2026-4189',
    9.8,
    'critical',
    'xml-parse < 1.4.3 deserialises untrusted entities, allowing prototype pollution that escalates to RCE when the parsed object reaches JSON.stringify().',
    '1.4.3',
  ),
  cve(
    'CVE-2026-7077',
    7.5,
    'high',
    'minimist 1.2.5 prototype pollution via crafted argv. Not reachable: only used by the offline seed script, which never runs in production.',
    '1.2.8',
  ),
  cve(
    'CVE-2025-9921',
    6.5,
    'medium',
    'lodash 4.17.19 prototype pollution in the zipObjectDeep helper. Reachable through the batch settlement path.',
    '4.17.21',
  ),

  adr(
    'ADR-004',
    'PCI card data must flow through packages/crypto-signer',
    'accepted',
    'No file outside packages/crypto-signer may import raw key material or call signPayload on unvalidated input.',
    'security-guild',
  ),
  adr(
    'ADR-002',
    'Public endpoints must not write to the ledger directly',
    'accepted',
    'API handlers must publish through the payments domain; direct ledger writes bypass double-entry validation.',
    'payments-guild',
  ),
  adr(
    'ADR-007',
    'No direct calls into legacy-xml from config',
    'superseded',
    'Configuration loading must stay declarative; legacy-xml is quarantined behind the ingestion service.',
    'platform-guild',
  ),
];

const fincoreEdges: GraphEdge[] = [
  e('DEFINES', 'file:api/payments.ts', 'sym:handleCreatePayment'),
  e('DEFINES', 'file:api/webhooks.ts', 'sym:handleStripeWebhook'),
  e('DEFINES', 'file:payments/process.ts', 'sym:processPayment'),
  e('DEFINES', 'file:payments/authorize.ts', 'sym:authorizePayment'),
  e('DEFINES', 'file:payments/refund.ts', 'sym:refundPayment'),
  e('DEFINES', 'file:ledger/write.ts', 'sym:writeLedgerEntry'),
  e('DEFINES', 'file:ledger/settle.ts', 'sym:settleBatch'),
  e('DEFINES', 'file:crypto/sign.ts', 'sym:signPayload'),
  e('DEFINES', 'file:config/loader.ts', 'sym:loadLegacyConfig'),
  e('DEFINES', 'file:packages/legacy-xml/index.js', 'sym:parseXmlInvoice'),
  e('DEFINES', 'file:scripts/seed.ts', 'sym:seedDatabase'),
  e('EXPOSES', 'sym:handleCreatePayment', 'endpoint:POST /api/payments', { framework: 'express' }),
  e('EXPOSES', 'sym:handleStripeWebhook', 'endpoint:POST /api/webhooks/stripe', { framework: 'express' }),
  e('EXPOSES', 'sym:refundPayment', 'endpoint:POST /api/refunds', { framework: 'express' }),

  e('CALLS', 'sym:handleCreatePayment', 'sym:authorizePayment', { line: 84 }),
  e('CALLS', 'sym:handleCreatePayment', 'sym:processPayment', { line: 91 }),
  e('CALLS', 'sym:handleStripeWebhook', 'sym:processPayment', { line: 133 }),
  e('CALLS', 'sym:handleStripeWebhook', 'sym:signPayload', { line: 121 }),
  e('CALLS', 'sym:processPayment', 'sym:authorizePayment', { line: 147 }),
  e('CALLS', 'sym:processPayment', 'sym:writeLedgerEntry', { line: 188 }),
  e('CALLS', 'sym:processPayment', 'sym:signPayload', { line: 201 }),
  e('CALLS', 'sym:authorizePayment', 'sym:signPayload', { line: 66 }),
  e('CALLS', 'sym:authorizePayment', 'sym:loadLegacyConfig', { line: 71 }),
  e('CALLS', 'sym:refundPayment', 'sym:writeLedgerEntry', { line: 58 }),
  e('CALLS', 'sym:refundPayment', 'sym:processPayment', { line: 64 }),
  e('CALLS', 'sym:writeLedgerEntry', 'sym:settleBatch', { line: 102 }),
  e('CALLS', 'sym:settleBatch', 'sym:signPayload', { line: 155 }),
  e('CALLS', 'sym:loadLegacyConfig', 'sym:parseXmlInvoice', { line: 23 }),
  e('CALLS', 'sym:parseXmlInvoice', 'sym:signPayload', { line: 41 }),

  e('IMPORTS', 'file:api/payments.ts', 'pkg:express@4.19.2'),
  e('IMPORTS', 'file:payments/process.ts', 'pkg:stripe-sdk@9.4.1'),
  e('IMPORTS', 'file:api/webhooks.ts', 'pkg:xml-parse@1.4.2'),
  e('IMPORTS', 'file:packages/legacy-xml/index.js', 'pkg:xml-parse@1.4.2'),
  e('IMPORTS', 'file:config/loader.ts', 'file:packages/legacy-xml/index.js'),
  e('IMPORTS', 'file:ledger/settle.ts', 'pkg:lodash@4.17.19'),
  e('IMPORTS', 'file:crypto/sign.ts', 'pkg:stripe-sdk@9.4.1'),
  e('IMPORTS', 'file:api/webhooks.ts', 'pkg:express@4.19.2'),
  e('IMPORTS', 'file:ledger/write.ts', 'pkg:lodash@4.17.19'),

  e('CALLS', 'sym:handleStripeWebhook', 'sym:parseXmlInvoice', { line: 118 }),

  e('HAS_VULNERABILITY', 'pkg:xml-parse@1.4.2', 'cve:CVE-2026-4189', { introduced: '2025-10-18' }),
  e('HAS_VULNERABILITY', 'pkg:lodash@4.17.19', 'cve:CVE-2025-9921', { introduced: '2025-06-02' }),
  e('HAS_VULNERABILITY', 'pkg:minimist@1.2.5', 'cve:CVE-2026-7077', { introduced: '2025-09-11' }),
  e('IMPORTS', 'file:scripts/seed.ts', 'pkg:minimist@1.2.5'),

  e('GOVERNS', 'adr:ADR-004', 'file:crypto/sign.ts', { scope: 'allowed-owner' }),
  e('GOVERNS', 'adr:ADR-004', 'sym:signPayload', { scope: 'critical-symbol' }),
  e('GOVERNS', 'adr:ADR-002', 'file:ledger/write.ts', { scope: 'protected-resource' }),
  e('GOVERNS', 'adr:ADR-007', 'file:config/loader.ts', { scope: 'forbidden-caller' }),
  e('FORBIDS_DEPENDENCY', 'adr:ADR-004', 'sym:authorizePayment', { reason: 'unvalidated signPayload call' }),
  e('FORBIDS_DEPENDENCY', 'adr:ADR-002', 'sym:handleStripeWebhook', { reason: 'direct ledger write' }),
  e('FORBIDS_DEPENDENCY', 'adr:ADR-007', 'sym:loadLegacyConfig', { reason: 'legacy-xml import' }),
];

/* ------------------------------------------------------------------ */
/* Scenario 2 — Multi-Agent Swarm                                      */
/* ------------------------------------------------------------------ */

const swarmNodeList: GraphNode[] = [
  file('services/checkout.ts', 322),
  file('services/inventory.ts', 274),
  file('services/pricing.ts', 198),
  file('services/ledger.ts', 356),
  file('services/notify.ts', 142),
  file('services/gateway.ts', 210),
  sym('beginCheckout', 'services/checkout.ts', 'function', { complexity: 19 }),
  sym('reserveInventory', 'services/inventory.ts', 'function', { complexity: 24 }),
  sym('priceCart', 'services/pricing.ts', 'function', { complexity: 15 }),
  sym('applyDiscounts', 'services/pricing.ts', 'function', { complexity: 27 }),
  sym('commitLedger', 'services/ledger.ts', 'function', { complexity: 31 }),
  sym('reverseLedger', 'services/ledger.ts', 'function', { complexity: 18 }),
  sym('sendReceipt', 'services/notify.ts', 'function', { complexity: 6 }),
  sym('sendFraudAlert', 'services/notify.ts', 'function', { complexity: 8 }),
  sym('authorizeCard', 'services/gateway.ts', 'function', { complexity: 20 }),
  endpoint('POST /checkout'),
  endpoint('POST /refund'),
  endpoint('POST /fraud-review'),
  n('agent:security', 'AgentSession', 'Agent-Security', {
    agent: 'Agent-Security',
    model: 'claude-sonnet',
    intent: 'Harden fraud-review path',
    status: 'active',
    color: '#EF4444',
  }),
  n('agent:payments', 'AgentSession', 'Agent-Payments', {
    agent: 'Agent-Payments',
    model: 'gpt-5.2-codex',
    intent: 'Add idempotency keys to checkout',
    status: 'active',
    color: '#06B6D4',
  }),
  n('agent:ledger', 'AgentSession', 'Agent-Ledger', {
    agent: 'Agent-Ledger',
    model: 'gemini-2.5-pro',
    intent: 'Migrate double-entry invariants',
    status: 'active',
    color: '#F59E0B',
  }),
];

const swarmEdges: GraphEdge[] = [
  e('DEFINES', 'file:services/checkout.ts', 'sym:beginCheckout'),
  e('DEFINES', 'file:services/inventory.ts', 'sym:reserveInventory'),
  e('DEFINES', 'file:services/pricing.ts', 'sym:priceCart'),
  e('DEFINES', 'file:services/pricing.ts', 'sym:applyDiscounts'),
  e('DEFINES', 'file:services/ledger.ts', 'sym:commitLedger'),
  e('DEFINES', 'file:services/ledger.ts', 'sym:reverseLedger'),
  e('DEFINES', 'file:services/notify.ts', 'sym:sendReceipt'),
  e('DEFINES', 'file:services/notify.ts', 'sym:sendFraudAlert'),
  e('DEFINES', 'file:services/gateway.ts', 'sym:authorizeCard'),
  e('EXPOSES', 'sym:beginCheckout', 'endpoint:POST /checkout', { framework: 'fastify' }),
  e('EXPOSES', 'sym:reverseLedger', 'endpoint:POST /refund', { framework: 'fastify' }),
  e('EXPOSES', 'sym:sendFraudAlert', 'endpoint:POST /fraud-review', { framework: 'fastify' }),

  e('CALLS', 'sym:beginCheckout', 'sym:reserveInventory'),
  e('CALLS', 'sym:beginCheckout', 'sym:priceCart'),
  e('CALLS', 'sym:beginCheckout', 'sym:authorizeCard'),
  e('CALLS', 'sym:beginCheckout', 'sym:commitLedger'),
  e('CALLS', 'sym:priceCart', 'sym:applyDiscounts'),
  e('CALLS', 'sym:authorizeCard', 'sym:commitLedger'),
  e('CALLS', 'sym:commitLedger', 'sym:sendReceipt'),
  e('CALLS', 'sym:reverseLedger', 'sym:commitLedger'),
  e('CALLS', 'sym:reverseLedger', 'sym:sendFraudAlert'),
  e('CALLS', 'sym:reserveInventory', 'sym:applyDiscounts'),

  e('HOLDS_LOCK', 'agent:ledger', 'sym:commitLedger', { ttlMs: 900000, intent: 'double-entry migration' }),
  e('HOLDS_LOCK', 'agent:payments', 'sym:beginCheckout', { ttlMs: 900000, intent: 'idempotency keys' }),
];

/* ------------------------------------------------------------------ */
/* Scenario 3 — Post-Remediation Verified                              */
/* ------------------------------------------------------------------ */

const verifiedNodeList: GraphNode[] = [
  file('api/payments.ts', 396),
  file('payments/process.ts', 342),
  file('payments/authorize.ts', 198),
  file('ledger/write.ts', 288),
  file('crypto/sign.ts', 164),
  file('config/loader.ts', 88),
  sym('handleCreatePayment', 'api/payments.ts', 'function', { complexity: 14 }),
  sym('processPayment', 'payments/process.ts', 'function', { complexity: 22 }),
  sym('authorizePayment', 'payments/authorize.ts', 'function', { complexity: 17 }),
  sym('writeLedgerEntry', 'ledger/write.ts', 'function', { complexity: 13 }),
  sym('signPayload', 'crypto/sign.ts', 'function', { complexity: 8 }),
  sym('loadConfig', 'config/loader.ts', 'function', { complexity: 5 }),
  endpoint('POST /api/payments'),
  endpoint('POST /api/webhooks/stripe'),
  pkg('express', '5.1.0'),
  pkg('stripe-sdk', '9.4.1'),
  pkg('xml-parse', '1.4.3', 'Apache-2.0'),
  pkg('lodash', '4.17.21'),
  cve(
    'CVE-2026-4189',
    9.8,
    'critical',
    'Patched in xml-parse 1.4.3. Retained in the graph as a closed advisory so drift checks stay historical.',
    '1.4.3',
  ),
  adr(
    'ADR-004',
    'PCI card data must flow through packages/crypto-signer',
    'accepted',
    'No file outside packages/crypto-signer may import raw key material or call signPayload on unvalidated input.',
    'security-guild',
  ),
  adr(
    'ADR-002',
    'Public endpoints must not write to the ledger directly',
    'accepted',
    'API handlers must publish through the payments domain; direct ledger writes bypass double-entry validation.',
    'payments-guild',
  ),
];

const verifiedEdges: GraphEdge[] = [
  e('DEFINES', 'file:api/payments.ts', 'sym:handleCreatePayment'),
  e('DEFINES', 'file:payments/process.ts', 'sym:processPayment'),
  e('DEFINES', 'file:payments/authorize.ts', 'sym:authorizePayment'),
  e('DEFINES', 'file:ledger/write.ts', 'sym:writeLedgerEntry'),
  e('DEFINES', 'file:crypto/sign.ts', 'sym:signPayload'),
  e('DEFINES', 'file:config/loader.ts', 'sym:loadConfig'),
  e('EXPOSES', 'sym:handleCreatePayment', 'endpoint:POST /api/payments', { framework: 'express' }),
  e('EXPOSES', 'sym:handleCreatePayment', 'endpoint:POST /api/webhooks/stripe', { framework: 'express' }),
  e('CALLS', 'sym:handleCreatePayment', 'sym:authorizePayment'),
  e('CALLS', 'sym:handleCreatePayment', 'sym:processPayment'),
  e('CALLS', 'sym:processPayment', 'sym:authorizePayment'),
  e('CALLS', 'sym:processPayment', 'sym:writeLedgerEntry'),
  e('CALLS', 'sym:authorizePayment', 'sym:signPayload'),
  e('CALLS', 'sym:authorizePayment', 'sym:loadConfig'),
  e('CALLS', 'sym:writeLedgerEntry', 'sym:signPayload'),
  e('IMPORTS', 'file:api/payments.ts', 'pkg:express@5.1.0'),
  e('IMPORTS', 'file:payments/process.ts', 'pkg:stripe-sdk@9.4.1'),
  e('IMPORTS', 'file:config/loader.ts', 'pkg:xml-parse@1.4.3'),
  e('IMPORTS', 'file:ledger/write.ts', 'pkg:lodash@4.17.21'),
  e('GOVERNS', 'adr:ADR-004', 'file:crypto/sign.ts', { scope: 'allowed-owner' }),
  e('GOVERNS', 'adr:ADR-002', 'file:ledger/write.ts', { scope: 'protected-resource' }),
];

function snapshot(nodes: GraphNode[], edges: GraphEdge[]): GraphSnapshot {
  return { nodes, edges };
}

export const DEMO_SCENARIOS: Scenario[] = [
  {
    id: 'fincore',
    name: 'FinCore Gateway',
    tagline: 'CVE-2026-4189 + ADR-004 Drift',
    description:
      'A live payments gateway with one critical RCE reachable from a public webhook, three ADR violations, and a refactor that must follow the call graph, not the folder tree.',
    focusNodeId: 'cve:CVE-2026-4189',
    accent: 'danger',
    graph: snapshot(fincoreNodeList, fincoreEdges),
  },
  {
    id: 'swarm',
    name: 'Multi-Agent Swarm',
    tagline: '3 Concurrent Agents',
    description:
      'Agent-Ledger holds commitLedger, Agent-Payments holds beginCheckout — and their two-hop write surfaces already overlap. Watch the third agent\'s write get blocked three hops from where it was headed, before it becomes a merge conflict.',
    focusNodeId: 'sym:commitLedger',
    accent: 'agent',
    graph: snapshot(swarmNodeList, swarmEdges),
  },
  {
    id: 'verified',
    name: 'Post-Remediation Verified',
    tagline: 'Clean, verified monorepo',
    description:
      'The same FinCore architecture after remediation: patched xml-parse, no direct ledger writes, ADR-004 satisfied. Governance score 100.',
    focusNodeId: 'sym:processPayment',
    accent: 'healthy',
    graph: snapshot(verifiedNodeList, verifiedEdges),
  },
];

export const DEFAULT_SCENARIO_ID = 'fincore' as const;

export function getScenario(id: string): Scenario {
  return DEMO_SCENARIOS.find((scenario) => scenario.id === id) ?? DEMO_SCENARIOS[0];
}

export function cloneSnapshot(graph: GraphSnapshot): GraphSnapshot {
  return {
    nodes: graph.nodes.map((node) => ({ ...node, properties: { ...node.properties } })),
    edges: graph.edges.map((edge) => ({ ...edge, properties: { ...edge.properties } })),
  };
}
