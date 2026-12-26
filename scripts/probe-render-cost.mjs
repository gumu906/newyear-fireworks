/** Throw-away A/B cost attribution on a real GPU. Run with HEADED=1. */
import { chromium } from 'playwright-core';
const url = process.env.APP_URL || 'http://127.0.0.1:5173/';
const quality = process.env.QUALITY || 'low';
const width = Number(process.env.WIDTH || 1600);
const height = Number(process.env.HEIGHT || 900);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: process.env.HEADED !== '1',
  args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=d3d11', '--enable-gpu-rasterization', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', `--window-size=${width},980`],
});
const staticOff = `app.fireworks.setVisible(false);`;
const variants = {
  staticBaseline: staticOff,
  staticNoMirror: `${staticOff} app.world.renderMirror = () => false`,
  staticNoBloom: `${staticOff} app.stage.post.bloomPass.enabled = false`,
  staticNoPost: `${staticOff} app.world.renderMirror = () => false; app.stage.post.bloomPass.enabled = false`,
  staticNoWater: `${staticOff} app.world.water.visible = false`,
  staticNoSkyline: `${staticOff} app.world.skyline.visible = false`,
  staticNoSky: `${staticOff} app.world.sky.visible = false`,
  staticNoWorld: `${staticOff} app.world.setVisible(false)`,
  staticNoWorldNoPost: `${staticOff} app.world.setVisible(false); app.stage.post.bloomPass.enabled = false`,
};
const results = [];
for (const [name, script] of Object.entries(variants)) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, locale: 'zh-CN' });
  await context.addInitScript(({ quality }) => {
    try { localStorage.setItem('newyear-fireworks-flight-v1', JSON.stringify({ quality, frameCap: 'auto', sensitivity: 1 })); } catch {}
  }, { quality });
  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__newyearReady === true, null, { timeout: 30000 });
  await page.waitForFunction(() => window.__newyear.getDebugState().bootDismissed === true, null, { timeout: 30000 });
  await page.evaluate(`(() => { const app = window.__newyear; ${script}; })()`);
  await page.waitForTimeout(1200);
  const start = await page.evaluate(() => ({ wall: performance.now(), ...window.__newyear.getDebugState() }));
  await page.waitForTimeout(4000);
  const end = await page.evaluate(() => ({ wall: performance.now(), ...window.__newyear.getDebugState() }));
  const sec = (end.wall - start.wall) / 1000;
  const row = {
    name, quality, width, height,
    fps: +((end.renderedFrames - start.renderedFrames) / sec).toFixed(1),
    governorFps: +end.governor.fps.toFixed(1),
    level: end.governor.level,
    p50: +end.governor.p50Ms.toFixed(1),
    buffer: [end.renderStats.pixelWidth, end.renderStats.pixelHeight],
    bloom: end.renderStats.bloomResolution,
    particles: end.pyroStats.sparks,
    pyro: end.pyroStats,
  };
  results.push(row);
  console.log(JSON.stringify(row));
  await context.close();
}
console.log('DONE');
await browser.close();
