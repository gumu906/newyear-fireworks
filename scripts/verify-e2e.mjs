/**
 * End-to-end browser verification with real Chromium + real WebGL/WebAudio.
 *
 * Usage:
 *   node scripts/verify-e2e.mjs                # expects dev server at 127.0.0.1:5173
 *   APP_URL=http://127.0.0.1:4173/ node scripts/verify-e2e.mjs
 *
 * Covers: boot, photo import/reorder/remove, layout editor, music decode/play/seek,
 * LRC import, custom bell, settings persistence, countdown reservation, full ritual
 * intro → middle → finale → celebrate → free, ending, gesture fake-camera start/stop.
 * Screenshots land in screenshots/e2e-*.png.
 */
import { chromium } from 'playwright-core';
import { mkdir, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const FIX = path.join(ROOT, 'tests', 'fixtures');
const OUT = path.join(ROOT, 'screenshots');
await mkdir(OUT, { recursive: true });

const executablePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const url = process.env.APP_URL || 'http://127.0.0.1:5173/';
const headless = process.env.HEADED !== '1';
const only = (process.env.ONLY || '').split(',').filter(Boolean);

const browser = await chromium.launch({
  executablePath,
  headless,
  args: [
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    // Use the machine's real GPU by default so bloom/photo compositing is
    // checked the way visitors actually see it. Set SOFTWARE_GL=1 on a
    // GPU-less runner to force SwiftShader as a fallback.
    ...(process.env.SOFTWARE_GL === '1'
      ? ['--enable-unsafe-swiftshader', '--use-angle=swiftshader']
      : []),
    '--autoplay-policy=no-user-gesture-required',
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--window-size=1600,960',
  ],
});
const context = await browser.newContext({
  viewport: { width: 1600, height: 900 },
  deviceScaleFactor: 1,
  locale: 'zh-CN',
  permissions: ['camera', 'microphone'],
});
const page = await context.newPage();
const consoleLogs = [];
const consoleErrors = [];
const pageErrors = [];
page.on('console', (msg) => {
  const line = `[${msg.type()}] ${msg.text()}`;
  consoleLogs.push(line);
  if (msg.type() === 'error') {
    consoleErrors.push(line);
    console.log('  console.error:', msg.text());
  }
});
page.on('pageerror', (err) => {
  pageErrors.push(err.stack || err.message);
  console.log('  pageerror:', err.message);
});
page.on('requestfailed', (req) => {
  const failure = `requestfailed ${req.url()} ${req.failure()?.errorText}`;
  consoleErrors.push(failure);
  console.log(' ', failure);
});

const results = [];
let failed = 0;
function check(name, condition, detail = '') {
  const ok = Boolean(condition);
  results.push({ name, ok, detail });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}
const sleep = (ms) => page.waitForTimeout(ms);
async function dbg() {
  return page.evaluate(() => window.__newyear.getDebugState());
}
async function shot(name) {
  await page.screenshot({ path: path.join(OUT, `e2e-${name}.png`) });
}
async function waitFor(fn, timeout = 20000, arg) {
  await page.waitForFunction(fn, arg, { timeout });
}
async function waitDbg(predicate, timeout = 20000) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    last = await dbg();
    if (predicate(last)) return last;
    await sleep(120);
  }
  throw new Error(`waitDbg timeout; last=${JSON.stringify(last).slice(0, 700)}`);
}
async function openPanel(id) {
  const cur = (await dbg()).panel;
  if (cur !== id) await page.click(`.dock-btn[data-panel="${id}"]`);
  await waitFor((id) => document.querySelector('#panel')?.classList.contains('is-open') && window.__newyear.getDebugState().panel === id, 8000, id);
  await sleep(350);
}
async function closePanel() {
  const cur = (await dbg()).panel;
  if (cur) {
    await page.click(`.dock-btn[data-panel="${cur}"]`);
    await waitDbg((d) => d.panel === null, 5000);
    await sleep(300);
  }
}

