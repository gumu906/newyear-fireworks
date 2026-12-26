import { describe, expect, it } from 'vitest';
import { NewYearTimeline, TIMELINE, computeCountdownTarget, type TimelineEvent } from '../src/core/timeline';
import { findActiveLineIndex, mergeBilingual, parseLrc, parseLrcFiles } from '../src/lyrics/LrcParser';
import { DEFAULT_SETTINGS, loadSettings, normalizeSettings, saveSettings } from '../src/core/settings';

function runTimeline(tl: NewYearTimeline, seconds: number, dt = 0.05): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) events.push(...tl.update(dt));
  return events;
}

describe('NewYearTimeline', () => {
  it('walks intro → middle → finale → free and emits every cue exactly once', () => {
    const tl = new NewYearTimeline(4);
    tl.startIntro(4);
    expect(tl.middleDuration).toBe(4);

    const intro = runTimeline(tl, 6.4);
    expect(intro.map((e) => e.type)).toEqual(['intro-scatter', 'middle-start']);
    expect(tl.mode).toBe('middle');

    const middle = runTimeline(tl, 4.1);
    expect(middle).toHaveLength(0);
    expect(tl.mode).toBe('finale');

    const finale = runTimeline(tl, 17.2);
    const types = finale.map((e) => e.type);
    expect(types.filter((t) => t === 'bell')).toHaveLength(TIMELINE.BELL_COUNT);
    expect(finale.filter((e) => e.type === 'bell').map((e) => e.bellIndex)).toEqual([0, 1, 2, 3, 4]);
    expect(types.filter((t) => t === 'morph-start')).toHaveLength(1);
    expect(types.filter((t) => t === 'new-year')).toHaveLength(1);
    expect(types.filter((t) => t === 'finale-scatter')).toHaveLength(1);
    expect(types.filter((t) => t === 'show-end')).toHaveLength(1);
    expect(types.indexOf('morph-start')).toBeLessThan(types.indexOf('new-year'));
    expect(types.indexOf('new-year')).toBeLessThan(types.indexOf('finale-scatter'));
    expect(tl.mode).toBe('free');
  });

  it('handles a single large frame jump without losing the final cues', () => {
    const tl = new NewYearTimeline(2);
    tl.startFinale();
    const events = tl.update(20);
    const types = events.map((e) => e.type);
    expect(types.filter((t) => t === 'bell')).toHaveLength(5);
    expect(types).toContain('new-year');
    expect(types).toContain('show-end');
    expect(tl.mode).toBe('free');
    expect(tl.getSnapshot().inFreeShow).toBe(true);
  });

  it('reports deterministic progress values for each intro phase', () => {
    const tl = new NewYearTimeline(30);
    tl.startIntro(30);
    tl.update(1.5);
    let snap = tl.getSnapshot();
    expect(snap.phase).toBe('intro-converge');
    expect(snap.gatherProgress).toBeCloseTo(0.5, 5);

    tl.update(TIMELINE.INTRO_CONVERGE - 1.5);
    expect(tl.getSnapshot().phase).toBe('intro-hold');
    expect(tl.getSnapshot().gatherProgress).toBe(1);

    tl.update(TIMELINE.INTRO_HOLD + 0.1);
    snap = tl.getSnapshot();
    expect(snap.phase).toBe('intro-scatter');
    expect(snap.scatterProgress).toBeGreaterThan(0);
    expect(snap.active).toBe(true);
  });

  it('gathers and morphs during the bell ritual and dims before the bell', () => {
    const tl = new NewYearTimeline(10);
    tl.startFinale();
    tl.update(TIMELINE.FINALE_DUCK - 0.01);
    let snap = tl.getSnapshot();
    expect(snap.phase).toBe('finale-duck');
    expect(snap.dim).toBeGreaterThan(0.8);

    tl.update(1.0);
    snap = tl.getSnapshot();
    expect(snap.phase).toBe('finale-bells');
    expect(snap.gatherProgress).toBeGreaterThan(0);

    tl.update(TIMELINE.MORPH_START - 1.0 + 0.3);
    snap = tl.getSnapshot();
    expect(snap.morphProgress).toBeGreaterThan(0);
    expect(snap.morphProgress).toBeLessThan(1);

    tl.update(TIMELINE.BELL_FINAL_OFFSET - TIMELINE.MORPH_START + 0.01);
    snap = tl.getSnapshot();
    expect(snap.phase).toBe('finale-celebrate');
    expect(snap.morphProgress).toBe(1);
    expect(snap.celebrateProgress).toBeGreaterThanOrEqual(0);
  });

  it('ignores updates while free and can reset mid-show', () => {
    const tl = new NewYearTimeline(10);
    expect(tl.update(1)).toEqual([]);
    tl.startIntro(10);
    tl.update(2);
    tl.reset();
    expect(tl.mode).toBe('free');
    expect(tl.getSnapshot().active).toBe(false);
    expect(tl.getSnapshot().gatherProgress).toBe(0);
  });
});

