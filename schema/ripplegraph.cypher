// RippleGraph — Relate property-graph schema and demo seed
// ---------------------------------------------------------------------------
// Target: relate 1.5.0 (the embedded openCypher engine from relatedb.ai).
//
// Replay the whole file into a fresh store:
//
//   relate query --database ./ripplegraph.rl --mode envelope < schema/ripplegraph.cypher
//
// Read it back (always read-only, so nothing checkpoints):
//
//   relate --database ./ripplegraph.rl --read-only --mode table \
//     "MATCH (n) RETURN labels(n)[0] AS label, count(n) AS nodes ORDER BY label"
//
// Notes on the dialect:
//   * Constraint syntax is `CREATE CONSTRAINT <name> IF NOT EXISTS FOR
//     (n:Label) REQUIRE n.id IS UNIQUE` — `FOR` names the entity, `REQUIRE`
//     states the rule.
//   * Statements are separated by `;`. `relate query` reads them from stdin.
//   * The seed is FinCore Gateway, the scenario the app opens with: one critical
//     CVE reachable from a public webhook, plus two live ADR violations.
//   * Every node MERGEs on `id`, so replaying the file twice changes nothing.
// ---------------------------------------------------------------------------

// ---- Schema ---------------------------------------------------------------
CREATE CONSTRAINT file_id IF NOT EXISTS FOR (n:File) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT symbol_id IF NOT EXISTS FOR (n:Symbol) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT package_id IF NOT EXISTS FOR (n:Package) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT cve_id IF NOT EXISTS FOR (n:CVE) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT adr_id IF NOT EXISTS FOR (n:ADR) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT agent_id IF NOT EXISTS FOR (n:AgentSession) REQUIRE n.id IS UNIQUE;

// Supporting indexes: the app's hot lookups are by name and by path.
CREATE INDEX symbol_name IF NOT EXISTS FOR (n:Symbol) ON (n.name);
CREATE INDEX file_path IF NOT EXISTS FOR (n:File) ON (n.path);
CREATE INDEX cve_cvss IF NOT EXISTS FOR (n:CVE) ON (n.cvss);

// ---- Files ----------------------------------------------------------------
MERGE (f:File {id: "file:api/payments.ts"}) SET f += {name: "api/payments.ts", path: "api/payments.ts", loc: 412, language: "typescript", module: "api"};
MERGE (f:File {id: "file:api/webhooks.ts"}) SET f += {name: "api/webhooks.ts", path: "api/webhooks.ts", loc: 268, language: "typescript", module: "api"};
MERGE (f:File {id: "file:payments/process.ts"}) SET f += {name: "payments/process.ts", path: "payments/process.ts", loc: 386, language: "typescript", module: "payments"};
MERGE (f:File {id: "file:payments/authorize.ts"}) SET f += {name: "payments/authorize.ts", path: "payments/authorize.ts", loc: 214, language: "typescript", module: "payments"};
MERGE (f:File {id: "file:payments/refund.ts"}) SET f += {name: "payments/refund.ts", path: "payments/refund.ts", loc: 176, language: "typescript", module: "payments"};
MERGE (f:File {id: "file:ledger/write.ts"}) SET f += {name: "ledger/write.ts", path: "ledger/write.ts", loc: 302, language: "typescript", module: "ledger"};
MERGE (f:File {id: "file:ledger/settle.ts"}) SET f += {name: "ledger/settle.ts", path: "ledger/settle.ts", loc: 244, language: "typescript", module: "ledger"};
MERGE (f:File {id: "file:crypto/sign.ts"}) SET f += {name: "crypto/sign.ts", path: "crypto/sign.ts", loc: 158, language: "typescript", module: "crypto"};
MERGE (f:File {id: "file:config/loader.ts"}) SET f += {name: "config/loader.ts", path: "config/loader.ts", loc: 96, language: "typescript", module: "config"};
MERGE (f:File {id: "file:packages/legacy-xml/index.js"}) SET f += {name: "packages/legacy-xml/index.js", path: "packages/legacy-xml/index.js", loc: 64, language: "javascript", module: "packages"};
MERGE (f:File {id: "file:scripts/seed.ts"}) SET f += {name: "scripts/seed.ts", path: "scripts/seed.ts", loc: 72, language: "typescript", module: "scripts"};

