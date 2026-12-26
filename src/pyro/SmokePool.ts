import {
  BufferAttribute,
  BufferGeometry,
  DynamicDrawUsage,
  NormalBlending,
  Points,
  ShaderMaterial,
} from 'three';
import type { PyroBudget } from './pyroConfig';
import { PYRO_MAX_SMOKE } from './pyroConfig';

const SMOKE_VERTEX = /* glsl */ `
  attribute vec4 aColor;  // rgb + alpha
  attribute vec4 aParam;  // size, ageNorm, seed, fade
  uniform float uScale;
  varying vec4 vColor;
  varying float vAge;
  varying float vSeed;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    float dist = max(12.0, -mv.z);
    gl_PointSize = clamp(aParam.x * uScale / dist, 4.0, 260.0);
    vColor = vec4(aColor.rgb, aColor.a * aParam.w);
    vAge = aParam.y;
    vSeed = aParam.z;
  }
`;

const SMOKE_FRAGMENT = /* glsl */ `
  precision highp float;
  varying vec4 vColor;
  varying float vAge;
  varying float vSeed;
  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
               mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c) * 2.0;
    if (d > 1.0) discard;
    float ang = atan(c.y, c.x);
    float billow = noise(c * 4.2 + vSeed * 19.0) * 0.62
                 + noise(c * 8.5 + ang * 0.7 + vSeed * 7.0) * 0.38;
    float soft = smoothstep(1.0, 0.16, d + (billow - 0.5) * 0.34);
    float ragged = 0.55 + 0.45 * billow;
    float alpha = vColor.a * soft * ragged;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(vColor.rgb * (0.8 + 0.25 * billow), alpha);
  }
`;

export interface SmokeSpawn {
  x: number;
  y: number;
  z: number;
  vx?: number;
  vy?: number;
  vz?: number;
  life?: number;
  size?: number;
  grow?: number;
  r?: number;
  g?: number;
  b?: number;
  alpha?: number;
  seed?: number;
}

/** Translucent, slowly expanding powder-smoke puffs lit by nearby burst colour. */
export class SmokePool {
  readonly object: Points<BufferGeometry, ShaderMaterial>;
  readonly capacity: number;
  private readonly material: ShaderMaterial;
  private readonly px: Float32Array;
  private readonly py: Float32Array;
  private readonly pz: Float32Array;
  private readonly vx: Float32Array;
  private readonly vy: Float32Array;
  private readonly vz: Float32Array;
  private readonly cr: Float32Array;
  private readonly cg: Float32Array;
  private readonly cb: Float32Array;
  private readonly ca: Float32Array;
  private readonly life: Float32Array;
  private readonly maxLife: Float32Array;
  private readonly sz: Float32Array;
  private readonly grow: Float32Array;
  private readonly seed: Float32Array;
  private readonly positionData: Float32Array;
  private readonly colorData: Float32Array;
  private readonly paramData: Float32Array;
  private readonly positionAttr: BufferAttribute;
  private readonly colorAttr: BufferAttribute;
  private readonly paramAttr: BufferAttribute;
  private readonly rng: () => number;
  private count = 0;
  private limit: number;
  private lastCount = 0;

  constructor(rng: () => number, capacity = PYRO_MAX_SMOKE) {
    this.rng = rng;
    this.capacity = Math.max(16, Math.floor(capacity));
    this.limit = this.capacity;
    const n = this.capacity;
    this.px = new Float32Array(n);
    this.py = new Float32Array(n);
    this.pz = new Float32Array(n);
    this.vx = new Float32Array(n);
    this.vy = new Float32Array(n);
    this.vz = new Float32Array(n);
    this.cr = new Float32Array(n);
    this.cg = new Float32Array(n);
    this.cb = new Float32Array(n);
    this.ca = new Float32Array(n);
    this.life = new Float32Array(n);
    this.maxLife = new Float32Array(n);
    this.sz = new Float32Array(n);
    this.grow = new Float32Array(n);
    this.seed = new Float32Array(n);
    this.positionData = new Float32Array(n * 3);
    this.colorData = new Float32Array(n * 4);
    this.paramData = new Float32Array(n * 4);
    const geometry = new BufferGeometry();
    this.positionAttr = new BufferAttribute(this.positionData, 3);
    this.colorAttr = new BufferAttribute(this.colorData, 4);
    this.paramAttr = new BufferAttribute(this.paramData, 4);
    this.positionAttr.setUsage(DynamicDrawUsage);
    this.colorAttr.setUsage(DynamicDrawUsage);
    this.paramAttr.setUsage(DynamicDrawUsage);
    geometry.setAttribute('position', this.positionAttr);
    geometry.setAttribute('aColor', this.colorAttr);
    geometry.setAttribute('aParam', this.paramAttr);
    geometry.setDrawRange(0, 0);
    this.material = new ShaderMaterial({
      uniforms: { uScale: { value: 2600 } },
      vertexShader: SMOKE_VERTEX,
      fragmentShader: SMOKE_FRAGMENT,
      transparent: true,
      blending: NormalBlending,
      depthWrite: false,
      depthTest: true,
      fog: false,
    });
    this.object = new Points(geometry, this.material);
    this.object.name = 'Pyro.smoke';
    this.object.frustumCulled = false;
    this.object.renderOrder = 5;
  }

