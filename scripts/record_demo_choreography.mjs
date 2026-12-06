// Records the RippleGraph demo. Reads .scratch/video/manifest.json (written by
// scripts/demo_narration.py) so picture and voice are timed from one source.
//
// Outputs, both 1920x1080:
//   .scratch/video/clips/<id>.webm   one screen recording per scene
//   .scratch/video/clips/shot-*.png  reference stills for the gallery
//
// Capture uses Playwright's screencast (25 fps, VP9) rather than a screenshot
// loop: a page.screenshot at 1920x1080 costs ~370ms, so a real-time loop tops
// out near 3 fps and would produce a stuttering film.
//
// Usage: node scripts/record_demo_choreography.mjs [--only s2,s4]
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const WORK = path.join(ROOT, '.scratch', 'video');
const CLIPS = path.join(WORK, 'clips');
const MANIFEST_PATH = path.join(WORK, 'manifest.json');
const BASE = process.env.RG_BASE || 'http://localhost:4173/';

if (!fs.existsSync(MANIFEST_PATH)) {
  console.error('No manifest. Run: python scripts/demo_narration.py narrate');
  process.exit(2);
}
const MANIFEST = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
const FPS = MANIFEST.fps;
const W = MANIFEST.width;
const H = MANIFEST.height;

const onlyArg = process.argv.indexOf('--only');
const ONLY = onlyArg > -1 ? new Set(process.argv[onlyArg + 1].split(',')) : null;

fs.mkdirSync(CLIPS, { recursive: true });

/* ------------------------------------------------------------------ */
/* Studio overlay: cursor, click ripples, chapter + caption card       */
/* ------------------------------------------------------------------ */

const STUDIO = () => {
  const install = () => {
    document.body.style.background = '#0B0F19';

    // The overlay lives at document level at 1:1. Zooming the page would put a
    // position:fixed child inside the zoom's coordinate space, which pushed the
    // card off-centre and overflowed it; 1920x1080 needs no scaling.
    const root = document.createElement('div');
    root.id = '__studio';
    root.style.cssText =
      'position:fixed;inset:0;pointer-events:none;z-index:2147483647;' +
      'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif';

    const rippleLayer = document.createElement('div');
    rippleLayer.style.cssText = 'position:absolute;inset:0';
    root.appendChild(rippleLayer);

    const cursor = document.createElement('div');
    cursor.style.cssText =
      'position:absolute;left:0;top:0;width:30px;height:30px;transform:translate(-8px,-5px);' +
      'transition:transform 480ms cubic-bezier(.22,.61,.36,1);' +
      'filter:drop-shadow(0 4px 8px rgba(0,0,0,.6))';
    cursor.innerHTML =
      '<svg viewBox="0 0 24 24" width="30" height="30">' +
      '<path d="M4 2 L4 20 L9.2 15.3 L12.4 22 L15.3 20.6 L12.1 14 L19 13.6 Z" ' +
      'fill="#F8FAFC" stroke="#0B0F19" stroke-width="1.4"/></svg>';
    root.appendChild(cursor);

    // A lower-third scrim. The app has its own status strip and the
    // `Open War Room` control along the bottom, and a translucent card let
    // their text read through the caption. Fading the bottom of the frame to
    // near-black gives the card solid ground without hiding the graph.
    const scrim = document.createElement('div');
    scrim.style.cssText =
      'position:absolute;left:0;right:0;bottom:0;height:210px;' +
      'background:linear-gradient(to top,rgba(5,9,17,.97) 0%,rgba(5,9,17,.92) 46%,rgba(5,9,17,0) 100%);' +
      'opacity:0;transition:opacity 280ms ease';
    root.appendChild(scrim);

    // One card carries both the chapter and the caption. A separate floating
    // pill sat on top of the app's own scenario banner, so the chapter lives
    // where the viewer is already reading.
    const card = document.createElement('div');
    card.style.cssText =
      'position:absolute;left:50%;transform:translateX(-50%);bottom:34px;width:1440px;' +
      'padding:12px 34px 16px;border-radius:16px;background:rgba(9,14,24,.99);' +
      'border:1px solid rgba(31,41,55,.95);box-shadow:0 16px 52px rgba(0,0,0,.66);' +
      'opacity:0;transition:opacity 280ms ease;text-align:center';
    root.appendChild(card);

    const chapterLine = document.createElement('div');
    chapterLine.style.cssText =
      'font-size:16px;font-weight:700;letter-spacing:.18em;text-transform:uppercase;' +
      'color:#34D399;margin-bottom:5px;height:19px';
    card.appendChild(chapterLine);

    const sub = document.createElement('div');
    sub.style.cssText =
      'color:#E8EEF7;font-size:27px;line-height:1.32;font-weight:500;min-height:36px';
    card.appendChild(sub);

    document.documentElement.appendChild(root);

    let captionTimer = null;
    window.__studio = {
      moveTo(x, y, ms = 480) {
        cursor.style.transitionDuration = `${ms}ms`;
        cursor.style.transform = `translate(${x - 8}px, ${y - 5}px)`;
      },
      ripple(x, y) {
        const ring = document.createElement('div');
        ring.style.cssText =
          `position:absolute;left:${x}px;top:${y}px;width:18px;height:18px;margin:-9px 0 0 -9px;` +
          'border-radius:999px;border:3px solid #34D399;box-shadow:0 0 20px rgba(52,211,153,.8)';
        rippleLayer.appendChild(ring);
        ring
          .animate(
            [
              { transform: 'scale(.35)', opacity: 0.95 },
              { transform: 'scale(4.4)', opacity: 0 },
            ],
            { duration: 640, easing: 'cubic-bezier(.22,.61,.36,1)' },
          )
          .finished.finally(() => ring.remove());
      },
      chapter(text) {
        chapterLine.textContent = text || '';
        if (text) {
          card.style.opacity = '1';
          scrim.style.opacity = '1';
        }
      },
      // `hold` is seconds. Clearing when the line ends stops the previous
      // sentence sitting under the next one.
      subtitle(text, hold) {
        if (captionTimer) {
          clearTimeout(captionTimer);
          captionTimer = null;
        }
        sub.textContent = text || '';
        if (text) {
          card.style.opacity = '1';
          scrim.style.opacity = '1';
        }
        if (text && typeof hold === 'number' && hold > 0) {
          captionTimer = setTimeout(() => {
            sub.textContent = '';
          }, hold * 1000);
        }
      },
      hide() {
        card.style.opacity = '0';
        scrim.style.opacity = '0';
        cursor.style.opacity = '0';
      },
    };
  };

  // addInitScript runs before the document exists, so defer until <body> does.
  if (document.body) install();
  else document.addEventListener('DOMContentLoaded', install, { once: true });
};

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A filled shape's centre. Clicking a group's bbox lands in the gap between
 *  the circle and its text label; clicking a decorative ring hits only stroke. */
