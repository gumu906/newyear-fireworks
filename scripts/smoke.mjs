import { chromium } from 'playwright-core';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const executablePath =
  process.env.CHROME_PATH ||
  'C:/Program Files/Google/Chrome/Application/chrome.exe';
const url = process.env.APP_URL || 'http://127.0.0.1:5173/';
const outDir = path.resolve('screenshots');
await mkdir(outDir, { recursive: true });

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: [
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--enable-unsafe-swiftshader',
    '--use-angle=swiftshader',
    '--autoplay-policy=no-user-gesture-required',
  ],
});
const context = await browser.newContext({
  viewport: { width: 1600, height: 900 },
  deviceScaleFactor: 1,
});
const page = await context.newPage();
const logs = [];
page.on('console', (msg) => {
  const text = `[${msg.type()}] ${msg.text()}`;
  logs.push(text);
  console.log(text);
});
page.on('pageerror', (err) => {
  console.log('[pageerror]', err.message);
  logs.push(`[pageerror] ${err.message}`);
});
page.on('requestfailed', (req) => console.log('[requestfailed]', req.url(), req.failure()?.errorText));

await page.goto(url, { waitUntil: 'domcontentloaded' });
try {
  await page.waitForFunction(() => window.__newyearReady === true || window.__newyearError, null, { timeout: 25000 });
} catch (e) {
  console.log('WAIT FAILED', e.message);
}
await page.waitForTimeout(1800);
const state = await page.evaluate(() => ({
  ready: window.__newyearReady,
  error: window.__newyearError,
  debug: window.__newyear?.getDebugState?.(),
  boot: document.getElementById('boot-screen')?.className,
  canvases: [...document.querySelectorAll('canvas')].map((c) => [c.id, c.width, c.height, c.clientWidth, c.clientHeight]),
  heroOpacity: getComputedStyle(document.getElementById('hero')).opacity,
}));
console.log('STATE', JSON.stringify(state, null, 2));
await page.screenshot({ path: path.join(outDir, 'smoke-01-cover.png') });
console.log('screenshots saved');
await browser.close();
