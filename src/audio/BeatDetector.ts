import { clamp } from '../core/math';

export interface SpectrumBands {
  low: number;
  mid: number;
  high: number;
  overall: number;
}

export interface BeatResult {
  strong: boolean;
  weak: boolean;
  intensity: number;
  energy: number;
  bass: number;
}

export const SILENT_BEAT: BeatResult = { strong: false, weak: false, intensity: 0, energy: 0, bass: 0 };

/**
 * Convert an AnalyserNode byte-frequency spectrum into four normalized
 * (0..1) energy bands. Values are mean of squared normalized magnitudes so a
 * quiet noise floor does not look like a kick drum.
 */
export function extractBands(
  spectrum: Uint8Array | number[],
  sampleRate = 44100,
  fftSize = 2048,
): SpectrumBands {
  const binHz = sampleRate / fftSize;
  const maxBin = Math.min(spectrum.length - 1, Math.floor(12000 / binHz));
  const acc = { low: 0, lowN: 0, mid: 0, midN: 0, high: 0, highN: 0, all: 0, allN: 0 };
  for (let i = 1; i <= maxBin; i++) {
    const v = (spectrum[i] ?? 0) / 255;
    const e = v * v;
    acc.all += e;
    acc.allN++;
    const hz = i * binHz;
    if (hz <= 180) {
      acc.low += e;
      acc.lowN++;
    } else if (hz <= 2000) {
      acc.mid += e;
      acc.midN++;
    } else if (hz <= 9000) {
      acc.high += e;
      acc.highN++;
    }
  }
  return {
    low: acc.lowN ? acc.low / acc.lowN : 0,
    mid: acc.midN ? acc.mid / acc.midN : 0,
    high: acc.highN ? acc.high / acc.highN : 0,
    overall: acc.allN ? acc.all / acc.allN : 0,
  };
}

class BandHistory {
  private readonly values: Float64Array;
  private index = 0;
  private size = 0;
  constructor(length: number) {
    this.values = new Float64Array(length);
  }
  get count(): number {
    return this.size;
  }
  meanAndStd(): { mean: number; std: number } {
    if (this.size === 0) return { mean: 0, std: 0 };
    let sum = 0;
    for (let i = 0; i < this.size; i++) sum += this.values[i];
    const mean = sum / this.size;
    let variance = 0;
    for (let i = 0; i < this.size; i++) {
      const d = this.values[i] - mean;
      variance += d * d;
    }
    return { mean, std: Math.sqrt(variance / this.size) };
  }
  push(v: number): void {
    this.values[this.index] = v;
    this.index = (this.index + 1) % this.values.length;
    if (this.size < this.values.length) this.size++;
  }
  clear(): void {
    this.index = 0;
    this.size = 0;
  }
}

/**
 * Adaptive, stateless-threshold-free onset detector.
 *
 * For every frame the pre-onset mean and standard deviation of the recent
 * low / high / overall energy are measured. A kick is declared when the low
 * band both exceeds mean + k·σ and rises by a relative factor over the local
 * mean. k and the ratio shrink as sensitivity grows. Two independent
 * refractory windows suppress double triggers on the same transient.
 */
export class BeatDetector {
  private readonly lowHistory = new BandHistory(32);
  private readonly highHistory = new BandHistory(32);
  private readonly overallHistory = new BandHistory(32);
  private lastStrong = -10;
  private lastWeak = -10;
  private time = 0;
  private ema = 0;
  private peak = 0;
  private lowEma = 0;
  private initialized = false;

  constructor(
    public readonly strongCooldown = 0.24,
    public readonly weakCooldown = 0.11,
  ) {}

  reset(): void {
    this.lowHistory.clear();
    this.highHistory.clear();
    this.overallHistory.clear();
    this.lastStrong = -10;
    this.lastWeak = -10;
    this.time = 0;
    this.ema = 0;
    this.peak = 0;
    this.lowEma = 0;
    this.initialized = false;
  }

  process(bands: SpectrumBands, dt: number, sensitivity = 1): BeatResult {
    if (!Number.isFinite(dt) || dt <= 0) return { ...SILENT_BEAT };
    this.time += dt;
    const sens = clamp(sensitivity, 0.5, 2);
    const { low, high, overall } = bands;

    const lowStats = this.lowHistory.meanAndStd();
    const highStats = this.highHistory.meanAndStd();
    const overallStats = this.overallHistory.meanAndStd();
    const enoughHistory = this.lowHistory.count >= 8;

    const kLow = 1.35 / sens;
    const kHigh = 1.5 / sens;
    const ratioLow = 1 + 0.16 / sens;
    const ratioHigh = 1 + 0.14 / sens;
    const lowMin = 0.011 / Math.pow(sens, 0.5);
    const highMin = 0.0018 / Math.pow(sens, 0.5);

    const lowOnset =
      enoughHistory &&
      low > lowMin &&
      low > lowStats.mean + kLow * lowStats.std * 0.55 &&
      low > (lowStats.mean + 1e-4) * ratioLow;
    const highOnset =
      enoughHistory &&
      high > highMin &&
      high > highStats.mean + kHigh * highStats.std * 0.55 &&
      high > (highStats.mean + 1e-4) * ratioHigh;
    const overallOnset =
      enoughHistory &&
      overall > 0.004 &&
      overall > overallStats.mean + kHigh * overallStats.std * 0.45 &&
      overall > (overallStats.mean + 1e-4) * (1 + 0.12 / sens);

    let strong = false;
    let weak = false;
    if (lowOnset && this.time - this.lastStrong >= this.strongCooldown) {
      strong = true;
      this.lastStrong = this.time;
      this.lastWeak = this.time;
    } else if ((highOnset || overallOnset) && this.time - this.lastWeak >= this.weakCooldown) {
      weak = true;
      this.lastWeak = this.time;
    }

    // Energy dynamics for visual intensity.
    const aFast = 1 - Math.exp(-dt / 0.18);
    this.ema += (overall - this.ema) * aFast;
    this.lowEma += (low - this.lowEma) * aFast;
    this.peak = Math.max(overall, this.peak * Math.exp(-dt / 9) - 0.00004 * dt);
    if (!this.initialized) {
      this.peak = Math.max(overall, 1e-4);
      this.initialized = true;
    }
    const norm = clamp(this.ema / (this.peak + 1e-4), 0, 1);
    const intensity = clamp(Math.pow(norm, 1.25), 0, 1);

    this.lowHistory.push(low);
    this.highHistory.push(high);
    this.overallHistory.push(overall);

    return {
      strong,
      weak,
      intensity,
      energy: this.ema,
      bass: this.lowEma,
    };
  }
}
