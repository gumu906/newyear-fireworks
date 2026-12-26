import { Group } from 'three';
import type { FireworkPattern, RGB, ResolvedPalette, ShellSpec } from './FireworkCatalog';
import { ShellCorePool } from './ShellCorePool';
import { SmokePool } from './SmokePool';
import { SparkPool } from './SparkPool';
import { RibbonPool } from './RibbonPool';
import {
  RocketPool,
  type RocketArrival,
  type RocketLaunch,
  type RocketTrailHint,
} from './RocketPool';
import type { PyroBudget } from './pyroConfig';
import { budgetForTier, PYRO_MAX_CORES } from './pyroConfig';

const TAU = Math.PI * 2;

function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Closed-form position under linear drag + constant downward gravity. */
function predictPosition(
  x: number, y: number, z: number,
  vx: number, vy: number, vz: number,
  drag: number, gravity: number, t: number,
): [number, number, number] {
  const k = Math.max(0.02, drag);
  const e = Math.exp(-k * t);
  const span = (1 - e) / k;
  return [
    x + vx * span,
    y + (vy + gravity / k) * span - (gravity / k) * t,
    z + vz * span,
  ];
}

function alternatePalette(primary: ResolvedPalette, alternate?: ResolvedPalette): ResolvedPalette {
  if (alternate) return alternate;
  return {
    name: primary.name,
    colors: [...primary.colors].reverse(),
    primary: primary.secondary,
    secondary: primary.primary,
  };
}

export interface BurstRequest {
  x: number;
  y: number;
  z: number;
  spec: ShellSpec;
  primary: ResolvedPalette;
  alternate?: ResolvedPalette;
  /** Additional multiplier on top of the active GPU budget's particleScale. */
  countScale?: number;
  /** Spatial / brightness scale, typically 0.8–1.35. */
  scale?: number;
  patternOverride?: FireworkPattern;
}

export interface BurstEvent {
  x: number;
  y: number;
  z: number;
  type: ShellSpec['type'];
  intensity: number;
  r: number;
  g: number;
  b: number;
}

export interface PyroStats {
  sparks: number;
  rockets: number;
  ribbons: number;
  ribbonsDropped: number;
  smoke: number;
  cores: number;
  jobs: number;
  tier: PyroBudget['tier'];
}

interface Job {
  remaining: number;
  fn: () => void;
}

/**
 * Owns every GPU pool and turns a shell request into a full choreography:
 * bloom core → primary figure → contrasting pistil → secondary crackle →
 * lingering lit powder smoke. No per-frame heap allocation in the hot path.
 */
export class PyroEngine {
  readonly group = new Group();
  readonly sparks: SparkPool;
  readonly ribbons: RibbonPool;
  readonly rockets: RocketPool;
  readonly smoke: SmokePool;
  readonly cores: ShellCorePool;
  readonly rng: () => number;
  onBurst?: (event: BurstEvent) => void;

  private budget: PyroBudget = budgetForTier('high');
  private jobs: Job[] = [];

  constructor(rng: () => number = Math.random) {
    this.rng = rng;
    this.group.name = 'PyroEngine';
    this.sparks = new SparkPool(rng);
    this.ribbons = new RibbonPool();
    this.rockets = new RocketPool(rng);
    this.smoke = new SmokePool(rng);
    this.cores = new ShellCorePool(PYRO_MAX_CORES);
    // Transparent ordering is explicit; opaque scene draws first.
    this.group.add(
      this.smoke.object,
      this.ribbons.object,
      this.rockets.object,
      this.sparks.object,
      this.cores.object,
    );
    this.setBudget(this.budget);
  }

  setBudget(budget: PyroBudget): void {
    this.budget = { ...budget };
    this.sparks.setBudget(this.budget);
    this.ribbons.setBudget(this.budget);
    this.rockets.setBudget(this.budget);
    this.smoke.setBudget(this.budget);
  }

  setViewport(widthBufferPx: number, heightBufferPx: number, dpr: number, fovDeg: number): void {
    const fov = clamp(fovDeg, 20, 100) * Math.PI / 180;
    const scale = heightBufferPx / (2 * Math.tan(fov / 2));
    this.rockets.setViewportScale(scale);
    this.sparks.setViewportScale(scale);
    this.smoke.setViewportScale(scale);
    this.cores.setViewportScale(scale);
    this.ribbons.setResolution(widthBufferPx, heightBufferPx, dpr);
  }

  get stats(): PyroStats {
    return {
      sparks: this.sparks.activeCount,
      rockets: this.rockets.activeCount,
      ribbons: this.ribbons.activeCount,
      ribbonsDropped: this.ribbons.droppedCount,
      smoke: this.smoke.activeCount,
      cores: this.cores.activeCount,
      jobs: this.jobs.length,
      tier: this.budget.tier,
    };
  }

  launch(request: RocketLaunch): boolean {
    return this.rockets.launch(request);
  }

