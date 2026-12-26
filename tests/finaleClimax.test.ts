import { describe, expect, it } from 'vitest';
import { TIMELINE } from '../src/core/timeline';
import {
  FINALE_CLIMAX_LAST_LAUNCH_AT,
  FINALE_CLIMAX_SHOTS,
  FINALE_ZERO_SHOTS,
} from '../src/pyro/FinaleClimax';
import {
  SHELL_CATALOG,
  isPaletteName,
  isShellType,
} from '../src/pyro/FireworkCatalog';

describe('FinaleClimax', () => {
  const shells = FINALE_CLIMAX_SHOTS.filter((shot) => shot.mode === 'shell');
  const arrivals = shells.map((shot) => shot.at + (shot.travel ?? 0));

  it('opens at zero with a full-sky instant bloom across colors and heights', () => {
    expect(FINALE_ZERO_SHOTS.length).toBeGreaterThanOrEqual(14);
    expect(FINALE_ZERO_SHOTS.every((shot) => shot.at === 0 && shot.mode === 'burst')).toBe(true);

    const xs = FINALE_ZERO_SHOTS.map((shot) => shot.x);
    const ys = FINALE_ZERO_SHOTS.map((shot) => shot.y);
    expect(Math.min(...xs)).toBeLessThanOrEqual(-0.8);
    expect(Math.max(...xs)).toBeGreaterThanOrEqual(0.8);
    expect(Math.min(...ys)).toBeLessThanOrEqual(0.15);
    expect(Math.max(...ys)).toBeGreaterThanOrEqual(0.7);

    for (const [from, to] of [[-0.9, -0.6], [-0.6, -0.1], [-0.1, 0.1], [0.1, 0.6], [0.6, 0.9]]) {
      expect(
        FINALE_ZERO_SHOTS.some((shot) => shot.x >= from && shot.x <= to && shot.scale >= 1.2),
        `zero wave misses horizontal band ${from}..${to}`,
      ).toBe(true);
    }
    for (const [from, to] of [[0, 0.3], [0.3, 0.58], [0.58, 0.8]]) {
      expect(
        FINALE_ZERO_SHOTS.some((shot) => shot.y >= from && shot.y <= to),
        `zero wave misses vertical band ${from}..${to}`,
      ).toBe(true);
    }
    expect(new Set(FINALE_ZERO_SHOTS.map((shot) => shot.palette)).size).toBeGreaterThanOrEqual(6);
    expect(new Set(FINALE_ZERO_SHOTS.map((shot) => shot.kind)).size).toBeGreaterThanOrEqual(4);
  });

  it('keeps layering shells through four waves before relaxing into willows', () => {
    expect(shells.length).toBeGreaterThanOrEqual(30);
    expect(arrivals.filter((t) => t >= 0.9 && t <= 1.5).length).toBeGreaterThanOrEqual(8);
    expect(arrivals.filter((t) => t > 1.5 && t <= 2.5).length).toBeGreaterThanOrEqual(8);
    expect(arrivals.filter((t) => t > 2.5 && t <= 3.3).length).toBeGreaterThanOrEqual(8);
    expect(arrivals.filter((t) => t > 3.3).length).toBeGreaterThanOrEqual(5);
    expect(shells.filter((shot) => shot.kind === 'willow' || shot.kind === 'kamuro').length).toBeGreaterThanOrEqual(6);

    // Launch peaks for the first half, then stops so the afterglow can hand over to free play.
    expect(FINALE_CLIMAX_LAST_LAUNCH_AT).toBeGreaterThan(2.2);
    expect(FINALE_CLIMAX_LAST_LAUNCH_AT).toBeLessThanOrEqual(TIMELINE.CELEBRATE_HOLD / 2);
    expect(arrivals.filter((t) => t <= 1.5).length).toBeGreaterThanOrEqual(
      arrivals.filter((t) => t > 2.5 && t <= 3.3).length,
    );

    // Every ember is gone (or nearly gone) when the free night returns.
    const lastEmber = Math.max(
      ...shells.map((shot) => shot.at + (shot.travel ?? 0) + SHELL_CATALOG[shot.kind].life),
    );
    expect(lastEmber).toBeLessThanOrEqual(
      TIMELINE.CELEBRATE_HOLD + TIMELINE.FINALE_SCATTER + 0.15,
    );
    expect(lastEmber).toBeGreaterThan(TIMELINE.CELEBRATE_HOLD);

    // Enough sparks to fill the sky, but trimmed so overlapping blooms keep
    // their shapes instead of washing the whole frame towards white.
    const weightedSparks = FINALE_CLIMAX_SHOTS.reduce(
      (sum, shot) => sum + SHELL_CATALOG[shot.kind].count * shot.countScale,
      0,
    );
    expect(weightedSparks).toBeGreaterThan(7000);
    expect(weightedSparks).toBeLessThanOrEqual(8300);
  });

  it('uses only valid in-frame cues and real shell / palette ids', () => {
    expect(FINALE_ZERO_SHOTS).toEqual(
      FINALE_CLIMAX_SHOTS.filter((shot) => shot.mode === 'burst'),
    );
    for (const shot of FINALE_CLIMAX_SHOTS) {
      expect(Number.isFinite(shot.at) && shot.at >= 0).toBe(true);
      expect(shot.x).toBeGreaterThanOrEqual(-0.9);
      expect(shot.x).toBeLessThanOrEqual(0.9);
      expect(shot.y).toBeGreaterThanOrEqual(0.04);
      expect(shot.y).toBeLessThanOrEqual(0.82);
      expect(shot.scale).toBeGreaterThanOrEqual(0.85);
      expect(shot.scale).toBeLessThanOrEqual(1.65);
      expect(shot.countScale).toBeGreaterThanOrEqual(0.45);
      expect(shot.countScale).toBeLessThanOrEqual(0.9);
      expect(isShellType(shot.kind)).toBe(true);
      expect(isPaletteName(shot.palette)).toBe(true);
      expect(shot.distance).toBeGreaterThanOrEqual(70);
      expect(shot.distance).toBeLessThanOrEqual(95);
      if (shot.mode === 'burst') {
        expect(shot.travel).toBeUndefined();
      } else {
        expect(shot.travel).toBeGreaterThanOrEqual(0.9);
        expect(shot.travel).toBeLessThanOrEqual(1.4);
      }
    }
  });

  it('matches the extended celebration and hand-off windows', () => {
    expect(TIMELINE.CELEBRATE_HOLD).toBeGreaterThanOrEqual(6);
    expect(TIMELINE.FINALE_SCATTER).toBeGreaterThanOrEqual(1.4);
    expect(TIMELINE.FINALE_TOTAL).toBe(
      TIMELINE.FINALE_DUCK
      + TIMELINE.BELL_FINAL_OFFSET
      + TIMELINE.CELEBRATE_HOLD
      + TIMELINE.FINALE_SCATTER,
    );
  });
});
