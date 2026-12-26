export const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const invLerp = (a: number, b: number, v: number): number => (b === a ? 0 : (v - a) / (b - a));
export const smoothstep = (a: number, b: number, v: number): number => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const easeInOutSine = (t: number): number => -(Math.cos(Math.PI * clamp(t, 0, 1)) - 1) / 2;
export const easeInOutCubic = (t: number): number => {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};
export const easeOutCubic = (t: number): number => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
export const easeOutQuart = (t: number): number => 1 - Math.pow(1 - clamp(t, 0, 1), 4);
export const easeInCubic = (t: number): number => Math.pow(clamp(t, 0, 1), 3);
export const randRange = (a: number, b: number): number => a + Math.random() * (b - a);
export const randSign = (): number => (Math.random() < 0.5 ? -1 : 1);
export const pickOne = <T>(list: readonly T[]): T => list[(Math.random() * list.length) | 0];
export const damp = (current: number, target: number, rate: number, dt: number): number =>
  current + (target - current) * (1 - Math.exp(-rate * dt));

/** Small deterministic PRNG used by the procedural skyline and sky dome. */
export const mulberry32 = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** Exponential moving average with an optional dead-band for landmark jitter. */
export class SmoothedValue {
  value: number;
  private initialized = false;
  constructor(public readonly alpha = 0.45) {
    this.value = 0;
  }
  reset(): void {
    this.initialized = false;
  }
  update(v: number): number {
    if (!Number.isFinite(v)) return this.value;
    if (!this.initialized) {
      this.initialized = true;
      this.value = v;
    } else {
      this.value += (v - this.value) * this.alpha;
    }
    return this.value;
  }
  get isValid(): boolean {
    return this.initialized;
  }
}

/** One Euro filter — low latency while the hand moves, strong jitter suppression at rest. */
export class OneEuroFilter {
  private xPrev: number | null = null;
  private dxPrev = 0;
  private tPrev = 0;
  constructor(
    private readonly minCutoff = 1.4,
    private readonly beta = 0.035,
    private readonly dCutoff = 1.0,
  ) {}
  private static alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / Math.max(dt, 1e-4));
  }
  reset(): void {
    this.xPrev = null;
    this.dxPrev = 0;
    this.tPrev = 0;
  }
  filter(x: number, tSec: number): number {
    if (this.xPrev === null) {
      this.xPrev = x;
      this.tPrev = tSec;
      return x;
    }
    const dt = Math.max(1e-4, tSec - this.tPrev);
    const dx = (x - this.xPrev) / dt;
    const aD = OneEuroFilter.alpha(this.dCutoff, dt);
    const dxHat = aD * dx + (1 - aD) * this.dxPrev;
    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const a = OneEuroFilter.alpha(cutoff, dt);
    const xHat = a * x + (1 - a) * this.xPrev;
    this.xPrev = xHat;
    this.dxPrev = dxHat;
    this.tPrev = tSec;
    return xHat;
  }
}
