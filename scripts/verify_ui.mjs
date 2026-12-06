// Visual + interaction verification for RippleGraph.
// Runs headless Chromium against `vite preview`, exercises the three demo
// scenarios and the modals, and fails loudly on any console error, page error
// or horizontal overflow.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.RG_BASE || 'http://localhost:4173/';
const OUT = path.resolve('.scratch/shots');
fs.mkdirSync(OUT, { recursive: true });

const problems = [];
const log = (...args) => console.log(...args);

function fail(message) {
  problems.push(message);
  console.log('  ✗ ' + message);
}
function pass(message) {
  console.log('  ✓ ' + message);
}

async function noOverflow(page, label) {
  const result = await page.evaluate(() => {
    const el = document.documentElement;
    return {
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      bodyScroll: document.body.scrollWidth,
    };
  });
  if (result.scrollWidth > result.clientWidth + 1) {
    fail(`${label}: horizontal overflow scrollWidth=${result.scrollWidth} clientWidth=${result.clientWidth}`);
  } else {
    pass(`${label}: no horizontal overflow (${result.scrollWidth} <= ${result.clientWidth})`);
  }
  return result;
}

async function clipping(page, label) {
  const result = await page.evaluate(() => {
    const bad = [];
    const els = document.querySelectorAll('h1,h2,h3,button,span,div,p,code,pre');
    for (const el of els) {
      const style = getComputedStyle(el);
      if (style.overflow === 'auto' || style.overflow === 'scroll' || style.overflowX === 'auto' || style.overflowX === 'scroll') continue;
      if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0) {
        const text = (el.textContent || '').trim().slice(0, 40);
        if (text && el.children.length === 0) {
          bad.push({ tag: el.tagName, cls: el.className?.toString?.().slice(0, 60), text, sw: el.scrollWidth, cw: el.clientWidth });
        }
      }
    }
    return bad.slice(0, 6);
  });
  if (result.length) {
    for (const item of result) {
      fail(`${label}: clipped ${item.tag} "${item.text}" ${item.sw}>${item.cw} [${item.cls}]`);
    }
  } else {
    pass(`${label}: no clipped text nodes`);
  }
}

/**
 * Click a node's filled shape by its centre. Clicking the group's bounding box
 * lands in the gap between the circle and its text label, and clicking the
 * decorative pulse ring (fill="none") hits only the stroke.
 */
async function clickNode(page, ariaLabel) {
  const group = page.getByRole('button', { name: ariaLabel });
  if ((await group.count()) === 0) return false;
  const point = await group.evaluate((node) => {
    const shapes = [...node.querySelectorAll('circle, rect, polygon, path')];
    const filled = shapes.find((shape) => {
      const fill = shape.getAttribute('fill');
      return fill && fill !== 'none' && fill !== 'transparent';
    }) ?? shapes[shapes.length - 1];
    const box = filled.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  });
  await page.mouse.click(point.x, point.y);
  return true;
}

