import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DynamicDrawUsage,
  Points,
  ShaderMaterial,
} from 'three';
import type { PyroBudget } from './pyroConfig';
import { PYRO_MAX_ROCKETS } from './pyroConfig';
import type { ResolvedPalette, RGB, ShellSpec } from './FireworkCatalog';
import type { RibbonPool } from './RibbonPool';

const ROCKET_HEAD_VERTEX = /* glsl */ `
  attribute vec3 aColor;
  uniform float uScale;
  varying vec3 vColor;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    float dist = max(4.0, -mv.z);
    gl_PointSize = clamp(2.8 * uScale / dist, 2.4, 22.0);
    vColor = aColor;
  }
`;

const ROCKET_HEAD_FRAGMENT = /* glsl */ `
  precision highp float;
  varying vec3 vColor;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c) * 2.0;
    if (d > 1.0) discard;
    float core = exp(-d * d * 8.0);
    float halo = pow(max(0.0, 1.0 - d), 2.2);
    vec3 col = vColor * (0.6 + 1.5 * core) + vec3(1.0, 0.97, 0.9) * smoothstep(0.38, 0.05, d);
    gl_FragColor = vec4(col, clamp(core + halo * 0.6, 0.0, 1.2));
  }
`;

export interface RocketLaunch {
  targetX: number;
  targetY: number;
  targetZ: number;
  startX?: number;
  startY?: number;
  startZ?: number;
  travelTime?: number;
  spec: ShellSpec;
  primary: ResolvedPalette;
  alternate?: ResolvedPalette;
  countScale?: number;
  /** Lateral bow amplitude in metres (default 4.5). */
  curl?: number;
  trailColor?: RGB;
  /** Explosion particle scale. */
  scale: number;
}

export interface RocketArrival {
  x: number;
  y: number;
  z: number;
  spec: ShellSpec;
  primary: ResolvedPalette;
  alternate?: ResolvedPalette;
  countScale: number;
  scale: number;
}

export interface RocketTrailHint {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  r: number;
  g: number;
  b: number;
}

export interface RocketCallbacks {
  onArrive: (arrival: RocketArrival) => void;
  onTrail: (hint: RocketTrailHint) => void;
}

const HISTORY = 9;
const TAU = Math.PI * 2;

function localClamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

/**
 * Rising shell carriers. Each rocket follows a decelerating ballistic arc to
 * its burst point, feeds a long gold ribbon tail, sheds small ember sparks
 * and raises `onArrive` at its apex so PyroEngine can explode the payload.
 */
export class RocketPool {
  readonly object: Points<BufferGeometry, ShaderMaterial>;
  readonly capacity: number;
  private readonly material: ShaderMaterial;
  private readonly positionData: Float32Array;
  private readonly colorData: Float32Array;
  private readonly positionAttr: BufferAttribute;
  private readonly colorAttr: BufferAttribute;

  private readonly sx: Float32Array;
  private readonly sy: Float32Array;
  private readonly sz: Float32Array;
  private readonly tx: Float32Array;
  private readonly ty: Float32Array;
  private readonly tz: Float32Array;
  private readonly age: Float32Array;
  private readonly travelTime: Float32Array;
  private readonly curveX: Float32Array;
  private readonly curveZ: Float32Array;
  private readonly phase: Float32Array;
  private readonly trailR: Float32Array;
  private readonly trailG: Float32Array;
  private readonly trailB: Float32Array;
  private readonly trailAcc: Float32Array;
  private readonly curX: Float32Array;
  private readonly curY: Float32Array;
  private readonly curZ: Float32Array;
  private readonly histX: Float32Array;
  private readonly histY: Float32Array;
  private readonly histZ: Float32Array;
  private readonly payloadSpec: Array<ShellSpec | null>;
  private readonly payloadPrimary: Array<ResolvedPalette | null>;
  private readonly payloadAlt: Array<ResolvedPalette | null>;
  private readonly payloadCountScale: Float32Array;
  private readonly payloadScale: Float32Array;

  private count = 0;
  private limit: number;
  private readonly rng: () => number;

