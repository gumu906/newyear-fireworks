/**
 * Free-flight E2E check with real Chromium + WebGL.
 * Usage: APP_URL=http://127.0.0.1:4173/ node scripts/verify-flight.mjs
 * Screenshots: screenshots/flight-*.png
 */
import { chromium } from 'playwright-core';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'screenshots');
await mkdir(OUT, { recursive: true });
const executablePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const url = process.env.APP_URL || 'http://127.0.0.1:5173/';

const browser = await chromium.launch({
  executablePath,
  headless: process.env.HEADED !== '1',
  args: [
    '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader',
    '--use-angle=swiftshader', '--autoplay-policy=no-user-gesture-required',
    '--window-size=1600,960',
  ],
});
const context = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1, locale: 'zh-CN' });
const page = await context.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') { errors.push(m.text()); console.log('console.error:', m.text()); } });
page.on('pageerror', (e) => { errors.push(e.message); console.log('pageerror:', e.message); });

let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}
const dbg = () => page.evaluate(() => window.__newyear.getDebugState());
const sleep = (ms) => page.waitForTimeout(ms);
const shot = (name) => page.screenshot({ path: path.join(OUT, `flight-${name}.png`) });

await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__newyearReady === true, null, { timeout: 30000 });
await page.waitForFunction(() => window.__newyear.getDebugState().bootDismissed === true, null, { timeout: 15000 });
await sleep(600);

let s = await dbg();
check('boots into free mode', s.mode === 'free' && s.flightActive === false, `mode=${s.mode}`);
check('flight entry buttons present', await page.locator('[data-flight-toggle]').count() >= 2,
  `count=${await page.locator('[data-flight-toggle]').count()}`);
const base = s.flight;
check('flight spawns at bay viewpoint', Math.abs(base.x) < 1 && base.y > 10 && Math.abs(base.z - 42) < 3,
  `x=${base.x.toFixed(1)} y=${base.y.toFixed(1)} z=${base.z.toFixed(1)} fov=${base.fov}`);
await shot('00-before');

const flyBox = await page.locator('#btn-fly').boundingBox();
await page.click('#btn-fly');
await page.waitForFunction(() => window.__newyear.getDebugState().flightActive === true, null, { timeout: 5000 });
await page.waitForFunction(() => {
  const cs = (sel) => getComputedStyle(document.querySelector(sel));
  return Number(cs('#flight-hud').opacity) > 0.9 && cs('#hero').visibility === 'hidden' &&
    cs('.dock').visibility === 'hidden' && cs('#flight-hud').visibility === 'visible';
}, null, { timeout: 5000 }).catch(() => {});
await sleep(250);
s = await dbg();
check('flight activates from top bar', s.flightActive === true);
const uiState = await page.evaluate(() => {
  const hero = document.querySelector('#hero');
  const dock = document.querySelector('.dock');
  const hud = document.querySelector('#flight-hud');
  const cs = (el) => getComputedStyle(el);
  return { hero: cs(hero).visibility, dock: cs(dock).visibility, hudVis: cs(hud).visibility, hudOpacity: cs(hud).opacity,
    bodyClass: document.body.className, appClass: document.querySelector('#app').className };
});
check('hero and dock yield to cockpit', uiState.hero === 'hidden' && uiState.dock === 'hidden' &&
  uiState.hudVis === 'visible' && Number(uiState.hudOpacity) > 0.9, JSON.stringify(uiState));
const hudText = await page.locator('#flight-hud').textContent();
check('cockpit HUD renders instruments', /夜航海湾/.test(hudText || '') && /W\s*A\s*S\s*D/.test(hudText || '') && /返航观景台/.test(hudText || ''));
const renderInfo = s.renderStats;
console.log('  renderStats:', JSON.stringify(renderInfo), 'governor:', JSON.stringify(s.governor));
check('pipeline reports high-tier bloom', renderInfo.toneMapping === 'aces' && renderInfo.bloomResolution[0] > 0,
  `${renderInfo.pixelWidth}x${renderInfo.pixelHeight} dpr=${renderInfo.renderDpr.toFixed(2)} bloom=${renderInfo.bloomResolution.join('x')}`);

// W: fly forward. Hold long enough for software rendering to process frames.
await page.keyboard.down('KeyW');
await sleep(1100);
await page.keyboard.up('KeyW');
await sleep(200);
s = await dbg();
const moved = s.flight;
const moveDist = Math.hypot(moved.x - base.x, moved.z - base.z);
check('W accelerates forward', moveDist > 1.5, `moved=${moveDist.toFixed(2)}m z ${base.z.toFixed(1)} -> ${moved.z.toFixed(1)}`);

