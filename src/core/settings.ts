import { DEFAULT_PHOTO_LOOK, normalizePhotoLook } from '../media/photoLook';

export type PhotoTransition = 'random' | 'fade' | 'zoom' | 'dissolve';
export type TriggerMode = 'ritual' | 'countdown';

export interface Settings {
  startYear: string;
  targetYear: string;
  density: number;
  autoRotate: boolean;
  gestureSensitivity: number;
  viewSpeed: number;
  mirrorCamera: boolean;
  beatSensitivity: number;
  beatSync: boolean;
  photoInterval: number;
  idlePhotoInterval: number;
  transition: PhotoTransition;
  /** Overall opacity of the photo layer (0.15..1). */
  photoOpacity: number;
  /** Night-scene integration: feathered edges, translucency and light wrap (0..1). */
  photoBlend: number;
  /** Warm firework / lantern colour wash (0..1). */
  photoWarmth: number;
  middleDuration: number;
  alignWithMusic: boolean;
  triggerMode: TriggerMode;
  volume: number;
  lrcName: string;
  bellName: string;
}

export const DEFAULT_SETTINGS: Settings = {
  startYear: '2026',
  targetYear: '2027',
  density: 1,
  autoRotate: true,
  gestureSensitivity: 1,
  viewSpeed: 1,
  mirrorCamera: true,
  beatSensitivity: 1,
  beatSync: true,
  photoInterval: 2.5,
  idlePhotoInterval: 4,
  transition: 'random',
  photoOpacity: DEFAULT_PHOTO_LOOK.opacity,
  photoBlend: DEFAULT_PHOTO_LOOK.blend,
  photoWarmth: DEFAULT_PHOTO_LOOK.warmth,
  middleDuration: 60,
  alignWithMusic: false,
  triggerMode: 'ritual',
  volume: 0.8,
  lrcName: '',
  bellName: '',
};

const STORAGE_KEY = 'newyear-fireworks-settings-v1';

const num = (v: unknown, fallback: number, min: number, max: number): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);
const text = (v: unknown, fallback: string, maxLen: number): string => {
  if (typeof v !== 'string') return fallback;
  const s = v.trim().slice(0, maxLen);
  return s.length ? s : fallback;
};

/** Accepts any partial / corrupted record and returns a complete, bounded Settings object. */
export function normalizeSettings(input: Partial<Settings> | null | undefined): Settings {
  const d = DEFAULT_SETTINGS;
  const s = input ?? {};
  const transition = ['random', 'fade', 'zoom', 'dissolve'].includes(String(s.transition))
    ? (s.transition as PhotoTransition)
    : d.transition;
  const triggerMode = ['ritual', 'countdown'].includes(String(s.triggerMode))
    ? (s.triggerMode as TriggerMode)
    : d.triggerMode;
  const look = normalizePhotoLook({
    opacity: s.photoOpacity,
    blend: s.photoBlend,
    warmth: s.photoWarmth,
  });
  return {
    startYear: text(s.startYear, d.startYear, 8),
    targetYear: text(s.targetYear, d.targetYear, 8),
    density: num(s.density, d.density, 0.4, 1.6),
    autoRotate: bool(s.autoRotate, d.autoRotate),
    gestureSensitivity: num(s.gestureSensitivity, d.gestureSensitivity, 0.5, 2),
    viewSpeed: num(s.viewSpeed, d.viewSpeed, 0.3, 2),
    mirrorCamera: bool(s.mirrorCamera, d.mirrorCamera),
    beatSensitivity: num(s.beatSensitivity, d.beatSensitivity, 0.5, 2),
    beatSync: bool(s.beatSync, d.beatSync),
    photoInterval: num(s.photoInterval, d.photoInterval, 1.5, 10),
    idlePhotoInterval: num(s.idlePhotoInterval, d.idlePhotoInterval, 2, 12),
    transition,
    photoOpacity: look.opacity,
    photoBlend: look.blend,
    photoWarmth: look.warmth,
    middleDuration: Math.round(num(s.middleDuration, d.middleDuration, 10, 600)),
    alignWithMusic: bool(s.alignWithMusic, d.alignWithMusic),
    triggerMode,
    volume: num(s.volume, d.volume, 0, 1),
    lrcName: typeof s.lrcName === 'string' ? s.lrcName.slice(0, 120) : '',
    bellName: typeof s.bellName === 'string' ? s.bellName.slice(0, 120) : '',
  };
}

export function loadSettings(storage?: Pick<Storage, 'getItem'>): Settings {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    if (!store) return normalizeSettings(null);
    const raw = store.getItem(STORAGE_KEY);
    return normalizeSettings(raw ? (JSON.parse(raw) as Partial<Settings>) : null);
  } catch {
    return normalizeSettings(null);
  }
}

export function saveSettings(settings: Settings, storage?: Pick<Storage, 'setItem'>): void {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    store?.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    /* storage may be unavailable in private mode — settings still live in memory */
  }
}
