import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, loadSettings, normalizeSettings, saveSettings } from '../src/core/settings';
import {
  CLASSIC_PHOTO_LOOK,
  DEFAULT_PHOTO_LOOK,
  isClassicPhotoLook,
  isIntegratedPhotoLook,
  normalizePhotoLook,
  photoLookPreset,
} from '../src/media/photoLook';

describe('photoLook', () => {
  it('fills defaults for empty or missing records', () => {
    expect(normalizePhotoLook(null)).toEqual(DEFAULT_PHOTO_LOOK);
    expect(normalizePhotoLook(undefined)).toEqual(DEFAULT_PHOTO_LOOK);
    expect(normalizePhotoLook({})).toEqual(DEFAULT_PHOTO_LOOK);
  });

  it('clamps every field and falls back for non-numeric input', () => {
    expect(normalizePhotoLook({ opacity: 0, blend: -3, warmth: 4 })).toEqual({
      opacity: 0.15,
      blend: 0,
      warmth: 1,
    });
    expect(normalizePhotoLook({ opacity: 9, blend: 2.5, warmth: -0.1 })).toEqual({
      opacity: 1,
      blend: 1,
      warmth: 0,
    });
    expect(
      normalizePhotoLook({ opacity: 'broken' as unknown as number, blend: Number.NaN, warmth: '0.3' as unknown as number }),
    ).toEqual({ opacity: 1, blend: DEFAULT_PHOTO_LOOK.blend, warmth: 0.3 });
  });

  it('returns independent preset copies', () => {
    const integrated = photoLookPreset('integrated');
    const classic = photoLookPreset('classic');
    expect(integrated).toEqual(DEFAULT_PHOTO_LOOK);
    expect(classic).toEqual(CLASSIC_PHOTO_LOOK);
    integrated.blend = 0.1;
    expect(DEFAULT_PHOTO_LOOK.blend).toBe(0.8);
  });

  it('recognises the style presets independently of overall opacity', () => {
    expect(isIntegratedPhotoLook({ opacity: 0.4, blend: 0.8, warmth: 0.65 })).toBe(true);
    expect(isIntegratedPhotoLook({ opacity: 0.4, blend: 0.7, warmth: 0.65 })).toBe(false);
    expect(isClassicPhotoLook({ opacity: 0.4, blend: 0, warmth: 0 })).toBe(true);
    expect(isClassicPhotoLook({ opacity: 1, blend: 0.02, warmth: 0 })).toBe(false);
  });
});

describe('settings photo look', () => {
  it('defaults to the integrated night look', () => {
    expect(DEFAULT_SETTINGS).toMatchObject({
      photoOpacity: 1,
      photoBlend: 0.8,
      photoWarmth: 0.65,
    });
  });

  it('clamps stored photo look fields independently', () => {
    const s = normalizeSettings({
      photoOpacity: 0.01,
      photoBlend: 3,
      photoWarmth: -1,
    });
    expect(s.photoOpacity).toBe(0.15);
    expect(s.photoBlend).toBe(1);
    expect(s.photoWarmth).toBe(0);
    expect(normalizeSettings({ photoBlend: 'bad' as unknown as number }).photoBlend).toBe(0.8);
  });

  it('round-trips the photo look through storage', () => {
    const memory = new Map<string, string>();
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => void memory.set(key, value),
    };
    saveSettings({ ...DEFAULT_SETTINGS, photoOpacity: 0.72, photoBlend: 0.35, photoWarmth: 0.2 }, storage);
    const loaded = loadSettings(storage);
    expect(loaded.photoOpacity).toBe(0.72);
    expect(loaded.photoBlend).toBe(0.35);
    expect(loaded.photoWarmth).toBe(0.2);
  });

  it('migrates older stored settings that have no photo look fields', () => {
    const memory = new Map<string, string>();
    const storage = {
      getItem: () => JSON.stringify({ volume: 0.4, transition: 'zoom' }),
      setItem: (key: string, value: string) => void memory.set(key, value),
    };
    const loaded = loadSettings(storage);
    expect(loaded.volume).toBe(0.4);
    expect(loaded.transition).toBe('zoom');
    expect(loaded.photoOpacity).toBe(1);
    expect(loaded.photoBlend).toBe(0.8);
    expect(loaded.photoWarmth).toBe(0.65);
  });
});
