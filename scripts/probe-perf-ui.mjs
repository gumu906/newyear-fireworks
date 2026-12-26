/**
 * Verifies the Settings → 性能与画质 controls: live switching, persistence across
 * reload, and reset. Uses the same headless Chromium setup as verify-flight.mjs.
 */
import { chromium } from 'playwright-core';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'screenshots');
await mkdir(OUT, { recursive: true });
const executablePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const url = process.env.APP_URL || 'http://127.0.0.1:4173/';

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
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(e.message));

let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
}
const dbg = () => page.evaluate(() => window.__newyear.getDebugState());
const sleep = (ms) => page.waitForTimeout(ms);
async function boot() {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__newyearReady === true, null, { timeout: 30000 });
  await sleep(700);
}
async function openSettings() {
  await page.click('.dock-btn[data-panel="settings"]');
  await page.waitForSelector('#set-perf-quality', { state: 'visible', timeout: 8000 });
  await sleep(350);
}

await boot();
await openSettings();
await page.screenshot({ path: path.join(OUT, 'perf-ui-settings.png') });
const initial = await dbg();
check('default performance controls are auto', initial.governor.setting === 'auto' && initial.governor.frameCap === 'auto');
check('initial live status is rendered', (await page.locator('.perf-status-text').innerText()).includes('当前'));

await page.selectOption('#set-perf-quality', 'low');
await sleep(700);
let d = await dbg();
let statusText = await page.locator('.perf-status-text').innerText();
check('choosing 流畅优先 locks low tier', d.governor.setting === 'low' && d.governor.level === 'low' && d.flightPrefs.quality === 'low', JSON.stringify({ g: d.governor.setting, l: d.governor.level, fps: Math.round(d.fpsEstimate) }));
check('live status reflects manual low tier', statusText.includes('流畅优先') && statusText.includes('已锁定'), statusText);

await page.selectOption('#set-perf-frame-cap', '60');
await sleep(500);
d = await dbg();
check('choosing 60 FPS updates governor and prefs', d.governor.frameCap === 60 && d.flightPrefs.frameCap === 60);
await page.screenshot({ path: path.join(OUT, 'perf-ui-settings-low-60.png') });

await boot();
await openSettings();
d = await dbg();
const selects = await page.evaluate(() => ({
  quality: document.querySelector('#set-perf-quality').value,
  cap: document.querySelector('#set-perf-frame-cap').value,
}));
check('quality + frame cap survive a reload', d.governor.setting === 'low' && d.governor.level === 'low' && d.governor.frameCap === 60 && selects.quality === 'low' && selects.cap === '60', JSON.stringify({ selects, g: d.governor.setting, cap: d.governor.frameCap }));

await page.locator('[data-reset]').click();
await sleep(700);
d = await dbg();
statusText = await page.locator('.perf-status-text').innerText();
check('reset restores auto quality + auto frame cap', d.governor.setting === 'auto' && d.governor.level === 'high' && d.governor.frameCap === 'auto' && d.flightPrefs.quality === 'auto' && d.flightPrefs.frameCap === 'auto', JSON.stringify({ g: d.governor.setting, l: d.governor.level, cap: d.governor.frameCap }));
check('status after reset shows auto mode', statusText.includes('自动') && statusText.includes('高画质'), statusText);
check('no page errors during performance UI flow', errors.length === 0, errors.join(' | '));

await browser.close();
console.log(`===== PERF UI: ${failed === 0 ? 'all checks passed' : failed + ' failed'} =====`);
process.exit(failed ? 1 : 0);
