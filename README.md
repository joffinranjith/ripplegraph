# RippleGraph

**Architectural intelligence on a property graph.** Point RippleGraph at a codebase and it answers the questions that a folder tree cannot: *what does this change actually touch, which architectural decisions does it break, and which agent is about to collide with which?*

Built for the **Relate by Neo4j "CONTEXT, CONNECTED" hackathon**. Runs entirely on your machine: no API keys, no server, no network calls. The graph lives in the browser as an openCypher property graph, and exports as a portable bundle that replays into the native `relate` CLI.

---

## Why a graph

A codebase is not a tree. A file belongs to a module, imports a package, defines symbols, and those symbols call each other. Separately, architecture decision records constrain *who may call what*, and advisories live on packages that are imported somewhere far from where they are used.

Four useful questions only have graph answers:

| Question | Relational answer | Graph answer |
| --- | --- | --- |
| If I change this symbol, what breaks? | recursive CTE with a depth hack | `MATCH p = (s)<-[:CALLS*1..5]-(caller)` |
| Is this CVE actually exploitable here? | join explosion across import and call tables | one path from `CVE` to a public endpoint |
| Did we violate ADR-004? | policy lives in a wiki, invisible to tooling | `GOVERNS` + `FORBIDS_DEPENDENCY` on the same graph |
| Are two agents about to conflict? | not expressible | compare two write neighbourhoods at 2 hops |

RippleGraph puts all four on one graph, in one session, with one query language.

---

## Quickstart

```bash
npm install
npm run dev          # http://localhost:5173
```

The app opens on **FinCore Gateway** — a payments service with a CVSS 9.8 remote-code-execution path reachable from a public webhook and two live ADR violations. Everything on screen is computed from the graph, not hardcoded.

```bash
npm run build        # typecheck + production build
npm test             # 119 tests
```

---

## Watch the demo

| Artefact | What it shows |
| --- | --- |
| [`demo/RippleGraph-Demo-2min.mp4`](demo/RippleGraph-Demo-2min.mp4) | 1:01 narrated walkthrough, 1920x1080, 30 fps — problem, blast radius, proof by query, agent collision, governance |
| [`demo/captions.srt`](demo/captions.srt) | The same narration as subtitles, timed from the voice track |
| [`demo/screenshots/`](demo/screenshots) | Five stills: blast radius, ADR audit, 3-hop collision, live envelope, custom ingest |

The film is generated, not screen-grabbed by hand. `scripts/produce_demo_video.py` drives the whole pipeline:

```
python scripts/produce_demo_video.py
```

It synthesises narration (edge-tts), records each scene with Playwright's screencast at 1920x1080 while replaying the choreography in `scripts/demo_storyboard.py`, then joins every segment in one `concat` filtergraph and encodes once to H.264. Durations are measured, not assumed: a scene lasts exactly as long as its voice plus 0.95 s of padding, the picture is cloned or cut to fit the voice (never the other way round), and `scripts/verify_demo_audio.py` fails the build if any speech-to-speech gap is wider than that padding.

---

## The four workbenches

### 1. Blast Radius

Click any node. RippleGraph walks the property graph in both directions, up to five hops, and separates:

- **Downstream** — what this change can break.
- **Upstream** — what this change depends on.

Traversal is **edge-type aware**, which is the part a generic "follow every relationship" walk gets wrong:

| Edge | Direction of impact | Why |
| --- | --- | --- |
| `DEFINES` | forward (file → symbol) | changing a file changes its symbols |
| `EXPOSES` | forward (handler → route) | a changed handler changes the public surface |
| `IMPORTS` | reverse (package → file) | upgrading a package affects its importers |
| `CALLS` | reverse (callee → caller) | changing a callee breaks its callers |
| `HAS_VULNERABILITY` | both | an advisory change and a package change both matter |
| `GOVERNS`, `FORBIDS_DEPENDENCY` | **never** | an ADR is a constraint, not a dependency |

That last row is deliberate. If governance edges were traversed like code edges, every ADR would look like a caller, and the remediation order would tell you to refactor a decision record. Policy risk is scored separately, by checking whether a governed surface is reachable from a forbidden one.

