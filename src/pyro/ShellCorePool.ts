import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DynamicDrawUsage,
  Points,
  ShaderMaterial,
} from 'three';
import { PYRO_MAX_CORES } from './pyroConfig';

const CORE_VERTEX = /* glsl */ `
  attribute vec4 aColor;
  attribute vec4 aParam;  // size(world), alpha, seed, flare
  uniform float uScale;
  varying vec4 vColor;
  varying float vAlpha;
  varying float vFlare;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    float dist = max(14.0, -mv.z);
    gl_PointSize = clamp(aParam.x * uScale / dist, 10.0, 380.0);
    vColor = aColor;
    vAlpha = aParam.y;
    vFlare = aParam.w;
  }
`;

const CORE_FRAGMENT = /* glsl */ `
  precision highp float;
  varying vec4 vColor;
  varying float vAlpha;
  varying float vFlare;
  void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;
    float core = exp(-r * r * 22.0);
    float bloom = exp(-r * r * 4.2) * 0.36;
    float halo = pow(max(0.0, 1.0 - r), 3.0) * 0.22;
    float hSpike = exp(-abs(p.y) * 34.0) * exp(-abs(p.x) * 3.8) * vFlare;
    float vSpike = exp(-abs(p.x) * 34.0) * exp(-abs(p.y) * 3.8) * vFlare * 0.7;
    float spikes = (hSpike + vSpike) * 0.55;
    float energy = core * 1.55 + bloom + halo + spikes;
    vec3 tint = mix(vColor.rgb, vec3(1.0, 0.97, 0.88), clamp(core * 0.85 + spikes, 0.0, 0.92));
    gl_FragColor = vec4(tint * energy, clamp((core + bloom + halo + spikes) * vAlpha, 0.0, 1.6));
  }
`;

export interface CoreSpawn {
  x: number;
  y: number;
  z: number;
  size: number;
  life?: number;
  r?: number;
  g?: number;
  b?: number;
  alpha?: number;
  flare?: number;
}

/**
 * Short-lived bloom sprites at the heart of every break, giving each shell
 * a bright white-gold punch before the coloured stars take over.
 */
export class ShellCorePool {
  readonly object: Points<BufferGeometry, ShaderMaterial>;
  readonly capacity: number;
  private readonly material: ShaderMaterial;
  private readonly px: Float32Array;
  private readonly py: Float32Array;
  private readonly pz: Float32Array;
  private readonly cr: Float32Array;
  private readonly cg: Float32Array;
  private readonly cb: Float32Array;
  private readonly baseSize: Float32Array;
  private readonly peakAlpha: Float32Array;
  private readonly flare: Float32Array;
  private readonly life: Float32Array;
  private readonly maxLife: Float32Array;
  private readonly posData: Float32Array;
  private readonly colorData: Float32Array;
  private readonly paramData: Float32Array;
  private readonly posAttr: BufferAttribute;
  private readonly colorAttr: BufferAttribute;
  private readonly paramAttr: BufferAttribute;
  private count = 0;

  constructor(capacity = PYRO_MAX_CORES) {
    this.capacity = Math.max(8, Math.floor(capacity));
    const n = this.capacity;
    this.px = new Float32Array(n);
    this.py = new Float32Array(n);
    this.pz = new Float32Array(n);
    this.cr = new Float32Array(n);
    this.cg = new Float32Array(n);
    this.cb = new Float32Array(n);
    this.baseSize = new Float32Array(n);
    this.peakAlpha = new Float32Array(n);
    this.flare = new Float32Array(n);
    this.life = new Float32Array(n);
    this.maxLife = new Float32Array(n);
    this.posData = new Float32Array(n * 3);
    this.colorData = new Float32Array(n * 4);
    this.paramData = new Float32Array(n * 4);
    const geometry = new BufferGeometry();
    this.posAttr = new BufferAttribute(this.posData, 3);
    this.colorAttr = new BufferAttribute(this.colorData, 4);
    this.paramAttr = new BufferAttribute(this.paramData, 4);
    this.posAttr.setUsage(DynamicDrawUsage);
    this.colorAttr.setUsage(DynamicDrawUsage);
    this.paramAttr.setUsage(DynamicDrawUsage);
    geometry.setAttribute('position', this.posAttr);
    geometry.setAttribute('aColor', this.colorAttr);
    geometry.setAttribute('aParam', this.paramAttr);
    geometry.setDrawRange(0, 0);
    this.material = new ShaderMaterial({
      uniforms: { uScale: { value: 2600 } },
      vertexShader: CORE_VERTEX,
      fragmentShader: CORE_FRAGMENT,
      transparent: true,
      blending: AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      fog: false,
    });
    this.object = new Points(geometry, this.material);
    this.object.name = 'Pyro.shellCores';
    this.object.frustumCulled = false;
    this.object.renderOrder = 9;
  }

  setViewportScale(scale: number): void {
    this.material.uniforms.uScale.value = Math.max(240, scale);
  }

  get activeCount(): number {
    return this.count;
  }

  spawn(s: CoreSpawn): boolean {
    if (this.count >= this.capacity) return false;
    const i = this.count++;
    this.px[i] = s.x;
    this.py[i] = s.y;
    this.pz[i] = s.z;
    this.cr[i] = s.r ?? 1.0;
    this.cg[i] = s.g ?? 0.82;
    this.cb[i] = s.b ?? 0.52;
    this.baseSize[i] = s.size;
    this.peakAlpha[i] = s.alpha ?? 1.0;
    this.flare[i] = s.flare ?? 0.85;
    const life = s.life ?? 0.42;
    this.life[i] = life;
    this.maxLife[i] = life;
    return true;
  }

  update(dt: number): void {
    let i = 0;
    while (i < this.count) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        const last = --this.count;
        if (i !== last) {
          this.px[i] = this.px[last];
          this.py[i] = this.py[last];
          this.pz[i] = this.pz[last];
          this.cr[i] = this.cr[last];
          this.cg[i] = this.cg[last];
          this.cb[i] = this.cb[last];
          this.baseSize[i] = this.baseSize[last];
          this.peakAlpha[i] = this.peakAlpha[last];
          this.flare[i] = this.flare[last];
          this.life[i] = this.life[last];
          this.maxLife[i] = this.maxLife[last];
        }
        continue;
      }
      const t = 1 - this.life[i] / this.maxLife[i];
      const grow = 1 - Math.pow(1 - Math.min(1, t * 2.8), 2.4);
      const fade = Math.pow(1 - t, 2.4);
      const flash = t < 0.08 ? t / 0.08 : 1;
      this.posData[i * 3] = this.px[i];
      this.posData[i * 3 + 1] = this.py[i];
      this.posData[i * 3 + 2] = this.pz[i];
      this.colorData[i * 4] = this.cr[i];
      this.colorData[i * 4 + 1] = this.cg[i];
      this.colorData[i * 4 + 2] = this.cb[i];
      this.colorData[i * 4 + 3] = 1;
      this.paramData[i * 4] = this.baseSize[i] * (0.45 + grow * 0.9);
      this.paramData[i * 4 + 1] = this.peakAlpha[i] * fade * flash;
      this.paramData[i * 4 + 2] = 0;
      this.paramData[i * 4 + 3] = this.flare[i] * (0.4 + 0.6 * fade);
      i++;
    }
    this.object.geometry.setDrawRange(0, this.count);
    if (this.count > 0) {
      this.posAttr.needsUpdate = true;
      this.colorAttr.needsUpdate = true;
      this.paramAttr.needsUpdate = true;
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
