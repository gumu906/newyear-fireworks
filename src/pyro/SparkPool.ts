import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DynamicDrawUsage,
  Points,
  ShaderMaterial,
} from 'three';
import type { PyroBudget } from './pyroConfig';
import { PYRO_MAX_SPARKS, PYRO_MAX_TRAIL } from './pyroConfig';
import type { RibbonPool } from './RibbonPool';

const SPARK_VERTEX = /* glsl */ `
  attribute vec3 aColor;
  attribute vec4 aParam;   // size, lifeNorm, flicker, flickerFreq
  attribute vec4 aParam2;  // cooling, fadePower, seed, trailRatio
  uniform float uScale;
  uniform float uTime;
  uniform float uClose;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    float dist = max(8.0, -mv.z);
    float lf = clamp(aParam.y, 0.0, 1.0);
    float phase = uTime * aParam.w + aParam2.z * 6.2831853;
    float wave = 0.5 + 0.5 * sin(phase);
    float strobe = smoothstep(0.12, 0.62, wave);
    float twinkle = 1.0 - aParam.z * (0.78 - 0.72 * strobe);
    float fade = pow(lf, max(0.3, aParam2.y)) * smoothstep(0.0, 0.07, lf);
    float coolT = clamp(aParam2.x * (1.0 - lf), 0.0, 1.0);
    vec3 cooled = aColor * vec3(1.12, 0.44, 0.10);
    vec3 col = mix(aColor, cooled, coolT * 0.82) * mix(1.0, 0.34, coolT);
    vColor = col;
    vAlpha = fade * twinkle * mix(1.0, 0.72, uClose);
    float px = aParam.x * uScale / dist;
    gl_PointSize = clamp(px, 1.15, 52.0) * (0.82 + 0.22 * (1.0 - lf));
    if (vAlpha < 0.004) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  }
`;

const SPARK_FRAGMENT = /* glsl */ `
  precision highp float;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    c.y = -c.y;
    float d = length(c) * 2.0;
    if (d > 1.0) discard;
    float core = exp(-d * d * 7.5);
    float halo = pow(max(0.0, 1.0 - d), 1.9);
    float star = 0.0;
    // Delicate four-point shimmer on the hotter sparks.
    vec2 q = abs(c);
    star = smoothstep(0.025, 0.0, q.x) * smoothstep(0.5, 0.0, q.y)
         + smoothstep(0.025, 0.0, q.y) * smoothstep(0.5, 0.0, q.x);
    float mask = clamp(core * 1.15 + halo * 0.58 + star * 0.22, 0.0, 1.4);
    gl_FragColor = vec4(vColor * (0.95 + core * 1.25), mask * vAlpha);
  }
`;

export interface SparkSpawn {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  r: number;
  g: number;
  b: number;
  life: number;
  size?: number;
  drag?: number;
  gravity?: number;
  flicker?: number;
  flickerFreq?: number;
  cooling?: number;
  fadePower?: number;
  trailLen?: number;
  trailFade?: number;
}

/**
 * Dense additive sparks for burst heads and comet embers. Each live spark keeps
 * seven previous positions and feeds ribbon segments every frame, producing
 * bright hooked tails and crackling drooping strands. Storage is SoA + active
 * count; dying sparks are O(1) swapped, so steady-state GC allocation is zero.
 */
export class SparkPool {
  readonly object: Points<BufferGeometry, ShaderMaterial>;
  readonly capacity: number;
  private readonly material: ShaderMaterial;
  private readonly positionData: Float32Array;
  private readonly colorData: Float32Array;
  private readonly paramData: Float32Array;
  private readonly param2Data: Float32Array;
  private readonly positionAttr: BufferAttribute;
  private readonly colorAttr: BufferAttribute;
  private readonly paramAttr: BufferAttribute;
  private readonly param2Attr: BufferAttribute;