  constructor(rng: () => number, capacity = PYRO_MAX_ROCKETS) {
    this.rng = rng;
    this.capacity = Math.max(4, Math.floor(capacity));
    this.limit = this.capacity;
    const n = this.capacity;
    this.sx = new Float32Array(n);
    this.sy = new Float32Array(n);
    this.sz = new Float32Array(n);
    this.tx = new Float32Array(n);
    this.ty = new Float32Array(n);
    this.tz = new Float32Array(n);
    this.age = new Float32Array(n);
    this.travelTime = new Float32Array(n);
    this.curveX = new Float32Array(n);
    this.curveZ = new Float32Array(n);
    this.phase = new Float32Array(n);
    this.trailR = new Float32Array(n);
    this.trailG = new Float32Array(n);
    this.trailB = new Float32Array(n);
    this.trailAcc = new Float32Array(n);
    this.curX = new Float32Array(n);
    this.curY = new Float32Array(n);
    this.curZ = new Float32Array(n);
    this.histX = new Float32Array(n * HISTORY);
    this.histY = new Float32Array(n * HISTORY);
    this.histZ = new Float32Array(n * HISTORY);
    this.payloadSpec = new Array<ShellSpec | null>(n).fill(null);
    this.payloadPrimary = new Array<ResolvedPalette | null>(n).fill(null);
    this.payloadAlt = new Array<ResolvedPalette | null>(n).fill(null);
    this.payloadCountScale = new Float32Array(n);
    this.payloadScale = new Float32Array(n);

    this.positionData = new Float32Array(n * 3);
    this.colorData = new Float32Array(n * 3);
    const geometry = new BufferGeometry();
    this.positionAttr = new BufferAttribute(this.positionData, 3);
    this.colorAttr = new BufferAttribute(this.colorData, 3);
    this.positionAttr.setUsage(DynamicDrawUsage);
    this.colorAttr.setUsage(DynamicDrawUsage);
    geometry.setAttribute('position', this.positionAttr);
    geometry.setAttribute('aColor', this.colorAttr);
    geometry.setDrawRange(0, 0);
    this.material = new ShaderMaterial({
      uniforms: { uScale: { value: 820 } },
      vertexShader: ROCKET_HEAD_VERTEX,
      fragmentShader: ROCKET_HEAD_FRAGMENT,
      transparent: true,
      blending: AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      fog: false,
    });
    this.object = new Points(geometry, this.material);
    this.object.name = 'Pyro.rockets';
    this.object.frustumCulled = false;
    this.object.renderOrder = 7;
  }

  setBudget(budget: PyroBudget): void {
    this.limit = Math.max(4, Math.min(this.capacity, budget.rocketLimit));
  }

  setViewportScale(scale: number): void {
    this.material.uniforms.uScale.value = Math.max(200, scale);
  }

  get activeCount(): number {
    return this.count;
  }

  /** Schedule a shell carrier. Returns false only when the rocket budget is full. */
  launch(launch: RocketLaunch): boolean {
    if (this.count >= this.limit) return false;
    const i = this.count++;
    const targetY = Math.max(12, launch.targetY);
    const sx = launch.startX ?? launch.targetX + (this.rng() - 0.5) * 10;
    const sy = launch.startY ?? 1.1;
    const sz = launch.startZ ?? launch.targetZ + 34;
    const dy = Math.max(20, targetY - sy);
    const horiz = Math.hypot(launch.targetX - sx, launch.targetZ - sz);
    const defaultTime = localClamp(dy / 72 + horiz / 260, 0.72, 2.05);
    this.sx[i] = sx;
    this.sy[i] = sy;
    this.sz[i] = sz;
    this.tx[i] = launch.targetX;
    this.ty[i] = targetY;
    this.tz[i] = launch.targetZ;
    this.age[i] = 0;
    this.travelTime[i] = Math.max(0.35, launch.travelTime ?? defaultTime);
    const curl = launch.curl ?? 4.5;
    this.curveX[i] = (this.rng() - 0.5) * 2 * curl;
    this.curveZ[i] = (this.rng() - 0.5) * 1.0 * curl;
    this.phase[i] = this.rng() * TAU;
    const tc = launch.trailColor ?? [1.0, 0.78, 0.46];
    this.trailR[i] = tc[0];
    this.trailG[i] = tc[1];
    this.trailB[i] = tc[2];
    this.trailAcc[i] = this.rng() * 0.03;
    this.curX[i] = sx;
    this.curY[i] = sy;
    this.curZ[i] = sz;
    const h = i * HISTORY;
    for (let k = 0; k < HISTORY; k++) {
      this.histX[h + k] = sx;
      this.histY[h + k] = sy;
      this.histZ[h + k] = sz;
    }
    this.payloadSpec[i] = launch.spec;
    this.payloadPrimary[i] = launch.primary;
    this.payloadAlt[i] = launch.alternate ?? null;
    this.payloadCountScale[i] = launch.countScale ?? 1;
    this.payloadScale[i] = launch.scale;
    return true;
  }