// ---- Symbols --------------------------------------------------------------
MERGE (s:Symbol {id: "sym:handleCreatePayment"}) SET s += {name: "handleCreatePayment", kind: "function", file: "api/payments.ts", complexity: 18};
MERGE (s:Symbol {id: "sym:handleStripeWebhook"}) SET s += {name: "handleStripeWebhook", kind: "function", file: "api/webhooks.ts", complexity: 22};
MERGE (s:Symbol {id: "sym:processPayment"}) SET s += {name: "processPayment", kind: "function", file: "payments/process.ts", complexity: 34};
MERGE (s:Symbol {id: "sym:authorizePayment"}) SET s += {name: "authorizePayment", kind: "function", file: "payments/authorize.ts", complexity: 21};
MERGE (s:Symbol {id: "sym:refundPayment"}) SET s += {name: "refundPayment", kind: "function", file: "payments/refund.ts", complexity: 12};
MERGE (s:Symbol {id: "sym:writeLedgerEntry"}) SET s += {name: "writeLedgerEntry", kind: "function", file: "ledger/write.ts", complexity: 16};
MERGE (s:Symbol {id: "sym:settleBatch"}) SET s += {name: "settleBatch", kind: "function", file: "ledger/settle.ts", complexity: 25};
MERGE (s:Symbol {id: "sym:signPayload"}) SET s += {name: "signPayload", kind: "function", file: "crypto/sign.ts", complexity: 9};
MERGE (s:Symbol {id: "sym:loadLegacyConfig"}) SET s += {name: "loadLegacyConfig", kind: "function", file: "config/loader.ts", complexity: 7};
MERGE (s:Symbol {id: "sym:parseXmlInvoice"}) SET s += {name: "parseXmlInvoice", kind: "function", file: "packages/legacy-xml/index.js", complexity: 14};
MERGE (s:Symbol {id: "sym:seedDatabase"}) SET s += {name: "seedDatabase", kind: "function", file: "scripts/seed.ts", complexity: 6};

// Public endpoints are modelled as :Symbol nodes with kind = 'endpoint', so a
// handler and the route it exposes are one hop apart rather than a separate label.
MERGE (s:Symbol {id: "endpoint:POST /api/payments"}) SET s += {name: "POST /api/payments", kind: "endpoint", route: "POST /api/payments", public: true, method: "POST"};
MERGE (s:Symbol {id: "endpoint:POST /api/webhooks/stripe"}) SET s += {name: "POST /api/webhooks/stripe", kind: "endpoint", route: "POST /api/webhooks/stripe", public: true, method: "POST"};
MERGE (s:Symbol {id: "endpoint:POST /api/refunds"}) SET s += {name: "POST /api/refunds", kind: "endpoint", route: "POST /api/refunds", public: true, method: "POST"};

// ---- Packages -------------------------------------------------------------
MERGE (p:Package {id: "pkg:express@4.19.2"}) SET p += {name: "express", version: "4.19.2", license: "MIT"};
MERGE (p:Package {id: "pkg:stripe-sdk@9.4.1"}) SET p += {name: "stripe-sdk", version: "9.4.1", license: "MIT"};
MERGE (p:Package {id: "pkg:xml-parse@1.4.2"}) SET p += {name: "xml-parse", version: "1.4.2", license: "Apache-2.0"};
MERGE (p:Package {id: "pkg:lodash@4.17.19"}) SET p += {name: "lodash", version: "4.17.19", license: "MIT"};
MERGE (p:Package {id: "pkg:minimist@1.2.5"}) SET p += {name: "minimist", version: "1.2.5", license: "MIT"};

