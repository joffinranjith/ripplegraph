// Captures the five gallery screenshots from the live app at 1920x1080.
//
// Each shot is a deliberate state: the panel tab it needs is opened first, the
// data is set up with real clicks, and node hit points come from a filled
// shape's centre — a group bbox centre lands in the gap before the label.
//
// Usage: node scripts/capture_screenshots.mjs
// Requires the preview server (npx vite preview --port 4173).
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'demo', 'screenshots');
const BASE = process.env.RG_BASE || 'http://localhost:4173/';

fs.mkdirSync(OUT, { recursive: true });

const errors = [];

async function nodePoint(page, label) {
  return page.evaluate((name) => {
    const group = document.querySelector(`svg g[role="button"][aria-label="${name}"]`);
    if (!group) return null;
    const shapes = [...group.querySelectorAll('circle, rect, polygon, path')];
    const filled =
      shapes.find((shape) => {
        const fill = shape.getAttribute('fill');
        return fill && fill !== 'none' && fill !== 'transparent';
      }) ?? shapes[shapes.length - 1];
    const box = filled.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }, label);
}

async function fresh(page) {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
}

async function shoot(page, name) {
  const file = path.join(OUT, name);
  await page.screenshot({ path: file });
  console.log(`  ${name}`);
}

async function main() {
  const browser = await chromium.launch({ args: ['--hide-scrollbars', '--force-color-profile=srgb'] });
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });

  // 01 — Blast radius on signPayload: risk 80, three public endpoints.
  await fresh(page);
  const signPayload = await nodePoint(page, 'Symbol signPayload');
  if (!signPayload) throw new Error('signPayload node not found');
  await page.mouse.click(signPayload.x, signPayload.y);
  await page.waitForTimeout(1800);
  await shoot(page, '01-blast-radius-hero.png');

  // 02 — Governance audit with ADR-004 drift expanded.
  await fresh(page);
  await page.getByRole('button', { name: 'ADR & CVE' }).click();
  await page.waitForTimeout(1200);
  await page.getByRole('button', { name: 'ADR-004' }).click();
  await page.waitForTimeout(900);
  await shoot(page, '02-adr-governance-audit.png');

  // 03 — The three-hop multi-agent collision proof.
  await fresh(page);
  await page.getByRole('button', { name: 'Load Winning Demo Scenario' }).click();
  await page.waitForTimeout(400);
  await page.getByRole('menuitem', { name: 'Multi-Agent Swarm' }).click();
  await page.waitForTimeout(1600);
  await page.getByRole('button', { name: 'War Room', exact: true }).click();
  await page.waitForTimeout(1200);
  await page.getByRole('button', { name: 'Simulate Collision' }).click();
  await page.waitForTimeout(1800);
  await shoot(page, '03-multi-agent-collision-3hop.png');

  // 04 — Cypher console showing a real envelope.
  await fresh(page);
  await page.getByRole('button', { name: 'Cypher Console', exact: true }).click();
  await page.waitForTimeout(600);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.waitForTimeout(1600);
  await shoot(page, '04-live-cypher-envelope.png');

  // 05 — Ingest: stage a TypeScript file and an ADR, build, and show the
  // result summary. Two files is honest — it proves ADR detection, which the
  // one-file sample does not.
  await fresh(page);
  await page.getByRole('button', { name: 'Ingest Codebase' }).click();
  await page.waitForTimeout(900);
  await page.getByRole('button', { name: 'Paste files' }).click();
  await page.waitForTimeout(400);

  const staged = [
    {
      path: 'src/payments/charge.ts',
      body: [
        "import { signPayload } from './crypto';",
        "import { parseInvoice } from 'legacy-xml';",
        '',
        'export function chargeCard(payload: { raw: string }) {',
        '  const xml = parseInvoice(payload.raw);',
        '  return signPayload(xml);',
        '}',
      ].join('\n'),
    },
    {
      path: 'docs/adr/ADR-011-signing.md',
      body: [
        '# ADR-011: All signing goes through the HSM adapter',
        '',
        'Status: Accepted',
        'Owner: security-guild',
        '',
        '**Rule:** No domain module may call signPayload directly.',
        'We must not call `signPayload` from the payments domain.',
        'Governs `signPayload`.',
      ].join('\n'),
    },
  ];

  for (const file of staged) {
    await page.getByLabel('File path').fill(file.path);
    await page.locator('textarea').last().fill(file.body);
    await page.getByRole('button', { name: 'Add file' }).click();
    await page.waitForTimeout(400);
  }

  await page.getByRole('button', { name: /Build graph from/i }).click();
  await page.waitForTimeout(1800);
  await shoot(page, '05-custom-codebase-ingest.png');

  await context.close();
  await browser.close();

  const files = fs.readdirSync(OUT).filter((name) => name.endsWith('.png')).sort();
  for (const name of files) {
    console.log(`  ${name.padEnd(42)} ${(fs.statSync(path.join(OUT, name)).size / 1024).toFixed(0)} KB`);
  }

  if (errors.length) {
    console.error('\nPAGE ERRORS:');
    for (const message of [...new Set(errors)]) console.error('  - ' + message);
    process.exit(1);
  }
  if (files.length !== 5) {
    console.error(`\nExpected 5 screenshots, found ${files.length}`);
    process.exit(1);
  }
  console.log('\nSCREENSHOTS OK');
}

main().catch((error) => {
  console.error('FATAL', error);
  process.exit(2);
});