  /** Direct burst, e.g. from a debug gesture or a shell that has no ascent. */
  explode(request: BurstRequest): void {
    this.explodeAt(
      request.x, request.y, request.z,
      request.primary,
      request.patternOverride ?? request.spec.pattern,
      request.spec,
      request.alternate,
      request.countScale ?? 1,
      request.scale ?? 1,
    );
  }

  private explodeFromArrival(arrival: RocketArrival): void {
    this.explodeAt(
      arrival.x, arrival.y, arrival.z,
      arrival.primary,
      arrival.spec.pattern,
      arrival.spec,
      arrival.alternate,
      arrival.countScale,
      arrival.scale,
    );
  }

  update(dt: number): void {
    if (dt <= 0) return;
    const step = Math.min(dt, 0.05);
    this.ribbons.beginFrame();
    this.runJobs(step);
    this.rockets.update(step, this.ribbons, {
      onArrive: (arrival) => this.explodeFromArrival(arrival),
      onTrail: (hint) => this.emitRocketTrail(hint),
    });
    this.sparks.update(step, this.ribbons);
    this.ribbons.endFrame();
    this.cores.update(step);
    this.smoke.update(step);
  }

  clear(): void {
    this.jobs.length = 0;
    this.sparks.clear();
    this.rockets.clear();
    this.cores.clear();
    this.smoke.clear();
    this.ribbons.beginFrame();
    this.ribbons.endFrame();
  }

  dispose(): void {
    this.jobs.length = 0;
    this.sparks.dispose();
    this.ribbons.dispose();
    this.rockets.dispose();
    this.smoke.dispose();
    this.cores.dispose();
    this.group.clear();
  }

  // ───────────────────────────── scheduling ─────────────────────────────

  private schedule(delay: number, fn: () => void): void {
    if (this.jobs.length >= 640) return;
    this.jobs.push({ remaining: Math.max(0, delay), fn });
  }

  private runJobs(dt: number): void {
    if (this.jobs.length === 0) return;
    let due: Array<() => void> | null = null;
    for (let i = 0; i < this.jobs.length; i++) {
      const job = this.jobs[i];
      job.remaining -= dt;
      if (job.remaining <= 0) {
        if (!due) due = [];
        due.push(job.fn);
      }
    }
    if (!due) return;
    let write = 0;
    for (let i = 0; i < this.jobs.length; i++) {
      if (this.jobs[i].remaining > 0) this.jobs[write++] = this.jobs[i];
    }
    this.jobs.length = write;
    for (let i = 0; i < due.length; i++) due[i]();
  }

  // ───────────────────────────── low-level emit ─────────────────────────────

  private pickColor(palette: ResolvedPalette, secondaryWeight = 0.34): RGB {
    const roll = this.rng();
    if (roll < 1 - secondaryWeight * 2) return palette.primary;
    if (roll < 1 - secondaryWeight) return palette.secondary;
    const colors = palette.colors;
    return colors[Math.min(colors.length - 1, Math.floor(this.rng() * colors.length))] ?? palette.primary;
  }

  private emit(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    color: RGB,
    life: number,
    size: number,
    drag: number,
    gravity: number,
    trailLen: number,
    trailFade: number,
    flicker: number,
    flickerFreq: number,
    cooling: number,
    gain = 1.18,
    fadePower = 0.82,
  ): boolean {
    return this.sparks.spawn({
      x, y, z, vx, vy, vz,
      r: color[0] * gain,
      g: color[1] * gain,
      b: color[2] * gain,
      life,
      size,
      drag,
      gravity,
      flicker,
      flickerFreq,
      cooling,
      fadePower,
      trailLen,
      trailFade,
    });
  }

  private emitRocketTrail(hint: RocketTrailHint): void {
    this.sparks.spawn({
      x: hint.x, y: hint.y, z: hint.z,
      vx: hint.vx, vy: hint.vy, vz: hint.vz,
      r: hint.r * 1.25,
      g: hint.g * 1.2,
      b: hint.b * 1.1,
      life: 0.26 + this.rng() * 0.32,
      size: 0.5 + this.rng() * 0.3,
      drag: 1.35,
      gravity: 2.8,
      flicker: 0.62,
      flickerFreq: 24 + this.rng() * 20,
      cooling: 0.3,
      fadePower: 1.0,
      trailLen: 1,
      trailFade: 0.65,
    });
  }

  private spawnCore(x: number, y: number, z: number, size: number, life: number, color: RGB, alpha: number): void {
    if (this.cores.activeCount >= this.budget.coreLimit) return;
    this.cores.spawn({
      x, y, z, size, life,
      r: color[0], g: color[1], b: color[2],
      alpha,
      flare: 0.72 + this.rng() * 0.42,
    });
  }

  // ───────────────────────────── main burst ─────────────────────────────