// ---- Advisories -----------------------------------------------------------
MERGE (c:CVE {id: "cve:CVE-2026-4189"}) SET c += {name: "CVE-2026-4189", cve: "CVE-2026-4189", cvss: 9.8, severity: "critical", summary: "xml-parse < 1.4.3 deserialises untrusted entities, allowing prototype pollution that escalates to RCE when the parsed object reaches JSON.stringify().", fixedIn: "1.4.3"};
MERGE (c:CVE {id: "cve:CVE-2026-7077"}) SET c += {name: "CVE-2026-7077", cve: "CVE-2026-7077", cvss: 7.5, severity: "high", summary: "minimist 1.2.5 prototype pollution via crafted argv. Not reachable: only used by the offline seed script, which never runs in production.", fixedIn: "1.2.8"};
MERGE (c:CVE {id: "cve:CVE-2025-9921"}) SET c += {name: "CVE-2025-9921", cve: "CVE-2025-9921", cvss: 6.5, severity: "medium", summary: "lodash 4.17.19 prototype pollution in the zipObjectDeep helper. Reachable through the batch settlement path.", fixedIn: "4.17.21"};

// ---- Architecture decision records ----------------------------------------
MERGE (a:ADR {id: "adr:ADR-004"}) SET a += {name: "PCI card data must flow through packages/crypto-signer", adr: "ADR-004", title: "PCI card data must flow through packages/crypto-signer", status: "accepted", rule: "No file outside packages/crypto-signer may import raw key material or call signPayload on unvalidated input.", owner: "security-guild", decided: "2025-11-04"};
MERGE (a:ADR {id: "adr:ADR-002"}) SET a += {name: "Public endpoints must not write to the ledger directly", adr: "ADR-002", title: "Public endpoints must not write to the ledger directly", status: "accepted", rule: "API handlers must publish through the payments domain; direct ledger writes bypass double-entry validation.", owner: "payments-guild", decided: "2025-11-04"};
MERGE (a:ADR {id: "adr:ADR-007"}) SET a += {name: "No direct calls into legacy-xml from config", adr: "ADR-007", title: "No direct calls into legacy-xml from config", status: "superseded", rule: "Configuration loading must stay declarative; legacy-xml is quarantined behind the ingestion service.", owner: "platform-guild", decided: "2025-11-04"};

// ---- Structure: DEFINES, CALLS, EXPOSES -----------------------------------
MATCH (a {id: "file:api/payments.ts"}), (b {id: "sym:handleCreatePayment"}) MERGE (a)-[:DEFINES]->(b);
MATCH (a {id: "file:api/webhooks.ts"}), (b {id: "sym:handleStripeWebhook"}) MERGE (a)-[:DEFINES]->(b);
MATCH (a {id: "file:payments/process.ts"}), (b {id: "sym:processPayment"}) MERGE (a)-[:DEFINES]->(b);
MATCH (a {id: "file:payments/authorize.ts"}), (b {id: "sym:authorizePayment"}) MERGE (a)-[:DEFINES]->(b);
MATCH (a {id: "file:payments/refund.ts"}), (b {id: "sym:refundPayment"}) MERGE (a)-[:DEFINES]->(b);
MATCH (a {id: "file:ledger/write.ts"}), (b {id: "sym:writeLedgerEntry"}) MERGE (a)-[:DEFINES]->(b);
MATCH (a {id: "file:ledger/settle.ts"}), (b {id: "sym:settleBatch"}) MERGE (a)-[:DEFINES]->(b);
MATCH (a {id: "file:crypto/sign.ts"}), (b {id: "sym:signPayload"}) MERGE (a)-[:DEFINES]->(b);
MATCH (a {id: "file:config/loader.ts"}), (b {id: "sym:loadLegacyConfig"}) MERGE (a)-[:DEFINES]->(b);
MATCH (a {id: "file:packages/legacy-xml/index.js"}), (b {id: "sym:parseXmlInvoice"}) MERGE (a)-[:DEFINES]->(b);
MATCH (a {id: "file:scripts/seed.ts"}), (b {id: "sym:seedDatabase"}) MERGE (a)-[:DEFINES]->(b);

