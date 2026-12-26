import { clamp } from '../core/math';

/**
 * Global presentation controls for the photo layer. These never modify the
 * original image; they only decide how the memory is lit and blended into the
 * harbour night.
 */
export interface PhotoLookState {
  /** Overall opacity of the photo layer, 0.15..1. */
  opacity: number;
  /** Night-scene integration: feathered edges, translucency and light wrap, 0..1. */
  blend: number;
  /** Warm firework / lantern colour wash, 0..1. */
  warmth: number;
}

export type PhotoLookPreset = 'integrated' | 'classic';

/** The default "melted into the night" look. */
export const DEFAULT_PHOTO_LOOK: PhotoLookState = { opacity: 1, blend: 0.8, warmth: 0.65 };

/** The original crisp rounded card, kept as a one-click fallback. */
export const CLASSIC_PHOTO_LOOK: PhotoLookState = { opacity: 1, blend: 0, warmth: 0 };

function bounded(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? clamp(n, min, max) : fallback;
}

/** Accepts partial or corrupted records and always returns a complete, bounded look. */
export function normalizePhotoLook(input?: Partial<PhotoLookState> | null): PhotoLookState {
  const d = DEFAULT_PHOTO_LOOK;
  const s = input ?? {};
  return {
    opacity: bounded(s.opacity, d.opacity, 0.15, 1),
    blend: bounded(s.blend, d.blend, 0, 1),
    warmth: bounded(s.warmth, d.warmth, 0, 1),
  };
}

export function photoLookPreset(preset: PhotoLookPreset): PhotoLookState {
  return preset === 'classic' ? { ...CLASSIC_PHOTO_LOOK } : { ...DEFAULT_PHOTO_LOOK };
}

export function isClassicPhotoLook(look: PhotoLookState): boolean {
  return look.blend <= 0.001 && look.warmth <= 0.001;
}

export function isIntegratedPhotoLook(look: PhotoLookState): boolean {
  return (
    Math.abs(look.blend - DEFAULT_PHOTO_LOOK.blend) < 0.02 &&
    Math.abs(look.warmth - DEFAULT_PHOTO_LOOK.warmth) < 0.02
  );
}
