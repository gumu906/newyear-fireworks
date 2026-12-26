import { clamp } from '../core/math';
import type { FlightFrameCap, FlightQuality } from '../flight/flightConfig';

export type QualityLevel = 'low' | 'medium' | 'high';
export type QualitySetting = FlightQuality;
export type FrameCap = FlightFrameCap;

export interface RenderProfile {
  level: QualityLevel;
  label: string;
  /** Hard cap for live 3D sparks. */
  maxParticles: number;
  /** Multiplier applied to catalogue sample counts. */
  particleScale: number;
  /** Multiplier for soft smoke / flash sprites. */
  smokeScale: number;
  /** Post-processing bloom resolution scale. */
  bloomScale: number;
  /** Bloom mix strength. */
  bloomStrength: number;
  /** Render the planar reflection every N frames. */
  reflectionInterval: number;
  /** Planar reflection resolution relative to the main buffer. */
  reflectionScale: number;
  /** Main-scene resolution relative to the clarity-first base DPR. */
  renderScale: number;
}

export const PERF_PROFILES: Record<QualityLevel, RenderProfile> = {
  high: {
    level: 'high',
    label: '高画质',
    maxParticles: 80_000,
    particleScale: 1,
    smokeScale: 1,
    bloomScale: 1,
    bloomStrength: 0.72,
    reflectionInterval: 1,
    reflectionScale: 0.5,
    renderScale: 1,
  },
  medium: {
    level: 'medium',
    label: '均衡',
    maxParticles: 45_000,
    particleScale: 0.62,
    smokeScale: 0.66,
    bloomScale: 0.74,
    bloomStrength: 0.64,
    reflectionInterval: 2,
    reflectionScale: 0.36,
    renderScale: 1,
  },
  low: {
    level: 'low',
    label: '流畅',
    maxParticles: 22_000,
    particleScale: 0.32,
    smokeScale: 0.38,
    bloomScale: 0.54,
    bloomStrength: 0.56,
    reflectionInterval: 3,
    reflectionScale: 0.26,
    renderScale: 0.9,
  },
};

export interface PerformanceSnapshot {
  setting: QualitySetting;
  level: QualityLevel;
  frameCap: FrameCap;
  fps: number;
  p50Ms: number;
  p90Ms: number;
  windowFrames: number;
  adjustments: number;
  profile: RenderProfile;
}

const WINDOW_FRAMES = 24;
// Aim for a stable ~30 fps floor rather than 60 fps. On high-refresh panels a
// 60 fps frame is already 16.7 ms, and on 60 Hz displays vsync frames sit at
// that same 16.7 ms; the old 13.2 ms upgrade gate made 60 Hz auto mode unable
// to recover once it had downgraded during startup shader compilation.
const SLOW_FRAME_MS = 34;
const SEVERE_FRAME_MS = 45;
const FAST_FRAME_MS = 18;
const SLOW_WINDOWS_TO_DOWNGRADE = 2;
const FAST_WINDOWS_TO_UPGRADE = 6;
const LEVEL_ORDER: QualityLevel[] = ['low', 'medium', 'high'];

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = clamp(Math.floor((sorted.length - 1) * p), 0, sorted.length - 1);
  return sorted[idx];
}

/**
 * Frame pacing + adaptive quality. The downgrade order protects sharpness:
 * reflection rate/resolution → particles/smoke → bloom → main render scale.
 * Manual quality locks the profile; auto uses hysteresis so it never flaps.
 */
export class PerformanceGovernor {
  private setting: QualitySetting = 'auto';
  private cap: FrameCap = 'auto';
  private level: QualityLevel = 'high';
  private readonly samples: number[] = [];
  private slowWindows = 0;
  private fastWindows = 0;
  private adjustments = 0;
  private changed = false;
  private lastRenderRequestMs = -1;
  private fps = 60;
  private p50 = 16.67;
  private p90 = 16.67;

  constructor(initial?: { quality?: QualitySetting; frameCap?: FrameCap }) {
    if (initial?.quality) this.setQuality(initial.quality);
    if (initial?.frameCap !== undefined) this.setFrameCap(initial.frameCap);
  }

