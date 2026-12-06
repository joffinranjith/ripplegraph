# setup_relate.ps1 — install the native Relate CLI on Windows and load RippleGraph.
#
# Verified against relate 1.5.0. Run from the repository root in PowerShell:
#
#   powershell -ExecutionPolicy ByPass -File .\scripts\setup_relate.ps1
#   powershell -ExecutionPolicy ByPass -File .\scripts\setup_relate.ps1 -Database .\custom.rl
#
# install.sh does not run on Windows outside WSL; install.ps1 is the Windows
# counterpart and makes the same signature and SHA-256 checks before installing.

[CmdletBinding()]
param(
  [string]$Database = ".\ripplegraph.rl",
  [string]$Seed = ".\schema\ripplegraph.cypher"
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $Seed)) {
  Write-Error "Seed not found at $Seed (run this from the repository root)."
  exit 2
}

function Test-Relate {
  return [bool](Get-Command relate -ErrorAction SilentlyContinue)
}

if (-not (Test-Relate)) {
  Write-Host "relate not found on PATH - installing the official binary."
  powershell -ExecutionPolicy ByPass -c "irm https://relatedb.ai/install.ps1 | iex"
  # The installer writes to the user PATH; this session still needs the folder.
  $installDir = Join-Path $env:LOCALAPPDATA "Programs\relate"
  if (Test-Path $installDir) { $env:PATH = "$installDir;$env:PATH" }
}

if (-not (Test-Relate)) {
  Write-Error "relate is still not on PATH. Open a new terminal and re-run."
  exit 2
}

relate --version

if (Test-Path $Database) {
  $reply = Read-Host "$Database already exists. Replay the seed into it (idempotent MERGEs)? [y/N]"
  if ($reply -notmatch '^[Yy]$') {
    Write-Host "Leaving $Database untouched."
    exit 0
  }
}

Write-Host ""
Write-Host "Replaying $Seed -> $Database"
# A statement list on stdin needs the `query` subcommand; without it relate
# prints help and exits 0 while running nothing.
Get-Content -Raw -Path $Seed | relate query --database $Database --mode envelope | Out-Null
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host "Import complete."

Write-Host ""
Write-Host "Nodes"
relate --database $Database --read-only --mode table `
  "MATCH (n) RETURN labels(n)[0] AS label, count(n) AS nodes ORDER BY label"

Write-Host ""
Write-Host "Relationships"
relate --database $Database --read-only --mode table `
  "MATCH ()-[r]->() RETURN type(r) AS type, count(r) AS edges ORDER BY type"

Write-Host ""
Write-Host "Reachability check (CVE -> public endpoints)"
# PowerShell expands $name inside double quotes, so keep literal Cypher simple
# and avoid $parameters here.
relate --database $Database --read-only --mode table `
  'MATCH (cve:CVE {cve: "CVE-2026-4189"})<-[:HAS_VULNERABILITY]-(pkg:Package) MATCH p = (pkg)<-[:IMPORTS]-(file:File)-[:DEFINES]->(symbol:Symbol)<-[:CALLS*1..4]-(handler:Symbol)-[:EXPOSES]->(endpoint:Symbol) WHERE handler <> symbol RETURN DISTINCT endpoint.route AS endpoint, handler.name AS handler, length(p) - 1 AS hops ORDER BY hops, endpoint'

Write-Host ""
Write-Host "Next:"
Write-Host "  python scripts\relate_cli_bridge.py query --database $Database --preset adr-drift"
Write-Host "  python scripts\relate_cli_bridge.py run   --database $Database 'MATCH (n) RETURN count(n) AS nodes'"
