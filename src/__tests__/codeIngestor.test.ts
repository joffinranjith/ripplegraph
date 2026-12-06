import { describe, expect, it } from 'vitest';
import { ingestFiles } from '@/engine/codeIngestor';
import { PropertyGraph } from '@/engine/propertyGraph';

const paymentsTs = `import { signPayload } from '../crypto/sign';
import express from 'express';

const router = express.Router();

export function handleCreatePayment(req: Request, res: Response) {
  const token = signPayload(req.body);
  if (!token) {
    return res.status(400).json({ error: 'invalid' });
  }
  return res.json({ ok: true });
}

router.post('/api/payments', handleCreatePayment);
`;

const signTs = `export function signPayload(input: string) {
  return input.length > 0 ? 'sig' : null;
}
`;

const adrMd = `# ADR-004: PCI card data must flow through the crypto signer

Status: accepted
Owner: security-guild

## Rule
No file outside the crypto package may call signPayload on unvalidated input.

## Forbidden
- services/legacy.ts
`;

const pythonApi = `from flask import Flask
app = Flask(__name__)

def handle_refund():
    return {"ok": True}

@app.post("/refund")
def refund_route():
    return handle_refund()
`;

describe('codeIngestor — TypeScript ingestion', () => {
  it('creates file and symbol nodes with DEFINES edges', () => {
    const result = ingestFiles([
      { path: 'src/api/payments.ts', content: paymentsTs },
      { path: 'src/crypto/sign.ts', content: signTs },
    ]);
    const graph = new PropertyGraph(result.graph);

    const file = graph.getNode('file:src/api/payments.ts');
    expect(file?.label).toBe('File');
    expect(file?.properties.language).toBe('typescript');
    expect(Number(file?.properties.loc)).toBeGreaterThan(5);

    const symbol = graph.getNode('sym:src/api/payments.ts#handleCreatePayment');
    expect(symbol?.label).toBe('Symbol');
    expect(symbol?.properties.kind).toBe('function');
    expect(Number(symbol?.properties.complexity)).toBeGreaterThanOrEqual(3);

    expect(graph.outEdges('file:src/api/payments.ts', 'DEFINES').map((e) => e.to)).toEqual([
      'sym:src/api/payments.ts#handleCreatePayment',
    ]);
  });

  it('resolves relative imports into IMPORTS edges between files', () => {
    const result = ingestFiles([
      { path: 'src/api/payments.ts', content: paymentsTs },
      { path: 'src/crypto/sign.ts', content: signTs },
    ]);
    const graph = new PropertyGraph(result.graph);
    const imports = graph
      .outEdges('file:src/api/payments.ts', 'IMPORTS')
      .map((edge) => graph.getNode(edge.to)?.name);
    expect(imports).toContain('src/crypto/sign.ts');
  });

  it('records bare package imports as Package nodes with IMPORTS edges', () => {
    const result = ingestFiles([{ path: 'src/api/payments.ts', content: paymentsTs }]);
    const graph = new PropertyGraph(result.graph);
    const pkg = result.graph.nodes.find((node) => node.label === 'Package');
    expect(pkg?.name).toBe('express');
    expect(graph.outEdges('file:src/api/payments.ts', 'IMPORTS').some((edge) => edge.to === pkg?.id)).toBe(true);
    expect(result.packagesFound).toBe(1);
  });

  it('creates CALLS edges between symbols in the same file', () => {
    const result = ingestFiles([
      {
        path: 'src/handlers.ts',
        content: `function helper() { return 1; }
export function handler() {
  return helper();
}
`,
      },
    ]);
    const graph = new PropertyGraph(result.graph);
    const calls = graph
      .outEdges('sym:src/handlers.ts#handler', 'CALLS')
      .map((edge) => graph.getNode(edge.to)?.name);
    expect(calls).toContain('helper');
  });

  it('attributes a registered route to the handler, not the router variable', () => {
    const result = ingestFiles([{ path: 'src/api/payments.ts', content: paymentsTs }]);
    const graph = new PropertyGraph(result.graph);

    const endpoint = result.graph.nodes.find((node) => node.properties.public === true);
    expect(endpoint?.properties.route).toBe('/api/payments');
    expect(endpoint?.properties.method).toBe('POST');

    const exposes = graph.inEdges(endpoint!.id, 'EXPOSES');
    expect(exposes).toHaveLength(1);
    expect(graph.getNode(exposes[0].from)?.name).toBe('handleCreatePayment');
  });

  it('never produces dangling edges', () => {
    const result = ingestFiles([
      { path: 'src/api/payments.ts', content: paymentsTs },
      { path: 'src/crypto/sign.ts', content: signTs },
      { path: 'docs/adr/ADR-004-pci.md', content: adrMd },
    ]);
    const ids = new Set(result.graph.nodes.map((node) => node.id));
    const dangling = result.graph.edges.filter((edge) => !ids.has(edge.from) || !ids.has(edge.to));
    expect(dangling).toEqual([]);
  });

  it('keeps symbols namespaced by path so duplicates stay distinct', () => {
    const result = ingestFiles([
      { path: 'src/a.ts', content: 'export function handler() { return 1; }\n' },
      { path: 'src/b.ts', content: 'export function handler() { return 2; }\n' },
    ]);
    const handlers = result.graph.nodes.filter((node) => node.name === 'handler');
    expect(handlers).toHaveLength(2);
    expect(new Set(handlers.map((node) => node.id)).size).toBe(2);
  });
});