  private explodeAt(
    x: number, y: number, z: number,
    primary: ResolvedPalette,
    pattern: FireworkPattern,
    spec: ShellSpec,
    alternate: ResolvedPalette | undefined,
    countScale: number,
    scale: number,
  ): void {
    const alt = alternatePalette(primary, alternate);
    const safeScale = clamp(scale, 0.55, 1.8);
    const budget = this.budget;
    const count = Math.max(
      8,
      Math.round(
        spec.count * Math.max(0.05, countScale) * budget.particleScale
        * (0.85 + 0.15 * safeScale),
      ),
    );
    const speed = spec.speed * (0.55 + 0.45 * safeScale);
    const p = primary.primary;

    // Light-bloom + audio/lighting hook + powder smoke.
    this.spawnCore(
      x, y, z,
      spec.flashRadius * safeScale * (0.9 + spec.flash * 2.0),
      0.3 + spec.flash * 0.36,
      p,
      0.78 + spec.flash * 0.45,
    );
    this.spawnSmokeBurst(x, y, z, spec, primary, alt, safeScale, countScale);
    this.onBurst?.({
      x, y, z,
      type: spec.type,
      intensity: clamp(spec.flash * (0.75 + 0.35 * safeScale) * (0.8 + 0.2 * countScale), 0.35, 1.55),
      r: p[0], g: p[1], b: p[2],
    });

    switch (pattern) {
      case 'ring':
        this.figureRing(x, y, z, spec, primary, alt, speed, count, safeScale, false);
        break;
      case 'doubleRing':
        this.figureRing(x, y, z, spec, primary, alt, speed, count, safeScale, true);
        break;
      case 'heart':
        this.figureHeart(x, y, z, spec, primary, alt, speed, count, safeScale);
        break;
      case 'palm':
        this.figurePalm(x, y, z, spec, primary, alt, speed, count, safeScale);
        break;
      case 'saturn':
        this.figureSaturn(x, y, z, spec, primary, alt, speed, count, safeScale);
        break;
      case 'crossette':
        this.figureCrossette(x, y, z, spec, primary, alt, speed, count, safeScale);
        break;
      case 'sphere':
      default:
        this.figureSphere(x, y, z, spec, primary, alt, speed, count, safeScale);
        break;
    }
  }

  private spawnSmokeBurst(
    x: number, y: number, z: number,
    spec: ShellSpec,
    primary: ResolvedPalette,
    alt: ResolvedPalette,
    scale: number,
    countScale: number,
  ): void {
    const budget = this.budget;
    const total = Math.round(
      Math.max(0, spec.smokeCount) * budget.smokeScale * clamp(scale, 0.65, 1.5)
      * clamp(countScale, 0.5, 1.4),
    );
    if (total <= 0) return;
    const colorA = this.pickColor(primary, 0.3);
    const colorB = this.pickColor(alt, 0.3);
    const emitPuff = (accent: RGB, warm: number, delayBoost: number): void => {
      const ang = this.rng() * TAU;
      const elev = (this.rng() - 0.5) * 1.2;
      const r0 = spec.flashRadius * scale * (0.15 + this.rng() * 0.35);
      const out = 1.4 + this.rng() * 3.0;
      this.smoke.spawn({
        x: x + Math.cos(ang) * r0,
        y: y + elev * r0 * 0.55,
        z: z + Math.sin(ang) * r0,
        vx: Math.cos(ang) * out,
        vy: 0.55 + this.rng() * 1.15 + delayBoost,
        vz: Math.sin(ang) * out * 0.75 + 1.0,
        life: 5.4 + this.rng() * 3.4,
        size: spec.flashRadius * scale * (0.72 + this.rng() * 0.5),
        grow: spec.flashRadius * scale * (0.95 + this.rng() * 0.7),
        r: lerp(0.42, accent[0], 0.46) * warm,
        g: lerp(0.40, accent[1], 0.44) * warm,
        b: lerp(0.39, accent[2], 0.40) * warm,
        alpha: 0.075 + this.rng() * 0.06,
      });
    };
    const immediate = Math.ceil(total * 0.6);
    for (let i = 0; i < immediate; i++) emitPuff(i % 3 === 0 ? colorB : colorA, 0.9 + this.rng() * 0.35, 0);
    for (let i = immediate; i < total; i++) {
      const accent = i % 3 === 0 ? colorB : colorA;
      const warm = 0.88 + this.rng() * 0.32;
      this.schedule(0.35 + this.rng() * 0.95, () => emitPuff(accent, warm, 0.35));
    }
  }

  // ───────────────────────────── figures ─────────────────────────────

