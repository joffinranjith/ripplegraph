// Modal + export verification: ingest a multi-file paste, exercise BYOK
// storage semantics, and prove both export artifacts are real files.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.RG_BASE || 'http://localhost:4173/';
const OUT = path.resolve('.scratch/shots');
const DOWNLOADS = path.resolve('.scratch/downloads');
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(DOWNLOADS, { recursive: true });

const problems = [];
const fail = (m) => { problems.push(m); console.log('  ✗ ' + m); };
const pass = (m) => console.log('  ✓ ' + m);

async function noOverflow(page, label) {
  const r = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    cw: document.documentElement.clientWidth,
  }));
  if (r.sw > r.cw + 1) fail(`${label}: horizontal overflow ${r.sw}>${r.cw}`);
  else pass(`${label}: no horizontal overflow`);
}

async function main() {
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
  });
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(String(e)));

  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(900);

  /* ---------------- Ingest ---------------- */
  console.log('\n=== Ingest modal: paste 3 files (TS + TS + ADR) ===');
  await page.getByRole('button', { name: /Ingest Codebase/i }).first().click();
  await page.waitForTimeout(500);

  const modal = page.getByRole('dialog');
  const modalCount = await modal.count();
  log(modalCount ? '  dialog found' : '  (no role=dialog; falling back to text)');

  // Default tab is ZIP upload; switch to Paste files.
  await page.getByRole('button', { name: /Paste files/i }).click();
  await page.waitForTimeout(400);
  await noOverflow(page, 'Ingest modal (paste tab)');

  // Load the built-in 3-file sample, which includes an ADR.
  await page.getByRole('button', { name: /load 3-file sample/i }).click();
  await page.waitForTimeout(400);
  const sampleBox = await page.locator('textarea').first().inputValue();
  console.log('  sample textarea chars:', sampleBox.length);

  await page.getByRole('button', { name: /Add file/i }).click();
  await page.waitForTimeout(400);

  // Add a Python file too.
  await page.getByLabel('File path').fill('src/billing/ledger.py');
  await page.locator('textarea').first().fill(`import json\nfrom services import pricing\n\n\ndef post_entry(amount):\n    """Write one ledger row."""\n    rate = pricing.tax_rate(amount)\n    with open('/tmp/ledger.json', 'w') as fh:\n        json.dump({'amount': amount, 'rate': rate, 'total': amount + rate}, fh)\n    return amount + rate\n\n\ndef close_period(day):\n    return post_entry(day)\n`);
  await page.getByRole('button', { name: /Add file/i }).click();
  await page.waitForTimeout(400);

  const staged = await page.locator('text=/loc$/').count();
  console.log('  staged file rows:', staged);

  const buildButton = page.getByRole('button', { name: /Build graph from/i });
  pass(`build button label: ${(await buildButton.innerText()).trim()}`);
  await buildButton.click();
  await page.waitForTimeout(1500);

  const bodyText = await page.locator('body').innerText();
  if (!/nodes/i.test(bodyText)) fail('ingest result did not report node counts');
  else pass('ingest result reports node counts');
  const resultNums = [...bodyText.matchAll(/(\d+)\s+(nodes|relationships|files|symbols)/gi)].slice(0, 8);
  console.log('  ingest numbers:', resultNums.map((m) => m[0]).join(', '));
  await page.screenshot({ path: path.join(OUT, 'ingest-result.png') });

  // Apply to the workspace.
  const applyButton = page.getByRole('button', { name: /Use this graph|Load into workspace|Apply/i }).first();
  if (await applyButton.count()) {
    await applyButton.click();
    await page.waitForTimeout(1600);
    const header = await page.locator('header').innerText();
    console.log('  header after ingest:', header.replace(/\n+/g, ' | ').slice(0, 180));
    if (/36 nodes/.test(header)) fail('header still shows the demo 36 nodes after ingest');
    else pass('header reflects the ingested graph');
    await noOverflow(page, 'After ingest');
    await page.screenshot({ path: path.join(OUT, 'ingest-applied.png') });
  } else {
    fail('no apply/use-graph button in the ingest result');
  }

  /* ---------------- Export ---------------- */
  console.log('\n=== Export .rl / .cypher ===');
  await page.getByRole('button', { name: /Export \.rl \/ \.cypher/i }).click();
  await page.waitForTimeout(600);
  const exportText = await page.locator('body').innerText();
  for (const key of ['ripplegraph.cypher', 'ripplegraph-export.json', 'governance-report.md', 'relate-import']) {
    if (!exportText.includes(key)) fail(`export modal missing ${key}`);
    else pass(`export modal lists ${key}`);
  }
  await page.screenshot({ path: path.join(OUT, 'export-modal.png') });

  // Download the .cypher
  const cypherDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: /\.cypher only/i }).click();
  const cypher = await cypherDownload;
  const cypherPath = path.join(DOWNLOADS, cypher.suggestedFilename());
  await cypher.saveAs(cypherPath);
  const cypherText = fs.readFileSync(cypherPath, 'utf8');
  console.log('  cypher file:', path.basename(cypherPath), cypherText.length, 'chars');
  if (cypherText.length < 1000) fail('exported .cypher is suspiciously small');
  else pass(`exported .cypher is ${cypherText.length} chars`);
  for (const token of ['CREATE CONSTRAINT', 'MERGE (']) {
    if (!cypherText.includes(token)) fail(`exported .cypher missing "${token}"`);
    else pass(`exported .cypher contains "${token}"`);
  }

  // Download the JSON envelope payload
  const jsonDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: /export JSON only/i }).click();
  const jsonFile = await jsonDownload;
  const jsonPath = path.join(DOWNLOADS, jsonFile.suggestedFilename());
  await jsonFile.saveAs(jsonPath);
  const payload = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  console.log('  json keys:', Object.keys(payload).join(', '));
  console.log('  payload nodes:', payload.graph?.nodes?.length, 'edges:', payload.graph?.relationships?.length);
  if (payload.format !== 'ripplegraph.relate.export.v1') fail('export payload has the wrong format tag');
  else pass('export payload tagged ripplegraph.relate.export.v1');
  if (!payload.graph?.nodes?.length) fail('export payload has no nodes');
  else pass(`export payload carries ${payload.graph.nodes.length} nodes / ${payload.graph.relationships.length} relationships`);
  if (typeof payload.governance?.score !== 'number') fail('export payload has no governance score');
  else pass(`export payload governance score ${payload.governance.score}`);

  // ZIP bundle (dismiss the still-open export modal first)
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await page.getByRole('button', { name: /Export \.rl \/ \.cypher/i }).click();
  await page.waitForTimeout(500);
  const zipDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: /Download bundle \(\.zip\)/i }).click();
  const zipFile = await zipDownload;
  const zipPath = path.join(DOWNLOADS, zipFile.suggestedFilename());
  await zipFile.saveAs(zipPath);
  const zipSize = fs.statSync(zipPath).size;
  console.log('  zip:', path.basename(zipPath), zipSize, 'bytes');
  if (zipSize < 2000) fail('zip bundle is suspiciously small');
  else pass(`zip bundle is ${zipSize} bytes`);

  /* ---------------- BYOK ---------------- */
  console.log('\n=== BYOK modal ===');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: /AI Settings \(BYOK\)/i }).click();
  await page.waitForTimeout(600);
  const byokText = await page.locator('body').innerText();
  if (!/Zero-Key Local Mode/.test(byokText)) fail('BYOK modal does not show Zero-Key Local Mode by default');
  else pass('BYOK modal defaults to Zero-Key Local Mode');
  await page.screenshot({ path: path.join(OUT, 'byok-modal.png') });

  await page.getByLabel(/API key|Gemini|OpenAI/i).first().fill('sk-test-DUMMY-1234567890');
  await page.getByRole('button', { name: /Save for this session/i }).click();
  await page.waitForTimeout(600);
  const afterSave = await page.locator('body').innerText();
  if (!/saved for this session/i.test(afterSave)) fail('BYOK save gave no confirmation');
  else pass('BYOK save confirmed for this session');

  const storage = await page.evaluate(() => ({
    session: Object.keys(sessionStorage).map((k) => [k, String(sessionStorage.getItem(k)).slice(0, 40)]),
    local: Object.keys(localStorage),
  }));
  console.log('  sessionStorage:', JSON.stringify(storage.session));
  console.log('  localStorage keys:', JSON.stringify(storage.local));
  if (storage.local.length) fail(`BYOK wrote to localStorage: ${storage.local.join(', ')}`);
  else pass('BYOK wrote nothing to localStorage');
  if (!storage.session.length) fail('BYOK did not persist to sessionStorage');
  else pass('BYOK persisted to sessionStorage only');

  // NL fallback. A real invalid key makes the browser log a network 400, which
  // is expected and not an app defect. Intercept the provider instead and answer
  // with prose, which exercises the harder branch: a 200 response the app must
  // reject before falling back to the deterministic compiler.
  await page.route('https://generativelanguage.googleapis.com/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'I cannot help with that.' }] } }] }),
    });
  });

  await page.getByRole('button', { name: /Close/i }).last().click();
  await page.waitForTimeout(400);
  await page.getByRole('button', { name: 'Cypher Console', exact: true }).click();
  await page.waitForTimeout(600);
  await page.getByLabel('Natural language question').fill('which public endpoints can CVE-2026-4189 reach?');
  await page.getByRole('button', { name: /Translate/i }).click();
  await page.waitForTimeout(2500);
  const nlText = await page.locator('aside').innerText();
  console.log('  nl result:', nlText.replace(/\n+/g, ' | ').slice(0, 340));
  if (/confidence/i.test(nlText)) pass('NL translation still returns a result when the model answers with prose');
  else fail('NL translation produced no result');
  if (/local compiler/i.test(nlText)) pass('NL bar explains it fell back to the local compiler');
  else fail('NL bar did not report the local-compiler fallback');

  // The translation card has its own "run" affordance; use it, then check rows.
  const runLink = page.locator('aside').getByRole('button', { name: /^run$/i }).first();
  if (await runLink.count()) {
    await runLink.click();
    await page.waitForTimeout(1200);
    const rowsText = await page.locator('aside').innerText();
    console.log('  after run:', rowsText.replace(/\n+/g, ' | ').slice(0, 300));
    if (/\d+\s+rows?/.test(rowsText)) pass('running the translated query returned rows');
    else fail('running the translated query returned no rows');
  } else {
    log('  (no inline run link; executing the editor instead)');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await page.waitForTimeout(1200);
    const rowsText = await page.locator('aside').innerText();
    if (/\d+\s+rows?/.test(rowsText)) pass('running the translated query returned rows');
    else fail('running the translated query returned no rows');
  }

  await noOverflow(page, 'After BYOK/NL');
  await page.screenshot({ path: path.join(OUT, 'nl-result.png') });

  console.log('\n=== Errors ===');
  if (consoleErrors.length) for (const m of [...new Set(consoleErrors)].slice(0, 8)) fail(`console error: ${m}`);
  else pass('zero console errors');
  if (pageErrors.length) for (const m of [...new Set(pageErrors)].slice(0, 8)) fail(`page error: ${m}`);
  else pass('zero page errors');

  await browser.close();
  console.log('\n=== SUMMARY ===');
  if (!problems.length) { console.log('ALL CHECKS PASSED'); process.exit(0); }
  console.log(`${problems.length} PROBLEM(S):`);
  for (const p of problems) console.log(' - ' + p);
  process.exit(1);
}

function log(m) { console.log(m); }

main().catch((e) => { console.error('FATAL', e); process.exit(2); });