const steps = {
  async boot() {
    console.log('\n== boot ==');
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await waitFor(() => window.__newyearReady === true || window.__newyearError, 30000);
    const info = await page.evaluate(() => ({ ready: window.__newyearReady, error: window.__newyearError || null }));
    check('boot ready without error', info.ready === true && !info.error, JSON.stringify(info));
    await sleep(1000);
    const d = await dbg();
    check('boot screen dismissed', d.bootDismissed === true);
    check('default free mode', d.mode === 'free' && d.photos === 0 && !d.hasTrack && !d.editorActive);
    check('canvas sized to viewport', JSON.stringify(d.viewport) === JSON.stringify([1600, 900]));
    await shot('01-cover');
  },

  async photos() {
    console.log('\n== photos ==');
    await openPanel('photos');
    const files = (await readdir(FIX)).filter((f) => f.endsWith('.png')).sort().map((f) => path.join(FIX, f));
    check('fixture photos present', files.length === 4, files.map((f) => path.basename(f)).join(', '));
    await page.locator('[data-input]').setInputFiles(files);
    let d = await waitDbg((x) => x.photos === 4, 30000);
    check('4 photos imported & compressed', d.photos === 4, JSON.stringify(d.photos));
    await sleep(400);
    await shot('02-photo-panel');
    const cardCount = await page.locator('.photo-card').count();
    check('photo cards rendered', cardCount === 4, `cards=${cardCount}`);
    const facts = await page.evaluate(() => {
      const app = window.__newyear;
      return app.photoManager.items.map((p) => ({ name: p.name, w: p.width, h: p.height, kb: Math.round(p.bytes / 1024) }));
    });
    check('all photos normalized to max 1600px', facts.every((f) => Math.max(f.w, f.h) <= 1600), JSON.stringify(facts));
    // Move second photo up to index 0
    await page.locator('.photo-card[data-index="1"] [data-act="up"]').click();
    await sleep(250);
    const names = await page.evaluate(() => window.__newyear.photoManager.items.map((p) => p.name));
    check('photo reorder works', names[0].includes('photo-02'), names.join(' > '));
    // Move back down
    await page.locator('.photo-card[data-index="1"] [data-act="down"]').click();
    await sleep(250);
    // Remove one
    await page.locator('.photo-card[data-index="3"] [data-act="remove"]').click();
    d = await waitDbg((x) => x.photos === 3, 5000);
    check('photo remove works', d.photos === 3, `photos=${d.photos}`);
    // Add the removed one back
    await page.locator('[data-input]').setInputFiles([files[3]]);
    d = await waitDbg((x) => x.photos === 4, 20000);
    check('re-import after remove works', d.photos === 4);
    await closePanel();
  },

  async music() {
    console.log('\n== music + lyrics + bell ==');
    await openPanel('music');
    await page.locator('[data-music-input]').setInputFiles(path.join(FIX, 'new-year-dream.wav'));
    let d = await waitDbg((x) => x.hasTrack && x.isPlaying, 20000);
    const info = await page.evaluate(() => ({
      dur: window.__newyear.music.duration,
      name: window.__newyear.music.trackName,
      cur: window.__newyear.music.currentTime,
    }));
    check('wav decoded and playing', info.dur > 15 && info.dur < 17, JSON.stringify(info));
    await sleep(700);
    await page
      .waitForFunction(() => window.__newyear.music.currentTime > 0.4, null, { timeout: 5000 })
      .catch(() => {});
    d = await dbg();
    const beat = await page.evaluate(() => ({
      beatDriving: window.__newyear.music.beatDriving,
      bpm: window.__newyear.music.beat?.bpm ?? window.__newyear.music.bpm ?? null,
    }));
    check('audio running & advancing', (await page.evaluate(() => window.__newyear.music.currentTime)) > 0.4);
    await shot('03-music-panel-playing');
    // Pause / resume via transport button
    await page.click('[data-play]');
    await waitDbg((x) => !x.isPlaying, 5000);
    check('pause via transport button', (await dbg()).isPlaying === false);
    await page.click('[data-play]');
    await waitDbg((x) => x.isPlaying, 5000);
    check('resume via transport button', (await dbg()).isPlaying === true);
    // Seek through the UI slider
    await page.evaluate(() => {
      const el = document.querySelector('[data-seek]');
      el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      el.value = '6.6';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await sleep(500);
    const cur = await page.evaluate(() => window.__newyear.music.currentTime);
    check('seek slider moves transport', cur > 6.4 && cur < 10, `currentTime=${cur.toFixed(2)}`);
    // Lyrics
    await page.locator('[data-lyric-input]').setInputFiles(path.join(FIX, 'new-year-dream.lrc'));
    d = await waitDbg((x) => x.lyricLines > 0, 8000);
    check('LRC parsed', d.lyricLines >= 8, `lines=${d.lyricLines}`);
    const lyricStatus = await page.locator('[data-lyric-status]').textContent();
    check('lyric status updates', /new-year-dream|行|lyric/i.test(lyricStatus || ''), lyricStatus?.trim());
    await sleep(400);
    await shot('04-music-panel-lyrics');
    // Volume slider
    await page.evaluate(() => {
      const el = document.querySelector('[data-volume]');
      el.value = '0.55';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await sleep(200);
    const vol = await page.evaluate(() => ({ engine: window.__newyear.music.volume, saved: window.__newyear.getDebugState().settings.volume }));
    check('volume slider updates engine + settings', Math.abs(vol.engine - 0.55) < 0.02 && Math.abs(vol.saved - 0.55) < 0.02, JSON.stringify(vol));
    // Custom bell
    await page.locator('[data-bell-input]').setInputFiles(path.join(FIX, 'new-year-dream.wav'));
    await waitFor(() => window.__newyear.music.customBellName.length > 0, 15000);
    const bell = await page.locator('[data-bell-status]').textContent();
    check('custom bell decoded', /new-year-dream/.test(bell || ''), bell?.trim());
    await page.click('[data-test-bell]');
    await sleep(250);
    await page.click('[data-clear-bell]');
    await sleep(200);
    check('clear bell restores builtin', (await page.locator('[data-bell-status]').textContent()).includes('内置'));
    // Restore volume to 0.8 for later steps
    await page.evaluate(() => {
      const el = document.querySelector('[data-volume]');
      el.value = '0.8';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await closePanel();
  },

  async settings() {
    console.log('\n== settings ==');
    await openPanel('settings');
    await shot('05-settings-panel');
    const setVal = async (sel, value, evt = 'input') =>
      page.evaluate(({ sel, value, evt }) => {
        const el = document.querySelector(sel);
        el.value = value;
        el.dispatchEvent(new Event(evt, { bubbles: true }));
      }, { sel, value, evt });
    await setVal('#set-density', '1.25');
    await setVal('#set-targetYear', '2028', 'change');
    await setVal('#set-startYear', '2027', 'change');
    await setVal('#set-transition', 'zoom', 'change');
    await page.locator('#set-autoRotate').uncheck();
    await sleep(300);
    let d = await dbg();
    check('settings controls live-update', d.settings.density === 1.25 && d.settings.targetYear === '2028' && d.settings.startYear === '2027' && d.settings.transition === 'zoom' && d.settings.autoRotate === false, JSON.stringify({ density: d.settings.density, target: d.settings.targetYear, start: d.settings.startYear, tr: d.settings.transition, auto: d.settings.autoRotate }));
    const heroText = await page.evaluate(() => ({ years: document.querySelector('#hero-years').textContent, orb: document.querySelector('#hero-orb-year').textContent, eyebrow: document.querySelector('#hero-eyebrow').textContent, title: document.title }));
    check('hero copy reflects year change', heroText.years === '2027 → 2028' && heroText.orb === '2028', JSON.stringify(heroText));
    await sleep(350);
    await shot('06-settings-changed');
    // persistence across reload
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitFor(() => window.__newyearReady === true, 30000);
    await sleep(800);
    d = await dbg();
    check('settings persisted after reload', d.settings.density === 1.25 && d.settings.targetYear === '2028' && d.settings.startYear === '2027' && d.settings.autoRotate === false, JSON.stringify(d.settings));
    // reset to defaults via UI
    await openPanel('settings');
    await page.click('[data-reset]');
    await sleep(350);
    d = await dbg();
    check('reset restores defaults', d.settings.targetYear === '2027' && d.settings.startYear === '2026' && d.settings.density === 1 && d.settings.autoRotate === true && d.settings.transition === 'random', JSON.stringify({ y: d.settings.targetYear, d: d.settings.density }));
    await closePanel();
    // The reload above cleared the in-memory photo/audio library; load local fixtures again for the show test.
    if ((await dbg()).photos === 0) {
      await openPanel('photos');
      const files = (await readdir(FIX)).filter((f) => f.endsWith('.png')).sort().map((f) => path.join(FIX, f));
      await page.locator('[data-input]').setInputFiles(files);
      await waitDbg((x) => x.photos === 4, 30000);
      await closePanel();
    }
    await openPanel('music');
    await page.locator('[data-music-input]').setInputFiles(path.join(FIX, 'new-year-dream.wav'));
    await waitDbg((x) => x.hasTrack, 20000);
    await page.locator('[data-lyric-input]').setInputFiles(path.join(FIX, 'new-year-dream.lrc'));
    await waitDbg((x) => x.lyricLines > 0, 8000);
    await closePanel();
  },

  async countdown() {
    console.log('\n== countdown reservation ==');
    await openPanel('settings');
    await page.evaluate(() => {
      const el = document.querySelector('#set-triggerMode');
      el.value = 'countdown';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await closePanel();
    await page.click('#btn-start');
    let d = await waitDbg((x) => x.plan !== null, 8000);
    check('countdown plan created for upcoming new year', d.plan && d.plan.year === 2027 && d.plan.targetMs > Date.now(), JSON.stringify(d.plan));
    const standby = await page.evaluate(() => document.querySelector('#standby-layer').classList.contains('is-visible'));
    check('standby layer visible', standby);
    await sleep(900);
    await shot('07-countdown-standby');
    const btnLabel = await page.locator('#btn-start-label').textContent();
    check('start button becomes cancel', /取消/.test(btnLabel || ''), btnLabel);
    await page.click('[data-cancel-plan]');
    d = await waitDbg((x) => x.plan === null, 5000);
    check('countdown plan cancelled', d.plan === null && d.timelineActive === false);
    const standbyGone = await page.evaluate(() => !document.querySelector('#standby-layer').classList.contains('is-visible'));
    check('standby layer hidden after cancel', standbyGone);
    // reset triggerMode
    await openPanel('settings');
    await page.evaluate(() => {
      const el = document.querySelector('#set-triggerMode');
      el.value = 'ritual';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await closePanel();
  },

  async ritual() {
    console.log('\n== ritual timeline ==');
    // make sure music is paused for deterministic timeline
    if ((await dbg()).isPlaying) {
      await openPanel('music');
      await page.click('[data-play]');
      await waitDbg((x) => !x.isPlaying, 4000);
      await closePanel();
    }
    await page.click('#btn-start');
    let d = await waitDbg((x) => x.timelineActive && x.mode === 'intro', 6000);
    check('ritual starts in intro', d.mode === 'intro' && d.phase === 'intro-converge', `${d.phase} t=${d.modeTime.toFixed(2)}`);
    await sleep(900);
    await shot('08-ritual-intro-converge');
    // Jump to the middle of the hold so the full greeting is lit and legible.
    let cur = await dbg();
    await page.evaluate((delta) => window.__newyear.debugAdvance(delta), Math.max(0.1, 4.15 - cur.modeTime));
    await sleep(230);
    d = await dbg();
    const tp = d.textParticles;
    const labels = await page.evaluate(() => window.__newyear.textParticles.labels);
    await shot('09-ritual-intro-hold');
    check(
      'intro hold assembles year and greeting from particles',
      d.phase === 'intro-hold' && labels.a.includes('2027') && labels.a.includes('新年快乐') && tp && tp.visible && tp.count > 1000 && tp.maxAlpha > 0.3 && tp.reveal > 0.6,
      `${labels.a} ${JSON.stringify(tp)}`,
    );
    cur = await dbg();
    await page.evaluate((delta) => window.__newyear.debugAdvance(delta), Math.max(0.05, 5.62 - cur.modeTime));
    await sleep(250);
    d = await waitDbg((x) => x.phase === 'intro-scatter' || x.mode === 'middle', 3000);
    check('intro scatter reached', d.phase === 'intro-scatter' || d.mode === 'middle', d.phase);
    await shot('10-ritual-intro-scatter');
    // get into middle with photos cycling + lyrics
    cur = await dbg();
    if (cur.mode === 'intro') {
      await page.evaluate((delta) => window.__newyear.debugAdvance(delta), Math.max(0.05, 7.7 - cur.modeTime));
    }
    d = await waitDbg((x) => x.mode === 'middle', 5000);
    check('middle phase reached', d.mode === 'middle', `t=${d.modeTime.toFixed(2)}`);
    // Start the music inside the middle act so lyrics are live during the photo reel.
    await page.evaluate(async () => {
      const m = window.__newyear.music;
      m.seek(0);
      await m.play();
    });
    await sleep(1500);
    await shot('11-ritual-middle-photo-lyrics');
    d = await dbg();
    const midUi = await page.evaluate(() => ({
      countdownVisible: document.querySelector('#countdown-layer').classList.contains('is-visible'),
      lyricsVisible: document.querySelector('.lyrics-layer').classList.contains('is-visible'),
      lyricsText: document.querySelector('.lyric-original').textContent,
      translationText: document.querySelector('.lyric-translation').textContent,
      photoOpacityNow: window.__newyear.getDebugState().photoLayerOpacity,
    }));
    check('middle shows photo layer', midUi.photoOpacityNow > 0.05, JSON.stringify(midUi).slice(0, 300));
    check('countdown stays hidden early in middle', midUi.countdownVisible === false);
    check('middle shows bilingual lyric strip while music plays', midUi.lyricsVisible === true && midUi.lyricsText.length > 2 && midUi.translationText.length > 2, `${midUi.lyricsText} / ${midUi.translationText}`);
    // Advance to finale
    d = await dbg();
    const middleLeft = Math.max(0, d.middleDuration - d.modeTime);
    await page.evaluate((s) => window.__newyear.debugAdvance(s), middleLeft + 3.4);
    d = await waitDbg((x) => x.mode === 'finale', 5000);
    check('finale starts with ducks/bells', d.mode === 'finale' && (d.phase === 'finale-bells' || d.phase === 'finale-duck'), `${d.phase} t=${d.finaleTime.toFixed(2)}`);
    await waitDbg((x) => x.phase === 'finale-bells', 5000);
    await sleep(1200);
    await shot('12-finale-bells');
    const finaleUi = await page.evaluate(() => ({
      countdownVisible: document.querySelector('#countdown-layer').classList.contains('is-visible'),
      countdownNum: document.querySelector('#countdown-number')?.textContent,
      countdownYear: document.querySelector('#countdown-year')?.textContent,
      lyricsVisible: document.querySelector('.lyrics-layer').classList.contains('is-visible'),
      bodyClass: document.body.className,
    }));
    check('finale bells show countdown', finaleUi.countdownVisible === true, JSON.stringify(finaleUi).slice(0, 300));
    check('lyrics hide when finale begins', finaleUi.lyricsVisible === false);
    // advance toward final bell / morph
    await page.evaluate(() => window.__newyear.debugAdvance(2.6));
    await sleep(1400);
    await shot('13-finale-morph');
    // advance precisely to the new year instant (bellEnd = 2.2 + 7.2 = 9.4s)
    const preBell = await dbg();
    const toCelebrate = Math.max(0.05, 9.55 - preBell.finaleTime);
    await page.evaluate((s) => window.__newyear.debugAdvance(s), toCelebrate);
    d = await waitDbg((x) => x.phase === 'finale-celebrate' || x.phase === 'finale-scatter' || x.mode === 'free', 5000);
    const celebrateUi = await page.evaluate(() => ({
      phase: window.__newyear.getDebugState().phase,
      banner: document.querySelector('#newyear-banner').classList.contains('is-visible'),
      bannerYear: document.querySelector('#banner-year')?.textContent,
      bellName: window.__newyear.music.customBellName,
      climaxShots: window.__newyear.getDebugState().climaxShots,
      climaxPending: window.__newyear.getDebugState().climaxPending,
      burstsFired: window.__newyear.getDebugState().burstsFired,
    }));
    check('new year banner appears at final bell', celebrateUi.banner === true && celebrateUi.bannerYear === '2027', JSON.stringify(celebrateUi));
    check('zero second cues the full-screen 51-shot climax', celebrateUi.climaxShots === 51 && celebrateUi.climaxPending > 0, JSON.stringify(celebrateUi));
    await sleep(700);
    await shot('14-finale-celebrate-banner');
    // Do not fast-forward here: let the real show clock carry the rising
    // shells through their ascent and verify that they actually detonate.
    const climaxPeak = await waitDbg(
      (x) => x.burstsFired >= celebrateUi.burstsFired + 14 && x.climaxPending <= celebrateUi.climaxPending - 14,
      5500,
    );
    const climaxUi = await page.evaluate(() => {
      const d = window.__newyear.getDebugState();
      return { phase: d.phase, finaleTime: d.finaleTime, burstsFired: d.burstsFired, climaxPending: d.climaxPending, sparks: d.pyroStats.sparks, ribbons: d.pyroStats.ribbons };
    });
    check(
      'climax waves burst in real time across the sky',
      climaxUi.phase === 'finale-celebrate' && climaxUi.sparks > 1500 && climaxUi.burstsFired - celebrateUi.burstsFired >= 14 && climaxPeak.climaxPending <= celebrateUi.climaxPending - 14,
      JSON.stringify(climaxUi),
    );
    await shot('14b-finale-climax-bloom');
    // The six-second celebration must hold naturally, then scatter.
    d = await waitDbg((x) => x.phase === 'finale-scatter' || x.mode === 'free', 7500);
    const scatterUi = await page.evaluate(() => ({
      phase: window.__newyear.getDebugState().phase,
      finaleTime: window.__newyear.getDebugState().finaleTime,
      banner: document.querySelector('#newyear-banner').classList.contains('is-visible'),
      shimmer: window.__newyear.getDebugState().pyroStats.sparks,
    }));
    check(
      'celebration holds then scatters with the banner cleared',
      (d.phase === 'finale-scatter' || d.mode === 'free') && scatterUi.banner === false,
      JSON.stringify(scatterUi),
    );
    await shot('14c-finale-scatter');
    // finish timeline
    await page.evaluate(() => window.__newyear.debugAdvance(12));
    d = await waitDbg((x) => !x.timelineActive, 6000);
    check('show ends back into free mode', d.mode === 'free' && !d.timelineActive, JSON.stringify({ mode: d.mode, phase: d.phase }));
    await sleep(900);
    await shot('15-after-show-free');
  },

  async editor() {
    console.log('\n== layout editor ==');
    await shot('16-before-editor');
    await page.click('#btn-layout');
    await waitDbg((d) => d.editorActive && d.editorOpen, 5000);
    await sleep(600);
    await shot('17-editor-checker');
    const ed = await page.evaluate(() => ({
      name: document.querySelector('#editor-layer [data-name]')?.textContent,
      count: document.querySelectorAll('#editor-layer [data-film-index]').length,
      visible: document.querySelector('#editor-layer').classList.contains('is-open'),
    }));
    check('editor opens with filmstrip', ed.visible && ed.count === 4, JSON.stringify(ed));
    const edBox = await page.evaluate(() => {
      const r = document.querySelector('#editor-layer').getBoundingClientRect();
      const c = document.querySelector('.editor-card').getBoundingClientRect();
      const t = document.querySelector('.editor-top').getBoundingClientRect();
      return { left: r.left, right: r.right, cardWidth: c.width, cardHeight: c.height, topLeft: t.left, topRight: t.right, appScrollLeft: document.querySelector('#app').scrollLeft };
    });
    check(
      'editor chrome stays aligned to the viewport',
      Math.abs(edBox.left) < 1 && Math.abs(edBox.right - 1600) < 1 && edBox.cardWidth > 300 && edBox.cardHeight > 500 && edBox.topLeft >= 0 && edBox.topRight <= 1600 && edBox.appScrollLeft === 0,
      JSON.stringify(edBox),
    );
    let d = await dbg();
    let lookUi = await page.evaluate(() => {
      const card = document.querySelector('.editor-card');
      return {
        activePreset: document.querySelector('#editor-layer [data-look-preset].is-active')?.dataset.lookPreset ?? '',
        pressed: [...document.querySelectorAll('#editor-layer [data-look-preset]')].map((b) => `${b.dataset.lookPreset}:${b.getAttribute('aria-pressed')}`),
        cardScrollHeight: card?.scrollHeight ?? 0,
        cardClientHeight: card?.clientHeight ?? 0,
      };
    });
    check(
      'default photo look is the integrated night blend',
      Math.abs(d.photoBlend - 0.8) < 0.001 && Math.abs(d.photoWarmth - 0.65) < 0.001 && Math.abs(d.stagePhotoBlend - 0.8) < 0.001 && Math.abs(d.stagePhotoWarmth - 0.65) < 0.001 && lookUi.activePreset === 'integrated' && lookUi.pressed.join(',') === 'integrated:true,classic:false',
      JSON.stringify({ photoBlend: d.photoBlend, photoWarmth: d.photoWarmth, ...lookUi }),
    );
    check('editor card shows every new control without scrolling at 1600×900', lookUi.cardScrollHeight <= lookUi.cardClientHeight + 1, JSON.stringify(lookUi));
    // choose second photo, adjust sliders
    await page.locator('#editor-layer [data-film-index="1"]').click();
    await sleep(250);
    await page.evaluate(() => {
      const stroke = (key, value) => {
        const el = document.querySelector(`#editor-layer [data-key="${key}"]`);
        el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      stroke('scale', 1.35);
      stroke('offsetX', 0.12);
      stroke('offsetY', -0.08);
      stroke('rotation', 8);
      stroke('opacity', 0.8);
    });
    await sleep(300);
    d = await dbg();
    const layout = d.currentLayout;
    check('editor sliders update layout', d.editorIndex === 1 && layout && Math.abs(layout.scale - 1.35) < 0.01 && Math.abs(layout.offsetX - 0.12) < 0.01 && Math.abs(layout.rotation - (8 * Math.PI) / 180) < 0.01, JSON.stringify(layout));
    check('editor opacity applies', Math.abs(d.userOpacity - 0.8) < 0.01, `userOpacity=${d.userOpacity}`);
    // Night blend + warm colour sliders
    await page.evaluate(() => {
      const stroke = (key, value) => {
        const el = document.querySelector(`#editor-layer [data-key="${key}"]`);
        el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      stroke('blend', 0.45);
      stroke('warmth', 0.3);
    });
    await sleep(250);
    d = await dbg();
    const customUi = await page.evaluate(() => ({
      activePreset: document.querySelector('#editor-layer [data-look-preset].is-active')?.dataset.lookPreset ?? '',
      blendOut: document.querySelector('#editor-layer [data-out="blend"]')?.textContent,
      warmthOut: document.querySelector('#editor-layer [data-out="warmth"]')?.textContent,
    }));
    check(
      'blend + warmth sliders drive the shader and persist',
      Math.abs(d.photoBlend - 0.45) < 0.001 && Math.abs(d.photoWarmth - 0.3) < 0.001 && Math.abs(d.stagePhotoBlend - 0.45) < 0.001 && Math.abs(d.stagePhotoWarmth - 0.3) < 0.001 && Math.abs(d.settings.photoBlend - 0.45) < 0.001 && customUi.blendOut === '45%' && customUi.warmthOut === '30%' && customUi.activePreset === '',
      JSON.stringify({ photoBlend: d.photoBlend, photoWarmth: d.photoWarmth, ...customUi }),
    );
    await shot('17b-editor-custom-look');
    // One-click classic frame preset, keeping the chosen opacity
    await page.click('#editor-layer [data-look-preset="classic"]');
    d = await waitDbg((x) => Math.abs(x.photoBlend) < 0.001 && Math.abs(x.photoWarmth) < 0.001 && Math.abs(x.stagePhotoBlend) < 0.001, 4000);
    let presetUi = await page.evaluate(() => ({
      activePreset: document.querySelector('#editor-layer [data-look-preset].is-active')?.dataset.lookPreset ?? '',
      blendOut: document.querySelector('#editor-layer [data-out="blend"]')?.textContent,
      warmthOut: document.querySelector('#editor-layer [data-out="warmth"]')?.textContent,
    }));
    check(
      'classic preset restores the crisp frame while keeping opacity',
      d.photoBlend === 0 && d.photoWarmth === 0 && Math.abs(d.userOpacity - 0.8) < 0.001 && presetUi.activePreset === 'classic' && presetUi.blendOut === '0%' && presetUi.warmthOut === '0%',
      JSON.stringify({ userOpacity: d.userOpacity, ...presetUi }),
    );
    await shot('17c-editor-classic-look');
    // One-click integrated night preset
    await page.click('#editor-layer [data-look-preset="integrated"]');
    d = await waitDbg((x) => Math.abs(x.photoBlend - 0.8) < 0.001 && Math.abs(x.photoWarmth - 0.65) < 0.001 && Math.abs(x.stagePhotoWarmth - 0.65) < 0.001, 4000);
    presetUi = await page.evaluate(() => ({
      activePreset: document.querySelector('#editor-layer [data-look-preset].is-active')?.dataset.lookPreset ?? '',
      blendOut: document.querySelector('#editor-layer [data-out="blend"]')?.textContent,
      warmthOut: document.querySelector('#editor-layer [data-out="warmth"]')?.textContent,
    }));
    check(
      'integrated preset restores feathered night blending',
      d.photoBlend === 0.8 && d.photoWarmth === 0.65 && Math.abs(d.userOpacity - 0.8) < 0.001 && presetUi.activePreset === 'integrated' && presetUi.blendOut === '80%' && presetUi.warmthOut === '65%',
      JSON.stringify({ userOpacity: d.userOpacity, ...presetUi }),
    );
    await shot('17d-editor-integrated-look');
    // scene background + yaw
    await page.locator('#editor-layer [data-bg="scene"]').click();
    await page.evaluate(() => {
      const el = document.querySelector('#editor-layer [data-key="yaw"]');
      el.value = '22';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await waitDbg((x) => x.editorBgMode === 'scene' && Math.abs(x.editorYawDeg - 22) < 0.01, 5000);
    await sleep(800);
    await shot('18-editor-scene-yaw');
    check('editor background mode + yaw', (await dbg()).editorBgMode === 'scene');
    // drag the photo on stage should alter layout
    const before = (await dbg()).currentLayout;
    const stageBox = await page.locator('#scene-canvas').boundingBox();
    await page.mouse.move(stageBox.x + 800, stageBox.y + 450);
    await page.mouse.down();
    await page.mouse.move(stageBox.x + 880, stageBox.y + 500, { steps: 8 });
    await page.mouse.up();
    await sleep(350);
    const after = (await dbg()).currentLayout;
    check('dragging photo updates layout', before && after && (Math.abs(after.offsetX - before.offsetX) > 0.005 || Math.abs(after.offsetY - before.offsetY) > 0.005), `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
    await shot('19-editor-after-drag');
    // reset all & done
    await page.click('#editor-layer [data-reset-all]');
    await sleep(300);
    d = await dbg();
    lookUi = await page.evaluate(() => ({
      activePreset: document.querySelector('#editor-layer [data-look-preset].is-active')?.dataset.lookPreset ?? '',
    }));
    check('reset all photos restores default layout and night look', d.currentLayout && Math.abs(d.currentLayout.scale - 1) < 0.001 && Math.abs(d.currentLayout.offsetX) < 0.001 && Math.abs(d.userOpacity - 1) < 0.001 && Math.abs(d.photoBlend - 0.8) < 0.001 && Math.abs(d.photoWarmth - 0.65) < 0.001 && lookUi.activePreset === 'integrated', JSON.stringify({ layout: d.currentLayout, look: d.photoLook, ...lookUi }));
    await page.click('#editor-layer [data-done]');
    await waitDbg((x) => !x.editorActive && !x.editorOpen, 5000);
    check('editor closes cleanly', !(await dbg()).editorOpen);
    await sleep(500);
    await shot('20-after-editor');
  },

  async gesture() {
    console.log('\n== gesture (fake camera) ==');
    await openPanel('gesture');
    await sleep(500);
    await shot('21-gesture-idle');
    const btn = page.locator('.gesture-view [data-start]');
    check('gesture start button enabled', await btn.isEnabled());
    await btn.click();
    // Either camera+model start, or a graceful fallback message (headless machine without camera).
    let running = false;
    let status = '';
    try {
      await waitDbg((x) => x.gestureRunning, 30000);
      running = true;
    } catch {
      running = false;
    }
    await sleep(800);
    status = (await page.locator('.gesture-status').textContent()) || '';
    if (running) {
      check('gesture engine starts with fake camera', true, status.trim());
      const gv = await page.evaluate(() => {
        const v = document.querySelector('.gesture-video');
        const c = document.querySelector('.gesture-canvas');
        const ctx = c.getContext('2d');
        const data = ctx.getImageData(0, 0, c.width, c.height).data;
        let nonzero = 0;
        for (let i = 3; i < data.length; i += 40) if (data[i] > 0) nonzero++;
        return { readyState: v.readyState, vw: v.videoWidth, vh: v.videoHeight, canvasPainted: nonzero, pose: document.querySelector('[data-pose]')?.textContent };
      });
      check('camera preview painted to canvas', gv.readyState >= 2 && gv.vw > 0 && gv.canvasPainted > 0, JSON.stringify(gv));
      await sleep(1200);
      await shot('22-gesture-running');
      await page.locator('.gesture-view [data-stop]').click();
      await waitDbg((x) => !x.gestureRunning, 8000);
      check('gesture stop releases engine', true);
      const stopStatus = (await page.locator('.gesture-status').textContent()) || '';
      check('gesture stop updates status', stopStatus.length > 0, stopStatus.trim());
      await sleep(300);
      await shot('23-gesture-stopped');
    } else {
      check('gesture falls back gracefully when camera/model unavailable', /失败|不可用|未检测|拒绝|error|failed/i.test(status), status.trim());
      await shot('22-gesture-fallback');
    }
    await closePanel();
  },
};

try {
  for (const [name, fn] of Object.entries(steps)) {
    if (only.length && !only.includes(name)) continue;
    await fn();
  }
} catch (err) {
  failed++;
  console.error('\nFATAL STEP ERROR:', err.stack || err.message);
  await shot('fatal').catch(() => {});
}

const cleanErrors = consoleErrors.filter((e) => !/GL Driver Message|GPU stall/i.test(e));
check('no browser console errors', cleanErrors.length === 0, cleanErrors.slice(0, 5).join(' | '));
check('no uncaught page errors', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));

console.log(`\n===== E2E SUMMARY: ${results.filter((r) => r.ok).length}/${results.length} checks passed, ${failed} failed =====`);
await browser.close();
process.exit(failed > 0 ? 1 : 0);