describe('codeIngestor — ADR extraction', () => {
  it('parses the rule, status and owner from a Markdown ADR', () => {
    const result = ingestFiles([{ path: 'docs/adr/ADR-004-pci.md', content: adrMd }]);
    const adr = result.graph.nodes.find((node) => node.label === 'ADR');
    expect(adr?.id).toBe('adr:ADR-004');
    expect(adr?.properties.status).toBe('accepted');
    expect(adr?.properties.owner).toBe('security-guild');
    expect(String(adr?.properties.rule)).toContain('signPayload');
    expect(String(adr?.properties.rule)).not.toContain('Status:');
    expect(result.adrsFound).toBe(1);
  });

  it('links forbidden references with FORBIDS_DEPENDENCY', () => {
    const result = ingestFiles([
      { path: 'docs/adr/ADR-004-pci.md', content: adrMd },
      { path: 'src/services/legacy.ts', content: 'export function legacy() { return 1; }\n' },
    ]);
    const forbids = result.graph.edges.filter((edge) => edge.type === 'FORBIDS_DEPENDENCY');
    expect(forbids.length).toBeGreaterThan(0);
    const targets = forbids.map((edge) => {
      const node = result.graph.nodes.find((candidate) => candidate.id === edge.to);
      return node ? `${node.label}:${node.name}` : undefined;
    });
    // The forbidden file is quarantined together with the symbols it defines,
    // so drift is detected whether a caller reaches the file or the symbol.
    expect(targets).toContain('File:src/services/legacy.ts');
    expect(targets).toContain('Symbol:legacy');
  });

  it('skips a superseded ADR only where the document says so', () => {
    const superseded = `# ADR-007: Legacy config

Status: superseded
Owner: platform-guild

## Rule
Configuration must stay declarative.
`;
    const result = ingestFiles([{ path: 'docs/adr/ADR-007-legacy.md', content: superseded }]);
    const adr = result.graph.nodes.find((node) => node.label === 'ADR');
    expect(adr?.properties.status).toBe('superseded');
  });
});

