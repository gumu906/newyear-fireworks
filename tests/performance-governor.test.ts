import { describe, expect, it } from 'vitest';
import { PERF_PROFILES, PerformanceGovernor } from '../src/render/PerformanceGovernor';

function feed(g: PerformanceGovernor, frames: number, ms: number): void {
  for (let i = 0; i < frames; i++) g.recordFrame(ms);
}

describe('PerformanceGovernor', () => {
  it('starts on auto/high with clear 80k particle budget and full render scale', () => {
    const g = new PerformanceGovernor();
    const s = g.getSnapshot();
    expect(s.setting).toBe('auto');
    expect(s.level).toBe('high');
    expect(s.profile.maxParticles).toBe(80_000);
    expect(s.profile.renderScale).toBe(1);
    expect(s.frameCap).toBe('auto');
  });

  it('downgrades one level per two slow windows, keeping main render scale until the last step', () => {
    const g = new PerformanceGovernor();
    feed(g, 24, 40);
    expect(g.getSnapshot().level).toBe('high');
    feed(g, 24, 40);
    expect(g.getSnapshot().level).toBe('medium');
    expect(g.getProfile().renderScale).toBe(1);
    expect(g.getProfile().maxParticles).toBe(45_000);

    feed(g, 24, 40);
    expect(g.getSnapshot().level).toBe('medium');
    feed(g, 24, 40);
    expect(g.getSnapshot().level).toBe('low');
    expect(g.getProfile().maxParticles).toBe(22_000);
    expect(g.getProfile().renderScale).toBeLessThan(1);
  });

  it('never downgrades below low and consumes the change notification once', () => {
    const g = new PerformanceGovernor();
    g.consumeChange();
    feed(g, 24 * 12, 40);
    expect(g.getSnapshot().level).toBe('low');
    expect(g.consumeChange()).toBe(true);
    expect(g.consumeChange()).toBe(false);
  });

  it('manual quality locks the profile regardless of frame times', () => {
    const g = new PerformanceGovernor();
    g.setQuality('high');
    g.consumeChange();
    feed(g, 24 * 10, 45);
    expect(g.getSnapshot().level).toBe('high');
    expect(g.consumeChange()).toBe(false);
    g.setQuality('medium');
    expect(g.getProfile().maxParticles).toBe(45_000);
  });

  it('requires six consecutive fast windows to upgrade and resets on neutral frames', () => {
    const g = new PerformanceGovernor();
    feed(g, 24 * 4, 40);
    expect(g.getSnapshot().level).toBe('low');
    g.consumeChange();
    feed(g, 24 * 5, 8);
    expect(g.getSnapshot().level).toBe('low');
    feed(g, 24, 25); // neutral resets fast streak
    feed(g, 24 * 5, 8);
    expect(g.getSnapshot().level).toBe('low');
    feed(g, 24, 8); // sixth consecutive fast window
    expect(g.getSnapshot().level).toBe('medium');
    expect(g.getProfile().renderScale).toBe(1);
    feed(g, 24 * 6, 8);
    expect(g.getSnapshot().level).toBe('high');
  });

  it('drops a tier after a single severely slow window below ~22 fps', () => {
    const g = new PerformanceGovernor();
    feed(g, 24, 50);
    expect(g.getSnapshot().level).toBe('medium');
    feed(g, 24, 50);
    expect(g.getSnapshot().level).toBe('low');
  });

  it('treats 60 Hz vsync frames as fast enough to recover quality', () => {
    const g = new PerformanceGovernor();
    feed(g, 24 * 4, 40);
    expect(g.getSnapshot().level).toBe('low');
    feed(g, 24 * 6, 16.7);
    expect(g.getSnapshot().level).toBe('medium');
    feed(g, 24 * 6, 16.7);
    expect(g.getSnapshot().level).toBe('high');
  });

  it('keeps high quality when the GPU holds ~35 fps instead of downgrading to chase 60', () => {
    const g = new PerformanceGovernor();
    feed(g, 24 * 6, 29);
    expect(g.getSnapshot().level).toBe('high');
    g.setQuality('auto');
    expect(g.getSnapshot().level).toBe('high');
  });

  it('orders the quality profiles by cost and keeps clarity above bloom', () => {
    const hi = PERF_PROFILES.high;
    const mid = PERF_PROFILES.medium;
    const low = PERF_PROFILES.low;
    expect(hi.maxParticles).toBeGreaterThan(mid.maxParticles);
    expect(mid.maxParticles).toBeGreaterThan(low.maxParticles);
    expect(hi.reflectionScale).toBeGreaterThan(mid.reflectionScale);
    expect(mid.reflectionScale).toBeGreaterThan(low.reflectionScale);
    expect(hi.reflectionInterval).toBeLessThan(mid.reflectionInterval);
    expect(mid.reflectionInterval).toBeLessThan(low.reflectionInterval);
    expect(hi.bloomScale).toBeGreaterThan(mid.bloomScale);
    expect(mid.bloomScale).toBeGreaterThan(low.bloomScale);
    expect(hi.renderScale).toBe(1);
    expect(mid.renderScale).toBe(1);
    expect(low.renderScale).toBeGreaterThanOrEqual(0.85);
    expect(hi.smokeScale).toBeGreaterThan(low.smokeScale);
  });

  it('paces fixed caps and never skips in auto mode', () => {
    const g = new PerformanceGovernor();
    expect(g.shouldRender(0)).toBe(true);
    expect(g.shouldRender(5)).toBe(true);
    g.setFrameCap(60);
    expect(g.shouldRender(100)).toBe(true);
    expect(g.shouldRender(108)).toBe(false);
    expect(g.shouldRender(118)).toBe(true);
    expect(g.shouldRender(126)).toBe(false);
    expect(g.shouldRender(135)).toBe(true);
    g.setFrameCap(120);
    expect(g.shouldRender(140)).toBe(true);
    expect(g.shouldRender(144)).toBe(false);
    expect(g.shouldRender(149)).toBe(true);
  });

  it('ignores invalid frame deltas', () => {
    const g = new PerformanceGovernor();
    feed(g, 100, 0);
    feed(g, 100, Number.NaN);
    feed(g, 100, 5000);
    expect(g.getSnapshot().level).toBe('high');
    expect(g.getSnapshot().windowFrames).toBe(0);
  });
});
