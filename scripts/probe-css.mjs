/** Throw-away A/B cost attribution for DOM/CSS compositing over the live WebGL canvas. */
import { chromium } from 'playwright-core';
const url = process.env.APP_URL || 'http://127.0.0.1:5173/';
const quality = process.env.QUALITY || 'low';
const width = Number(process.env.WIDTH || 1600), height = Number(process.env.HEIGHT || 900);
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: false,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--window-size=1600,980'],
});
const off = `window.__newyear.fireworks.setVisible(false);`;
const scenarios = {
  baseline: ``,
  noFireworks: off,
  noWorldNoFx: `${off} window.__newyear.world.setVisible(false); window.__newyear.stage.post.bloomPass.enabled=false;`,
  worldOffNoBackdrop: `${off} window.__newyear.world.setVisible(false); window.__newyear.stage.post.bloomPass.enabled=false; window.__css('*{backdrop-filter:none!important;-webkit-backdrop-filter:none!important}');`,
  worldOffNoBackdropNoAnim: `${off} window.__newyear.world.setVisible(false); window.__newyear.stage.post.bloomPass.enabled=false; window.__css('*{backdrop-filter:none!important;-webkit-backdrop-filter:none!important;animation:none!important;transition:none!important}*::before,*::after{animation:none!important;transition:none!important}');`,
  worldOffNoFilter: `${off} window.__newyear.world.setVisible(false); window.__newyear.stage.post.bloomPass.enabled=false; window.__css('*{backdrop-filter:none!important;-webkit-backdrop-filter:none!important;filter:none!important;animation:none!important;transition:none!important;box-shadow:none!important}');`,
  hideAllButCanvas: `${off} window.__newyear.world.setVisible(false); window.__newyear.stage.post.bloomPass.enabled=false; for (const el of document.getElementById('app').children) if (el.id !== 'scene-canvas') el.style.display='none';`,
};
for (const [name, code] of Object.entries(scenarios)) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  await context.addInitScript(({ quality }) => { try { localStorage.setItem('newyear-fireworks-flight-v1', JSON.stringify({ quality, frameCap: 'auto', sensitivity: 1 })); } catch {} }, { quality });
  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__newyearReady === true, null, { timeout: 30000 });
  await page.waitForTimeout(1500);
  if (name === 'baseline') {
    console.log('ROOT CHILDREN', await page.evaluate(() => [...document.getElementById('app').children].map((e) => `${e.tagName}#${e.id}.${e.className}`).join(' | ')));
  }
  await page.evaluate(`window.__css = (text) => { const s=document.createElement('style'); s.textContent=text; document.head.appendChild(s); }; ${code}`);
  await page.waitForTimeout(600);
  const start = await page.evaluate(() => ({ wall: performance.now(), ...window.__newyear.getDebugState() }));
  await page.waitForTimeout(3000);
  const end = await page.evaluate(() => ({ wall: performance.now(), ...window.__newyear.getDebugState() }));
  console.log(JSON.stringify({ name, fps: +((end.renderedFrames - start.renderedFrames) / ((end.wall - start.wall) / 1000)).toFixed(1), gov: +end.governor.fps.toFixed(1), level: end.governor.level, particles: end.pyroStats.sparks }));
  await context.close();
}
await browser.close();