async function nodePoint(page, ariaLabel) {
  return page.evaluate((label) => {
    const group = document.querySelector(`svg g[role="button"][aria-label="${label}"]`);
    if (!group) return null;
    const shapes = [...group.querySelectorAll('circle, rect, polygon, path')];
    const filled =
      shapes.find((shape) => {
        const fill = shape.getAttribute('fill');
        return fill && fill !== 'none' && fill !== 'transparent';
      }) ?? shapes[shapes.length - 1];
    const box = filled.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }, ariaLabel);
}

/** Where to rest the cursor for a `focus` beat, in viewport px. */
async function focusPoint(page, sel, fx, fy) {
  if (sel === 'canvas') {
    const box = await page.locator('svg.graph-canvas').boundingBox();
    if (!box) return null;
    return { x: box.x + box.width * fx, y: box.y + box.height * fy };
  }
  if (sel === 'header') {
    const box = await page.locator('header').first().boundingBox();
    if (!box) return null;
    return { x: box.x + box.width * fx, y: box.y + box.height * 0.5 };
  }
  const box = await page.locator('aside').first().boundingBox();
  if (!box) return null;
  return { x: box.x + box.width * fx, y: box.y + box.height * fy };
}

async function findTarget(page, beat) {
  if (beat.role) {
    return page.getByRole(beat.role, beat.exact ? { name: beat.name, exact: true } : { name: beat.name });
  }
  return page.getByText(beat.name, { exact: false });
}

