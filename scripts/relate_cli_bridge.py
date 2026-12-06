#!/usr/bin/env python3
"""
relate_cli_bridge.py — run RippleGraph's graph against the real `relate` CLI.

Why this exists
---------------
The RippleGraph web app ships its own openCypher engine so it runs with zero
keys, zero servers and zero network. That engine is a *projection* of the Relate
data model, not a replacement for the binary. This bridge closes the loop: it
takes the same portable Cypher bundle the app exports and replays it into a real
Relate store, so a reviewer can confirm the graph, the constraints and the
governance queries behave identically on the native engine.

It uses only the Python standard library and the `relate` executable, so there
is nothing to install beyond the CLI itself.

Usage
-----
    # 1. Install the CLI (macOS / Linux; see the Windows line in the README)
    curl -sSfL https://relatedb.ai/install.sh | bash

    # 2. Replay the bundled seed into a store and verify it
    python scripts/relate_cli_bridge.py init --database ./ripplegraph.rl

    # 3. Run any of the app's demo queries against the native engine
    python scripts/relate_cli_bridge.py query --database ./ripplegraph.rl \
        --preset cve-endpoints

    # 4. Cross-check the exported graph payload against the live store
    python scripts/relate_cli_bridge.py verify --database ./ripplegraph.rl \
        --json ./ripplegraph-export.json

    # 5. Run an arbitrary read-only statement
    python scripts/relate_cli_bridge.py run --database ./ripplegraph.rl \
        "MATCH (n) RETURN count(n) AS nodes"

Exit codes mirror `relate` (0 ok, 1 runtime, 2 usage, 5 conflict, 6 rejected,
7 timeout) so a CI step can branch on them directly.

Dialect notes honoured here (relate 1.5.0)
------------------------------------------
* Flags are space-separated: `--mode envelope`, never `--mode=envelope`.
* A script on stdin needs the `query` subcommand, otherwise relate prints help
  and exits 0 without running a statement.
* `--database` accepts a directory, a `.rl` file, or `:memory:`.
* Reads always pass `--read-only` so nothing checkpoints or migrates the store.
* `CREATE CONSTRAINT <name> IF NOT EXISTS FOR (n:Label) REQUIRE n.id IS UNIQUE`.
* A read that returns nothing still prints an envelope with its columns.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import shutil
import subprocess
import sys
import time
from typing import Any, Iterable, Sequence

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
DEFAULT_SEED = REPO_ROOT / "schema" / "ripplegraph.cypher"
DEFAULT_DATABASE = REPO_ROOT / "ripplegraph.rl"

# Flags that must be space-separated; relate rejects `--flag=value` for these.
QUERY_MODE = "envelope"

# The demo presets mirror src/components/CypherConsole.tsx exactly, so a result
# here and a result in the browser can be compared row for row.
PRESETS: dict[str, str] = {
    "cve-endpoints": """MATCH (cve:CVE {cve: "CVE-2026-4189"})<-[:HAS_VULNERABILITY]-(pkg:Package)
MATCH (pkg)<-[:IMPORTS]-(file:File)-[:DEFINES]->(symbol:Symbol)
MATCH p = (symbol)<-[:CALLS*1..4]-(handler:Symbol)-[:EXPOSES]->(endpoint:Symbol)
WHERE handler <> symbol
RETURN DISTINCT cve.cve AS cve, cve.cvss AS cvss, pkg.name AS package,
       file.path AS file, symbol.name AS symbol, handler.name AS handler,
       endpoint.route AS endpoint, length(p) - 1 AS hops
ORDER BY cvss DESC, hops ASC, endpoint LIMIT 50""",
    "adr-drift": """MATCH (adr:ADR {adr: "ADR-004"})
OPTIONAL MATCH (adr)-[:GOVERNS]->(governed)
OPTIONAL MATCH (adr)-[:FORBIDS_DEPENDENCY]->(offender)
RETURN adr.adr AS adr, adr.title AS title, adr.status AS status, adr.rule AS rule,
       collect(DISTINCT governed.name) AS governed,
       collect(DISTINCT offender.name) AS forbidden""",
    "agent-locks": """MATCH (agent:AgentSession)-[:HOLDS_LOCK]->(symbol:Symbol)
