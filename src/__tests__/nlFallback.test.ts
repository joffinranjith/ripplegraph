import { describe, expect, it, vi } from 'vitest';
import { PropertyGraph } from '@/engine/propertyGraph';
import { compileNl, enhanceWithByok } from '@/engine/nlToCypher';
import { getScenario } from '@/data/demoScenarios';

const fincore = () => new PropertyGraph(getScenario('fincore').graph);
const QUESTION = 'which public endpoints can CVE-2026-4189 reach?';

/**
 * A wrong or expired key must degrade to the deterministic compiler, never to a
 * blank panel. These pin that contract for every failure shape.
 */
describe('enhanceWithByok — always degrades to the local compiler', () => {
  it('returns the local translation when there is no key', async () => {
    const graph = fincore();
    const result = await enhanceWithByok(QUESTION, graph, { provider: 'gemini', apiKey: '  ' });
    expect(result.ok).toBe(true);
    expect(result.translation).toBeDefined();
    expect(result.translation!.cypher).toBe(compileNl(QUESTION, graph).cypher);
  });

  it('returns the local translation on a provider HTTP error', async () => {
    const graph = fincore();
    const failing = vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({}) });
    const result = await enhanceWithByok(
      QUESTION,
      graph,
      { provider: 'gemini', apiKey: 'sk-bad' },
      failing as unknown as typeof fetch,
    );
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/400/);
    expect(result.error).toMatch(/local compiler/i);
    expect(result.translation, 'a failed call must still hand back Cypher').toBeDefined();
    expect(result.translation!.cypher).toBe(compileNl(QUESTION, graph).cypher);
  });

  it('returns the local translation when the network throws', async () => {
    const graph = fincore();
    const throwing = vi.fn().mockRejectedValue(new Error('network down'));
    const result = await enhanceWithByok(
      QUESTION,
      graph,
      { provider: 'openai', apiKey: 'sk-bad' },
      throwing as unknown as typeof fetch,
    );
    expect(result.ok).toBe(false);
    expect(result.translation).toBeDefined();
    expect(result.translation!.cypher).toContain('MATCH');
  });

  it('returns the local translation when the model answers with prose', async () => {
    const graph = fincore();
    const prose = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: 'I am not sure what you mean.' }] } }],
      }),
    });
    const result = await enhanceWithByok(
      QUESTION,
      graph,
      { provider: 'gemini', apiKey: 'sk-bad' },
      prose as unknown as typeof fetch,
    );
    expect(result.ok).toBe(false);
    expect(result.translation).toBeDefined();
    expect(result.translation!.cypher).toBe(compileNl(QUESTION, graph).cypher);
  });

  it('accepts real model Cypher when it parses', async () => {
    const graph = fincore();
    const good = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [{ text: '```cypher\nMATCH (c:CVE) RETURN c.cve AS cve LIMIT 1\n```' }],
            },
          },
        ],
      }),
    });
    const result = await enhanceWithByok(
      QUESTION,
      graph,
      { provider: 'gemini', apiKey: 'sk-good' },
      good as unknown as typeof fetch,
    );
    expect(result.ok).toBe(true);
    expect(result.translation!.source).toBe('gemini');
    expect(result.translation!.cypher).toBe('MATCH (c:CVE) RETURN c.cve AS cve LIMIT 1');
  });
});
