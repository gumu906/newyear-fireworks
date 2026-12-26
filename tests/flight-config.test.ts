import { describe, expect, it } from 'vitest';
import {
  normalizeFlightQuality,
  normalizeFrameCap,
} from '../src/flight/flightConfig';

describe('flight preferences normalisation', () => {
  it('accepts every quality tier plus auto and falls back to auto for junk', () => {
    expect(normalizeFlightQuality('auto')).toBe('auto');
    expect(normalizeFlightQuality('high')).toBe('high');
    expect(normalizeFlightQuality('medium')).toBe('medium');
    expect(normalizeFlightQuality('low')).toBe('low');
    expect(normalizeFlightQuality('ultra')).toBe('auto');
    expect(normalizeFlightQuality(undefined)).toBe('auto');
  });

  it('accepts auto and the 30–144 fps caps, falling back to auto otherwise', () => {
    expect(normalizeFrameCap('auto')).toBe('auto');
    for (const cap of [30, 60, 90, 120, 144] as const) {
      expect(normalizeFrameCap(cap)).toBe(cap);
    }
    expect(normalizeFrameCap(75)).toBe('auto');
    expect(normalizeFrameCap('60')).toBe('auto');
    expect(normalizeFrameCap(0)).toBe('auto');
    expect(normalizeFrameCap(Number.NaN)).toBe('auto');
    expect(normalizeFrameCap(undefined)).toBe('auto');
  });
});