MATCH (a {id: "sym:handleCreatePayment"}), (b {id: "endpoint:POST /api/payments"}) MERGE (a)-[:EXPOSES {framework: "express"}]->(b);
MATCH (a {id: "sym:handleStripeWebhook"}), (b {id: "endpoint:POST /api/webhooks/stripe"}) MERGE (a)-[:EXPOSES {framework: "express"}]->(b);
MATCH (a {id: "sym:refundPayment"}), (b {id: "endpoint:POST /api/refunds"}) MERGE (a)-[:EXPOSES {framework: "express"}]->(b);

MATCH (a {id: "sym:handleCreatePayment"}), (b {id: "sym:authorizePayment"}) MERGE (a)-[:CALLS {line: 84}]->(b);
MATCH (a {id: "sym:handleCreatePayment"}), (b {id: "sym:processPayment"}) MERGE (a)-[:CALLS {line: 91}]->(b);
MATCH (a {id: "sym:handleStripeWebhook"}), (b {id: "sym:processPayment"}) MERGE (a)-[:CALLS {line: 133}]->(b);
MATCH (a {id: "sym:handleStripeWebhook"}), (b {id: "sym:signPayload"}) MERGE (a)-[:CALLS {line: 121}]->(b);
MATCH (a {id: "sym:handleStripeWebhook"}), (b {id: "sym:parseXmlInvoice"}) MERGE (a)-[:CALLS {line: 118}]->(b);
MATCH (a {id: "sym:processPayment"}), (b {id: "sym:authorizePayment"}) MERGE (a)-[:CALLS {line: 147}]->(b);
MATCH (a {id: "sym:processPayment"}), (b {id: "sym:writeLedgerEntry"}) MERGE (a)-[:CALLS {line: 188}]->(b);
MATCH (a {id: "sym:processPayment"}), (b {id: "sym:signPayload"}) MERGE (a)-[:CALLS {line: 201}]->(b);
MATCH (a {id: "sym:authorizePayment"}), (b {id: "sym:signPayload"}) MERGE (a)-[:CALLS {line: 66}]->(b);
MATCH (a {id: "sym:authorizePayment"}), (b {id: "sym:loadLegacyConfig"}) MERGE (a)-[:CALLS {line: 71}]->(b);
MATCH (a {id: "sym:refundPayment"}), (b {id: "sym:writeLedgerEntry"}) MERGE (a)-[:CALLS {line: 58}]->(b);
MATCH (a {id: "sym:refundPayment"}), (b {id: "sym:processPayment"}) MERGE (a)-[:CALLS {line: 64}]->(b);
MATCH (a {id: "sym:writeLedgerEntry"}), (b {id: "sym:settleBatch"}) MERGE (a)-[:CALLS {line: 102}]->(b);
MATCH (a {id: "sym:settleBatch"}), (b {id: "sym:signPayload"}) MERGE (a)-[:CALLS {line: 155}]->(b);
MATCH (a {id: "sym:loadLegacyConfig"}), (b {id: "sym:parseXmlInvoice"}) MERGE (a)-[:CALLS {line: 23}]->(b);
MATCH (a {id: "sym:parseXmlInvoice"}), (b {id: "sym:signPayload"}) MERGE (a)-[:CALLS {line: 41}]->(b);

