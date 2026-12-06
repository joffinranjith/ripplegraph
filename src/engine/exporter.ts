import JSZip from 'jszip';
import type { GraphSnapshot, Scenario } from '@/types/graph';
import { PropertyGraph } from './propertyGraph';
import { GovernanceAuditor } from './adrAndCveAuditor';

/**
 * Serialises the live graph to a portable Relate bundle:
 *   - ripplegraph.cypher  (schema + CREATE/MERGE statements, replayable by relate)
 *   - ripplegraph-export.json (the exact envelope-mode graph payload)
 *   - relate-import.sh / relate-import.ps1 (CLI instructions)
 *   - governance-report.md (audit snapshot)
 *   - README.txt
 */
export interface ExportBundle {
  cypher: string;
  json: string;
  governance: string;
  importSh: string;
  importPs1: string;
  readme: string;
  fileName: string;
}

export function buildCypherExport(snapshot: GraphSnapshot, scenario?: Scenario): string {
  const graph = new PropertyGraph(snapshot);
  const lines: string[] = [];
  lines.push('// RippleGraph — portable openCypher bundle');
  lines.push(`// Generated: ${new Date().toISOString()}`);
  if (scenario) lines.push(`// Scenario: ${scenario.name} — ${scenario.tagline}`);
  lines.push('// Replay with:');
  lines.push('//   relate query --database ./ripplegraph.rl --mode envelope < ripplegraph.cypher');
  lines.push('//');
  lines.push('// Node/relationship model:');
  lines.push('//   (:File)-[:DEFINES]->(:Symbol)');
  lines.push('//   (:Symbol)-[:CALLS]->(:Symbol)');
  lines.push('//   (:File)-[:IMPORTS]->(:File|:Package)');
  lines.push('//   (:Package)-[:HAS_VULNERABILITY]->(:CVE)');
  lines.push('//   (:ADR)-[:GOVERNS|:FORBIDS_DEPENDENCY]->(:File|:Symbol)');
  lines.push('//   (:AgentSession)-[:HOLDS_LOCK]->(:Symbol)');
  lines.push('//   (:Symbol)-[:EXPOSES]->(:Symbol)');
  lines.push('');
  lines.push('// ---- Constraints -------------------------------------------------');
  for (const label of ['File', 'Symbol', 'Package', 'CVE', 'ADR', 'AgentSession'] as const) {
    if (graph.nodesByLabel(label).length) {
      lines.push(`CREATE CONSTRAINT ${label.toLowerCase()}_id IF NOT EXISTS FOR (n:${label}) REQUIRE n.id IS UNIQUE;`);
    }
  }
  lines.push('');

  lines.push('// ---- Nodes -------------------------------------------------------');
  for (const [index, node] of graph.nodes.entries()) {
    const ref = `n${index + 1}`;
    lines.push(
      `MERGE (${ref}:${node.label} {id: ${lit(node.id)}}) SET ${ref} += ${mapLiteral(node.properties)};`,
    );
  }
  lines.push('');

  lines.push('// ---- Relationships -----------------------------------------------');
  for (const edge of graph.edges) {
    const props = Object.keys(edge.properties).length
      ? ` ${mapLiteral(edge.properties)}`
      : '';
    lines.push(
      `MATCH (a {id: ${lit(edge.from)}}), (b {id: ${lit(edge.to)}}) MERGE (a)-[:${edge.type}${props}]->(b);`,
    );
  }
  lines.push('');
  lines.push('// ---- Verification ------------------------------------------------');
  lines.push('MATCH (n) RETURN labels(n)[0] AS label, count(n) AS nodes ORDER BY label;');
  lines.push('MATCH ()-[r]->() RETURN type(r) AS type, count(r) AS edges ORDER BY type;');
  lines.push('');
  return lines.join('\n');
}