The result includes a deterministic **0–100 risk score** (reachable node count weighted by hop distance, ×14 per exposed public endpoint, CVSS-weighted for reachable advisories) and a **remediation order**: shallowest first, because you fix the thing closest to the change before the thing at the end of the chain.

### 2. Cypher Console

A hand-written openCypher engine: lexer → parser → evaluator, with no database dependency. It supports `MATCH`, `OPTIONAL MATCH`, `WHERE`, `RETURN`, `WITH`, `UNWIND`, `CREATE`, `MERGE`, `SET`, `REMOVE`, `DELETE`, `ORDER BY`, `SKIP`, `LIMIT`, `DISTINCT`, aggregations (`count`/`collect`/`sum`/`avg`/`min`/`max`), variable-length paths (`*1..12`), `shortestPath`, pattern comprehensions, list slicing, `CASE`, `IN`, `CONTAINS`, `STARTS WITH`, and regex predicates.

Six curated presets answer the demo questions:

| Preset | What it proves |
| --- | --- |
| CVE → public endpoints | shortest exploit route, hops per route |
| ADR drift | one decision record with everything it governs and forbids |
| Agent locks | which symbols are held and who overlaps them |
| Bottlenecks | highest transitive caller count |
| Vulnerability inventory | every package, its advisories, importer count |
| Variable-length reach | 4-hop caller set from the most-called symbol |

Results render three ways: a **table**, the **envelope JSON** the app's engine returns, and **`relate` CLI bytes** — the exact native contract, with uppercase `columnTypes`, alphabetically sorted keys, `kind: "node"` values, and the `timings`/`planCache` block the real binary emits.