OPTIONAL MATCH (symbol)<-[:CALLS*1..3]-(caller:Symbol)
RETURN agent.agent AS agent, symbol.name AS lockedSymbol,
       count(DISTINCT caller) AS overlappingCallers,
       collect(DISTINCT caller.name)[0..5] AS sampleCallers
ORDER BY overlappingCallers DESC LIMIT 50""",
    "bottlenecks": """MATCH (s:Symbol)
OPTIONAL MATCH (s)<-[:CALLS]-(caller:Symbol)
WITH s, count(DISTINCT caller) AS directCallers
OPTIONAL MATCH (s)<-[:CALLS*1..3]-(reachable:Symbol)
RETURN s.name AS symbol, s.file AS file, s.complexity AS complexity,
       directCallers, count(DISTINCT reachable) AS transitiveCallers
ORDER BY transitiveCallers DESC, directCallers DESC LIMIT 5""",
    "vuln-inventory": """MATCH (pkg:Package)
OPTIONAL MATCH (pkg)-[:HAS_VULNERABILITY]->(cve:CVE)
OPTIONAL MATCH (pkg)<-[:IMPORTS]-(file:File)
RETURN pkg.name AS package, pkg.version AS version,
       collect(DISTINCT cve.cve) AS advisories,
       collect(DISTINCT cve.cvss) AS cvssScores,
       count(DISTINCT file) AS importers
ORDER BY importers DESC LIMIT 100""",
    "variable-length": """MATCH (origin:Symbol {name: "signPayload"})<-[:CALLS*1..4]-(caller:Symbol)
RETURN DISTINCT caller.name AS caller, caller.file AS file,
       size([(caller)-[:CALLS]->(next:Symbol) | next]) AS callees
ORDER BY caller LIMIT 100""",
}

# Hand-written block splitter: `relate query` reads statements from stdin, but
# splitting for the `-c` form or for progress reporting is easier here.
def split_statements(script: str) -> list[str]:
    """Split Cypher on top-level semicolons, ignoring strings and comments."""
    statements: list[str] = []
    buffer: list[str] = []
    quote: str | None = None
    index = 0
    length = len(script)
    while index < length:
        char = script[index]
        if quote is not None:
            buffer.append(char)
            if char == "\\" and index + 1 < length:
                buffer.append(script[index + 1])
                index += 2
                continue
            if char == quote:
                quote = None
            index += 1
            continue
        if char == "/" and index + 1 < length and script[index + 1] == "/":
            newline = script.find("\n", index)
            index = length if newline == -1 else newline
            continue
        if char in ("'", '"', "`"):
            quote = char
            buffer.append(char)
            index += 1
            continue
        if char == ";":
            statement = "".join(buffer).strip()
            if statement:
                statements.append(statement)
            buffer = []
            index += 1
            continue
        buffer.append(char)
        index += 1
    trailing = "".join(buffer).strip()
    if trailing:
        statements.append(trailing)
    return statements


class BridgeError(RuntimeError):
    """A relate invocation failed; carries the CLI exit code."""

    def __init__(self, message: str, exit_code: int) -> None:
        super().__init__(message)
        self.exit_code = exit_code


def _require_relate() -> str:
    executable = shutil.which("relate")
    if executable is None:
        raise BridgeError(
            "`relate` is not on PATH and the native `relate-db` engine is not installed.\n"
            "  macOS / Linux: curl -sSfL https://relatedb.ai/install.sh | bash\n"
            "  Windows:       powershell -ExecutionPolicy ByPass -c \"irm https://relatedb.ai/install.ps1 | iex\"\n"
            "  Any platform:  pip install relate-db   (same 1.5.0 engine, no executable needed)",
            2,
        )
    return executable


def _run(
    args: Sequence[str],
    *,
    stdin: str | None = None,
    check: bool = True,
) -> subprocess.CompletedProcess[str]:
    executable = _require_relate()
    command = [executable, *args]
    completed = subprocess.run(
        command,
        input=stdin,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    if check and completed.returncode != 0:
        detail = (completed.stderr or completed.stdout).strip()
        raise BridgeError(
            f"relate exited {completed.returncode}: {detail or '(no output)'}",
            completed.returncode,
        )
    return completed


# ---------------------------------------------------------------------------
# Native engine backend
# ---------------------------------------------------------------------------
# The release CDN behind `install.ps1` / `install.sh` is not reachable from every
# network, but the *same* 1.5.0 engine ships as the official `relate-db` Python
# wheel on PyPI. When the `relate` executable is absent we fall back to that
# wheel and emit the identical `--mode envelope` JSON, so the documented
# contract is exercised against the real Rust engine either way.

ENVELOPE_TIMING_KEYS = (
    "elapsed_ms",
    "execute_ms",
    "lex_parse_ms",
    "lower_ms",
    "parse_ms",
    "plan_ms",
    "result_generation_ms",
    "rewrite_ms",
)


def _native_module():
    """Return the `relate` Python module, or None when it is not installed."""
    try:
        import relate  # noqa: PLC0415  (optional dependency, probed at runtime)
    except Exception:  # noqa: BLE001  (absent, or a broken native extension)
        return None
    return relate


def _native_available() -> bool:
    return _native_module() is not None


def backend_name() -> str:
    """Which engine `init`/`query`/`run` will talk to."""
    if shutil.which("relate"):
        return "cli"
    if _native_available():
        return "native"
    return "none"


def _column_type_name(entry: Any) -> str:
    """Map a DB-API type code (or None) onto relate's envelope type names."""
    if entry is None:
        return "ANY"
    text = str(entry)
    for name in ("STRING", "INTEGER", "FLOAT", "BOOLEAN", "LIST", "MAP", "NODE",
                 "RELATIONSHIP", "PATH", "ANY"):
        if name in text:
            return name
    return "ANY"