// ---- Supply chain: IMPORTS, HAS_VULNERABILITY -----------------------------
MATCH (a {id: "file:api/payments.ts"}), (b {id: "pkg:express@4.19.2"}) MERGE (a)-[:IMPORTS]->(b);
MATCH (a {id: "file:payments/process.ts"}), (b {id: "pkg:stripe-sdk@9.4.1"}) MERGE (a)-[:IMPORTS]->(b);
MATCH (a {id: "file:api/webhooks.ts"}), (b {id: "pkg:xml-parse@1.4.2"}) MERGE (a)-[:IMPORTS]->(b);
MATCH (a {id: "file:packages/legacy-xml/index.js"}), (b {id: "pkg:xml-parse@1.4.2"}) MERGE (a)-[:IMPORTS]->(b);
MATCH (a {id: "file:config/loader.ts"}), (b {id: "file:packages/legacy-xml/index.js"}) MERGE (a)-[:IMPORTS]->(b);
MATCH (a {id: "file:ledger/settle.ts"}), (b {id: "pkg:lodash@4.17.19"}) MERGE (a)-[:IMPORTS]->(b);
MATCH (a {id: "file:crypto/sign.ts"}), (b {id: "pkg:stripe-sdk@9.4.1"}) MERGE (a)-[:IMPORTS]->(b);
MATCH (a {id: "file:api/webhooks.ts"}), (b {id: "pkg:express@4.19.2"}) MERGE (a)-[:IMPORTS]->(b);
MATCH (a {id: "file:ledger/write.ts"}), (b {id: "pkg:lodash@4.17.19"}) MERGE (a)-[:IMPORTS]->(b);
MATCH (a {id: "file:scripts/seed.ts"}), (b {id: "pkg:minimist@1.2.5"}) MERGE (a)-[:IMPORTS]->(b);

MATCH (a {id: "pkg:xml-parse@1.4.2"}), (b {id: "cve:CVE-2026-4189"}) MERGE (a)-[:HAS_VULNERABILITY {introduced: "2025-10-18"}]->(b);
MATCH (a {id: "pkg:lodash@4.17.19"}), (b {id: "cve:CVE-2025-9921"}) MERGE (a)-[:HAS_VULNERABILITY {introduced: "2025-06-02"}]->(b);
MATCH (a {id: "pkg:minimist@1.2.5"}), (b {id: "cve:CVE-2026-7077"}) MERGE (a)-[:HAS_VULNERABILITY {introduced: "2025-09-11"}]->(b);

// ---- Governance: GOVERNS, FORBIDS_DEPENDENCY ------------------------------
// GOVERNS  = the surface an ADR protects.
// FORBIDS_DEPENDENCY = the concrete offender that is still coupled to it.
// Drift exists when both are true at once; the app proves it with a path query.
MATCH (a {id: "adr:ADR-004"}), (b {id: "file:crypto/sign.ts"}) MERGE (a)-[:GOVERNS {scope: "allowed-owner"}]->(b);
MATCH (a {id: "adr:ADR-004"}), (b {id: "sym:signPayload"}) MERGE (a)-[:GOVERNS {scope: "critical-symbol"}]->(b);
MATCH (a {id: "adr:ADR-002"}), (b {id: "file:ledger/write.ts"}) MERGE (a)-[:GOVERNS {scope: "protected-resource"}]->(b);
MATCH (a {id: "adr:ADR-007"}), (b {id: "file:config/loader.ts"}) MERGE (a)-[:GOVERNS {scope: "forbidden-caller"}]->(b);

MATCH (a {id: "adr:ADR-004"}), (b {id: "sym:authorizePayment"}) MERGE (a)-[:FORBIDS_DEPENDENCY {reason: "unvalidated signPayload call"}]->(b);
MATCH (a {id: "adr:ADR-002"}), (b {id: "sym:handleStripeWebhook"}) MERGE (a)-[:FORBIDS_DEPENDENCY {reason: "direct ledger write"}]->(b);
MATCH (a {id: "adr:ADR-007"}), (b {id: "sym:loadLegacyConfig"}) MERGE (a)-[:FORBIDS_DEPENDENCY {reason: "legacy-xml import"}]->(b);

// ---- Verify ---------------------------------------------------------------
// MATCH (n) RETURN labels(n)[0] AS label, count(n) AS nodes ORDER BY label;
//   => ADR 3, CVE 3, File 11, Package 5, Symbol 14   (36 nodes)
// MATCH ()-[r]->() RETURN type(r) AS type, count(r) AS edges ORDER BY type;
//   => CALLS 16, DEFINES 11, EXPOSES 3, FORBIDS_DEPENDENCY 3,
//      GOVERNS 4, HAS_VULNERABILITY 3, IMPORTS 10    (50 relationships)