  private readonly px: Float32Array;
  private readonly py: Float32Array;
  private readonly pz: Float32Array;
  private readonly vx: Float32Array;
  private readonly vy: Float32Array;
  private readonly vz: Float32Array;
  private readonly cr: Float32Array;
  private readonly cg: Float32Array;
  private readonly cb: Float32Array;
  private readonly life: Float32Array;
  private readonly maxLife: Float32Array;
  private readonly sz: Float32Array;
  private readonly dr: Float32Array;
  private readonly gr: Float32Array;
  private readonly fl: Float32Array;
  private readonly ff: Float32Array;
  private readonly co: Float32Array;
  private readonly fp: Float32Array;
  private readonly tlen: Uint8Array;
  private readonly tfade: Float32Array;
  private readonly seed: Float32Array;
  private readonly histX: Float32Array;
  private readonly histY: Float32Array;
  private readonly histZ: Float32Array;
  private readonly rng: () => number;
  private count = 0;
  private limit: number;
  private staticDirty = true;

  constructor(rng: () => number, capacity = PYRO_MAX_SPARKS) {
    this.rng = rng;
    this.capacity = Math.max(256, Math.floor(capacity));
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
    this.life = new Float32Array(n);
    this.maxLife = new Float32Array(n);
    this.sz = new Float32Array(n);
    this.dr = new Float32Array(n);
    this.gr = new Float32Array(n);
    this.fl = new Float32Array(n);
    this.ff = new Float32Array(n);
    this.co = new Float32Array(n);
    this.fp = new Float32Array(n);
    this.tlen = new Uint8Array(n);
    this.tfade = new Float32Array(n);
    this.seed = new Float32Array(n);
    this.histX = new Float32Array(n * PYRO_MAX_TRAIL);
    this.histY = new Float32Array(n * PYRO_MAX_TRAIL);
    this.histZ = new Float32Array(n * PYRO_MAX_TRAIL);

    this.positionData = new Float32Array(n * 3);
    this.colorData = new Float32Array(n * 3);
    this.paramData = new Float32Array(n * 4);
    this.param2Data = new Float32Array(n * 4);
    const geometry = new BufferGeometry();
    this.positionAttr = new BufferAttribute(this.positionData, 3);
    this.colorAttr = new BufferAttribute(this.colorData, 3);
    this.paramAttr = new BufferAttribute(this.paramData, 4);
    this.param2Attr = new BufferAttribute(this.param2Data, 4);
    this.positionAttr.setUsage(DynamicDrawUsage);
    this.colorAttr.setUsage(DynamicDrawUsage);
    this.paramAttr.setUsage(DynamicDrawUsage);
    this.param2Attr.setUsage(DynamicDrawUsage);
    geometry.setAttribute('position', this.positionAttr);
    geometry.setAttribute('aColor', this.colorAttr);
    geometry.setAttribute('aParam', this.paramAttr);
    geometry.setAttribute('aParam2', this.param2Attr);
    geometry.setDrawRange(0, 0);
    geometry.boundingSphere = null;
    this.material = new ShaderMaterial({
      uniforms: {
        uScale: { value: 2600 },
        uTime: { value: 0 },
        uClose: { value: 0 },
      },
      vertexShader: SPARK_VERTEX,
      fragmentShader: SPARK_FRAGMENT,
      transparent: true,
      blending: AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      fog: false,
    });
    this.object = new Points(geometry, this.material);
    this.object.name = 'Pyro.sparks';
    this.object.frustumCulled = false;
    this.object.renderOrder = 8;
  }

  setBudget(budget: PyroBudget): void {
    this.limit = Math.max(256, Math.min(this.capacity, budget.sparkLimit));
  }

  /** `scale` is dpr * cssHeight * 0.5 * projection[5] * worldSizeUnit. */
  setViewportScale(scale: number): void {
    this.material.uniforms.uScale.value = Math.max(220, scale);
    this.material.uniforms.uClose.value = 0;
  }

  setTime(time: number): void {
    this.material.uniforms.uTime.value = time;
  }

  get activeCount(): number {
    return this.count;
  }

  get freeSlots(): number {
    return Math.max(0, this.limit - this.count);
  }