describe('codeIngestor — Python and Markdown', () => {
  it('parses Python definitions and Flask routes', () => {
    const result = ingestFiles([{ path: 'api/refund.py', content: pythonApi }]);
    const graph = new PropertyGraph(result.graph);

    const symbols = result.graph.nodes.filter((node) => node.label === 'Symbol' && node.properties.kind !== 'endpoint');
    expect(symbols.map((node) => node.name)).toEqual(
      expect.arrayContaining(['handle_refund', 'refund_route']),
    );
    expect(symbols[0].properties.file).toBe('api/refund.py');

    const endpoint = result.graph.nodes.find((node) => node.properties.route === '/refund');
    expect(endpoint?.properties.method).toBe('POST');
    expect(graph.inEdges(endpoint!.id, 'EXPOSES').length).toBe(1);
  });

  it('marks Python and Markdown files with their language', () => {
    const result = ingestFiles([
      { path: 'api/refund.py', content: pythonApi },
      { path: 'docs/adr/ADR-004-pci.md', content: adrMd },
    ]);
    expect(result.languageBreakdown.python).toBe(1);
    expect(result.languageBreakdown.markdown).toBe(1);
  });

  it('ignores unsupported files and vendored directories', () => {
    const result = ingestFiles([
      { path: 'node_modules/pkg/index.js', content: 'export const x = 1;' },
      { path: 'assets/logo.png', content: 'binary' },
      { path: 'src/app.ts', content: 'export function app() { return 1; }\n' },
    ]);
    expect(result.filesParsed).toBe(1);
    expect(result.graph.nodes.some((node) => node.name === 'logo.png')).toBe(false);
    expect(result.graph.nodes.some((node) => node.id.includes('node_modules'))).toBe(false);
  });

  it('warns instead of throwing when nothing usable is found', () => {
    const result = ingestFiles([{ path: 'README.txt', content: 'hello' }]);
    expect(result.filesParsed).toBe(0);
    expect(result.graph.nodes).toEqual([]);
    expect(result.warnings.join(' ')).toMatch(/No TypeScript/);
  });

  it('honours the file-size and file-count caps', () => {
    const big = ingestFiles([{ path: 'src/big.ts', content: 'x'.repeat(400) }], { maxFileBytes: 100 });
    expect(big.filesParsed).toBe(0);
    expect(big.warnings.join(' ')).toMatch(/exceeds/);

    const capped = ingestFiles(
      [
        { path: 'src/a.ts', content: 'export function a() { return 1; }\n' },
        { path: 'src/b.ts', content: 'export function b() { return 1; }\n' },
        { path: 'src/c.ts', content: 'export function c() { return 1; }\n' },
      ],
      { maxFiles: 2 },
    );
    expect(capped.filesParsed).toBe(2);
    expect(capped.warnings.join(' ')).toMatch(/capped/);
  });

  it('strips an explicitly supplied root-folder prefix', () => {
    const result = ingestFiles(
      [{ path: 'my-repo/src/app.ts', content: 'export function app() { return 1; }\n' }],
      { namespace: 'my-repo' },
    );
    expect(result.graph.nodes.some((node) => node.id === 'file:src/app.ts')).toBe(true);
  });
});

describe('codeIngestor — result accounting', () => {
  it('reports counts that match the produced graph', () => {
    const result = ingestFiles([
      { path: 'src/api/payments.ts', content: paymentsTs },
      { path: 'src/crypto/sign.ts', content: signTs },
      { path: 'docs/adr/ADR-004-pci.md', content: adrMd },
    ]);
    expect(result.nodesCreated).toBe(result.graph.nodes.length);
    expect(result.edgesCreated).toBe(result.graph.edges.length);
    expect(result.filesParsed).toBe(3);
    expect(result.adrsFound).toBe(1);
    expect(result.languageBreakdown.typescript).toBe(2);
  });

  it('produces a traversable blast radius from an ingested graph', () => {
    const result = ingestFiles([
      { path: 'src/api/payments.ts', content: paymentsTs },
      { path: 'src/crypto/sign.ts', content: signTs },
    ]);
    const graph = new PropertyGraph(result.graph);
    const blast = graph.blastRadius('sym:src/crypto/sign.ts#signPayload', 3);
    expect(blast.totalAffected).toBeGreaterThan(0);
    expect(blast.affectedEndpoints.map((entry) => entry.name)).toContain('POST /api/payments');
  });
});