  setBudget(budget: PyroBudget): void {
    this.limit = Math.max(16, Math.min(this.capacity, budget.smokeLimit));
  }

  setViewportScale(scale: number): void {
    this.material.uniforms.uScale.value = Math.max(220, scale);
  }

  get activeCount(): number {
    return this.count;
  }

  spawn(s: SmokeSpawn): boolean {
    if (this.count >= this.limit) return false;
    const i = this.count++;
    const glow = 0.72 + this.rng() * 0.5;
    this.px[i] = s.x;
    this.py[i] = s.y;
    this.pz[i] = s.z;
    this.vx[i] = s.vx ?? (this.rng() - 0.5) * 2.4;
    this.vy[i] = s.vy ?? 0.25 + this.rng() * 0.55;
    this.vz[i] = s.vz ?? (this.rng() - 0.5) * 2.4;
    this.cr[i] = (s.r ?? 0.52) * glow;
    this.cg[i] = (s.g ?? 0.48) * glow;
    this.cb[i] = (s.b ?? 0.44) * glow;
    this.ca[i] = s.alpha ?? 0.115;
    const life = s.life ?? 6.2 + this.rng() * 3.2;
    this.life[i] = life;
    this.maxLife[i] = life;
    this.sz[i] = s.size ?? (9 + this.rng() * 7);
    this.grow[i] = s.grow ?? (10 + this.rng() * 9);
    this.seed[i] = s.seed ?? this.rng();
    return true;
  }

  update(dt: number): void {
    if (dt <= 0 && this.count === 0) return;
    const safeDt = Math.min(dt, 0.05);
    let i = 0;
    while (i < this.count) {
      const nextLife = this.life[i] - dt;
      if (nextLife <= 0) {
        this.removeAt(i);
        continue;
      }
      this.life[i] = nextLife;
      const age = 1 - nextLife / this.maxLife[i];
      const damp = Math.exp(-0.28 * safeDt);
      this.vx[i] *= damp;
      this.vz[i] *= damp;
      this.vy[i] = this.vy[i] * damp + 0.16 * safeDt;
      this.px[i] += this.vx[i] * safeDt;
      this.py[i] += this.vy[i] * safeDt;
      this.pz[i] += this.vz[i] * safeDt;
      const ease = 1 - Math.pow(1 - age, 2.1);
      const size = this.sz[i] + this.grow[i] * ease;
      const fadeIn = Math.min(1, age / 0.1);
      const fadeOut = Math.pow(1 - age, 1.7);
      const alpha = fadeIn * fadeOut;
      this.positionData[i * 3] = this.px[i];
      this.positionData[i * 3 + 1] = this.py[i];
      this.positionData[i * 3 + 2] = this.pz[i];
      this.colorData[i * 4] = this.cr[i];
      this.colorData[i * 4 + 1] = this.cg[i];
      this.colorData[i * 4 + 2] = this.cb[i];
      this.colorData[i * 4 + 3] = this.ca[i] * (0.55 + 0.45 * (1 - age));
      this.paramData[i * 4] = size;
      this.paramData[i * 4 + 1] = age;
      this.paramData[i * 4 + 2] = this.seed[i];
      this.paramData[i * 4 + 3] = alpha;
      i++;
    }
    if (this.count !== this.lastCount || this.count > 0) {
      this.positionAttr.needsUpdate = true;
      this.colorAttr.needsUpdate = true;
      this.paramAttr.needsUpdate = true;
    }
    this.object.geometry.setDrawRange(0, this.count);
    this.lastCount = this.count;
  }

  private removeAt(i: number): void {
    const last = --this.count;
    if (i !== last) {
      this.px[i] = this.px[last];
      this.py[i] = this.py[last];
      this.pz[i] = this.pz[last];
      this.vx[i] = this.vx[last];
      this.vy[i] = this.vy[last];
      this.vz[i] = this.vz[last];
      this.cr[i] = this.cr[last];
      this.cg[i] = this.cg[last];
      this.cb[i] = this.cb[last];
      this.ca[i] = this.ca[last];
      this.life[i] = this.life[last];
      this.maxLife[i] = this.maxLife[last];
      this.sz[i] = this.sz[last];
      this.grow[i] = this.grow[last];
      this.seed[i] = this.seed[last];
      // Per-frame values are rewritten fully during update; copy once for the rare swap at rest.
      for (let k = 0; k < 3; k++) {
        this.positionData[i * 3 + k] = this.positionData[last * 3 + k];
        this.paramData[i * 4 + k] = this.paramData[last * 4 + k];
      }
      for (let k = 0; k < 4; k++) this.colorData[i * 4 + k] = this.colorData[last * 4 + k];
      this.paramData[i * 4 + 3] = this.paramData[last * 4 + 3];
    }
  }

  clear(): void {
    this.count = 0;
    this.object.geometry.setDrawRange(0, 0);
  }

  dispose(): void {
    this.object.geometry.dispose();
    this.material.dispose();
  }
}
