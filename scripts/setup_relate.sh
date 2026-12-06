#!/usr/bin/env bash
# setup_relate.sh — install the native Relate CLI and load RippleGraph's graph.
#
# Verified against relate 1.5.0. Run it from the repository root:
#
#   ./scripts/setup_relate.sh
#   ./scripts/setup_relate.sh --database ./custom.rl
#
# What it does:
#   1. Installs `relate` if it is missing (signature-checked by the vendor script).
#   2. Replays schema/ripplegraph.cypher into a single portable .rl store.
#   3. Prints node/relationship histograms so the import is visibly correct.
#
# It never overwrites an existing store without asking, and every read it runs
# afterwards uses --read-only.

set -euo pipefail

DATABASE="./ripplegraph.rl"
SEED="schema/ripplegraph.cypher"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --database|-d) DATABASE="$2"; shift 2 ;;
    --seed|-s)     SEED="$2"; shift 2 ;;
    -h|--help)
      sed -n '2,20p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

if [[ ! -f "$SEED" ]]; then
  echo "error: seed not found at $SEED (run this from the repository root)" >&2
  exit 2
fi

install_relate() {
  echo "relate not found on PATH — installing the official binary."
  case "$(uname -s)" in
    Darwin|Linux)
      curl -sSfL https://relatedb.ai/install.sh | bash
      export PATH="$HOME/.local/bin:$PATH"
      ;;
    MINGW*|MSYS*|CYGWIN*)
      echo "error: install.sh does not run under Git Bash/MSYS/Cygwin." >&2
      echo "       Run: powershell -ExecutionPolicy ByPass -c \"irm https://relatedb.ai/install.ps1 | iex\"" >&2
      exit 2
      ;;
    *)
      echo "error: unsupported platform $(uname -s)." >&2
      echo "       On Windows, run: powershell -ExecutionPolicy ByPass -c \"irm https://relatedb.ai/install.ps1 | iex\"" >&2
      exit 2
      ;;
  esac
}

if ! command -v relate >/dev/null 2>&1; then
  install_relate
fi

if ! command -v relate >/dev/null 2>&1; then
  echo "error: relate is still not on PATH. Add ~/.local/bin and re-run." >&2
  exit 2
fi

relate --version

if [[ -e "$DATABASE" ]]; then
  read -r -p "$DATABASE already exists. Replay the seed into it (idempotent MERGEs)? [y/N] " reply
  if [[ ! "$reply" =~ ^[Yy]$ ]]; then
    echo "Leaving $DATABASE untouched."
    exit 0
  fi
fi

echo
echo "Replaying $SEED -> $DATABASE"
# A statement list on stdin needs the `query` subcommand. Without it, relate
# prints its help and exits 0 while running nothing.
relate query --database "$DATABASE" --mode envelope < "$SEED" > /dev/null
echo "Import complete."

echo
echo "Nodes"
relate --database "$DATABASE" --read-only --mode table \
  "MATCH (n) RETURN labels(n)[0] AS label, count(n) AS nodes ORDER BY label"

echo
echo "Relationships"
relate --database "$DATABASE" --read-only --mode table \
  "MATCH ()-[r]->() RETURN type(r) AS type, count(r) AS edges ORDER BY type"

echo
echo "Reachability check (CVE -> public endpoints)"
relate --database "$DATABASE" --read-only --mode table \
  "MATCH (cve:CVE {cve: 'CVE-2026-4189'})<-[:HAS_VULNERABILITY]-(pkg:Package)
   MATCH p = (pkg)<-[:IMPORTS]-(file:File)-[:DEFINES]->(symbol:Symbol)
             <-[:CALLS*1..4]-(handler:Symbol)-[:EXPOSES]->(endpoint:Symbol)
   WHERE handler <> symbol
   RETURN DISTINCT endpoint.route AS endpoint, handler.name AS handler,
          length(p) - 1 AS hops
   ORDER BY hops, endpoint"

echo
echo "Next:"
echo "  python scripts/relate_cli_bridge.py query --database $DATABASE --preset adr-drift"
echo "  python scripts/relate_cli_bridge.py run   --database $DATABASE \"MATCH (n) RETURN count(n) AS nodes\""