describe('computeCountdownTarget', () => {
  const nowMs = new Date(2026, 11, 26, 12, 0, 0).getTime();

  it('anchors a future target year to local midnight on Jan 1', () => {
    const target = computeCountdownTarget('2027', nowMs);
    expect(target.adjusted).toBe(false);
    expect(target.year).toBe(2027);
    expect(target.targetMs).toBe(new Date(2027, 0, 1, 0, 0, 0, 0).getTime());
  });

  it('extracts the year from labels that wrap extra text', () => {
    const target = computeCountdownTarget('迎接 2028 新年', nowMs);
    expect(target.year).toBe(2028);
    expect(target.adjusted).toBe(false);
  });

  it('rolls a past year forward to the next January 1', () => {
    const target = computeCountdownTarget('2020', nowMs);
    expect(target.adjusted).toBe(true);
    expect(target.year).toBe(2027);
    expect(target.targetMs).toBeGreaterThan(nowMs);
  });

  it('falls back to next year for labels without four digits', () => {
    const target = computeCountdownTarget('新年', nowMs);
    expect(target.adjusted).toBe(true);
    expect(target.year).toBe(2027);
  });
});

describe('LrcParser', () => {
  it('parses metadata, fractional timestamps, offset and enhanced word tags', () => {
    const parsed = parseLrc(
      [
        '\uFEFF[ti:New Year Dream]',
        '[ar:Bai]',
        '[offset:500]',
        '[00:01.5] <00:01.50>第一句 <00:02.00>后半',
        '[00:04.250]Second line',
        '[00:06.00]Third line',
      ].join('\r\n'),
    );
    expect(parsed.meta).toEqual({ ti: 'New Year Dream', ar: 'Bai', offset: '500' });
    expect(parsed.offsetMs).toBe(500);
    expect(parsed.lines.map((l) => l.text)).toEqual(['第一句 后半', 'Second line', 'Third line']);
    expect(parsed.lines.map((l) => l.time)).toEqual([1.0, 3.75, 5.5]);
  });

  it('clamps negative shifted timestamps to zero and keeps multiple timestamps per line', () => {
    const parsed = parseLrc('[offset:1000]\n[00:01.00][00:05.00]Chorus\n[00:03.00]Verse');
    expect(parsed.lines).toEqual([
      { time: 0, text: 'Chorus' },
      { time: 2, text: 'Verse' },
      { time: 4, text: 'Chorus' },
    ]);
  });

  it('pairs two consecutive lines that share a timestamp into text + translation', () => {
    const parsed = parseLrc('[00:02.00]第一条\n[00:02.00]First line\n[00:05.50]第二条\n[00:05.50]Second line');
    expect(parsed.lines).toEqual([
      { time: 2, text: '第一条', translation: 'First line' },
      { time: 5.5, text: '第二条', translation: 'Second line' },
    ]);
  });

  it('drops empty lyric lines, blank input and unparseable text', () => {
    expect(parseLrc('')).toEqual({ lines: [], meta: {}, offsetMs: 0 });
    expect(parseLrc('[ti:X]\nplain text\n[00:03.00]\n')).toEqual({ lines: [], meta: { ti: 'X' }, offsetMs: 0 });
  });

  it('merges separate primary and translation LRC files by nearest timestamp', () => {
    const primary = parseLrc('[00:01.00]中文一\n[00:04.00]中文二\n[00:08.00]中文三').lines;
    const translation = parseLrc('[00:01.05]English one\n[00:03.90]English two\n[00:12.00]Too far').lines;
    expect(mergeBilingual(primary, translation)).toEqual([
      { time: 1, text: '中文一', translation: 'English one' },
      { time: 4, text: '中文二', translation: 'English two' },
      { time: 8, text: '中文三' },
    ]);

    const combined = parseLrcFiles([
      '[00:01.00]中文一\n[00:04.00]中文二',
      '[00:01.00]English one\n[00:04.00]English two',
    ]);
    expect(combined.lines).toEqual([
      { time: 1, text: '中文一', translation: 'English one' },
      { time: 4, text: '中文二', translation: 'English two' },
    ]);
  });

  it('keeps translations that already exist in the primary file', () => {
    const already = parseLrc('[00:01.00]中文一\n[00:01.00]English one\n[00:05.00]中文二').lines;
    const other = parseLrc('[00:01.00]Wrong\n[00:05.10]English two').lines;
    const merged = mergeBilingual(already, other);
    expect(merged[0].translation).toBe('English one');
    expect(merged[1].translation).toBe('English two');
    expect(parseLrcFiles([])).toEqual({ lines: [], meta: {} });
  });

  it('finds the active lyric line with lead time and time boundaries', () => {
    const lines = [
      { time: 1, text: 'a' },
      { time: 3, text: 'b' },
      { time: 5, text: 'c' },
    ];
    expect(findActiveLineIndex(lines, 0)).toBe(-1);
    expect(findActiveLineIndex(lines, 0.5)).toBe(-1);
    expect(findActiveLineIndex(lines, 0.9)).toBe(0);
    expect(findActiveLineIndex(lines, 1)).toBe(0);
    expect(findActiveLineIndex(lines, 2.8)).toBe(0);
    expect(findActiveLineIndex(lines, 2.9)).toBe(1);
    expect(findActiveLineIndex(lines, 100)).toBe(2);
    expect(findActiveLineIndex([], 1)).toBe(-1);
    expect(findActiveLineIndex(lines, 2.4, 0)).toBe(0);
  });
});