export function buildExportBundle(snapshot: GraphSnapshot, scenario?: Scenario): ExportBundle {
  const cypher = buildCypherExport(snapshot, scenario);
  const auditor = new GovernanceAuditor(snapshot);
  const report = auditor.audit();
  const payload = {
    format: 'ripplegraph.relate.export.v1',
    generatedAt: new Date().toISOString(),
    scenario: scenario ? { id: scenario.id, name: scenario.name, tagline: scenario.tagline } : null,
    stats: new PropertyGraph(snapshot).stats(),
    governance: {
      score: report.governanceScore,
      adrHealth: report.adrHealth,
      cveHealth: report.cveHealth,
      counts: report.counts,
    },
    graph: {
      nodes: snapshot.nodes,
      relationships: snapshot.edges.map((edge) => ({
        id: edge.id,
        type: edge.type,
        startNode: edge.from,
        endNode: edge.to,
        properties: edge.properties,
      })),
    },
  };
  const json = JSON.stringify(payload, null, 2);
  const governance = buildGovernanceMarkdown(scenario, report);

  const importSh = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '# RippleGraph -> native Relate database',
    '#',
    '# Usage: ./relate-import.sh [database-path]',
    '#   database-path defaults to ./ripplegraph.rl and is created on first write.',
    '#',
    '# Install the CLI first:',
    '#   curl -sSfL https://relatedb.ai/install.sh | bash',
    '#',
    '# The bundle is idempotent: nodes MERGE on their stable id, relationships',
    '# MERGE on their endpoints, and constraints use IF NOT EXISTS.',
    '',
    'DATABASE="${1:-./ripplegraph.rl}"',
    'SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"',
    '',
    'relate --version',
    '',
    '# stdin scripts need the `query` subcommand, otherwise relate prints help',
    '# and exits 0 without running a statement.',
    'relate query --database "$DATABASE" --mode envelope < "$SCRIPT_DIR/ripplegraph.cypher"',
    '',
    'echo "Verifying…"',
    'relate --database "$DATABASE" --read-only --mode table \\',
    '  "MATCH (n) RETURN labels(n)[0] AS label, count(n) AS nodes ORDER BY label"',
    'relate --database "$DATABASE" --read-only --mode table \\',
    '  "MATCH ()-[r]->() RETURN type(r) AS type, count(r) AS edges ORDER BY type"',
    '',
  ].join('\n');

  const importPs1 = [
    '# RippleGraph -> native Relate database (PowerShell)',
    'param([string]$Database = "./ripplegraph.rl")',
    '$ErrorActionPreference = "Stop"',
    '',
    '# Install the CLI first:',
    '#   powershell -ExecutionPolicy ByPass -c "irm https://relatedb.ai/install.ps1 | iex"',
    '',
    'relate --version',
    '',
    '# stdin scripts need the `query` subcommand, otherwise relate prints help',
    '# and exits 0 without running a statement.',
    'Get-Content -Raw -Path (Join-Path $PSScriptRoot "ripplegraph.cypher") |',
    '  relate query --database $Database --mode envelope',
    'if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }',
    '',
    'Write-Host "Verifying..."',
    'relate --database $Database --read-only --mode table `',
    '  "MATCH (n) RETURN labels(n)[0] AS label, count(n) AS nodes ORDER BY label"',
    'relate --database $Database --read-only --mode table `',
    '  "MATCH ()-[r]->() RETURN type(r) AS type, count(r) AS edges ORDER BY type"',
    '',
  ].join('\n');

  const readme = [
    'RippleGraph export bundle',
    '=====================',
    '',
    'Files:',
    '  ripplegraph.cypher          Portable openCypher schema + graph (replayable)',
    '  ripplegraph-export.json     Envelope-format graph payload + governance snapshot',
    '  relate-import.sh            Bash import helper (relate query --mode envelope)',
    '  relate-import.ps1           PowerShell import helper',
    '  governance-report.md        ADR drift + CVE reachability audit',
    '',
    'Native CLI quickstart (relate 1.5.0):',
    '  curl -sSfL https://relatedb.ai/install.sh | bash   # macOS / Linux',
    '  # Windows: powershell -ExecutionPolicy ByPass -c "irm https://relatedb.ai/install.ps1 | iex"',
    '',
    '  ./relate-import.sh ./ripplegraph.rl',
    '  # or by hand:',
    '  relate query --database ./ripplegraph.rl --mode envelope < ripplegraph.cypher',
    '',
    'Read it back:',
    '  relate --database ./ripplegraph.rl --read-only --mode table \\',
    '    "MATCH (cve:CVE)<-[:HAS_VULNERABILITY]-(p:Package) RETURN cve.cve AS cve, p.name AS package"',
    '',
    'No API keys, no server, no cloud: the .rl file is the whole database.',
    '',
  ].join('\n');

  const slug = (scenario?.id ?? 'custom').replace(/[^a-z0-9-]/gi, '-');
  return {
    cypher,
    json,
    governance,
    importSh,
    importPs1,
    readme,
    fileName: `ripplegraph-${slug}-bundle.zip`,
  };
}

export async function downloadZip(bundle: ExportBundle): Promise<void> {
  const zip = new JSZip();
  zip.file('ripplegraph.cypher', bundle.cypher);
  zip.file('ripplegraph-export.json', bundle.json);
  zip.file('governance-report.md', bundle.governance);
  zip.file('relate-import.sh', bundle.importSh);
  zip.file('relate-import.ps1', bundle.importPs1);
  zip.file('README.txt', bundle.readme);
  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  triggerDownload(blob, bundle.fileName);
}

