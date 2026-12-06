# PITCH_AND_DEMO — RippleGraph

Submission kit for **Relate by Neo4j · "CONTEXT, CONNECTED"**.

- [One-liner](#one-liner)
- [The 2-minute demo script](#the-2-minute-demo-script)
- [Judge click-path (no narration)](#judge-click-path-no-narration)
- [What each number means](#what-each-number-means)
- [Tough Q&A](#tough-qa)
- [If the demo breaks](#if-the-demo-breaks)

---

## One-liner

**RippleGraph answers "what actually breaks if I touch this?" by putting code structure, architectural decisions, supply-chain advisories, and AI agent write-locks on one openCypher property graph — and proving every answer with a path query.**

Longer, if you have 15 seconds:

> A folder tree can't tell you that a CVSS 9.8 advisory is one call away from a public webhook, or that the file an agent is editing is two hops from the file another agent just locked. Those are path questions. RippleGraph puts the repo, its ADRs, its CVEs and its agents on one Relate property graph, so the proof *is* the query.

---

## The 2-minute demo script

Times are for a rehearsed run. The app opens on **FinCore Gateway** already.

### 0:00–0:15 — Frame it

> "This is a payments gateway. Three things are true at once: there's a critical CVE, there are two architecture rules being broken, and a refactor is due. None of those live in the same tool today."

*Point at the governance score in the header: **56**.*

### 0:15–0:45 — Blast Radius

Click the `signPayload` symbol in the canvas.

> "One function. RippleGraph walks the graph both ways — five hops — and separates what breaks *downstream* from what this depends on *upstream*."

Point at the two columns, then at **Public endpoints: 3** and the risk score.

> "It's edge-type aware. `IMPORTS` and `CALLS` propagate *backwards*, because upgrading a package breaks its importers, not the other way round. And governance edges never propagate at all — an architecture decision is a constraint, not a dependency. If I traversed those like code, every ADR would look like a caller."

Point at **Remediation order**.

> "Shallowest first. You fix what's closest to the change before the thing at the end of the chain."

### 0:45–1:10 — Cypher Console

Switch to **Cypher Console**. The first preset is already loaded and run.

> "This is real openCypher, running on an engine that ships in the bundle. No server, no key."

Point at the rows.

> "CVE-2026-4189, `xml-parse`. Here's the shortest route to a public endpoint: **one hop** — the webhook handler calls the parser directly, and that handler exposes `POST /api/webhooks/stripe`. One hop from a CVSS 9.8 RCE to the internet."

Click **relate CLI bytes**.

> "And this is the exact envelope the native Relate 1.5.0 engine prints for the same result — uppercase column types, sorted keys, phase timings. I replayed this same bundle into the real engine and it returned the identical 36 nodes and 50 relationships, so this isn't a mock-up of the contract, it's the contract."

### 1:10–1:40 — War Room

Switch scenario to **Multi-Agent Swarm** (header → Load Winning Demo Scenario), then open **War Room**.

> "Three agents, three intents. The snapshot already records two holds — Agent-Ledger on `commitLedger`, Agent-Payments on `beginCheckout` — and their write surfaces already overlap. The panel says that out loud instead of pretending the session starts clean."

Press **Simulate Collision**.

> "Now Agent-Security tries to write `applyDiscounts`. Different file, different module. It's **blocked** — and here's the proof: a three-hop path, `commitLedger → beginCheckout → reserveInventory → applyDiscounts`. The conflict was never in the file list. It's in the call graph."

Point at the recorded attempt: evaluated node count and execution time.

> "Every attempt is logged with the work it actually did, so you can check it's not a hardcoded `if`."

### 1:40–2:05 — ADR & CVE Governance

Back to **FinCore Gateway**, open **ADR & CVE**.

> "Two audits on the same graph. ADR drift needs both halves: the decision governs a protected surface, *and* a forbidden dependency is still reachable from it. That's why this is a path, not a tag."

Point at the dormant CVE.

> "And this one — `CVE-2026-7077`, CVSS 7.5 — is **dormant**. `minimist`, only used by an offline seed script. It never reaches a public endpoint, so it's not a failure. Most dashboards would escalate it. That false positive is why people stop reading security reports."

Press **Simulate Fix** four times on the visible findings.

> "56 … 69 … 77 … 94 … 100. Each button is a real graph patch and a re-audit. The score moved because the graph changed."

### 2:05–2:20 — Close

> "Zero keys, zero servers, runs in the browser. Export gives you a portable Cypher bundle plus a Python bridge that replays it into the native Relate engine — and the store it built is in the repo, so you can read it back yourself."

---

## Judge click-path (no narration)

If a judge only has 60 seconds and no audio:

1. App opens on **FinCore Gateway**. Header shows **Governance 56**.
2. Click `signPayload` on the canvas → **Blast Radius** shows downstream/upstream split, 3 public endpoints, remediation order.
3. **Cypher Console** → first preset auto-runs → row 1 is `POST /api/webhooks/stripe`, `hops: 1`.
4. Toggle **relate CLI bytes** → native envelope with `columnTypes`, `timings`, `planCache`.
5. **ADR & CVE** → 2 violations (ADR-002 critical, ADR-004 high), 3 CVEs / 2 reachable / 1 dormant.
6. Press **Simulate Fix** ×4 → score walks to **100**, violation list empties.
7. Header → **Multi-Agent Swarm** → **War Room** → shows two recorded holds with an overlap warning → **Simulate Collision** → Agent-Security blocked on `applyDiscounts`, 3-hop proof path.
8. Header → **Post-Remediation Verified** → score **100**, zero violations, zero reachable advisories.
9. Header → **Export .rl / .cypher** → shows node/relationship/statement counts and the native CLI command.

---

## What each number means

Everything is deterministic; the same clicks give the same numbers.

| Metric | FinCore | Where it comes from |
| --- | --- | --- |
| Nodes / relationships | 36 / 50 | 11 File, 14 Symbol, 5 Package, 3 CVE, 3 ADR |
| Governance score | **56** | `round((adrHealth + cveHealth) / 2)` = `round((58 + 54) / 2)` |
| ADR health | 58 | `100 − 26 (critical) − 16 (high)` |
| CVE health | 54 | `100 − 34 (critical) − 12 (medium)` |
| ADR violations | 2 | ADR-002 on `handleStripeWebhook` (3-hop proof), ADR-004 on `authorizePayment` (1-hop proof) |
| CVEs | 3 total, 2 reachable | `CVE-2026-4189` → webhook (1 hop), `CVE-2025-9921` → refunds; `CVE-2026-7077` dormant |
| After 4 fixes | **100** | 56 → 69 → 77 → 94 → 100, 48 relationships left |

Swarm, for the War Room step:

| Metric | Swarm | Where it comes from |
| --- | --- | --- |
| Recorded holds | 2 | `(:AgentSession)-[:HOLDS_LOCK]->(:Symbol)` for Agent-Ledger→`commitLedger`, Agent-Payments→`beginCheckout` |
| Overlap on load | yes | both two-hop write surfaces contain `beginCheckout`, `reserveInventory`, `priceCart` |
| Blocked request | Agent-Security → `applyDiscounts` | Agent-Security's resolved target on this graph |
| Proof | 3 hops | `commitLedger → beginCheckout → reserveInventory → applyDiscounts` |
| Locks after | 2 | the rejected request is not recorded, so the count does not grow |

The other two scenarios have no recorded holds, so **Simulate Collision** builds the collision itself — and the agent names still come from each agent's declared beat:

| Scenario | Holder | Blocked write | Proof |
| --- | --- | --- | --- |
| FinCore Gateway | Agent-Ledger on `loadLegacyConfig` | Agent-Payments → `processPayment` | 2 hops |
| Multi-Agent Swarm | Agent-Ledger on `commitLedger` (recorded) | Agent-Security → `applyDiscounts` | 3 hops |
| Post-Remediation Verified | Agent-Payments on `loadConfig` | Agent-Security → `processPayment` | 2 hops |

Severity weights are constant and readable: critical 26, high 16, medium 9, low 4 for ADRs; 34 / 22 / 12 for reachable CVEs. Superseded ADRs (`ADR-007`) are kept for history and excluded from scoring.

---

## Tough Q&A

**"Is this just Neo4j with a UI?"**
No, and that distinction matters for the brief. It's an openCypher property graph running in the browser with no database server — the graph, the query engine, the traversal and the audits are all in the bundle. Neo4j is the mental model Relate implements; the deliverable is the Relate-shaped envelope, and the same bundle replays into a genuine Relate 1.5.0 store with matching counts. The `relate` CLI bytes view shows the exact contract that store's engine emits.

**"How do I know the demo isn't hardcoded?"**
Three checks. Every panel recomputes from the graph snapshot — change the scenario and the numbers change with it. The test suite replays the exported Cypher into a fresh engine and asserts the snapshot comes back identical (119 tests, including nodes whose properties contain quotes and newlines). And the War Room logs evaluated node counts per attempt, so a fake check would show as zero work.

**"Why not traverse every edge the same way?"**
Because it gives wrong answers. `IMPORTS` and `CALLS` are reverse-flow: upgrading a dependency affects the importer, not the dependency. `GOVERNS` and `FORBIDS_DEPENDENCY` don't flow at all — an ADR is a constraint. Traversing them as code edges makes ADRs appear as callers and puts decision records in the remediation order. I encode a per-edge flow table and skip policy edges on the upstream walk; ADR risk is then scored separately by asking whether a governed surface is reachable from a forbidden one.

**"What's the hardest bug you hit?"**
Three, all about honesty. First, the CVE preset could bind the handler variable to the vulnerable symbol itself when a handler called itself, producing a "proof path" of zero real hops. Fixed with `WHERE handler <> symbol` and `length(p) - 1`, and there's a test asserting no row has `handler === symbol`. Second, the export bundle silently produced invalid Cypher for ADR rules containing newlines — `SET n += {rule: "line one\nline two"}` broke every later statement. The replay test caught it, and string escaping now covers quotes, newlines, tabs, carriage returns and backslashes. Third, the War Room opened on a target id the swarm graph does not define — `handleStripeWebhook` is a FinCore symbol — so "Acquire Graph Lock" failed and the notice read "collides with undefined". Targets now resolve per graph, and two agents can never open on the same symbol.

**"Where does this not work?"**
Stated plainly, because it's in the README: the in-app engine is a subset — no planner, no indexes, no `EXPLAIN`/`PROFILE`, no transactions. Ingestion is regex and brace-matching, so generated or heavily aliased code loses edges. The NL compiler is intent matching, not understanding. Locks are in-memory per tab. And the demo data is synthetic.

**"Why would a team use this over their IDE?"**
The IDE knows one file at a time and doesn't know your ADRs or your advisories. The question "is this change safe" needs the call graph, the policy graph and the dependency graph at once. That's a join across three models — which is what a property graph is for.

**"Why is the NL feature optional?"**
Because requiring a key to demo a local-first tool is a bad trade. The deterministic intent compiler covers the phrasings the tool advertises and says so when it doesn't recognise one. BYOK is opt-in, stored in `sessionStorage`, and the model's output is validated against the schema before it runs — anything unparsable falls back rather than executing garbage.

**"Does it actually run `relate`?"**
Yes — against the real engine. `scripts/relate_cli_bridge.py` replays `schema/ripplegraph.cypher` into a genuine Relate store and runs the same six presets. The store in this repo was built that way: 9 schema statements, 86 data statements, **36 nodes / 50 relationships**, which is exactly what the in-app engine reports for FinCore. The native read-back agrees on the relationship mix (CALLS 16, DEFINES 11, IMPORTS 10, GOVERNS 4, EXPOSES 3, FORBIDS_DEPENDENCY 3, HAS_VULNERABILITY 3 = 50), and the governance findings reproduce: ADR-004 flags `authorizePayment`, and CVE-2026-4189 reaches three public endpoints through `parseXmlInvoice`.

The one honest caveat is *how* the engine got here. `install.ps1` pulls its signed assets from `release-assets.githubusercontent.com`; this network closes the TLS handshake on that host, so the executable could not be installed. The official `relate-db` wheel on PyPI carries the same 1.5.0 engine, so the bridge uses it and emits the identical envelope JSON. `backend_name()` reports `cli`, `native` or `none`, and every command path works on whichever one is present — so on a normal network you get the CLI banner too.

**"What would you build next?"**
Two things. Move the lock manager into the graph itself so locks are `HOLDS_LOCK` edges written by the CLI and shared across processes — that's the actual multi-agent story, and the current in-memory version is the honest prototype. And replace the regex ingestor with real parsers (ts-morph, Python `ast`) so the call graph is complete on real repos.

---

## If the demo breaks

| Symptom | Cause | Do this |
| --- | --- | --- |
| Canvas is empty | window too narrow, panel collapsed | reload; the app resets to FinCore |
| A query returns 0 rows | a `SET`/`DELETE` from a previous demo step | Cypher Console → **reset graph** |
| Collision says "no collision target" | you're on FinCore, not Swarm | header → **Multi-Agent Swarm** |
| Score already 100 | fixes from a prior run are applied | header → re-load the scenario |
| Export shows 0 statements | graph is empty | reload the scenario |

Every one of those is a reload away from the starting state; nothing is persisted between sessions.

---

## Assets

- [README.md](README.md) — architecture, dialect notes, limitations
- [demo/RippleGraph-Demo-2min.mp4](demo/RippleGraph-Demo-2min.mp4) — 1:01 narrated walkthrough, 1920x1080, 30 fps
- [demo/captions.srt](demo/captions.srt) — subtitles for the film
- [demo/screenshots/](demo/screenshots) — five gallery stills
- [schema/ripplegraph.cypher](schema/ripplegraph.cypher) — the demo graph as native Cypher
- [scripts/relate_cli_bridge.py](scripts/relate_cli_bridge.py) — replay, query and verify against the native engine (`cli` or `relate-db`)
- [scripts/setup_relate.sh](scripts/setup_relate.sh) / [.ps1](scripts/setup_relate.ps1) — install and import