There is also an **ask in English** bar. Without a key it uses a deterministic intent compiler (regex intent → schema-aware Cypher, with a rationale for the mapping). With a BYOK key it asks the model, validates the reply against the schema, and falls back to the deterministic path if the model returns anything unusable. See [AI settings](#optional-byok-ai-settings).

### 3. Multi-Agent War Room

The claim: two agents editing "different" files can still break each other, because the conflict lives in the call graph, not the file list.

A lock is not a file lock. It is a **semantic blast radius**: the target symbol plus everything reachable through coupling relationships (`CALLS`, `IMPORTS`, `DEFINES`, `EXPOSES`, `DEPENDS_ON`, `HAS_VULNERABILITY`, `AFFECTS`) within N hops. Policy edges are excluded, so an ADR never enlarges a lock footprint.

Acquiring a second lock fails when the two closures intersect, and the failure is a **proof, not a message**: the app shows the concrete multi-hop path that connects the two write surfaces.

The Swarm scenario is the honest version of this. Its snapshot records two holds — Agent-Ledger on `commitLedger`, Agent-Payments on `beginCheckout` — and their two-hop write surfaces **already overlap**. The War Room replays those holds from the graph on load and says so, rather than pretending the session starts clean. Pressing **Simulate Collision** then tries a new write from the third agent, Agent-Security, into `applyDiscounts`: a different file in a different module, blocked by a **three-hop** path `commitLedger → beginCheckout → reserveInventory → applyDiscounts`. The conflict was never in the file list.

Every attempt is recorded with its evaluated node count and execution time, so you can audit that the check is real rather than a hardcoded `if`. Locks replay from the snapshot once per session: `Reset` and `Release all` clear them and they stay cleared until you reload the scenario.

The same button works on the other two scenarios, where the snapshot records no holds and the engine constructs the collision itself. On FinCore it seeds Agent-Ledger on `loadLegacyConfig` and blocks Agent-Payments writing `processPayment` (2 hops); on Post-Remediation it seeds Agent-Payments on `loadConfig` and blocks Agent-Security writing `processPayment` (2 hops). Agents resolve to a symbol that exists *on the current graph*, and the holder/requester attribution comes from each agent's declared beat — never from roster order. A test asserts, for all three scenarios, that no agent ever blocks itself and that every hop in the reported proof path is a real coupling edge.

### 4. ADR & CVE Governance

Two audits over the same graph.

**ADR drift** needs both halves to be true: the ADR `GOVERNS` a protected surface, *and* a `FORBIDS_DEPENDENCY` offender is still reachable from it. Superseded ADRs are kept for history but no longer bind (`ADR-007` in the demo).

**CVE reachability** walks `CVE ← HAS_VULNERABILITY ← Package ← IMPORTS ← File → DEFINES → Symbol ← CALLS* → handler → EXPOSES → public endpoint`. A CVE with no such path is reported as **dormant**, not as a failure — the demo's `CVE-2026-7077` sits on `minimist` behind an offline seed script and never runs in production. Escalating that to critical is exactly the false positive that makes security dashboards untrustworthy.

**Simulate Fix** applies a real graph patch (`GraphPatch` → property graph mutation → re-audit), so the score moves because the graph changed. On FinCore, applying the four patches in order — ADR-002, ADR-004, then both reachable CVEs — walks governance from **56 → 69 → 77 → 94 → 100**, with 36 nodes and 48 relationships left at the end. Nothing is faked: each step re-runs the auditor against the patched graph.

---

## Scenarios

| Scenario | Shape | Story |
| --- | --- | --- |
| **FinCore Gateway** | 36 nodes, 50 relationships, score **56** | CVSS 9.8 reachable at 1 hop from a public webhook; 2 ADR violations (ADR-002 critical at 3 hops, ADR-004 high at 1 hop); 3 CVEs, 2 reachable, 1 dormant |
| **Multi-Agent Swarm** | 21 nodes, 24 relationships, score **100** | The snapshot already records two overlapping holds; a third agent's write is blocked by a 3-hop path |
| **Post-Remediation Verified** | 21 nodes, 21 relationships, score **100** | The same monorepo after fixes: zero violations, zero reachable advisories |

All three are real graph snapshots in `src/data/demoScenarios.ts` and are exported to `schema/ripplegraph.cypher`.

---

## Ingest your own code

**Ingest Codebase** accepts a `.zip`, a folder picker, or pasted files. The ingestor parses:

- **TypeScript / JavaScript** — exported and internal functions, classes, relative imports, bare package imports, call sites, and Express-style route registrations (attributed to the handler, not the `router` variable).
- **Python** — functions, classes, imports, and decorated route handlers.
- **Markdown** — ADRs, including `Status:`, `Owner:`, rule text, and `Forbidden` lists.

Two details that matter for correctness:

- Symbols are namespaced by path (`sym:<path>#<name>`) so two files defining `handler` stay distinct.
- A forbidden **file** in an ADR also forbids the symbols it defines, so drift is detected whether a caller reaches the file or the symbol.

The graph is then the same shape as the demo, and every workbench works on it.

---

## Export and the native Relate engine

**Export .rl / .cypher** produces a portable bundle:

| File | Contents |
| --- | --- |
| `ripplegraph.cypher` | Constraints, indexes, and every node/relationship as replayable `MERGE` statements |
| `ripplegraph-export.json` | Envelope-format graph payload plus a governance snapshot |
| `governance-report.md` | Audit results with a proof query per finding |
| `relate-import.sh` / `.ps1` | Platform import helpers, written for `relate` 1.5.0 |
| `README.txt` | Bundle instructions |

The bundle is verified in the test suite by replaying it into a fresh engine and asserting the snapshot comes back identical, including nodes whose properties contain quotes, newlines, tabs and backslashes.

### Verified against the real engine

The repository ships a materialised store. It was built by replaying `schema/ripplegraph.cypher` into the official **relate 1.5.0** Rust engine, then read back:

```bash
python scripts/relate_cli_bridge.py init --database ./ripplegraph.rl
python scripts/relate_cli_bridge.py query --database ./ripplegraph.rl --preset cve-endpoints
```

```
Using relate-db 1.5.0 (native engine)
Applied 9 schema statements
Replayed 86 data statements into ripplegraph.rl
Nodes: 36  Relationships: 50
  ADR            3
  CVE            3
  File           11
  Package        5
  Symbol         14
```

`init` is idempotent in what it *builds* — the statements are `MERGE`s, so the graph comes out identical — but the store file is append-only, so re-running it against an existing file grows the file without changing a single count. Delete `ripplegraph.rl` first if you want a fresh 77,824-byte store.

Those 36 / 50 are the same numbers the in-app engine reports for the FinCore scenario, and the native read-back agrees on the relationship mix:

```
MATCH ()-[r]->() RETURN type(r) AS type, count(r) AS edges ORDER BY type
```

| type | edges |
| --- | --- |
| CALLS | 16 |
| DEFINES | 11 |
| EXPOSES | 3 |
| FORBIDS_DEPENDENCY | 3 |
| GOVERNS | 4 |
| HAS_VULNERABILITY | 3 |
| IMPORTS | 10 |

The governance findings reproduce too. ADR-004 flags exactly one offender (`authorizePayment` in `payments/authorize.ts`), and `CVE-2026-4189` reaches three public endpoints through `parseXmlInvoice` — `POST /api/webhooks/stripe`, `POST /api/payments`, `POST /api/refunds`.

### One install step, two supported routes

```bash
# Route A — the CLI, when the release CDN is reachable
curl -sSfL https://relatedb.ai/install.sh | bash                        # macOS / Linux
powershell -ExecutionPolicy ByPass -c "irm https://relatedb.ai/install.ps1 | iex"   # Windows

# Route B — the same 1.5.0 engine as an official PyPI wheel, no executable
pip install relate-db
```

`scripts/relate_cli_bridge.py` picks whichever is present. `backend_name()` reports `cli`, `native`, or `none`, and `init` prints which engine it used. Both paths emit the identical `--mode envelope` JSON, so the contract the app serialises is checked against the real Rust engine either way.

With the CLI installed, `scripts/setup_relate.sh` / `setup_relate.ps1` do install + import + verify in one go:

```bash
./scripts/setup_relate.sh
```

Or by hand. Note the `query` subcommand: a script on stdin without it makes `relate` print help and exit **0** while running nothing.

```bash
relate query --database ./ripplegraph.rl --mode envelope < schema/ripplegraph.cypher

relate --database ./ripplegraph.rl --read-only --mode table \
  "MATCH (n) RETURN labels(n)[0] AS label, count(n) AS nodes ORDER BY label"
```

### The Python bridge

`scripts/relate_cli_bridge.py` closes the loop between the browser engine and the native engine. Standard library only, plus `relate-db` on the fallback route.

```bash
python scripts/relate_cli_bridge.py init   --database ./ripplegraph.rl
python scripts/relate_cli_bridge.py query  --database ./ripplegraph.rl --preset cve-endpoints
python scripts/relate_cli_bridge.py run    --database ./ripplegraph.rl "MATCH (n) RETURN count(n) AS nodes"
python scripts/relate_cli_bridge.py verify --database ./ripplegraph.rl --json ./ripplegraph-export.json
```

| Subcommand | Does |
| --- | --- |
| `init` | Replays `schema/ripplegraph.cypher`, then prints node and relationship histograms |
| `query` | Runs one of the six in-app presets, read-only, and prints the envelope |
| `run` | Runs an arbitrary statement, read-only unless `--write` |
| `verify` | Compares the exported JSON payload against the store the engine actually built |

Statements go over stdin rather than argv: on Windows a `.cmd` launcher routes argv through `cmd.exe`, which splits on newlines. Every read passes `--read-only`.

---

## Optional BYOK AI settings

Everything above works with **zero keys**. The natural-language bar uses the deterministic intent compiler by default.

If you want model-written Cypher, open **AI Settings** and paste a Google Gemini or OpenAI key:

- Stored in `sessionStorage` only — cleared when the tab closes, never written to disk, never sent anywhere except the provider you chose.
- `VITE_GEMINI_API_KEY` / `VITE_OPENAI_API_KEY` are also read at build time if you prefer env vars.
- The model is given the real schema and must return Cypher; anything that does not parse against the schema is discarded and the deterministic path is used instead.

---

## How it is built

```
src/
  types/graph.ts            graph, envelope, blast, governance contracts
  data/demoScenarios.ts     three snapshots (FinCore, Swarm, Verified)
  engine/
    propertyGraph.ts        adjacency indexes, edge-aware traversal, risk score, patches
    cypher/                 lexer → AST → parser → evaluator
    cypherEngine.ts         facade: envelopes, typed errors, mutation tracking
    codeIngestor.ts         TS/JS, Python, Markdown ADR ingestion
    adrAndCveAuditor.ts     drift detection, CVE reachability, remediation, patches
    agentLockManager.ts     semantic locks, closure intersection, collision proof
    nlToCypher.ts           deterministic intent compiler + BYOK enhancement
    relateEnvelope.ts       byte-parity serializer for `relate --mode envelope`
    exporter.ts             portable Cypher bundle, governance report, ZIP
  components/               four workbenches, canvas, modals, primitives
  __tests__/                119 tests
```

**Engine invariants the tests enforce**

- Errors are typed: `CypherSyntaxError` carries a source position, `CypherRuntimeError` carries the failing operation.
- A failed statement never mutates the graph; `mutated` is only true after a real write.
- List slices are half-open; `SET` writes through and refreshes the returned binding.
- Results truncate at a context limit with an `INFORMATION` notification, and explicit `SKIP`/`LIMIT` are honoured over that limit.
- Node properties filter on the synthetic id, so `{id: "sym:x"}` matches.

**Zero runtime dependencies beyond React, Lucide and JSZip.** No database server, no embeddings, no telemetry.

---

## Test suite

```bash
npm test
```

119 tests across six files:

| File | Covers |
| --- | --- |
| `cypherEngine.test.ts` | Envelope contract, query language, mutations, native CLI serializer, export replay |
| `propertyGraph.test.ts` | Edge-aware traversal, risk scoring, ADR escalation, patches, remediation order |
| `agentLockManager.test.ts` | Lock acquisition, closure intersection, collision proof, recorded-hold hydration, release, hop clamping |
| `codeIngestor.test.ts` | File/symbol nodes, import resolution, call edges, route attribution, ADR extraction |
| `graphLayout.test.ts` | Canvas coordinates are unique, at least one radius apart, deterministic |
| `nlFallback.test.ts` | A bad BYOK key or a prose answer still yields compiler output |

### Browser verification

Two Playwright suites drive the real built app in Chromium and fail on any console error, page error, clipped text or horizontal overflow:

```bash
npm run build
npm run preview            # leave running on :4173
npm run verify:ui          # FinCore 1440/1280, blast radius, Cypher presets, War Room collision
npm run verify:modals      # ingest, export .rl / .cypher / JSON / ZIP, BYOK
```

They assert measured values, not presence: governance `56`, blast risk `80` with three public endpoints, the collision path `commitLedger → beginCheckout → reserveInventory → applyDiscounts` at three hops, `Simulate Fix` moving the score `56 → 69`, and an exported `.cypher` that actually parses back into an identical graph.

---

## Honest limitations

- **The in-app engine is a projection, not the binary.** It implements the subset the app needs. It does not run the query planner, indexes, `EXPLAIN`/`PROFILE`, or transactions. The native parity claim is scoped to the envelope *shape* — which is why there is a separate serializer, and why the bridge exists to check the real thing.
- **The `relate` executable is not always installable.** `install.sh` / `install.ps1` fetch their signed assets from `release-assets.githubusercontent.com`, and some networks close the TLS handshake there. The official `relate-db` wheel on PyPI carries the same 1.5.0 engine, so the bridge falls back to it and everything above still runs, on the same code paths and the same envelope contract. Only the literal `relate --version` banner is replaced by the engine version.
- **Node ids in the CLI view are RippleGraph's string ids**, not `relate`'s store-local integers. Inventing integer ids would be a lie.
- **The NL compiler is intent matching, not language understanding.** It handles the phrasings it knows and says so otherwise. Without a key, unusual questions fall back to a documented default rather than pretending to parse.
- **Ingestion is regex and brace-matching, not a compiler front end.** It reads patterns that are unambiguous in real code; deeply generated or heavily aliased code will lose edges, and the graph will be smaller than the truth.
- **The lock manager is in-memory.** Locks live in the session, not in the store; two browser tabs do not share them.
- **Demo data is synthetic.** It is shaped like a real payments monorepo and the numbers are reproducible, but it is not a real breach.

---

## License

MIT — see [LICENSE](LICENSE).
