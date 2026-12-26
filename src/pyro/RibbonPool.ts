import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DynamicDrawUsage,
  Mesh,
  ShaderMaterial,
  StaticDrawUsage,
  Vector2,
} from 'three';
import type { PyroBudget } from './pyroConfig';
import { PYRO_MAX_RIBBON_SEGMENTS } from './pyroConfig';

const RIBBON_VERTEX = /* glsl */ `
  attribute vec3 aA;
  attribute vec3 aB;
  attribute vec3 aColor;
  attribute vec4 aMeta;    // alphaA, alphaB, halfWidthA(css px), halfWidthB(css px)
  attribute vec2 aCorner;  // t along, side -1..1
  uniform vec2 uResolution;
  uniform float uDpr;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vEdge;
  void main() {
    vec4 ca = projectionMatrix * modelViewMatrix * vec4(aA, 1.0);
    vec4 cb = projectionMatrix * modelViewMatrix * vec4(aB, 1.0);
    if (ca.w <= 0.05 || cb.w <= 0.05) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      vAlpha = 0.0;
      vColor = aColor;
      vEdge = 0.0;
      return;
    }
    vec2 ndcA = ca.xy / ca.w;
    vec2 ndcB = cb.xy / cb.w;
    vec4 clip = mix(ca, cb, aCorner.x);
    vec2 dirPx = (ndcB - ndcA) * uResolution;
    float len = length(dirPx);
    if (len < 0.0001) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      vAlpha = 0.0;
      vColor = aColor;
      vEdge = 0.0;
      return;
    }
    vec2 dir = dirPx / len;
    vec2 normal = vec2(-dir.y, dir.x);
    // A faint screen-space minimum keeps distant embers from collapsing to sub-pixel hairlines.
    float halfWidthCss = mix(aMeta.z, aMeta.w, aCorner.x);
    float halfWidthBuffer = max(0.55, halfWidthCss * uDpr);
    vec2 offsetNdc = normal * aCorner.y * halfWidthBuffer * 2.0 / uResolution;
    clip.xy += offsetNdc * clip.w;
    gl_Position = clip;
    vColor = aColor;
    vAlpha = mix(aMeta.x, aMeta.y, aCorner.x);
    vEdge = 1.0 - abs(aCorner.y);
  }
`;

const RIBBON_FRAGMENT = /* glsl */ `
  precision highp float;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vEdge;
  void main() {
    if (vAlpha < 0.003 || vEdge <= 0.0) discard;
    float mask = pow(clamp(vEdge, 0.0, 1.0), 0.72);
    float hot = smoothstep(0.55, 1.0, vEdge);
    vec3 col = vColor * (0.78 + mask * 0.85 + hot * 0.55);
    gl_FragColor = vec4(col, clamp(mask * vAlpha, 0.0, 1.25));
  }
`;

/**
 * Camera-facing emissive ribbons rebuilt every frame from live spark and
 * rocket histories. Six vertices per segment, no indices, CPU SoA storage.
 * `beginFrame` resets the write cursor; overflow simply drops the newest
 * decorative tail rather than disturbing already-built quads.
 */
export class RibbonPool {
  readonly object: Mesh<BufferGeometry, ShaderMaterial>;
  readonly capacity: number;
  private readonly ax: Float32Array;
  private readonly ay: Float32Array;
  private readonly az: Float32Array;
  private readonly bx: Float32Array;
  private readonly by: Float32Array;
  private readonly bz: Float32Array;
  private readonly cr: Float32Array;
  private readonly cg: Float32Array;
  private readonly cb: Float32Array;
  private readonly aa: Float32Array;
  private readonly ab: Float32Array;
  private readonly wa: Float32Array;
  private readonly wb: Float32Array;
  private readonly posData: Float32Array;
  private readonly aAData: Float32Array;
  private readonly aBData: Float32Array;
  private readonly colorData: Float32Array;
  private readonly metaData: Float32Array;
  private readonly cornerData: Float32Array;
  private readonly posAttr: BufferAttribute;
  private readonly aAAttr: BufferAttribute;
  private readonly aBAttr: BufferAttribute;
  private readonly colorAttr: BufferAttribute;
  private readonly metaAttr: BufferAttribute;
  private readonly cornerAttr: BufferAttribute;
  private readonly material: ShaderMaterial;
  private count = 0;
  private limit: number;
  private dropped = 0;