  spawn(s: SparkSpawn): boolean {
    if (this.count >= this.limit) return false;
    const i = this.count++;
    this.px[i] = s.x;
    this.py[i] = s.y;
    this.pz[i] = s.z;
    this.vx[i] = s.vx;
    this.vy[i] = s.vy;
    this.vz[i] = s.vz;
    this.cr[i] = s.r;
    this.cg[i] = s.g;
    this.cb[i] = s.b;
    const life = Math.max(0.05, s.life);
    this.life[i] = life;
    this.maxLife[i] = life;
    this.sz[i] = s.size ?? 1.35;
    this.dr[i] = s.drag ?? 0.85;
    this.gr[i] = s.gravity ?? 4.2;
    this.fl[i] = s.flicker ?? 0.1;
    this.ff[i] = s.flickerFreq ?? 18;
    this.co[i] = s.cooling ?? 0.25;
    this.fp[i] = s.fadePower ?? 0.85;
    const tl = Math.max(0, Math.min(PYRO_MAX_TRAIL, Math.round(s.trailLen ?? 2)));
    this.tlen[i] = tl;
    this.tfade[i] = s.trailFade ?? 0.85;
    this.seed[i] = this.rng();
    const h = i * PYRO_MAX_TRAIL;
    for (let k = 0; k < tl; k++) {
      this.histX[h + k] = s.x;
      this.histY[h + k] = s.y;
      this.histZ[h + k] = s.z;
    }
    // Write immediately so a spawn-only frame stays coherent.
    this.positionData[i * 3] = s.x;
    this.positionData[i * 3 + 1] = s.y;
    this.positionData[i * 3 + 2] = s.z;
    this.colorData[i * 3] = s.r;
    this.colorData[i * 3 + 1] = s.g;
    this.colorData[i * 3 + 2] = s.b;
    this.paramData[i * 4] = this.sz[i];
    this.paramData[i * 4 + 1] = 1;
    this.paramData[i * 4 + 2] = this.fl[i];
    this.paramData[i * 4 + 3] = this.ff[i];
    this.param2Data[i * 4] = this.co[i];
    this.param2Data[i * 4 + 1] = this.fp[i];
    this.param2Data[i * 4 + 2] = this.seed[i];
    this.param2Data[i * 4 + 3] = tl / PYRO_MAX_TRAIL;
    this.staticDirty = true;
    return true;
  }