/** Run one beat: move the cursor, ripple, click, scroll. */
async function perform(page, beat, log) {
  if (beat.do === 'chapter' || beat.do === 'endcard') return;
  if (beat.do === 'nodeClick') {
    const point = await nodePoint(page, beat.label);
    if (!point) {
      log(`! node not found: ${beat.label}`);
      return;
    }
    await page.evaluate(([x, y]) => window.__studio.moveTo(x, y, 520), [point.x, point.y]);
    await sleep(560);
    await page.evaluate(([x, y]) => window.__studio.ripple(x, y), [point.x, point.y]);
    await sleep(130);
    await page.mouse.click(point.x, point.y);
    return;
  }

  if (beat.do === 'focus') {
    const point = await focusPoint(page, beat.sel, beat.fx, beat.fy);
    if (point) await page.evaluate(([x, y]) => window.__studio.moveTo(x, y, 620), [point.x, point.y]);
    return;
  }

  if (beat.do === 'scroll') {
    const box = await page.locator('aside').first().boundingBox();
    if (!box) return;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.5);
    await page.mouse.wheel(0, beat.dy);
    return;
  }

  if (beat.do === 'fix') {
    // `Simulate Fix` only exists inside an expanded finding, and applying a
    // patch re-renders the list — so each patch must open its own card first.
    const header = page.getByRole('button', { name: new RegExp(`^${beat.id}`) }).first();
    if ((await header.count()) === 0) {
      log(`! finding not present: ${beat.id}`);
      return;
    }
    if ((await header.getAttribute('aria-expanded')) !== 'true') {
      await header.click({ force: true });
      await sleep(450);
    }
    const card = header.locator('xpath=..');
    const button = card.getByRole('button', { name: /Simulate Fix/ }).first();
    if ((await button.count()) === 0) {
      log(`! Simulate Fix missing inside ${beat.id}`);
      return;
    }
    const box = await button.boundingBox();
    if (box) {
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.evaluate(([px, py]) => window.__studio.moveTo(px, py, 480), [x, y]);
      await sleep(520);
      await page.evaluate(([px, py]) => window.__studio.ripple(px, py), [x, y]);
      await sleep(120);
    }
    await button.click({ force: true });
    return;
  }

  if (beat.do === 'click') {
    const target = await findTarget(page, beat);
    const count = await target.count();
    if (count === 0) {
      if (beat.optional) return;
      log(`! click target not found: ${beat.name} (t=${beat.at}s)`);
      return;
    }
    const item = count > 1 ? target.first() : target;
    const box = await item.boundingBox();
    if (!box) {
      log(`! target has no box: ${beat.name}`);
      return;
    }
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.evaluate(([px, py]) => window.__studio.moveTo(px, py, 520), [x, y]);
    await sleep(580);
    await page.evaluate(([px, py]) => window.__studio.ripple(px, py), [x, y]);
    await sleep(130);
    await item.click({ force: true });
    return;
  }
}

/* ------------------------------------------------------------------ */
/* Scene recording                                                     */
/* ------------------------------------------------------------------ */

async function recordAppScene(browser, scene, problems) {
  const dir = path.join(CLIPS, `${scene.id}-src`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });

  const context = await browser.newContext({
    viewport: { width: W, height: H },
    deviceScaleFactor: 1,
    recordVideo: { dir, size: { width: W, height: H } },
    reducedMotion: 'no-preference',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });

  await page.addInitScript(STUDIO);
  const pageCreatedAt = Date.now();
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await sleep(1400);

  // Every clip starts from FinCore, so no scene depends on another's leftovers.
  if (scene.id !== 's1') {
    await page.getByRole('button', { name: 'Load Winning Demo Scenario' }).click();
    await sleep(350);
    await page.getByRole('menuitem', { name: 'FinCore Gateway' }).click();
    await sleep(1200);
  }

  // The screencast starts recording when the page is created, so the frames
  // before the chapter appears are lead-in. Record the offset so the assembler
  // can cut to the content instead of guessing.
  const lead = (Date.now() - pageCreatedAt) / 1000;
  await page.evaluate((text) => window.__studio.chapter(text), scene.chapter);

  const startedAt = Date.now();
  const deadline = scene.targetDuration * 1000;
  const transcript = [];

  // Beats are authored in "script seconds" — the narration's own timeline — but
  // the clip is `voice + 0.95s`. Rescale so the last beat lands just before the
  // cut instead of being stranded whichever way the voice ran.
  const scriptEnd = Math.max(
    scene.audioDuration,
    ...scene.beats.map((beat) => beat.at),
  );
  const usable = Math.max(1.0, scene.targetDuration - 1.1);
  const scale = scriptEnd > 0 ? usable / scriptEnd : 1;

  const queue = [
    ...scene.beats.map((beat) => ({ at: beat.at * scale, kind: 'beat', payload: beat })),
    ...(scene.captions ?? []).map((caption) => ({
      at: caption.at,
      kind: 'caption',
      payload: caption,
    })),
  ].sort((a, b) => a.at - b.at);

  // A beat scheduled past the cut would silently vanish; report it instead.
  const lastBeat = Math.max(0, ...scene.beats.map((beat) => beat.at * scale));
  if (lastBeat > scene.targetDuration - 0.2) {
    problems.push(
      `${scene.id}: last beat at ${lastBeat.toFixed(2)}s exceeds clip ${scene.targetDuration.toFixed(2)}s`,
    );
  }

  for (const item of queue) {
    const wait = startedAt + item.at * 1000 - Date.now();
    if (wait > 0) await sleep(wait);

    if (item.kind === 'caption') {
      const hold = Math.max(0.35, (item.payload.until ?? item.payload.at + 2) - item.payload.at);
      await page.evaluate(
        ([text, seconds]) => window.__studio.subtitle(text, seconds),
        [item.payload.text, hold],
      );
      transcript.push({ t: item.at, text: item.payload.text });
    } else {
      try {
        await perform(page, item.payload, (message) => problems.push(`${scene.id}: ${message}`));
      } catch (error) {
        problems.push(`${scene.id}: beat "${item.payload.do}" failed — ${error.message}`);
      }
    }
  }

  const remaining = deadline - (Date.now() - startedAt);
  if (remaining > 0) await sleep(remaining);

  const shot = path.join(CLIPS, `shot-${scene.id}.png`);
  await page.screenshot({ path: shot });

  await context.close(); // finalises the .webm
  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.webm'));
  if (files.length !== 1) {
    problems.push(`${scene.id}: expected 1 recording, found ${files.length}`);
    return null;
  }
  const to = path.join(CLIPS, `${scene.id}.webm`);
  fs.rmSync(to, { force: true });
  fs.renameSync(path.join(dir, files[0]), to);

  for (const message of [...new Set(errors)].slice(0, 4)) problems.push(`${scene.id}: ${message}`);
  return { id: scene.id, video: to, shot, transcript, lead, elapsed: (Date.now() - startedAt) / 1000 };
}

