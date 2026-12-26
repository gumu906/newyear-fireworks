/**
 * Real-GPU render benchmark for the night bay.
 * Run: node scripts/benchmark-render.mjs
 * Env: APP_URL, CHROME_PATH, HEADED=1, ANGLE=d3d11|gl|vulkan|swiftshader,
 *      WIDTH=1600 HEIGHT=900 DPR=1 QUALITY=auto DURATION_MS=10000
 */
import { chromium } from 'playwright-core';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'artifacts', 'perf');
await mkdir(OUT, { recursive: true });
const url = process.env.APP_URL || 'http://127.0.0.1:5173/';
const headed = process.env.HEADED === '1';
const angle = process.env.ANGLE || 'd3d11';
const width = Number(process.env.WIDTH || 1600);
const height = Number(process.env.HEIGHT || 900);
const dpr = Number(process.env.DPR || 1);
const duration = Number(process.env.DURATION_MS || 10_000);
const quality = process.env.QUALITY || 'auto';
const label = process.env.LABEL || `${headed ? 'headed' : 'headless'}-${angle}-${width}x${height}@${dpr}-${quality}`;
const executablePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const args = [
  '--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu',
  `--use-angle=${angle}`, '--enable-gpu-rasterization',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows',
  '--autoplay-policy=no-user-gesture-required',
  `--window-size=${width},${Math.max(height + 80, 960)}`,
];
if (angle === 'swiftshader') args.push('--enable-unsafe-swiftshader');
const info = { label, url, headed, angle, width, height, dpr, durationMs: duration, startedAt: new Date().toISOString() };
const browser = await chromium.launch({ executablePath, headless: !headed, args });
const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, locale: 'zh-CN' });
if (quality !== 'auto') {
  await context.addInitScript((q) => {
    try { localStorage.setItem('newyear-fireworks-flight-v1', JSON.stringify({ quality: q, frameCap: 'auto', sensitivity: 1 })); } catch {}
  }, quality);
}
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
try {
  const cdp = await browser.newBrowserCDPSession();
  const gpu = await cdp.send('SystemInfo.getInfo').catch((e) => ({ error: e.message }));
  info.gpuInfo = gpu.gpu ? {
    devices: gpu.gpu.devices?.map((d) => ({ vendorId: d.vendorId, deviceId: d.deviceId, active: d.active })),
    auxAttributes: gpu.gpu.auxAttributes,
    featureStatus: gpu.gpu.featureStatus,
  } : gpu;
} catch (e) { info.gpuInfoError = e.message; }
await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__newyearReady === true, null, { timeout: 30000 });
await page.waitForFunction(() => window.__newyear.getDebugState().bootDismissed === true, null, { timeout: 30000 });
const gl = await page.evaluate(() => {
  const c = document.createElement('canvas');
  const g = c.getContext('webgl2') || c.getContext('webgl');
  if (!g) return { webgl: false };
  const ext = g.getExtension('WEBGL_debug_renderer_info');
  return {
    webgl: true,
    renderer: ext ? g.getParameter(ext.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER),
    vendor: ext ? g.getParameter(ext.UNMASKED_VENDOR_WEBGL) : g.getParameter(g.VENDOR),
    version: g.getParameter(g.VERSION),
  };
});
const start = await page.evaluate(() => ({ ...window.__newyear.getDebugState(), wall: performance.now() }));
const samples = [];
const sampleEvery = Math.min(2000, Math.max(500, Math.floor(duration / 5)));
let elapsed = 0;
while (elapsed < duration) {
  await page.waitForTimeout(sampleEvery);
  elapsed += sampleEvery;
  samples.push(await page.evaluate(() => {
    const s = window.__newyear.getDebugState();
    return {
      wall: performance.now(), frames: s.renderedFrames, fps: s.governor.fps,
      level: s.governor.level, setting: s.governor.setting, adjustments: s.governor.adjustments,
      p50: s.governor.p50Ms, p90: s.governor.p90Ms, renderDpr: s.renderDpr,
      buffer: [s.renderStats.pixelWidth, s.renderStats.pixelHeight],
      bloom: s.renderStats.bloomResolution, mirror: [s.worldStats.mirrorWidth, s.worldStats.mirrorHeight],
      mirrorUpdates: s.worldStats.mirrorUpdates, particles: s.pyroStats.sparks,
      dpr: s.renderStats.renderDpr, quality: s.governor,
    };
  }));
}
const end = samples[samples.length - 1] || start;
const elapsedSec = (end.wall - start.wall) / 1000;
const result = {
  ...info, gl, errors,
  summary: {
    renderedFrames: end.frames - start.renderedFrames,
    measuredFps: +((end.frames - start.renderedFrames) / elapsedSec).toFixed(2),
    governorFps: +Number(end.fps).toFixed(2),
    level: end.level, adjustments: end.adjustments,
    p50Ms: +Number(end.p50).toFixed(2), p90Ms: +Number(end.p90).toFixed(2),
    renderDpr: end.renderDpr, buffer: end.buffer, bloom: end.bloom, mirror: end.mirror,
    mirrorUpdatesPerSec: +((end.mirrorUpdates - start.worldStats.mirrorUpdates) / elapsedSec).toFixed(2),
  },
  start: {
    renderDpr: start.renderDpr, buffer: [start.renderStats.pixelWidth, start.renderStats.pixelHeight],
    bloom: start.renderStats.bloomResolution, mirror: [start.worldStats.mirrorWidth, start.worldStats.mirrorHeight],
    quality: start.governor, renderStats: start.renderStats,
  },
  samples,
};
const file = path.join(OUT, `${label}.json`);
await writeFile(file, JSON.stringify(result, null, 2));
console.log(JSON.stringify({ label, gl: gl.renderer, summary: result.summary, errors, file }, null, 2));
await browser.close();