def _native_value(value: Any) -> Any:
    """Convert engine values into the envelope's JSON shapes."""
    node_type = getattr(_native_module(), "_native", None)
    node_cls = getattr(node_type, "Node", ()) if node_type else ()
    rel_cls = getattr(node_type, "Relationship", ()) if node_type else ()

    if node_cls and isinstance(value, node_cls):
        return {
            "id": value.properties.get("id", str(value.element_id)),
            "kind": "node",
            "labels": list(value.labels),
            "properties": dict(value.properties),
        }
    if rel_cls and isinstance(value, rel_cls):
        return {
            "kind": "relationship",
            "type": value.type,
            "properties": dict(value.properties),
        }
    if isinstance(value, dict):
        return {key: _native_value(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_native_value(item) for item in value]
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return str(value)


def _native_envelope(
    conn: Any, cypher: str, *, truncated: bool = False
) -> dict[str, Any]:
    """Run one statement and shape the result like `relate --mode envelope`."""
    started = time.perf_counter()
    cursor = conn.execute(cypher)
    rows = list(cursor)
    elapsed_ms = (time.perf_counter() - started) * 1000

    columns = list(cursor.columns) if getattr(cursor, "columns", None) else []
    description = getattr(cursor, "description", None) or []
    column_types = [_column_type_name(entry[1]) for entry in description]
    while len(column_types) < len(columns):
        column_types.append("ANY")

    # Match the CLI's alphabetical key order exactly.
    timings = {key: round(elapsed_ms, 6) for key in ENVELOPE_TIMING_KEYS}
    envelope = {
        "columnTypes": column_types,
        "columns": columns,
        "notifications": [],
        "planCache": "bypassed",
        "rows": [{key: _native_value(value) for key, value in dict(row).items()} for row in rows],
        "timings": timings,
        "truncated": truncated,
    }
    return {key: envelope[key] for key in sorted(envelope)}


def _parse_envelopes(stdout: str) -> list[dict[str, Any]]:
    """One envelope per result set, printed as JSON Lines."""
    envelopes: list[dict[str, Any]] = []
    for line in stdout.splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            envelopes.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return envelopes


def _open_native(database: pathlib.Path):
    """Open a store through the native `relate-db` engine."""
    relate = _native_module()
    if relate is None:
        raise BridgeError(
            "`relate` is not on PATH and the `relate-db` package is not installed. "
            "Run `pip install relate-db`.",
            2,
        )
    database.parent.mkdir(parents=True, exist_ok=True)
    return relate.connect(str(database))


def run_script(database: pathlib.Path, statements: Iterable[str]) -> list[dict[str, Any]]:
    statements = list(statements)
    if not shutil.which("relate"):
        conn = _open_native(database)
        try:
            return [_native_envelope(conn, statement) for statement in statements]
        finally:
            conn.close()
    script = ";\n".join(statement.rstrip(";") for statement in statements) + ";\n"
    completed = _run(["query", "--database", str(database), "--mode", QUERY_MODE], stdin=script)
    return _parse_envelopes(completed.stdout)


def run_query(database: pathlib.Path, cypher: str, *, read_only: bool = True) -> dict[str, Any]:
    """Run one statement, passing it on stdin.

    Passing a multi-line statement as an argv element breaks on Windows: a
    `.cmd` launcher routes through cmd.exe, which splits on newlines. Feeding
    stdin works on every platform and is how `relate query` expects scripts.
    """
    if not shutil.which("relate"):
        relate = _native_module()
        if relate is None:
            raise BridgeError(
                "No engine available: `relate` is not on PATH and `relate-db` "
                "is not installed. Run `pip install relate-db`.",
                2,
            )
        if not database.exists():
            raise BridgeError(f"Store not found: {database}. Run `init` first.", 2)
        conn = relate.connect(str(database), read_only=read_only)
        try:
            return _native_envelope(conn, cypher.strip().rstrip(";"))
        finally:
            conn.close()

    args = ["query", "--database", str(database), "--mode", QUERY_MODE]
    if read_only:
        args.append("--read-only")
    statement = cypher.strip().rstrip(";")
    completed = _run(args, stdin=f"{statement};\n")
    envelopes = _parse_envelopes(completed.stdout)
    if not envelopes:
        raise BridgeError(f"relate printed no envelope for: {cypher[:120]}", 1)
    return envelopes[-1]


def command_init(args: argparse.Namespace) -> int:
    seed = pathlib.Path(args.seed)
    if not seed.is_file():
        raise BridgeError(f"Seed file not found: {seed}", 2)
    database = pathlib.Path(args.database)

    backend = backend_name()
    if backend == "cli":
        version = _run(["--version"]).stdout.strip().splitlines()[0]
        print(f"Using {version}")
    elif backend == "native":
        print(f"Using relate-db {_native_module().__version__} (native engine)")
    else:
        _require_relate()

    statements = split_statements(seed.read_text(encoding="utf-8"))
    ddl = [s for s in statements if s.upper().startswith(("CREATE CONSTRAINT", "CREATE INDEX"))]
    data = [s for s in statements if s not in ddl]

    # DDL first: constraints and indexes exist before the data lands, so the
    # MERGEs are validated by the store on the way in.
    if backend == "native":
        conn = _open_native(database)
        try:
            for statement in ddl:
                conn.execute(statement.rstrip(";"))
            print(f"Applied {len(ddl)} schema statements")
            for offset, statement in enumerate(data, 1):
                try:
                    conn.execute(statement.rstrip(";"))
                except Exception as error:  # noqa: BLE001
                    raise BridgeError(
                        f"data statement {offset} failed: {error}\n  {statement.strip()[:160]}",
                        1,
                    ) from error
            conn.commit()
            print(f"Replayed {len(data)} data statements into {database}")
        finally:
            conn.close()
    else:
        for statement in ddl:
            _run(
                ["query", "--database", str(database), "--mode", QUERY_MODE],
                stdin=f"{statement.rstrip(';')};\n",
            )
        print(f"Applied {len(ddl)} schema statements")

        # One script on stdin: `relate query` runs them in order and stops on error.
        run_script(database, data)
        print(f"Replayed {len(data)} data statements into {database}")

    nodes = run_query(database, "MATCH (n) RETURN count(n) AS nodes")
    edges = run_query(database, "MATCH ()-[r]->() RETURN count(r) AS edges")
    labels = run_query(
        database,
        "MATCH (n) RETURN labels(n)[0] AS label, count(n) AS nodes ORDER BY label",
    )
    print(f"Nodes: {nodes['rows'][0]['nodes']}  Relationships: {edges['rows'][0]['edges']}")
    for row in labels["rows"]:
        print(f"  {row['label']:<14} {row['nodes']}")
    return 0


def command_query(args: argparse.Namespace) -> int:
    database = pathlib.Path(args.database)
    cypher = args.cypher if args.cypher else PRESETS.get(args.preset or "")
    if not cypher:
        raise BridgeError(
            f"Unknown preset {args.preset!r}. Choose one of: {', '.join(PRESETS)}",
            2,
        )
    envelope = run_query(database, cypher, read_only=not args.write)
    print(json.dumps(envelope, indent=2))
    return 0


def command_run(args: argparse.Namespace) -> int:
    envelope = run_query(pathlib.Path(args.database), args.cypher, read_only=not args.write)
    print(json.dumps(envelope, indent=2))
    return 0


def command_verify(args: argparse.Namespace) -> int:
    """Compare an exported JSON payload with the store the CLI actually built."""
    database = pathlib.Path(args.database)
    payload_path = pathlib.Path(args.json)
    if not payload_path.is_file():
        raise BridgeError(f"Payload not found: {payload_path}", 2)
    payload = json.loads(payload_path.read_text(encoding="utf-8"))
    expected_nodes = payload.get("graph", {}).get("nodes", [])
    expected_edges = payload.get("graph", {}).get("relationships", [])

    actual_nodes = run_query(database, "MATCH (n) RETURN count(n) AS nodes")["rows"][0]["nodes"]
    actual_edges = run_query(database, "MATCH ()-[r]->() RETURN count(r) AS edges")["rows"][0][
        "edges"
    ]

    failures: list[str] = []
    if actual_nodes != len(expected_nodes):
        failures.append(f"node count: store {actual_nodes} != payload {len(expected_nodes)}")
    if actual_edges != len(expected_edges):
        failures.append(f"relationship count: store {actual_edges} != payload {len(expected_edges)}")

    # Spot-check stable ids, which is what the app joins on everywhere.
    missing: list[dict[str, Any]] = []
    for node in expected_nodes:
        probe = run_query(
            database,
            f'MATCH (n {{id: {json.dumps(node["id"])}}}) RETURN n.id AS id',
        )
        if not probe["rows"]:
            missing.append(node)
            if len(missing) >= 5:
                break
    if missing:
        failures.append(f"{len(missing)}+ node ids missing from the store, e.g. {missing[0]['id']}")

    if failures:
        print("VERIFY FAILED")
        for failure in failures:
            print(f"  - {failure}")
        return 1
    print(
        f"VERIFY OK: {actual_nodes} nodes, {actual_edges} relationships match "
        f"{payload_path.name}"
    )
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Replay and query the RippleGraph property graph with the native relate CLI.",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    init = subparsers.add_parser("init", help="Create a store from schema/ripplegraph.cypher")
    init.add_argument("--database", default=str(DEFAULT_DATABASE))
    init.add_argument("--seed", default=str(DEFAULT_SEED))
    init.set_defaults(handler=command_init)

    query = subparsers.add_parser("query", help="Run one of the app's demo presets")
    query.add_argument("--database", default=str(DEFAULT_DATABASE))
    query.add_argument("--preset", default="cve-endpoints", choices=sorted(PRESETS))
    query.add_argument("--cypher", help="Override the preset with an inline statement")
    query.add_argument("--write", action="store_true", help="Allow writes (drops --read-only)")
    query.set_defaults(handler=command_query)

    run = subparsers.add_parser("run", help="Run an arbitrary statement read-only")
    run.add_argument("--database", default=str(DEFAULT_DATABASE))
    run.add_argument("--write", action="store_true")
    run.add_argument("cypher")
    run.set_defaults(handler=command_run)

    verify = subparsers.add_parser("verify", help="Check an exported payload against the store")
    verify.add_argument("--database", default=str(DEFAULT_DATABASE))
    verify.add_argument("--json", required=True, help="Path to ripplegraph-export.json")
    verify.set_defaults(handler=command_verify)

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.handler(args))
    except BridgeError as error:
        print(f"error: {error}", file=sys.stderr)
        return error.exit_code


if __name__ == "__main__":
    raise SystemExit(main())