  get qualitySetting(): QualitySetting {
    return this.setting;
  }

  get frameCap(): FrameCap {
    return this.cap;
  }

  setQuality(setting: QualitySetting): void {
    this.setting = setting;
    this.samples.length = 0;
    this.slowWindows = 0;
    this.fastWindows = 0;
    const next: QualityLevel = setting === 'auto' ? 'high' : setting;
    if (next !== this.level) {
      this.level = next;
      this.changed = true;
    }
    if (setting !== 'auto') this.adjustments++;
  }

  setFrameCap(cap: FrameCap): void {
    this.cap = cap;
    this.lastRenderRequestMs = -1;
  }

  resetTiming(): void {
    this.lastRenderRequestMs = -1;
    this.samples.length = 0;
    this.slowWindows = 0;
    this.fastWindows = 0;
  }

  /** Called every rAF tick. Returns false when a fixed frame cap asks to skip this paint. */
  shouldRender(nowMs: number): boolean {
    if (this.cap === 'auto') return true;
    const interval = 1000 / this.cap;
    if (this.lastRenderRequestMs < 0) {
      this.lastRenderRequestMs = nowMs;
      return true;
    }
    const elapsed = nowMs - this.lastRenderRequestMs;
    if (elapsed < 0) {
      this.lastRenderRequestMs = nowMs;
      return true;
    }
    if (elapsed + 1.1 < interval) return false;
    this.lastRenderRequestMs = nowMs;
    return true;
  }

  /** Record one actually rendered frame's wall-clock spacing (ms). */
  recordFrame(wallDtMs: number): void {
    if (!Number.isFinite(wallDtMs) || wallDtMs <= 0.5 || wallDtMs > 1000) return;
    const instantFps = 1000 / wallDtMs;
    this.fps += (Math.min(240, instantFps) - this.fps) * 0.08;
    this.samples.push(wallDtMs);
    if (this.samples.length < WINDOW_FRAMES) return;

    const sorted = [...this.samples].sort((a, b) => a - b);
    this.p50 = percentile(sorted, 0.5);
    this.p90 = percentile(sorted, 0.9);
    this.samples.length = 0;

    if (this.setting !== 'auto') return;

    if (this.p90 > SLOW_FRAME_MS) {
      // A severely slow window (below ~22 fps) is already painful to watch:
      // let it count double so auto can reach the smooth tier within one window.
      this.slowWindows += this.p90 > SEVERE_FRAME_MS ? 2 : 1;
      this.fastWindows = 0;
    } else if (this.p90 < FAST_FRAME_MS) {
      this.fastWindows++;
      this.slowWindows = 0;
    } else {
      this.slowWindows = Math.max(0, this.slowWindows - 1);
      this.fastWindows = 0;
    }

    const idx = LEVEL_ORDER.indexOf(this.level);
    if (this.slowWindows >= SLOW_WINDOWS_TO_DOWNGRADE && idx > 0) {
      this.level = LEVEL_ORDER[idx - 1];
      this.slowWindows = 0;
      this.fastWindows = 0;
      this.adjustments++;
      this.changed = true;
    } else if (this.fastWindows >= FAST_WINDOWS_TO_UPGRADE && idx < LEVEL_ORDER.length - 1) {
      this.level = LEVEL_ORDER[idx + 1];
      this.slowWindows = 0;
      this.fastWindows = 0;
      this.adjustments++;
      this.changed = true;
    }
  }

  /** True once after the effective quality level changed. */
  consumeChange(): boolean {
    if (!this.changed) return false;
    this.changed = false;
    return true;
  }

  getProfile(): RenderProfile {
    return PERF_PROFILES[this.level];
  }

  getSnapshot(): PerformanceSnapshot {
    return {
      setting: this.setting,
      level: this.level,
      frameCap: this.cap,
      fps: this.fps,
      p50Ms: this.p50,
      p90Ms: this.p90,
      windowFrames: this.samples.length,
      adjustments: this.adjustments,
      profile: this.getProfile(),
    };
  }
}