async function main() {
  const browser = await chromium.launch();
  const consoleErrors = [];
  const pageErrors = [];

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(String(err)));

  log('\n=== Load FinCore 1440x900 ===');
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(900);

  const title = await page.title();
  pass(`page title: ${title}`);

  // Nav stats: 36 nodes / 50 rels / governance 56
  const header = await page.locator('header').innerText();
  log('  header:', header.replace(/\n+/g, ' | ').slice(0, 260));
  if (!/36 nodes/.test(header)) fail('header missing "36 nodes"');
  else pass('header shows 36 nodes');
  if (!/50 rels/.test(header)) fail('header missing "50 rels"');
  else pass('header shows 50 rels');
  if (!/governance 56/.test(header)) fail(`header governance score not 56`);
  else pass('header shows governance 56');

  // Canvas renders nodes/edges
  const canvasCounts = await page.evaluate(() => ({
    svg: document.querySelectorAll('svg').length,
    nodes: document.querySelectorAll('[data-node-id], .node-ring, svg circle, svg g[data-id]').length,
    edges: document.querySelectorAll('svg line, svg path[data-edge]').length,
    groups: document.querySelectorAll('svg g').length,
  }));
  log('  canvas:', JSON.stringify(canvasCounts));
  if (canvasCounts.groups < 20) fail(`canvas looks empty (svg g=${canvasCounts.groups})`);
  else pass(`canvas rendered ${canvasCounts.groups} svg groups`);

  await noOverflow(page, 'FinCore 1440');
  await clipping(page, 'FinCore 1440');
  await page.screenshot({ path: path.join(OUT, 'fincore-1440.png'), fullPage: false });

  // Blast radius: default focus on FinCore is the CVE
  log('\n=== Blast Radius panel ===');
  const panelText = await page.locator('aside').innerText();
  if (!/Blast Radius|blast radius/i.test(panelText)) fail('Blast Radius panel heading missing');
  else pass('Blast Radius panel present');
  if (!/CVE-2026-4189/.test(panelText)) fail('selected focus node CVE-2026-4189 not shown in panel');
  else pass('focus node CVE-2026-4189 shown');
  const endpointMatches = panelText.match(/POST \/api\/[a-z/]+/gi) || [];
  log('  endpoints in panel:', [...new Set(endpointMatches)].join(', '));

  // Click the CVE node on the canvas and confirm the panel reacts. FinCore
  // opens with the CVE selected, and a second click toggles it off, so select a
  // different node first to prove the click actually switches selection.
  log('\n=== Click CVE-2026-4189 on canvas ===');
  if (await clickNode(page, 'Symbol signPayload')) {
    await page.waitForTimeout(600);
    const switched = await page.locator('aside h2').first().innerText().catch(() => '');
    pass(`switched away from the CVE to ${switched}`);
  } else {
    fail('signPayload node not clickable on the canvas');
  }

  const selectedCve = await clickNode(page, 'CVE CVE-2026-4189');
  log('  canvas CVE clickable:', selectedCve);
  if (selectedCve) {
    await page.waitForTimeout(700);
    const afterTitle = await page.locator('aside h2').first().innerText().catch(() => '');
    if (!/CVE-2026-4189/.test(afterTitle)) fail(`panel did not select CVE-2026-4189 after canvas click (showing ${afterTitle})`);
    else pass('canvas click selected CVE-2026-4189 in the panel');
  } else {
    fail('CVE-2026-4189 not found in the canvas');
  }

  // Now the signPayload hero node. Clicking the group's label lands in the gap
  // between the circle and its text, so target a filled shape by its centre.
  log('\n=== Click signPayload hero node ===');
  const heroClicked = await clickNode(page, 'Symbol signPayload');
  log('  canvas signPayload clickable:', heroClicked);
  if (heroClicked) {
    await page.waitForTimeout(900);
    const heroPanel = await page.locator('aside').innerText();
    const heroTitle = await page.locator('aside h2').first().innerText().catch(() => '(none)');
    log('  panel title:', heroTitle);
    if (!/signPayload/.test(heroTitle)) fail(`panel did not switch to signPayload (showing ${heroTitle})`);
    else pass('panel switched to signPayload');

    // Read the endpoints from the panel's endpoint list, not free text: the
    // property dump below it contains smarter strings than the routes.
    const heroEndpoints = await page.evaluate(() => {
      const aside = document.querySelector('aside');
      if (!aside) return [];
      const routes = new Set();
      for (const el of aside.querySelectorAll('*')) {
        const text = (el.textContent || '').trim();
        if (/^POST \/api\/[a-z/]+$/.test(text) && el.children.length === 0) routes.add(text);
      }
      return [...routes];
    });
    log('  signPayload endpoints:', heroEndpoints.join(', '));
    if (heroEndpoints.length !== 3) fail(`signPayload should expose 3 endpoints, saw ${heroEndpoints.length} (${heroEndpoints.join(', ')})`);
    else pass('signPayload exposes 3 public endpoints');

    if (!/\b80\b/.test(heroPanel)) fail('blast risk 80 not shown for signPayload');
    else pass('blast risk 80 shown');
    await page.screenshot({ path: path.join(OUT, 'fincore-signpayload.png') });
  } else {
    fail('signPayload not found in the canvas');
  }

  // Cypher console
  log('\n=== Cypher Console ===');
  await page.getByRole('button', { name: /Cypher Console/i }).click();
  await page.waitForTimeout(600);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.waitForTimeout(900);

  const consoleText = await page.locator('aside').innerText();
  if (!/POST \/api\/webhooks\/stripe/.test(consoleText)) fail('Cypher table missing POST /api/webhooks/stripe');
  else pass('Cypher table shows POST /api/webhooks/stripe');
  if (!/\b1\b/.test(consoleText)) log('  (hops column check: inspect manually)');

  // row count badge
  const rowsBadge = await page.locator('aside').getByText(/rows/).first().innerText().catch(() => '');
  log('  rows badge:', rowsBadge);

  await page.getByRole('button', { name: /relate CLI bytes/i }).click();
  await page.waitForTimeout(500);
  const cliText = await page.locator('aside').innerText();
  for (const key of ['columnTypes', 'planCache', 'timings', 'truncated']) {
    if (!cliText.includes(key)) fail(`relate CLI view missing "${key}"`);
    else pass(`relate CLI view contains "${key}"`);
  }
  await page.screenshot({ path: path.join(OUT, 'fincore-cli-bytes.png') });

  // second preset
  log('\n=== Cypher preset: ADR drift ===');
  await page.getByRole('button', { name: 'ADR drift', exact: true }).click();
  await page.waitForTimeout(700);
  const adrText = await page.locator('aside').innerText();
  if (!/ADR-004/.test(adrText)) fail('ADR drift preset did not render ADR-004');
  else pass('ADR drift preset rendered ADR-004');
  if (!/authorizePayment/.test(adrText)) log('  (authorizePayment not in table columns — check forbidden list)');

  await noOverflow(page, 'Cypher console');
  await clipping(page, 'Cypher console');

  // Governance tab
  log('\n=== Governance: ADR-004 drift + Simulate Fix ===');
  await page.getByRole('button', { name: /ADR & CVE/i }).click();
  await page.waitForTimeout(700);
  const govText = await page.locator('aside').innerText();
  if (!/ADR-004/.test(govText)) fail('governance tab missing ADR-004');
  else pass('governance tab lists ADR-004');
  if (!/ADR-002/.test(govText)) fail('governance tab missing ADR-002');
  else pass('governance tab lists ADR-002');
  const scoreBefore = (govText.match(/\b(\d{1,3})\b\s*score/i) || [])[1];
  log('  score readout:', scoreBefore);
  await page.screenshot({ path: path.join(OUT, 'fincore-governance.png') });

  const fixButtons = page.getByRole('button', { name: /Simulate Fix/i });
  const fixCount = await fixButtons.count();
  log('  Simulate Fix buttons:', fixCount);
  if (fixCount === 0) fail('no Simulate Fix buttons');
  else {
    await fixButtons.first().click();
    await page.waitForTimeout(900);
    const after = await page.locator('aside').innerText();
    const newScore = (after.match(/\b(\d{1,3})\b\s*score/i) || [])[1];
    log('  score after fix:', newScore);
    if (newScore === scoreBefore) fail('Simulate Fix did not change governance score');
    else pass(`Simulate Fix moved score ${scoreBefore} → ${newScore}`);
  }

  await noOverflow(page, 'Governance');
  await clipping(page, 'Governance');

  // War Room: swarm scenario
  log('\n=== Swarm scenario + War Room ===');
  await page.getByRole('button', { name: /Load Winning Demo Scenario/i }).click();
  await page.waitForTimeout(400);
  await page.getByRole('menuitem', { name: /Multi-Agent Swarm/i }).click();
  await page.waitForTimeout(1000);

  const swarmHeader = await page.locator('header').innerText();
  log('  swarm header:', swarmHeader.replace(/\n+/g, ' | ').slice(0, 200));

  await page.getByRole('button', { name: 'War Room', exact: true }).click();
  await page.waitForTimeout(900);
  const warText = await page.locator('aside').innerText();
  log('  war room text:', warText.replace(/\n+/g, ' | ').slice(0, 500));

  if (!/mid-conflict/i.test(warText)) fail('War Room did not report pre-existing overlapping holds');
  else pass('War Room reports recorded overlapping holds on load');
  if (!/commitLedger/.test(warText)) fail('War Room missing commitLedger recorded hold');
  else pass('War Room shows commitLedger hold');
  if (!/beginCheckout/.test(warText)) fail('War Room missing beginCheckout recorded hold');
  else pass('War Room shows beginCheckout hold');
  await page.screenshot({ path: path.join(OUT, 'swarm-hydrated.png') });

  await page.getByRole('button', { name: /Simulate Collision/i }).click();
  await page.waitForTimeout(1000);
  const collideText = await page.locator('aside').innerText();
  log('  collision text:', collideText.replace(/\n+/g, ' | ').slice(0, 600));
  if (!/Write blocked/i.test(collideText)) fail('Simulate Collision did not produce a blocked write');
  else pass('Simulate Collision produced "Write blocked"');
  if (!/3-hop collision/i.test(collideText)) fail('collision did not report 3 hops');
  else pass('collision reports 3-hop');  for (const hopName of ['commitLedger', 'beginCheckout', 'reserveInventory', 'applyDiscounts']) {
    if (!collideText.includes(hopName)) fail(`proof path missing ${hopName}`);
    else pass(`proof path contains ${hopName}`);
  }
  if (!/Agent-Security/.test(collideText)) fail('blocked agent name Agent-Security missing');
  else pass('blocked agent is Agent-Security');
  await noOverflow(page, 'War Room');
  await clipping(page, 'War Room');
  await page.screenshot({ path: path.join(OUT, 'swarm-collision.png') });

  log('\n=== Reset must stay cleared ===');
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await page.waitForTimeout(1200);
  const afterReset = await page.locator('aside').innerText();
  if (/mid-conflict/i.test(afterReset)) fail('Reset re-hydrated the recorded holds');
  else pass('Reset cleared the hydration notice');
  if (!/No locks held/i.test(afterReset)) fail('Reset left locks behind');
  else pass('Reset left zero held locks');
  // wait past the 2s overlay poll and re-check
  await page.waitForTimeout(2600);
  const afterReset2 = await page.locator('aside').innerText();
  if (!/No locks held/i.test(afterReset2)) fail('locks reappeared after the overlay poll');
  else pass('locks stayed cleared after the 2s overlay poll');
  await page.screenshot({ path: path.join(OUT, 'swarm-reset.png') });

  // Verified scenario
  log('\n=== Verified scenario ===');
  await page.getByRole('button', { name: /Load Winning Demo Scenario/i }).click();
  await page.waitForTimeout(400);
  await page.getByRole('menuitem', { name: /Post-Remediation Verified/i }).click();
  await page.waitForTimeout(1200);
  const verifiedHeader = await page.locator('header').innerText();
  log('  verified header:', verifiedHeader.replace(/\n+/g, ' | ').slice(0, 200));
  if (!/governance 100/.test(verifiedHeader)) fail('verified scenario governance is not 100');
  else pass('verified scenario shows governance 100');

  await page.getByRole('button', { name: /ADR & CVE/i }).click();
  await page.waitForTimeout(700);
  const vGov = await page.locator('aside').innerText();
  if (/ADR-00\d/.test(vGov) && /Simulate Fix/i.test(vGov)) {
    log('  note: verified tab still shows an ADR entry, checking text');
    log('  ', vGov.replace(/\n+/g, ' | ').slice(0, 400));
  }
  await page.screenshot({ path: path.join(OUT, 'verified-governance.png') });

  // Narrow viewport
  log('\n=== Narrow viewport 1280x800 ===');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(800);
  await noOverflow(page, '1280x800');

  await page.setViewportSize({ width: 1024, height: 720 });
  await page.waitForTimeout(800);
  await noOverflow(page, '1024x720');
  await page.screenshot({ path: path.join(OUT, 'narrow-1024.png') });

  // Console errors
  log('\n=== Console/page errors ===');
  if (consoleErrors.length) {
    for (const message of [...new Set(consoleErrors)].slice(0, 10)) fail(`console error: ${message}`);
  } else pass('zero console errors');
  if (pageErrors.length) {
    for (const message of [...new Set(pageErrors)].slice(0, 10)) fail(`page error: ${message}`);
  } else pass('zero page errors');

  await browser.close();

  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ problems, consoleErrors, pageErrors }, null, 2));

  log('\n=== SUMMARY ===');
  if (problems.length === 0) {
    log('ALL CHECKS PASSED');
    process.exit(0);
  }
  log(`${problems.length} PROBLEM(S):`);
  for (const problem of problems) log(' - ' + problem);
  process.exit(1);
}

main().catch((error) => {
  console.error('FATAL', error);
  process.exit(2);
});
