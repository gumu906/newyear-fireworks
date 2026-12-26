/** Measure rAF cadence and CPU time split inside ShowApp frame. */
import { chromium } from 'playwright-core';
const headed = process.env.HEADED !== '0';
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: !headed,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--window-size=1600,980'],
});
const context = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
await context.addInitScript(() => { try { localStorage.setItem('newyear-fireworks-flight-v1', JSON.stringify({ quality: 'low', frameCap: 'auto', sensitivity: 1 })); } catch {} });
let page = await context.newPage();
await page.goto('about:blank');
const blank = await page.evaluate(() => new Promise((res) => {
  const ts = []; let n = 0; const start = performance.now();
  function f(t) { ts.push(t); if (performance.now() - start < 2500) requestAnimationFrame(f); else { const d = ts.slice(1).map((v, i) => v - ts[i]).sort((a, b) => a - b); res({ frames: ts.length, avgMs: (ts.at(-1) - ts[0]) / (ts.length - 1), p50: d[Math.floor(d.length * 0.5)], p90: d[Math.floor(d.length * 0.9)] }); } }
  requestAnimationFrame(f);
}));
console.log('blank rAF', blank);
await page.goto(process.env.APP_URL || 'http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__newyearReady === true, null, { timeout: 30000 });
await page.waitForFunction(() => window.__newyear.getDebugState().bootDismissed === true, null, { timeout: 30000 });
const instrument = async (label) => {
  await page.evaluate(() => {
    const app = window.__newyear;
    if (!window.__probe) {
      window.__probe = { update: 0, worldUpdate: 0, renderMirror: 0, stageRender: 0, frames: 0, maxUpdate: 0 };
      const wrap = (obj, key, bucket) => { const orig = obj[key].bind(obj); obj[key] = (...args) => { const t = performance.now() - (window.__t0 || 0); const r = orig(...args); const e = performance.now() - (window.__t0 || 0); const d = e - t; if (d < 500) { window.__probe[bucket] += d; if (bucket === 'update') window.__probe.maxUpdate = Math.max(window.__probe.maxUpdate, d); } return r; }; };
      window.__t0 = performance.now();
      wrap(app, 'update', 'update'); wrap(app.world, 'update', 'worldUpdate'); wrap(app.world, 'renderMirror', 'renderMirror'); wrap(app.stage, 'render', 'stageRender');
      const origRaf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (cb) => origRaf((t) => { window.__probe.frames++; cb(t); });
    }
    Object.keys(window.__probe).forEach((k) => { window.__probe[k] = 0; });
    window.__t0 = performance.now();
  });
  await page.waitForTimeout(4500);
  const out = await page.evaluate(() => { const p = window.__probe; const sec = (performance.now() - window.__t0 - 4500) / 1000; /* approximate */ return { ...p, updatePerFrame: p.update / p.frames, worldPerFrame: p.worldUpdate / p.frames, mirrorPerFrame: p.renderMirror / p.frames, stagePerFrame: p.stageRender / p.frames, dbg: { frames: window.__newyear.getDebugState().renderedFrames, governor: window.__newyear.getDebugState().governor, stats: window.__newyear.getDebugState().pyroStats } }; });
  console.log(label, JSON.stringify(out, null, 2));
};
await instrument('normal-low');
await page.evaluate(() => { window.__newyear.fireworks.setVisible(false); });
await instrument('fireworks-hidden');
await page.evaluate(() => { window.__newyear.world.setVisible(false); window.__newyear.stage.post.bloomPass.enabled = false; });
await instrument('world-hidden-bloomoff');
console.log('DONE');
await browser.close();