  /** Uniform sphere burst — peony, chrysanthemum, willow, kamuro, glitter, strobe. */
  private figureSphere(
    x: number, y: number, z: number,
    spec: ShellSpec,
    primary: ResolvedPalette,
    alt: ResolvedPalette,
    speed: number,
    count: number,
    scale: number,
  ): void {
    const isGlitter = spec.type === 'glitter' || spec.type === 'strobe';
    const isDroop = spec.type === 'willow' || spec.type === 'kamuro';
    const sizeBase = spec.size * scale;
    for (let i = 0; i < count; i++) {
      // Fibonacci-sphere directions avoid clustering and read as a clean round bloom.
      const dy = 1 - ((i + 0.5) / count) * 2;
      const rr = Math.sqrt(Math.max(0, 1 - dy * dy));
      const theta = i * 2.399963229728653 + this.rng() * 0.06;
      let dx = Math.cos(theta) * rr;
      let dz = Math.sin(theta) * rr;
      let mag = 1 + (this.rng() * 2 - 1) * spec.speedJitter;
      // A scattered interior keeps the bloom volumetric instead of hollow.
      if (this.rng() < 0.12) mag *= 0.7 + this.rng() * 0.24;
      // Slight vertical lift keeps drooping shells from sinking too early;
      // each particle's jittered gravity still gives the willow its cascade.
      const lift = isDroop ? 2.2 + this.rng() * 1.4 : 0;
      const palette = i % 11 === 0 && !isGlitter ? primary : (this.rng() < 0.82 ? primary : alt);
      const color = this.pickColor(palette, isGlitter ? 0.42 : 0.32);
      const life = Math.max(0.3, spec.life * (1 + (this.rng() * 2 - 1) * spec.lifeJitter) * (isGlitter ? 1.0 : 0.98));
      const size = sizeBase * (0.8 + this.rng() * 0.38);
      const v = speed * mag;
      this.emit(
        x, y, z,
        dx * v, dy * v + lift, dz * v,
        color,
        life,
        size,
        spec.drag * (0.92 + this.rng() * 0.16),
        spec.gravity * (0.88 + this.rng() * 0.24),
        spec.trailLen,
        spec.trailFade,
        spec.flicker,
        spec.flickerFreq,
        spec.cooling,
        isGlitter ? 1.28 : 1.2,
        0.8,
      );
    }
    this.figurePistil(x, y, z, spec, alt, speed, count, scale);
    if (isGlitter) this.scheduleGlitter(x, y, z, spec, alt, speed, count, scale);
  }

  /** Smaller contrasting inner sphere nested inside the primary bloom. */
  private figurePistil(
    x: number, y: number, z: number,
    spec: ShellSpec,
    alt: ResolvedPalette,
    speed: number,
    count: number,
    scale: number,
  ): void {
    if (spec.innerRatio <= 0.01) return;
    const innerCount = Math.round(count * spec.innerRatio * 0.86);
    if (innerCount < 6) return;
    const innerSpeed = speed * spec.innerSpeed;
    for (let i = 0; i < innerCount; i++) {
      const dy = 1 - ((i + 0.5) / innerCount) * 2;
      const rr = Math.sqrt(Math.max(0, 1 - dy * dy));
      const theta = i * 2.399963229728653 + this.rng() * 0.2;
      const dx = Math.cos(theta) * rr;
      const dz = Math.sin(theta) * rr;
      const v = innerSpeed * (1 + (this.rng() * 2 - 1) * 0.09);
      const color = this.pickColor(alt, 0.34);
      const life = Math.max(0.3, spec.life * (0.62 + this.rng() * 0.16));
      this.emit(
        x, y, z,
        dx * v, dy * v, dz * v,
        color,
        life,
        spec.size * scale * (0.72 + this.rng() * 0.26),
        spec.drag * 0.9,
        spec.gravity * 0.9,
        Math.min(spec.trailLen, 3),
        spec.trailFade * 0.86,
        spec.flicker * 0.8,
        spec.flickerFreq * 1.08,
        spec.cooling * 0.8,
        1.3,
        0.86,
      );
    }
  }

  /** Delayed twinkling dust left behind by glitter and strobe shells. */
  private scheduleGlitter(
    x: number, y: number, z: number,
    spec: ShellSpec,
    alt: ResolvedPalette,
    speed: number,
    count: number,
    scale: number,
  ): void {
    const waves = 3;
    const perWave = Math.max(4, Math.round(count * 0.09));
    for (let w = 0; w < waves; w++) {
      const delay = 0.38 + w * 0.42 + this.rng() * 0.12;
      this.schedule(delay, () => {
        for (let i = 0; i < perWave; i++) {
          const ang = this.rng() * TAU;
          const rad = speed * (0.22 + this.rng() * 0.36);
          const px = x + Math.cos(ang) * rad * (0.75 + this.rng() * 0.3);
          const py = y + Math.sin(ang) * rad * (0.55 + this.rng() * 0.3) + (this.rng() - 0.5) * 6;
          const pz = z + Math.sin(ang * 1.7 + w) * 4;
          const isMain = i % 3 !== 0;
          const color = this.pickColor(isMain ? alt : { ...alt, primary: alt.secondary, secondary: alt.primary }, 0.38);
          this.emit(
            px, py, pz,
            (this.rng() - 0.5) * 5.2,
            -1.4 - this.rng() * 3.0,
            (this.rng() - 0.5) * 5.2,
            color,
            0.9 + this.rng() * 1.05,
            spec.size * scale * (0.42 + this.rng() * 0.32),
            1.05,
            4.0 + this.rng() * 2.2,
            0,
            0,
            0.95,
            32 + this.rng() * 22,
            0.06,
            1.35,
            0.74,
          );
        }
      });
    }
  }