// Space: climb.
const y0 = moved.y;
await page.keyboard.down('Space');
await sleep(700);
await page.keyboard.up('Space');
await sleep(200);
s = await dbg();
check('Space climbs', s.flight.y > y0 + 0.6, `y ${y0.toFixed(1)} -> ${s.flight.y.toFixed(1)}`);

// Shift + W: boost state.
await page.keyboard.down('ShiftLeft');
await page.keyboard.down('KeyW');
await sleep(550);
s = await dbg();
check('Shift engages boost', s.flight.boost === true, `speed=${s.flight.speed.toFixed(1)}m/s`);
await page.keyboard.up('KeyW');
await page.keyboard.up('ShiftLeft');
await sleep(150);

// Steering: pointer-lock mouse move if locked, otherwise drag fallback.
const yaw0 = s.flight.yaw;
const pitch0 = s.flight.pitch;
const locked = s.flightLocked;
const startX = flyBox ? Math.round(flyBox.x + flyBox.width / 2) : 800;
const startY = flyBox ? Math.round(flyBox.y + flyBox.height / 2) : 450;
if (locked) {
  // Pointer is already locked at the button; move relatively without teleporting.
  await page.mouse.move(startX + 120, startY - 24, { steps: 8 });
} else {
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 120, startY - 24, { steps: 10 });
  await page.mouse.up();
}
await sleep(450);
s = await dbg();
check(`mouse steering turns view right and up (${locked ? 'pointer lock' : 'drag fallback'})`,
  s.flight.yaw < yaw0 - 0.02 && s.flight.pitch > pitch0 + 0.005,
  `yaw ${yaw0.toFixed(3)} -> ${s.flight.yaw.toFixed(3)}, pitch ${pitch0.toFixed(3)} -> ${s.flight.pitch.toFixed(3)}`);

// Fire a shell from the cockpit.
const beforeJobs = s.pyroStats.jobs + s.pyroStats.rockets;
if (s.flightLocked) {
  // A real locked click has zero cursor travel; pressing the held button avoids
  // Playwright warping the virtual cursor across the screen.
  await page.mouse.down();
  await page.mouse.up();
} else {
  await page.mouse.click(800, 450);
}
let launched = false;
for (let i = 0; i < 30; i += 1) {
  await sleep(120);
  s = await dbg();
  if (s.pyroStats.jobs + s.pyroStats.rockets + s.pyroStats.sparks + s.pyroStats.cores + s.pyroStats.ribbons > beforeJobs) {
    launched = true;
    break;
  }
}
check('clicking in flight launches a shell', launched, JSON.stringify(s.pyroStats));
for (let i = 0; i < 35; i += 1) {
  await sleep(140);
  s = await dbg();
  if (s.pyroStats.sparks > 0 || s.pyroStats.cores > 0 || s.pyroStats.ribbons > 0) break;
}
check('shell produces live fireworks particles', s.pyroStats.sparks + s.pyroStats.cores + s.pyroStats.ribbons > 0,
  JSON.stringify(s.pyroStats));
await shot('01-cockpit');

// Exit through the cockpit button (more deterministic than Escape/pointer lock).
await page.evaluate(() => { if (document.pointerLockElement) document.exitPointerLock(); });
await page.waitForFunction(() => document.pointerLockElement === null, null, { timeout: 3000 }).catch(() => {});
await sleep(200);
await page.click('[data-exit-flight]');
await page.waitForFunction(() => window.__newyear.getDebugState().flightActive === false, null, { timeout: 5000 });
await page.waitForFunction(() => {
  const cs = (sel) => getComputedStyle(document.querySelector(sel));
  return cs('#hero').visibility === 'visible' && cs('.dock').visibility === 'visible' && cs('#flight-hud').visibility === 'hidden';
}, null, { timeout: 4000 }).catch(() => {});
await sleep(200);
s = await dbg();
check('exit returns to observatory', s.flightActive === false && s.mode === 'free');
const restoreState = await page.evaluate(() => {
  const cs = (sel) => getComputedStyle(document.querySelector(sel));
  return { hero: cs('#hero').visibility, heroOpacity: cs('#hero').opacity, dock: cs('.dock').visibility, dockOpacity: cs('.dock').opacity,
    hud: cs('#flight-hud').visibility, hudOpacity: cs('#flight-hud').opacity, bodyClass: document.body.className, appClass: document.querySelector('#app').className };
});
check('hero and dock restored', restoreState.hero === 'visible' && restoreState.dock === 'visible' && restoreState.hud === 'hidden', JSON.stringify(restoreState));
check('no browser errors', errors.length === 0, errors.join(' | '));
await shot('02-after-return');
await browser.close();
console.log(`===== FLIGHT E2E: ${failed === 0 ? 'all checks passed' : failed + ' failed'} =====`);
process.exit(failed ? 1 : 0);