/* ------------------------------------------------------------------ */
/* Title cards — rendered as HTML, recorded the same way               */
/* ------------------------------------------------------------------ */

const WAVE = `<svg viewBox="0 0 24 24" fill="none" stroke="#06121A" stroke-width="2.1" stroke-linecap="round">
  <path d="M2 12c2.5-4 5-4 7.5 0s5 4 7.5 0 3.5-2 5 0"/><path d="M2 17c2.5-4 5-4 7.5 0s5 4 7.5 0 3.5-2 5 0"/>
  <path d="M2 7c2.5-4 5-4 7.5 0s5 4 7.5 0 3.5-2 5 0"/></svg>`;

function cardHtml(card, end) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; }
    html, body { margin: 0; height: 100%; background: radial-gradient(120% 120% at 18% 8%, #14203A 0%, #0B0F19 46%, #070A12 100%); }
    body { display: flex; align-items: center; justify-content: center; color: #E8EEF7;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    .wrap { width: 1560px; padding: 0 60px; }
    .brand { display: flex; align-items: center; gap: 20px; margin-bottom: 76px; opacity: 0;
      animation: fade 700ms ease 120ms forwards; }
    .mark { width: 74px; height: 74px; border-radius: 20px; display: grid; place-items: center;
      background: linear-gradient(150deg, #10B981, #0E7490); box-shadow: 0 18px 48px rgba(16,185,129,.34); }
    .mark svg { width: 42px; height: 42px; }
    .word { font-size: 38px; font-weight: 800; letter-spacing: -0.02em; }
    .sub { font-size: 16px; font-weight: 600; letter-spacing: .16em; text-transform: uppercase;
      color: #34D399; margin-top: 3px; }
    .kicker { font-size: 20px; letter-spacing: .2em; text-transform: uppercase; color: #34D399;
      margin-bottom: 24px; opacity: 0; animation: fade 700ms ease 200ms forwards; }
    h1 { font-size: ${end ? 104 : 112}px; line-height: 1.04; letter-spacing: -0.035em;
      margin: 0 0 30px; font-weight: 800; opacity: 0;
      animation: rise 780ms cubic-bezier(.22,.61,.36,1) 280ms forwards; }
    h1 em { font-style: normal; background: linear-gradient(100deg, #34D399, #22D3EE);
      -webkit-background-clip: text; background-clip: text; color: transparent; }
    .tag { font-size: 40px; color: #CBD5E1; font-weight: 500; opacity: 0;
      animation: rise 780ms cubic-bezier(.22,.61,.36,1) 440ms forwards; }
    .rule { margin: 40px 0 0; height: 2px; width: 210px;
      background: linear-gradient(90deg, #34D399, transparent); opacity: 0;
      animation: fade 700ms ease 640ms forwards; }
    .foot { margin-top: 42px; font-size: 24px; line-height: 1.5; color: #7C8CA5;
      max-width: 1180px; opacity: 0; animation: rise 780ms cubic-bezier(.22,.61,.36,1) 620ms forwards; }
    @keyframes rise { from { opacity: 0; transform: translateY(22px); } to { opacity: 1; transform: none; } }
    @keyframes fade { from { opacity: 0; } to { opacity: 1; } }
  </style></head><body><div class="wrap">
    <div class="brand"><div class="mark">${WAVE}</div><div>
      <div class="word">RippleGraph</div><div class="sub">Powered by Relate</div></div></div>
    <div class="kicker">${card.kicker}</div>
    <h1>${card.title}</h1>
    <div class="tag">${card.tagline}</div>
    <div class="rule"></div>
    <div class="foot">${card.footer}</div>
  </div></body></html>`;
}

async function recordCard(browser, card, end, problems) {
  const dir = path.join(CLIPS, `${card.id}-src`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });

  const context = await browser.newContext({
    viewport: { width: W, height: H },
    deviceScaleFactor: 1,
    recordVideo: { dir, size: { width: W, height: H } },
  });
  const page = await context.newPage();
  // The intro's title is the hook, so emphasise its opening clause; the outro's
  // is a short claim, so emphasise its noun phrase.
  const title = end
    ? card.title.replace(/(property graph)/i, '<em>$1</em>')
    : card.title.replace(/^(What actually breaks)/i, '<em>$1</em>');
  await page.goto(`data:text/html;charset=utf-8,${encodeURIComponent(cardHtml({ ...card, title }, end))}`);
  await sleep(card.clip * 1000);
  const shot = path.join(CLIPS, `shot-${card.id}.png`);
  await page.screenshot({ path: shot });
  await context.close();

  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.webm'));
  if (files.length !== 1) {
    problems.push(`${card.id}: expected 1 recording, found ${files.length}`);
    return null;
  }
  const to = path.join(CLIPS, `${card.id}.webm`);
  fs.rmSync(to, { force: true });
  fs.renameSync(path.join(dir, files[0]), to);
  return { id: card.id, video: to, shot };
}

/* ------------------------------------------------------------------ */

async function main() {
  const problems = [];
  const browser = await chromium.launch({ args: ['--hide-scrollbars', '--force-color-profile=srgb'] });
  const recorded = [];

  const intro = { ...MANIFEST.intro, id: '00-intro', clip: MANIFEST.intro.duration };
  if (!ONLY || ONLY.has('00-intro')) {
    console.log('recording 00-intro (title card)');
    const result = await recordCard(browser, intro, false, problems);
    if (result) recorded.push(result);
  }

  for (const scene of MANIFEST.scenes) {
    if (ONLY && !ONLY.has(scene.id)) continue;
    console.log(
      `recording ${scene.id} (${scene.targetDuration.toFixed(2)}s, ${scene.beats.length} beats, ${(scene.captions ?? []).length} captions)`,
    );
    const result = await recordAppScene(browser, scene, problems);
    if (result) recorded.push(result);
  }

  if (!ONLY || ONLY.has('outro')) {
    console.log('recording outro (closing card)');
    const outro = { ...MANIFEST.outro, clip: MANIFEST.outro.targetDuration };
    const result = await recordCard(browser, outro, true, problems);
    if (result) recorded.push(result);
  }

  await browser.close();

  // Merge into any previous run so `--only s2` re-records one clip without
  // discarding the others.
  const recordPath = path.join(WORK, 'recording.json');
  let previous = [];
  if (fs.existsSync(recordPath)) {
    try {
      previous = JSON.parse(fs.readFileSync(recordPath, 'utf8')).recorded ?? [];
    } catch {
      previous = [];
    }
  }
  const order = ['00-intro', ...MANIFEST.scenes.map((scene) => scene.id), 'outro'];
  const merged = new Map(previous.map((item) => [item.id, item]));
  for (const item of recorded) merged.set(item.id, item);
  const all = order.filter((id) => merged.has(id)).map((id) => merged.get(id));

  fs.writeFileSync(recordPath, JSON.stringify({ recorded: all, problems }, null, 2));

  console.log('');
  for (const item of all) {
    const size = fs.statSync(item.video).size;
    console.log(`  ${item.id}: ${(size / 1024 / 1024).toFixed(1)} MB  ${path.basename(item.video)}`);
  }
  if (problems.length) {
    console.log(`\n${problems.length} PROBLEM(S):`);
    for (const problem of [...new Set(problems)]) console.log(' - ' + problem);
    process.exit(1);
  }
  console.log('\nRECORDING OK');
}

main().catch((error) => {
  console.error('FATAL', error);
  process.exit(2);
});
