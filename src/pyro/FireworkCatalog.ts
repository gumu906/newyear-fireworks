import { PALETTE_INDEX, PALETTES } from '../fireworks/palettes';

export type RGB = [number, number, number];
export type PaletteName = keyof typeof PALETTE_INDEX;

export type ShellType =
  | 'peony'
  | 'chrysanthemum'
  | 'willow'
  | 'ring'
  | 'doubleRing'
  | 'heart'
  | 'crossette'
  | 'palm'
  | 'glitter'
  | 'saturn'
  | 'strobe'
  | 'kamuro';

export type FireworkPattern =
  | 'sphere'
  | 'ring'
  | 'doubleRing'
  | 'heart'
  | 'palm'
  | 'saturn'
  | 'crossette';

export interface ShellSpec {
  type: ShellType;
  label: string;
  pattern: FireworkPattern;
  /** Base particle count at quality scale 1. */
  count: number;
  speed: number;
  speedJitter: number;
  drag: number;
  gravity: number;
  life: number;
  lifeJitter: number;
  size: number;
  /** Ribbon tail length in segments (0..7). */
  trailLen: number;
  /** Ribbon opacity gain 0..1. */
  trailFade: number;
  flicker: number;
  flickerFreq: number;
  cooling: number;
  innerRatio: number;
  innerSpeed: number;
  flash: number;
  flashRadius: number;
  smokeCount: number;
}

export const SHELL_CATALOG: Record<ShellType, ShellSpec> = {
  peony: {
    type: 'peony',
    label: '牡丹',
    pattern: 'sphere',
    count: 260,
    speed: 36,
    speedJitter: 0.08,
    drag: 0.58,
    gravity: 5.4,
    life: 2.15,
    lifeJitter: 0.12,
    size: 1.25,
    trailLen: 2,
    trailFade: 0.55,
    flicker: 0.12,
    flickerFreq: 16,
    cooling: 0.28,
    innerRatio: 0.18,
    innerSpeed: 0.46,
    flash: 0.55,
    flashRadius: 9,
    smokeCount: 10,
  },
  chrysanthemum: {
    type: 'chrysanthemum',
    label: '菊花',
    pattern: 'sphere',
    count: 330,
    speed: 38,
    speedJitter: 0.075,
    drag: 0.72,
    gravity: 6.0,
    life: 2.55,
    lifeJitter: 0.16,
    size: 1.18,
    trailLen: 6,
    trailFade: 0.88,
    flicker: 0.15,
    flickerFreq: 22,
    cooling: 0.25,
    innerRatio: 0.12,
    innerSpeed: 0.48,
    flash: 0.6,
    flashRadius: 11,
    smokeCount: 12,
  },
  willow: {
    type: 'willow',
    label: '垂柳',
    pattern: 'sphere',
    count: 210,
    speed: 27,
    speedJitter: 0.12,
    drag: 1.18,
    gravity: 3.4,
    life: 3.75,
    lifeJitter: 0.18,
    size: 1.15,
    trailLen: 7,
    trailFade: 0.95,
    flicker: 0.16,
    flickerFreq: 18,
    cooling: 0.55,
    innerRatio: 0.1,
    innerSpeed: 0.55,
    flash: 0.48,
    flashRadius: 9,
    smokeCount: 10,
  },
  ring: {
    type: 'ring',
    label: '光环',
    pattern: 'ring',
    count: 190,
    speed: 37,
    speedJitter: 0.025,
    drag: 0.55,
    gravity: 3.0,
    life: 2.25,
    lifeJitter: 0.08,
    size: 1.22,
    trailLen: 3,
    trailFade: 0.72,
    flicker: 0.1,
    flickerFreq: 15,
    cooling: 0.2,
    innerRatio: 0.3,
    innerSpeed: 0.52,
    flash: 0.58,
    flashRadius: 10,
    smokeCount: 8,
  },
  doubleRing: {
    type: 'doubleRing',
    label: '双环',
    pattern: 'doubleRing',
    count: 220,
    speed: 40,
    speedJitter: 0.02,
    drag: 0.55,
    gravity: 2.6,
    life: 2.3,
    lifeJitter: 0.08,
    size: 1.18,
    trailLen: 3,
    trailFade: 0.7,
    flicker: 0.12,
    flickerFreq: 16,
    cooling: 0.18,
    innerRatio: 0.42,
    innerSpeed: 0.56,
    flash: 0.62,
    flashRadius: 10,
    smokeCount: 8,
  },
  heart: {
    type: 'heart',
    label: '爱心',
    pattern: 'heart',
    count: 210,
    speed: 39,
    speedJitter: 0.03,
    drag: 0.92,
    gravity: 2.3,
    life: 2.1,
    lifeJitter: 0.08,
    size: 1.28,
    trailLen: 3,
    trailFade: 0.7,
    flicker: 0.14,
    flickerFreq: 16,
    cooling: 0.12,
    innerRatio: 0.32,
    innerSpeed: 0.58,
    flash: 0.6,
    flashRadius: 10,
    smokeCount: 8,
  },
  crossette: {
    type: 'crossette',
    label: '十字裂变',
    pattern: 'crossette',
    count: 30,
    speed: 31,
    speedJitter: 0.05,
    drag: 0.35,
    gravity: 4.2,
    life: 0.66,
    lifeJitter: 0.08,
    size: 1.35,
    trailLen: 6,
    trailFade: 0.92,
    flicker: 0.12,
    flickerFreq: 20,
    cooling: 0.18,
    innerRatio: 0,
    innerSpeed: 1,
    flash: 0.52,
    flashRadius: 9,
    smokeCount: 6,
  },
  palm: {
    type: 'palm',
    label: '棕榈',
    pattern: 'palm',
    count: 180,
    speed: 32,
    speedJitter: 0.06,
    drag: 0.95,
    gravity: 4.2,
    life: 3.0,
    lifeJitter: 0.16,
    size: 1.25,
    trailLen: 7,
    trailFade: 0.95,
    flicker: 0.14,
    flickerFreq: 18,
    cooling: 0.4,
    innerRatio: 0.15,
    innerSpeed: 0.6,
    flash: 0.65,
    flashRadius: 12,
    smokeCount: 12,
  },
  glitter: {
    type: 'glitter',
    label: '星尘',
    pattern: 'sphere',
    count: 290,
    speed: 37,
    speedJitter: 0.1,
    drag: 0.85,
    gravity: 5.2,
    life: 2.95,
    lifeJitter: 0.2,
    size: 0.82,
    trailLen: 3,
    trailFade: 0.7,
    flicker: 0.86,
    flickerFreq: 28,
    cooling: 0.15,
    innerRatio: 0.15,
    innerSpeed: 0.5,
    flash: 0.5,
    flashRadius: 9,
    smokeCount: 7,
  },
  saturn: {
    type: 'saturn',
    label: '土星环',
    pattern: 'saturn',
    count: 300,
    speed: 34,
    speedJitter: 0.07,
    drag: 0.62,
    gravity: 4.8,
    life: 2.35,
    lifeJitter: 0.12,
    size: 1.15,
    trailLen: 4,
    trailFade: 0.76,
    flicker: 0.16,
    flickerFreq: 20,
    cooling: 0.22,
    innerRatio: 0.25,
    innerSpeed: 0.5,
    flash: 0.6,
    flashRadius: 11,
    smokeCount: 10,
  },
  strobe: {
    type: 'strobe',
    label: '频闪',
    pattern: 'sphere',
    count: 170,
    speed: 29,
    speedJitter: 0.07,
    drag: 0.7,
    gravity: 4.2,
    life: 2.45,
    lifeJitter: 0.12,
    size: 1.35,
    trailLen: 0,
    trailFade: 0,
    flicker: 0.94,
    flickerFreq: 43,
    cooling: 0.0,
    innerRatio: 0.15,
    innerSpeed: 0.45,
    flash: 0.46,
    flashRadius: 8,
    smokeCount: 6,
  },
  kamuro: {
    type: 'kamuro',
    label: '冠菊',
    pattern: 'sphere',
    count: 260,
    speed: 35,
    speedJitter: 0.09,
    drag: 1.02,
    gravity: 4.4,
    life: 3.5,
    lifeJitter: 0.2,
    size: 1.08,
    trailLen: 7,
    trailFade: 0.97,
    flicker: 0.22,
    flickerFreq: 20,
    cooling: 0.6,
    innerRatio: 0.08,
    innerSpeed: 0.5,
    flash: 0.65,
    flashRadius: 12,
    smokeCount: 12,
  },
};

