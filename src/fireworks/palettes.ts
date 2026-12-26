import { Color } from 'three';

export interface Palette {
  name: string;
  /** Linear-space RGB triples ready for additive shaders. */
  colors: Array<[number, number, number]>;
}

const raw: Array<{ name: string; hex: string[] }> = [
  { name: 'gold', hex: ['#ffd27a', '#ffb347', '#ffe6b0', '#ff9a3c', '#fff3d6'] },
  { name: 'rose', hex: ['#ff7fa8', '#ffb3c9', '#ffd6e2', '#e85a8a', '#ffc0a8'] },
  { name: 'violet', hex: ['#b388ff', '#d4b3ff', '#7c5cff', '#e8d8ff', '#9b7bff'] },
  { name: 'aqua', hex: ['#7ce8ff', '#b8f4ff', '#4bc7ff', '#e0fbff', '#5ec8ff'] },
  { name: 'crimson', hex: ['#ff5a5a', '#ff8a7a', '#ffd0b0', '#ffb070', '#ff6b7a'] },
  { name: 'snow', hex: ['#ffffff', '#fff4d6', '#d9ecff', '#ffe9c4', '#ffffff'] },
  { name: 'peach', hex: ['#ffb38a', '#ffd1a6', '#ff8f70', '#ffe3c4', '#ffc69c'] },
  { name: 'royal', hex: ['#ffd27a', '#ff7fa8', '#b388ff', '#7ce8ff', '#fff3d6'] },
];

export const PALETTES: Palette[] = raw.map((p) => ({
  name: p.name,
  colors: p.hex.map((h) => {
    const c = new Color(h);
    return [c.r, c.g, c.b] as [number, number, number];
  }),
}));

export const PALETTE_INDEX = {
  gold: 0,
  rose: 1,
  violet: 2,
  aqua: 3,
  crimson: 4,
  snow: 5,
  peach: 6,
  royal: 7,
} as const;