  update(dt: number, ribbons: RibbonPool, callbacks: RocketCallbacks): void {
    if (dt <= 0) return;
    let i = 0;
    while (i < this.count) {
      const nextAge = this.age[i] + dt;
      const T = this.travelTime[i];
      if (nextAge >= T) {
        const arrival: RocketArrival = {
          x: this.tx[i],
          y: this.ty[i],
          z: this.tz[i],
          spec: this.payloadSpec[i] as ShellSpec,
          primary: this.payloadPrimary[i] as ResolvedPalette,
          alternate: this.payloadAlt[i] ?? undefined,
          countScale: this.payloadCountScale[i],
          scale: this.payloadScale[i],
        };
        this.removeAt(i);
        callbacks.onArrive(arrival);
        continue;
      }

      this.age[i] = nextAge;
      const u = nextAge / T;
      const px = this.curX[i];
      const py = this.curY[i];
      const pz = this.curZ[i];
      const h = i * HISTORY;
      for (let k = HISTORY - 1; k > 0; k--) {
        this.histX[h + k] = this.histX[h + k - 1];
        this.histY[h + k] = this.histY[h + k - 1];
        this.histZ[h + k] = this.histZ[h + k - 1];
      }
      this.histX[h] = px;
      this.histY[h] = py;
      this.histZ[h] = pz;

      const vertical = 1 - (1 - u) * (1 - u);
      const bow = Math.sin(Math.PI * u);
      const wobble = Math.sin(u * 13 + this.phase[i]) * 0.32 * Math.sin(Math.PI * u);
      const nx = this.sx[i] + (this.tx[i] - this.sx[i]) * u + this.curveX[i] * bow + wobble;
      const ny = this.sy[i] + (this.ty[i] - this.sy[i]) * vertical;
      const nz = this.sz[i] + (this.tz[i] - this.sz[i]) * u + this.curveZ[i] * bow;
      this.curX[i] = nx;
      this.curY[i] = ny;
      this.curZ[i] = nz;

      this.positionData[i * 3] = nx;
      this.positionData[i * 3 + 1] = ny;
      this.positionData[i * 3 + 2] = nz;
      this.colorData[i * 3] = this.trailR[i] * 1.25 + 0.35;
      this.colorData[i * 3 + 1] = this.trailG[i] * 1.25 + 0.30;
      this.colorData[i * 3 + 2] = this.trailB[i] * 1.25 + 0.22;

      // Long tapered comet tail built from the last nine positions.
      const baseAlpha = 0.96 * (0.45 + 0.55 * Math.min(1, u * 7));
      let ax = nx;
      let ay = ny;
      let az = nz;
      for (let k = 0; k < HISTORY; k++) {
        const bx = this.histX[h + k];
        const by = this.histY[h + k];
        const bz = this.histZ[h + k];
        const dx = bx - ax;
        const dy2 = by - ay;
        const dz = bz - az;
        if (dx * dx + dy2 * dy2 + dz * dz > 0.00002) {
          const t0 = Math.pow(1 - k / HISTORY, 1.35);
          const t1 = Math.pow(1 - (k + 1) / HISTORY, 1.35);
          if (!ribbons.addSegment(
            ax, ay, az, bx, by, bz,
            this.trailR[i], this.trailG[i], this.trailB[i],
            baseAlpha * t0, baseAlpha * t1,
          )) break;
        }
        ax = bx;
        ay = by;
        az = bz;
      }

      // Shed crackly gold sparks along the ascent.
      this.trailAcc[i] += dt;
      let emitted = 0;
      while (this.trailAcc[i] >= 0.027 && emitted < 2) {
        this.trailAcc[i] -= 0.027;
        emitted++;
        const jitter = 0.8 + this.rng() * 0.5;
        callbacks.onTrail({
          x: nx + (this.rng() - 0.5) * 0.9,
          y: ny + (this.rng() - 0.5) * 0.9,
          z: nz + (this.rng() - 0.5) * 0.9,
          vx: (px - nx) * 7 * jitter + (this.rng() - 0.5) * 5,
          vy: (py - ny) * 7 * jitter + (this.rng() - 0.5) * 5 - 2,
          vz: (pz - nz) * 7 * jitter + (this.rng() - 0.5) * 5,
          r: this.trailR[i],
          g: this.trailG[i] * 0.93,
          b: this.trailB[i] * 0.8,
        });
      }
      i++;
    }
    this.object.geometry.setDrawRange(0, this.count);
    this.positionAttr.needsUpdate = true;
    this.colorAttr.needsUpdate = true;
  }