export const SHELL_TYPES = Object.keys(SHELL_CATALOG) as ShellType[];
export const PALETTE_NAMES = Object.keys(PALETTE_INDEX) as PaletteName[];

export interface ResolvedPalette {
  name: PaletteName;
  colors: RGB[];
  primary: RGB;
  secondary: RGB;
}

const paletteCache = new Map<PaletteName, ResolvedPalette>();

export function getFireworkPalette(name: PaletteName): ResolvedPalette {
  const cached = paletteCache.get(name);
  if (cached) return cached;
  const source = PALETTES[PALETTE_INDEX[name]];
  const colors = source.colors.map((c) => [c[0], c[1], c[2]] as RGB);
  const resolved: ResolvedPalette = {
    name,
    colors,
    primary: colors[0],
    secondary: colors[2],
  };
  paletteCache.set(name, resolved);
  return resolved;
}

export function isShellType(value: unknown): value is ShellType {
  return typeof value === 'string' && value in SHELL_CATALOG;
}

export function isPaletteName(value: unknown): value is PaletteName {
  return typeof value === 'string' && value in PALETTE_INDEX;
}

/** Shells well suited to a solo welcome / an intimate wish. */
export const SOLO_SHELLS: ShellType[] = ['peony', 'chrysanthemum', 'ring', 'willow', 'glitter', 'heart', 'strobe', 'saturn'];

/** Shells that build the big layered skyline volleys. */
export const GRAND_SHELLS: ShellType[] = [
  'chrysanthemum',
  'peony',
  'kamuro',
  'willow',
  'palm',
  'saturn',
  'doubleRing',
  'crossette',
  'glitter',
  'heart',
];

export function pickFrom<T>(list: readonly T[], rng: () => number): T {
  return list[Math.min(list.length - 1, Math.floor(rng() * list.length))];
}