  private figureRing(
    x: number, y: number, z: number,
    spec: ShellSpec,
    primary: ResolvedPalette,
    alt: ResolvedPalette,
    speed: number,
    count: number,
    scale: number,
    doubleRing: boolean,
  ): void {
    const outerCount = doubleRing ? Math.round(count * 0.56) : count;
    const roll = this.rng() * TAU;
    const tilt = (this.rng() < 0.5 ? -1 : 1) * (0.16 + this.rng() * 0.26);
    const emitRing = (
      n: number, ringSpeed: number, palette: ResolvedPalette, ringRoll: number,
      ringTilt: number, sizeMul: number, lifeMul: number, jitterMul: number,
    ): void => {
      const c1 = Math.cos(ringRoll), s1 = Math.sin(ringRoll);
      const c2 = Math.cos(ringTilt), s2 = Math.sin(ringTilt);
      const phase = this.rng() * TAU;
      for (let i = 0; i < n; i++) {
        const theta = phase + (i / n) * TAU + (this.rng() - 0.5) * (TAU / Math.max(8, n)) * 0.38;
        const ct2 = Math.cos(theta);
        const st2 = Math.sin(theta);
        const vx0 = ct2;
        const vy0 = st2 * c2;
        const vz0 = st2 * s2;
        const dx = vx0 * c1 - vy0 * s1;
        const dy = vx0 * s1 + vy0 * c1;
        const dz = vz0;
        const v = ringSpeed * (1 + (this.rng() * 2 - 1) * spec.speedJitter * jitterMul);
        const color = this.pickColor(palette, 0.28);
        const life = Math.max(0.35, spec.life * (1 + (this.rng() * 2 - 1) * spec.lifeJitter * jitterMul) * lifeMul);
        // Double rings stay razor-crisp: near-zero trail on the inner halo.
        const tl = doubleRing ? (palette === primary ? Math.min(spec.trailLen, 4) : 1) : spec.trailLen;
        const tf = doubleRing && palette !== primary ? Math.min(spec.trailFade, 0.42) : spec.trailFade;
        this.emit(
          x, y, z,
          dx * v, dy * v, dz * v,
          color,
          life,
          spec.size * scale * sizeMul * (0.88 + this.rng() * 0.24),
          spec.drag,
          spec.gravity,
          tl, tf,
          doubleRing ? spec.flicker * 0.55 : spec.flicker,
          spec.flickerFreq,
          spec.cooling,
          1.26,
          0.86,
        );
      }
    };
    emitRing(outerCount, speed, primary, roll, tilt, doubleRing ? 1.04 : 1.02, 1.0, 0.75);
    if (doubleRing) {
      const innerCount = Math.max(12, Math.round(count * 0.34));
      const innerSpeed = speed * clamp(spec.innerRatio + 0.14, 0.4, 0.62);
      emitRing(innerCount, innerSpeed, alt, roll + 0.62 + (this.rng() - 0.5) * 0.4, -tilt * 1.55, 0.94, 0.86, 0.55);
      // A compact centre sparks the jewel-like three-part silhouette.
      const coreCount = Math.max(4, Math.round(count * 0.1));
      for (let i = 0; i < coreCount; i++) {
        const phi = i * 2.399963229728653;
        const yy = 1 - ((i + 0.5) / coreCount) * 2;
        const rr = Math.sqrt(Math.max(0, 1 - yy * yy));
        const p = speed * spec.innerSpeed * (0.56 + this.rng() * 0.12);
        this.emit(
          x, y, z,
          Math.cos(phi) * rr * p, yy * p, Math.sin(phi) * rr * p,
          this.pickColor(alt, 0.3),
          spec.life * 0.72,
          spec.size * scale * 0.78,
          spec.drag,
          spec.gravity,
          1, 0.35,
          spec.flicker * 0.6,
          spec.flickerFreq,
          spec.cooling,
          1.35,
          0.88,
        );
      }
    } else {
      this.figurePistil(x, y, z, spec, alt, speed, count, scale);
    }
    // Faint sparkle halo around the crisp circle adds body without blurring its edge.
    if (!doubleRing) {
      const cr = Math.cos(roll), sr = Math.sin(roll);
      const ct = Math.cos(tilt), st = Math.sin(tilt);
      const haloCount = Math.max(8, Math.round(count * 0.1));
      for (let i = 0; i < haloCount; i++) {
        const theta = (i / haloCount) * TAU + this.rng() * 0.2;
        const ct2 = Math.cos(theta);
        const st2 = Math.sin(theta);
        const vy0 = st2 * ct;
        const vz0 = st2 * st;
        const dx = ct2 * cr - vy0 * sr;
        const dy = ct2 * sr + vy0 * cr;
        const v = speed * (0.92 + this.rng() * 0.16);
        this.emit(
          x, y, z,
          dx * v, dy * v, vz0 * v,
          this.pickColor(alt, 0.4),
          spec.life * 0.72,
          spec.size * scale * 0.6,
          spec.drag * 1.05,
          spec.gravity,
          1, 0.5,
          0.82, 28,
          0.08,
          1.24,
          0.9,
        );
      }
    }
  }

