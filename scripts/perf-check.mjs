/**
 * Quick runtime profile: prints the WebGL renderer and real requestAnimationFrame
 * cadence of the running app. Usage:
 *   node scripts/perf-check.mjs
 *   BROWSER_PATH="C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" node scripts/perf-check.mjs
 *   PERF_W=1707 PERF_H=1067 PERF_DPR=1.5 PERF_SECONDS=6 node scripts/perf-check.mjs
 */
import { chromium } from 'playwright-core';

const executablePath =
  process.env.BROWSER_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const width = Number(process.env.PERF_W || 1600);
const height = Number(process.env.PERF_H || 900);
const dpr = Number(process.env.PERF_DPR || 1);
const seconds = Number(process.env.PERF_SECONDS || 6);
const url = process.env.APP_URL || 'http://127.0.0.1:5173/';

const browser = await chromium.launch({
  executablePath,
  headless: process.env.HEADED !== '1',
  args: ['--enable-webgl', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
});
const context = await browser.newContext({
  viewport: { width, height },
  deviceScaleFactor: dpr,
  locale: 'zh-CN',
});
const page = await context.newPage();
await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__newyearReady === true, null, { timeout: 20000 }).catch(() => {});
await page.waitForTimeout(1200);

const info = await page.evaluate(async (secs) => {
  const probe = document.createElement('canvas');
  const gl = probe.getContext('webgl2') || probe.getContext('webgl');
  let renderer = 'unknown';
  let vendor = 'unknown';
  if (gl) {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    vendor = ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
  }
  const canvas = document.querySelector('#scene-canvas') || document.querySelector('canvas');
  const dstate = window.__newyear?.getDebugState?.() || {};
  const renderStart = Number(dstate.renderedFrames) || 0;
  const frames = [];
  const intervalSamples = [];
  let last = performance.now();
  const start = last;
  let peakParticles = 0;
  await new Promise((resolve) => {
    const tick = (now) => {
      intervalSamples.push(now - last);
      last = now;
      const s = window.__newyear?.getDebugState?.();
      peakParticles = Math.max(peakParticles, Number(s?.particles) || 0);
      if (now - start < secs * 1000) requestAnimationFrame(tick);
      else resolve();
    };
    requestAnimationFrame(tick);
  });
  intervalSamples.sort((a, b) => a - b);
  const elapsed = performance.now() - start;
  const avg = intervalSamples.reduce((a, b) => a + b, 0) / Math.max(1, intervalSamples.length);
  const endState = window.__newyear?.getDebugState?.() || {};
  const rendered = Math.max(1, Number(endState.renderedFrames || 0) - renderStart);
  return {
    vendor,
    renderer,
    inner: [window.innerWidth, window.innerHeight],
    dpr: window.devicePixelRatio,
    canvasPx: canvas ? [canvas.width, canvas.height] : null,
    frames: intervalSamples.length,
    avgMs: Number(avg.toFixed(2)),
    fps: Number((1000 / avg).toFixed(1)),
    p50: Number(intervalSamples[Math.floor(intervalSamples.length * 0.5)]?.toFixed(2)),
    p95: Number(intervalSamples[Math.floor(intervalSamples.length * 0.95)]?.toFixed(2)),
    worstMs: Number((intervalSamples[intervalSamples.length - 1] || 0).toFixed(2)),
    renderFrames: rendered,
    renderFps: Number((rendered / (elapsed / 1000)).toFixed(1)),
    renderDpr: Number(endState.renderDpr || 0),
    baseDpr: Number(endState.baseDpr || 0),
    perfLevel: endState.perfLevel ?? null,
    peakParticles,
    phase: dstate.phase,
    finalParticles: dstate.particles,
    textActive: dstate.textParticles?.active,
  };
}, seconds);

console.log(JSON.stringify({ browser: executablePath, ...info }, null, 2));
await browser.close();