  update(dt: number, ribbons: RibbonPool): void {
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
      const lf = Math.max(0, Math.min(1, nextLife / this.maxLife[i]));
      const px0 = this.px[i];
      const py0 = this.py[i];
      const pz0 = this.pz[i];
      const dragNow = Math.exp(-this.dr[i] * safeDt);
      let nvx = this.vx[i] * dragNow;
      let nvy = this.vy[i] * dragNow - this.gr[i] * safeDt;
      let nvz = this.vz[i] * dragNow;
      // Subtle air shimmer so long golden tails are never mathematically straight.
      const sway = Math.sin(nextLife * 2.7 + this.seed[i] * 31.0) * 0.55 * safeDt;
      nvx += sway * (0.35 + this.seed[i]);
      const nx = px0 + nvx * safeDt;
      const ny = py0 + nvy * safeDt;
      const nz = pz0 + nvz * safeDt;
      this.vx[i] = nvx;
      this.vy[i] = nvy;
      this.vz[i] = nvz;
      this.px[i] = nx;
      this.py[i] = ny;
      this.pz[i] = nz;

      const tl = this.tlen[i];
      const fade = Math.pow(lf, this.fp[i]) * (lf > 0.07 ? 1 : lf / 0.07);
      if (tl > 0) {
        const h = i * PYRO_MAX_TRAIL;
        for (let k = tl - 1; k > 0; k--) {
          this.histX[h + k] = this.histX[h + k - 1];
          this.histY[h + k] = this.histY[h + k - 1];
          this.histZ[h + k] = this.histZ[h + k - 1];
        }
        this.histX[h] = px0;
        this.histY[h] = py0;
        this.histZ[h] = pz0;

        const coolT = this.co[i] * (1 - lf);
        const rr = this.cr[i] * (1 + 0.14 * coolT);
        const gg = this.cg[i] * (1 - 0.36 * coolT);
        const bb = this.cb[i] * (1 - 0.7 * coolT);
        const tailGain = this.tfade[i] * (0.55 + 0.45 * lf);
        let ax = nx;
        let ay = ny;
        let az = nz;
        let prevW = 1;
        for (let k = 0; k < tl; k++) {
          const bx = this.histX[h + k];
          const by = this.histY[h + k];
          const bz = this.histZ[h + k];
          const w = 1 - (k + 1) / (tl + 0.6);
          const dx = bx - ax;
          const dy = by - ay;
          const dz = bz - az;
          if (dx * dx + dy * dy + dz * dz > 0.000015) {
            if (!ribbons.addSegment(
              ax, ay, az, bx, by, bz, rr, gg, bb,
              fade * tailGain * prevW, fade * tailGain * w,
            )) break;
          }
          ax = bx;
          ay = by;
          az = bz;
          prevW = w;
        }
      }

      this.positionData[i * 3] = nx;
      this.positionData[i * 3 + 1] = ny;
      this.positionData[i * 3 + 2] = nz;
      this.colorData[i * 3] = this.cr[i];
      this.colorData[i * 3 + 1] = this.cg[i];
      this.colorData[i * 3 + 2] = this.cb[i];
      this.paramData[i * 4] = this.sz[i];
      this.paramData[i * 4 + 1] = lf;
      this.paramData[i * 4 + 2] = this.fl[i];
      this.paramData[i * 4 + 3] = this.ff[i];
      this.param2Data[i * 4] = this.co[i];
      this.param2Data[i * 4 + 1] = this.fp[i];
      this.param2Data[i * 4 + 2] = this.seed[i];
      this.param2Data[i * 4 + 3] = tl / PYRO_MAX_TRAIL;
      i++;
    }
    const count = this.count;
    if (count > 0) {
      // Positions and life parameters move every frame. Upload only the live
      // prefix instead of the whole capacity-sized buffer (4.48 MB at 80k).
      this.positionAttr.needsUpdate = true;
      this.positionAttr.addUpdateRange(0, count * 3);
      this.paramAttr.needsUpdate = true;
      this.paramAttr.addUpdateRange(0, count * 4);
      // Colour and constant look parameters only change when spawn() appends
      // a slot or removeAt() swaps the tail into a hole.
      if (this.staticDirty) {
        this.colorAttr.needsUpdate = true;
        this.colorAttr.addUpdateRange(0, count * 3);
        this.param2Attr.needsUpdate = true;
        this.param2Attr.addUpdateRange(0, count * 4);
        this.staticDirty = false;
      }
    }
    this.object.geometry.setDrawRange(0, count);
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
      this.life[i] = this.life[last];
      this.maxLife[i] = this.maxLife[last];
      this.sz[i] = this.sz[last];
      this.dr[i] = this.dr[last];
      this.gr[i] = this.gr[last];
      this.fl[i] = this.fl[last];
      this.ff[i] = this.ff[last];
      this.co[i] = this.co[last];
      this.fp[i] = this.fp[last];
      this.tlen[i] = this.tlen[last];
      this.tfade[i] = this.tfade[last];
      this.seed[i] = this.seed[last];
      const hi = i * PYRO_MAX_TRAIL;
      const hl = last * PYRO_MAX_TRAIL;
      for (let k = 0; k < PYRO_MAX_TRAIL; k++) {
        this.histX[hi + k] = this.histX[hl + k];
        this.histY[hi + k] = this.histY[hl + k];
        this.histZ[hi + k] = this.histZ[hl + k];
      }
      this.positionData[i * 3] = this.positionData[last * 3];
      this.positionData[i * 3 + 1] = this.positionData[last * 3 + 1];
      this.positionData[i * 3 + 2] = this.positionData[last * 3 + 2];
      this.colorData[i * 3] = this.colorData[last * 3];
      this.colorData[i * 3 + 1] = this.colorData[last * 3 + 1];
      this.colorData[i * 3 + 2] = this.colorData[last * 3 + 2];
      for (let k = 0; k < 4; k++) {
        this.paramData[i * 4 + k] = this.paramData[last * 4 + k];
        this.param2Data[i * 4 + k] = this.param2Data[last * 4 + k];
      }
      this.staticDirty = true;
    }
  }

  clear(): void {
    this.count = 0;
    this.staticDirty = true;
    this.object.geometry.setDrawRange(0, 0);
  }

  dispose(): void {
    this.object.geometry.dispose();
    this.material.dispose();
  }
}