export function downloadText(content: string, fileName: string, mime = 'text/plain'): void {
  triggerDownload(new Blob([content], { type: `${mime};charset=utf-8` }), fileName);
}

function triggerDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function buildGovernanceMarkdown(
  scenario: Scenario | undefined,
  report: ReturnType<GovernanceAuditor['audit']>,
): string {
  const lines: string[] = [];
  lines.push(`# RippleGraph governance report${scenario ? ` — ${scenario.name}` : ''}`);
  lines.push('');
  lines.push(`Generated: ${new Date().toISOString()}`);
  lines.push('');
  lines.push('| Metric | Value |');
  lines.push('| --- | --- |');
  lines.push(`| Governance score | ${report.governanceScore}/100 |`);
  lines.push(`| ADR health | ${report.adrHealth}/100 |`);
  lines.push(`| CVE health | ${report.cveHealth}/100 |`);
  lines.push(`| ADRs | ${report.counts.adrs} |`);
  lines.push(`| ADR violations | ${report.counts.adrViolations} |`);
  lines.push(`| CVEs | ${report.counts.cves} |`);
  lines.push(`| Reachable CVEs | ${report.counts.reachableCves} |`);
  lines.push(`| Exposed endpoints | ${report.counts.exposedEndpoints} |`);
  lines.push('');
  lines.push('## ADR drift');
  if (!report.violations.length) {
    lines.push('No drift detected. Every architectural decision is satisfied.');
  } else {
    for (const violation of report.violations) {
      lines.push(`### ${violation.adrId} — ${violation.adrTitle}`);
      lines.push(`- Severity: **${violation.severity}**`);
      lines.push(`- Offender: \`${violation.offendingNodeName}\``);
      lines.push(`- Rule: ${violation.rule}`);
      lines.push(`- Evidence path: ${violation.evidenceLabel}`);
      lines.push('- Proof query:');
      lines.push('```cypher');
      lines.push(violation.cypher);
      lines.push('```');
      lines.push(`- Remediation: ${violation.remediation}`);
      lines.push('');
    }
  }
  lines.push('## CVE reachability');
  for (const cve of report.cves) {
    lines.push(`### ${cve.cveId} — CVSS ${cve.cvss} (${cve.severity})`);
    lines.push(`- Reachable from a public endpoint: **${cve.reachable ? 'YES' : 'no'}**`);
    lines.push(`- Exploit path: ${cve.exploitPathNames.join(' → ')}`);
    if (cve.exposedEndpoints.length) {
      lines.push(`- Exposed endpoints: ${cve.exposedEndpoints.join(', ')}`);
    }
    lines.push('- Proof query:');
    lines.push('```cypher');
    lines.push(cve.cypher);
    lines.push('```');
    lines.push(`- Remediation: ${cve.remediation}`);
    lines.push('');
  }
  return lines.join('\n');
}

/* ------------------------------------------------------------------ */
/* Literal helpers                                                     */
/* ------------------------------------------------------------------ */

function lit(value: string | number | boolean | null): string {
  if (value === null) return 'null';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return `"${escapeCypherString(value)}"`;
}

/**
 * Escape a value for a double-quoted Cypher string literal.
 *
 * Free-text properties (ADR rules, CVE summaries) contain newlines and quotes.
 * Emitting them raw produces a statement that relate rejects, so every control
 * character is escaped rather than passed through.
 */
function escapeCypherString(value: string): string {
  let out = '';
  for (const char of value) {
    switch (char) {
      case '\\':
        out += '\\\\';
        break;
      case '"':
        out += '\\"';
        break;
      case '\n':
        out += '\\n';
        break;
      case '\r':
        out += '\\r';
        break;
      case '\t':
        out += '\\t';
        break;
      default: {
        const code = char.codePointAt(0) ?? 0;
        out += code < 0x20 || code === 0x7f ? `\\u${code.toString(16).padStart(4, '0')}` : char;
      }
    }
  }
  return out;
}

function mapLiteral(properties: Record<string, string | number | boolean | null>): string {
  const entries = Object.entries(properties)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${propertyKey(key)}: ${lit(value)}`);
  return `{${entries.join(', ')}}`;
}

/** Backtick a key only when it is not a plain Cypher identifier. */
function propertyKey(key: string): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ? key : `\`${key.replace(/`/g, '``')}\``;
}