  private figureHeart(
    x: number, y: number, z: number,
    spec: ShellSpec,
    primary: ResolvedPalette,
    alt: ResolvedPalette,
    speed: number,
    count: number,
    scale: number,
  ): void {
    const outerCount = Math.round(count * 0.7);
    const innerCount = Math.max(10, Math.round(count * 0.255));
    const roll = (this.rng() - 0.5) * 0.22;
    const yaw = (this.rng() - 0.5) * 0.38;
    const cr = Math.cos(roll), sr = Math.sin(roll);
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const emitHeart = (n: number, hs: number, palette: ResolvedPalette, sizeMul: number, lifeMul: number): void => {
      for (let i = 0; i < n; i++) {
        const t = (i / n) * TAU + (this.rng() - 0.5) * (TAU / n) * 0.25;
        const s = Math.sin(t);
        const ux = (16 * s * s * s) / 15.8;
        const uy = (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t) + 2.1) / 14.9;
        // Rotate around Y for slight depth, then roll in the screen plane.
        const qx = ux * cy;
        const qy = uy;
        const qz = ux * sy;
        const dx = qx * cr - qy * sr;
        const dy = qx * sr + qy * cr;
        const dz = qz;
        const v = hs * (1 + (this.rng() * 2 - 1) * spec.speedJitter * 0.8);
        this.emit(
          x, y, z,
          dx * v, dy * v, dz * v,
          this.pickColor(palette, 0.3),
          Math.max(0.35, spec.life * (1 + (this.rng() * 2 - 1) * spec.lifeJitter * 0.7) * lifeMul),
          spec.size * scale * sizeMul * (0.86 + this.rng() * 0.28),
          spec.drag,
          spec.gravity,
          Math.min(spec.trailLen, palette === primary ? 3 : 2),
          spec.trailFade * (palette === primary ? 1 : 0.75),
          spec.flicker,
          spec.flickerFreq,
          spec.cooling,
          palette === primary ? 1.24 : 1.32,
          0.86,
        );
      }
    };
    emitHeart(outerCount, speed, primary, 1.04, 1.0);
    emitHeart(innerCount, speed * clamp(spec.innerSpeed + 0.04, 0.5, 0.62), alt, 0.88, 0.82);
  }

  private figurePalm(
    x: number, y: number, z: number,
    spec: ShellSpec,
    primary: ResolvedPalette,
    alt: ResolvedPalette,
    speed: number,
    count: number,
    scale: number,
  ): void {
    const fronds = clamp(Math.round(count / 15), 8, 18);
    const perFrond = Math.max(4, Math.floor(count / fronds));
    for (let f = 0; f < fronds; f++) {
      const az = f * 2.399963229728653 + this.rng() * 0.35;
      const elev = 0.16 + this.rng() * 1.13; // mostly upward-spreading crown
      const ce = Math.cos(elev), se = Math.sin(elev);
      const dirx = Math.cos(az) * ce;
      const diry = se;
      const dirz = Math.sin(az) * ce;
      const frondSpeed = speed * (0.88 + this.rng() * 0.2);
      const frondPalette = f % 4 === 1 ? alt : primary;
      const leaderColor = this.pickColor(frondPalette, 0.25);
      // Thick bright leader with the longest drooping tail.
      this.emit(
        x, y, z,
        dirx * frondSpeed, diry * frondSpeed + 2.6, dirz * frondSpeed,
        leaderColor,
        spec.life * (1.02 + this.rng() * 0.12),
        spec.size * scale * 1.52,
        spec.drag * 0.82,
        spec.gravity * 0.96,
        7,
        Math.min(1, spec.trailFade + 0.04),
        spec.flicker * 0.45,
        spec.flickerFreq,
        Math.min(1, spec.cooling + 0.15),
        1.42,
        0.7,
      );
      for (let j = 1; j < perFrond; j++) {
        const spread = 0.025 + this.rng() * 0.065;
        const sx = dirx + (this.rng() - 0.5) * spread * 2;
        const sy2 = diry + (this.rng() - 0.5) * spread * 2;
        const sz2 = dirz + (this.rng() - 0.5) * spread * 2;
        const inv = 1 / Math.max(0.001, Math.hypot(sx, sy2, sz2));
        const along = j / perFrond;
        const v = frondSpeed * (0.8 + along * 0.24 + (this.rng() - 0.5) * 0.06);
        const col = j % 5 === 0 && frondPalette === primary ? this.pickColor(alt, 0.3) : this.pickColor(frondPalette, 0.36);
        this.emit(
          x, y, z,
          sx * inv * v, sy2 * inv * v + 1.8 + along * 1.4, sz2 * inv * v,
          col,
          Math.max(0.4, spec.life * (0.88 + along * 0.16 + (this.rng() - 0.5) * 0.12)),
          spec.size * scale * (0.82 + this.rng() * 0.34) * (1.04 - along * 0.14),
          spec.drag * (0.86 + this.rng() * 0.1),
          spec.gravity * (0.9 + this.rng() * 0.18),
          spec.trailLen,
          spec.trailFade,
          spec.flicker,
          spec.flickerFreq,
          spec.cooling,
          1.22,
          0.76,
        );
      }
    }
    const innerCount = Math.max(10, Math.round(count * 0.25));
    for (let i = 0; i < innerCount; i++) {
      const dy = 1 - ((i + 0.5) / innerCount) * 2;
      const rr = Math.sqrt(Math.max(0, 1 - dy * dy));
      const th = i * 2.399963229728653;
      const v = speed * spec.innerSpeed * (0.72 + this.rng() * 0.16);
      this.emit(
        x, y, z,
        Math.cos(th) * rr * v, dy * v, Math.sin(th) * rr * v,
        this.pickColor(alt, 0.36),
        spec.life * (0.58 + this.rng() * 0.15),
        spec.size * scale * 0.78,
        spec.drag * 1.05,
        spec.gravity,
        2, 0.6,
        spec.flicker * 1.2,
        spec.flickerFreq * 1.15,
        spec.cooling,
        1.36,
        0.9,
      );
    }
  }

  private figureSaturn(
    x: number, y: number, z: number,
    spec: ShellSpec,
    primary: ResolvedPalette,
    alt: ResolvedPalette,
    speed: number,
    count: number,
    scale: number,
  ): void {
    const sphereCount = Math.round(count * 0.58);
    const ringCount = Math.max(16, count - sphereCount);
    const sizeBase = spec.size * scale;
    // Planet body.
    for (let i = 0; i < sphereCount; i++) {
      const dy = 1 - ((i + 0.5) / sphereCount) * 2;
      const rr = Math.sqrt(Math.max(0, 1 - dy * dy));
      const th = i * 2.399963229728653 + this.rng() * 0.05;
      let mag = 1 + (this.rng() * 2 - 1) * spec.speedJitter;
      if (this.rng() < 0.1) mag *= 0.78;
      const v = speed * 0.82 * mag;
      this.emit(
        x, y, z,
        Math.cos(th) * rr * v, dy * v, Math.sin(th) * rr * v,
        this.pickColor(primary, 0.36),
        Math.max(0.35, spec.life * (1 + (this.rng() * 2 - 1) * spec.lifeJitter)),
        sizeBase * (0.86 + this.rng() * 0.3),
        spec.drag,
        spec.gravity,
        Math.min(spec.trailLen, 4),
        spec.trailFade,
        spec.flicker,
        spec.flickerFreq,
        spec.cooling,
        1.2,
        0.82,
      );
    }
    // Tilted, slightly larger contrasting ring.
    const roll = this.rng() * TAU;
    const tilt = 0.6 + this.rng() * 0.26;
    const cr = Math.cos(roll), sr = Math.sin(roll);
    const ct = Math.cos(tilt), st = Math.sin(tilt);
    const ringSpeed = speed * 1.08;
    const phase = this.rng() * TAU;
    for (let i = 0; i < ringCount; i++) {
      const theta = phase + (i / ringCount) * TAU + (this.rng() - 0.5) * (TAU / ringCount) * 0.35;
      const c2 = Math.cos(theta);
      const s2 = Math.sin(theta);
      const vy0 = s2 * ct;
      const vx0 = c2;
      const dx = vx0 * cr - vy0 * sr;
      const dy = vx0 * sr + vy0 * cr;
      const dz = s2 * st;
      const v = ringSpeed * (1 + (this.rng() * 2 - 1) * spec.speedJitter * 0.55);
      const col = this.pickColor(alt, 0.25);
      this.emit(
        x, y, z,
        dx * v, dy * v, dz * v,
        col,
        Math.max(0.38, spec.life * (0.96 + (this.rng() * 2 - 1) * spec.lifeJitter * 0.6)),
        sizeBase * (0.82 + this.rng() * 0.24),
        spec.drag * 0.96,
        spec.gravity,
        Math.min(spec.trailLen + 1, 5),
        spec.trailFade * 0.9,
        spec.flicker * 0.85,
        spec.flickerFreq,
        spec.cooling * 0.8,
        1.3,
        0.84,
      );
    }
    // Soft core glints inside the planet.
    const coreCount = Math.max(8, Math.round(count * 0.08));
    for (let i = 0; i < coreCount; i++) {
      const phi = i * 2.399963229728653;
      const yy = 1 - ((i + 0.5) / coreCount) * 2;
      const rr = Math.sqrt(Math.max(0, 1 - yy * yy));
      const v = speed * 0.34 * (0.82 + this.rng() * 0.25);
      this.emit(
        x, y, z,
        Math.cos(phi) * rr * v, yy * v, Math.sin(phi) * rr * v,
        this.pickColor(alt, 0.34),
        spec.life * 0.62,
        sizeBase * 0.64,
        spec.drag * 1.2,
        spec.gravity,
        1, 0.4,
        0.86, 28,
        0.05,
        1.36,
        0.9,
      );
    }
  }

  private figureCrossette(
    x: number, y: number, z: number,
    spec: ShellSpec,
    primary: ResolvedPalette,
    alt: ResolvedPalette,
    speed: number,
    count: number,
    scale: number,
  ): void {
    const comets = Math.max(8, Math.min(count, 56));
    const sizeBase = spec.size * scale;
    for (let i = 0; i < comets; i++) {
      // Fibonacci sphere for evenly spaced comets around the sky.
      const dy = 1 - ((i + 0.5) / comets) * 2;
      const rr = Math.sqrt(Math.max(0, 1 - dy * dy));
      const th = i * 2.399963229728653 + this.rng() * 0.12;
      const dx = Math.cos(th) * rr;
      const dz = Math.sin(th) * rr;
      const v = speed * (0.92 + this.rng() * 0.16);
      const vx = dx * v, vy = dy * v + 1.8, vz = dz * v;
      const color = this.pickColor(i % 3 === 0 ? alt : primary, 0.3);
      const cometLife = Math.max(0.4, spec.life * (0.94 + this.rng() * 0.14));
      this.emit(
        x, y, z, vx, vy, vz, color, cometLife,
        sizeBase * 1.32,
        spec.drag, spec.gravity,
        6, Math.min(1, spec.trailFade),
        spec.flicker * 0.35, spec.flickerFreq, spec.cooling,
        1.38, 0.7,
      );
      const splitDelay = cometLife * (0.72 + this.rng() * 0.14);
      const k = Math.max(0.02, spec.drag);
      const pos = predictPosition(x, y, z, vx, vy, vz, k, spec.gravity, splitDelay);
      const sx = pos[0], sy = pos[1], sz = pos[2];
      const childLife = 0.82 + this.rng() * 0.3;
      const dirx = dx, diry = dy, dirz = dz;
      const childColor = this.pickColor(i % 2 === 0 ? alt : primary, 0.32);
      const childSpeed = 12.5 + this.rng() * 4.2;
      this.schedule(splitDelay, () => {
        this.spawnCrossetteChildren(sx, sy, sz, dirx, diry, dirz, childSpeed, childLife, childColor, spec, scale);
      });
    }
  }

  private spawnCrossetteChildren(
    x: number, y: number, z: number,
    dx: number, dy: number, dz: number,
    speed: number,
    life: number,
    color: RGB,
    spec: ShellSpec,
    scale: number,
  ): void {
    // Build an orthonormal basis around the parent direction.
    let ax = 0, ay = 0, az = 1;
    if (Math.abs(dz) > 0.88) { ax = 1; ay = 0; az = 0; }
    // u = normalize(dir × a)
    let ux = dy * az - dz * ay;
    let uy = dz * ax - dx * az;
    let uz = dx * ay - dy * ax;
    let ul = Math.hypot(ux, uy, uz);
    if (ul < 1e-4) { ux = 1; uy = 0; uz = 0; ul = 1; }
    ux /= ul; uy /= ul; uz /= ul;
    // v = dir × u
    let vx = dy * uz - dz * uy;
    let vy = dz * ux - dx * uz;
    let vz = dx * uy - dy * ux;
    const vl = Math.hypot(vx, vy, vz) || 1;
    vx /= vl; vy /= vl; vz /= vl;
    const axes = [
      [ux, uy, uz], [-ux, -uy, -uz], [vx, vy, vz], [-vx, -vy, -vz],
    ];
    const size = spec.size * scale * 1.05;
    for (let a = 0; a < 4; a++) {
      const axis = axes[a];
      // Two close strands per arm keep the cross legs thick and legible.
      for (let j = 0; j < 2; j++) {
        const sgn = j === 0 ? 1 : -1;
        const jx = (this.rng() - 0.5) * 0.06;
        const jy = (this.rng() - 0.5) * 0.06;
        const jz = (this.rng() - 0.5) * 0.06;
        const sp = speed * (0.9 + this.rng() * 0.24) * (j === 0 ? 1 : 0.76);
        const strandColor: RGB = j === 0
          ? color
          : [color[0] * 1.16, color[1] * 0.92 + 0.06, color[2] * 0.7 + 0.04];
        this.emit(
          x, y, z,
          axis[0] * sp * sgn + dx * 3.2 + jx,
          axis[1] * sp * sgn + dy * 3.2 + jy,
          axis[2] * sp * sgn + dz * 3.2 + jz,
          strandColor,
          Math.max(0.35, life * (0.86 + this.rng() * 0.22)),
          size * (0.84 + this.rng() * 0.26),
          0.56, 5.1,
          5, Math.min(1, spec.trailFade),
          0.2 + this.rng() * 0.16, spec.flickerFreq * 1.1, 0.16,
          1.34, 0.76,
        );
      }
    }
  }
}