  constructor(capacity = PYRO_MAX_RIBBON_SEGMENTS) {
    this.capacity = Math.max(128, Math.floor(capacity));
    this.limit = this.capacity;
    const n = this.capacity;
    this.ax = new Float32Array(n);
    this.ay = new Float32Array(n);
    this.az = new Float32Array(n);
    this.bx = new Float32Array(n);
    this.by = new Float32Array(n);
    this.bz = new Float32Array(n);
    this.cr = new Float32Array(n);
    this.cg = new Float32Array(n);
    this.cb = new Float32Array(n);
    this.aa = new Float32Array(n);
    this.ab = new Float32Array(n);
    this.wa = new Float32Array(n);
    this.wb = new Float32Array(n);
    const verts = n * 6;
    this.posData = new Float32Array(verts * 3);
    this.aAData = new Float32Array(verts * 3);
    this.aBData = new Float32Array(verts * 3);
    this.colorData = new Float32Array(verts * 3);
    this.metaData = new Float32Array(verts * 4);
    this.cornerData = new Float32Array(verts * 2);
    const geometry = new BufferGeometry();
    this.posAttr = new BufferAttribute(this.posData, 3);
    this.aAAttr = new BufferAttribute(this.aAData, 3);
    this.aBAttr = new BufferAttribute(this.aBData, 3);
    this.colorAttr = new BufferAttribute(this.colorData, 3);
    this.metaAttr = new BufferAttribute(this.metaData, 4);
    this.cornerAttr = new BufferAttribute(this.cornerData, 2);
    // Positions are always zero (the vertex shader builds clip space from
    // aA/aB) and every quad uses the same corner pattern. Keep both static so
    // they upload once with the geometry instead of 2.2 MB every frame.
    this.posAttr.setUsage(StaticDrawUsage);
    this.cornerAttr.setUsage(StaticDrawUsage);
    const corners = [0, -1, 0, 1, 1, -1, 1, -1, 0, 1, 1, 1];
    for (let i = 0; i < n; i++) {
      this.cornerData.set(corners, i * 12);
    }
    for (const a of [this.aAAttr, this.aBAttr, this.colorAttr, this.metaAttr]) {
      a.setUsage(DynamicDrawUsage);
    }
    geometry.setAttribute('position', this.posAttr);
    geometry.setAttribute('aA', this.aAAttr);
    geometry.setAttribute('aB', this.aBAttr);
    geometry.setAttribute('aColor', this.colorAttr);
    geometry.setAttribute('aMeta', this.metaAttr);
    geometry.setAttribute('aCorner', this.cornerAttr);
    geometry.setDrawRange(0, 0);
    this.material = new ShaderMaterial({
      uniforms: {
        uResolution: { value: new Vector2(1600, 900) },
        uDpr: { value: 1 },
      },
      vertexShader: RIBBON_VERTEX,
      fragmentShader: RIBBON_FRAGMENT,
      transparent: true,
      blending: AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      fog: false,
      side: 0,
    });
    this.object = new Mesh(geometry, this.material);
    this.object.name = 'Pyro.ribbons';
    this.object.frustumCulled = false;
    this.object.renderOrder = 6;
  }

  setResolution(widthBufferPx: number, heightBufferPx: number, dpr: number): void {
    const u = this.material.uniforms.uResolution;
    (u.value as Vector2).set(Math.max(1, widthBufferPx), Math.max(1, heightBufferPx));
    this.material.uniforms.uDpr.value = Math.max(0.5, dpr);
  }

  setBudget(budget: PyroBudget): void {
    this.limit = Math.max(128, Math.min(this.capacity, budget.ribbonLimit));
  }

  get activeCount(): number {
    return this.count;
  }

  get droppedCount(): number {
    return this.dropped;
  }

  beginFrame(): void {
    this.count = 0;
    this.dropped = 0;
  }

  addSegment(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    r: number, g: number, b: number,
    alphaA: number, alphaB: number,
    widthA = 2.1, widthB = 0.5,
  ): boolean {
    if (this.count >= this.limit) {
      this.dropped++;
      return false;
    }
    if (!(alphaA > 0.003 || alphaB > 0.003)) return true;
    const i = this.count++;
    this.ax[i] = ax;
    this.ay[i] = ay;
    this.az[i] = az;
    this.bx[i] = bx;
    this.by[i] = by;
    this.bz[i] = bz;
    this.cr[i] = r;
    this.cg[i] = g;
    this.cb[i] = b;
    this.aa[i] = Math.min(alphaA, 1.35);
    this.ab[i] = Math.min(alphaB, 1.35);
    this.wa[i] = widthA;
    this.wb[i] = widthB;
    return true;
  }

  /** Push the segments written since beginFrame into the GPU buffers. */
  endFrame(): void {
    const n = this.count;
    this.object.geometry.setDrawRange(0, n * 6);
    if (n === 0) return;
    const aad = this.aAData;
    const abd = this.aBData;
    const col = this.colorData;
    const meta = this.metaData;
    for (let i = 0; i < n; i++) {
      const base = i * 6;
      const ax = this.ax[i], ay = this.ay[i], az = this.az[i];
      const bx = this.bx[i], by = this.by[i], bz = this.bz[i];
      const r = this.cr[i], g = this.cg[i], b = this.cb[i];
      const a0 = this.aa[i], a1 = this.ab[i];
      const wa = this.wa[i], wb = this.wb[i];
      for (let v = 0; v < 6; v++) {
        const vi = base + v;
        const p3 = vi * 3;
        const p4 = vi * 4;
        aad[p3] = ax; aad[p3 + 1] = ay; aad[p3 + 2] = az;
        abd[p3] = bx; abd[p3 + 1] = by; abd[p3 + 2] = bz;
        col[p3] = r; col[p3 + 1] = g; col[p3 + 2] = b;
        meta[p4] = a0; meta[p4 + 1] = a1; meta[p4 + 2] = wa; meta[p4 + 3] = wb;
      }
    }
    // Six vertices per quad; only the live prefix is uploaded (capacity is
    // 18k quads / 7.78 MB at high, while a typical frame uses a few hundred).
    const verts = n * 6;
    this.aAAttr.needsUpdate = true;
    this.aAAttr.addUpdateRange(0, verts * 3);
    this.aBAttr.needsUpdate = true;
    this.aBAttr.addUpdateRange(0, verts * 3);
    this.colorAttr.needsUpdate = true;
    this.colorAttr.addUpdateRange(0, verts * 3);
    this.metaAttr.needsUpdate = true;
    this.metaAttr.addUpdateRange(0, verts * 4);
  }

  dispose(): void {
    this.object.geometry.dispose();
    this.material.dispose();
  }
}