  clear(): void {
    this.count = 0;
    for (let i = 0; i < this.capacity; i++) {
      this.payloadSpec[i] = null;
      this.payloadPrimary[i] = null;
      this.payloadAlt[i] = null;
    }
    this.object.geometry.setDrawRange(0, 0);
  }

  private removeAt(i: number): void {
    const last = --this.count;
    if (i !== last) {
      this.sx[i] = this.sx[last];
      this.sy[i] = this.sy[last];
      this.sz[i] = this.sz[last];
      this.tx[i] = this.tx[last];
      this.ty[i] = this.ty[last];
      this.tz[i] = this.tz[last];
      this.age[i] = this.age[last];
      this.travelTime[i] = this.travelTime[last];
      this.curveX[i] = this.curveX[last];
      this.curveZ[i] = this.curveZ[last];
      this.phase[i] = this.phase[last];
      this.trailR[i] = this.trailR[last];
      this.trailG[i] = this.trailG[last];
      this.trailB[i] = this.trailB[last];
      this.trailAcc[i] = this.trailAcc[last];
      this.curX[i] = this.curX[last];
      this.curY[i] = this.curY[last];
      this.curZ[i] = this.curZ[last];
      const hi = i * HISTORY;
      const hl = last * HISTORY;
      for (let k = 0; k < HISTORY; k++) {
        this.histX[hi + k] = this.histX[hl + k];
        this.histY[hi + k] = this.histY[hl + k];
        this.histZ[hi + k] = this.histZ[hl + k];
      }
      this.payloadSpec[i] = this.payloadSpec[last];
      this.payloadPrimary[i] = this.payloadPrimary[last];
      this.payloadAlt[i] = this.payloadAlt[last];
      this.payloadCountScale[i] = this.payloadCountScale[last];
      this.payloadScale[i] = this.payloadScale[last];
      this.positionData[i * 3] = this.positionData[last * 3];
      this.positionData[i * 3 + 1] = this.positionData[last * 3 + 1];
      this.positionData[i * 3 + 2] = this.positionData[last * 3 + 2];
      this.colorData[i * 3] = this.colorData[last * 3];
      this.colorData[i * 3 + 1] = this.colorData[last * 3 + 1];
      this.colorData[i * 3 + 2] = this.colorData[last * 3 + 2];
    }
    this.payloadSpec[last] = null;
    this.payloadPrimary[last] = null;
    this.payloadAlt[last] = null;
  }

  dispose(): void {
    this.object.geometry.dispose();
    this.material.dispose();
  }
}