describe('settings', () => {
  it('returns defaults for null, undefined and empty input', () => {
    expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings({})).toEqual(DEFAULT_SETTINGS);
  });

  it('clamps numeric fields and rounds middleDuration', () => {
    const s = normalizeSettings({
      density: 99,
      gestureSensitivity: 0.01,
      viewSpeed: 5,
      beatSensitivity: 0.2,
      photoInterval: 0.1,
      idlePhotoInterval: 99,
      middleDuration: 12.6,
      volume: -3,
    });
    expect(s.density).toBe(1.6);
    expect(s.gestureSensitivity).toBe(0.5);
    expect(s.viewSpeed).toBe(2);
    expect(s.beatSensitivity).toBe(0.5);
    expect(s.photoInterval).toBe(1.5);
    expect(s.idlePhotoInterval).toBe(12);
    expect(s.middleDuration).toBe(13);
    expect(s.volume).toBe(0);

    expect(normalizeSettings({ density: 'not-a-number' as unknown as number, middleDuration: 9999 }).middleDuration).toBe(600);
    expect(normalizeSettings({ middleDuration: 1 }).middleDuration).toBe(10);
  });

  it('falls back for invalid enums and booleans, but accepts valid ones', () => {
    expect(normalizeSettings({ transition: 'explode' as never, triggerMode: 'later' as never })).toMatchObject({
      transition: 'random',
      triggerMode: 'ritual',
      autoRotate: true,
    });
    expect(normalizeSettings({ transition: 'dissolve', triggerMode: 'countdown', autoRotate: false })).toMatchObject({
      transition: 'dissolve',
      triggerMode: 'countdown',
      autoRotate: false,
    });
  });

  it('trims and bounds year and file-name fields', () => {
    const s = normalizeSettings({ startYear: '  2025  ', targetYear: '', lrcName: 123 as never, bellName: 'x'.repeat(300) });
    expect(s.startYear).toBe('2025');
    expect(s.targetYear).toBe(DEFAULT_SETTINGS.targetYear);
    expect(s.lrcName).toBe('');
    expect(s.bellName).toHaveLength(120);
  });

  it('round-trips through storage and tolerates corrupted storage', () => {
    const memory = new Map<string, string>();
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => void memory.set(key, value),
    };
    saveSettings({ ...DEFAULT_SETTINGS, volume: 0.25, triggerMode: 'countdown' }, storage);
    expect(loadSettings(storage)).toMatchObject({ volume: 0.25, triggerMode: 'countdown' });
    memory.set('newyear-fireworks-settings-v1', '{broken');
    expect(loadSettings(storage)).toEqual(DEFAULT_SETTINGS);
    expect(loadSettings({ getItem: () => null })).toEqual(DEFAULT_SETTINGS);
  });
});
