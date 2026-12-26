import {
  BufferAttribute,
  BufferGeometry,
  CustomBlending,
  DynamicDrawUsage,
  OneFactor,
  Points,
  Scene,
  ShaderMaterial,
  Vector3,
  type PerspectiveCamera,
} from 'three';
import { clamp, easeInOutCubic, easeOutCubic, randRange } from '../core/math';
import { PALETTES, PALETTE_INDEX } from '../fireworks/palettes';

const MAX_TEXT_PARTICLES = 6400;
const TEXT_CANVAS_HEIGHT = 400;
const TEXT_NDC_HEIGHT = 0.86;
const TEXT_CENTER_Y = 0.16;
const FOCUS = new Vector3(0, 14.2, -8);
const WORLD_PER_NDC_X = 24;
const WORLD_PER_NDC_Y = 13;
const TAU = Math.PI * 2;

const TEXT_VERTEX = /* glsl */ `
  uniform float uScale;
  uniform float uTime;
  attribute vec3 aColor;
  attribute float aSize;
  attribute float aAlpha;
  attribute float aSeed;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    if (aAlpha < 0.001 || aSize < 0.0005) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      vColor = vec3(0.0);
      vAlpha = 0.0;
      return;
    }
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    float dist = max(-mvPosition.z, 0.2);
    float pulse = 0.86 + 0.14 * sin(uTime * (1.4 + aSeed * 3.2) + aSeed * 37.0);
    gl_PointSize = clamp(aSize * uScale / dist * pulse, 1.0, 110.0);
    vColor = aColor;
    vAlpha = aAlpha;
  }
`;

const TEXT_FRAGMENT = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 q = gl_PointCoord - vec2(0.5);
    float d = length(q) * 2.0;
    if (d > 1.0) discard;
    float core = exp(-d * d * 7.5);
    float halo = pow(max(0.0, 1.0 - d), 2.3) * 0.55;
    float intensity = (core * 1.7 + halo) * vAlpha;
    gl_FragColor = vec4(vColor * intensity, intensity);
  }
`;

export interface TextVisualState {
  /** 0 = scattered cloud, 1 = fully assembled start label. */
  gather: number;
  /** 0 = start label, 1 = target label. Only displaced glyphs travel. */
  morph: number;
  /** 0 = intact, 1 = dissolved into stardust. */
  scatter: number;
  /** 0..1.2 horizontal light sweep; values above 1 complete the sweep. */
  reveal: number;
  /** Master opacity; the layer is hidden below 0.002. */
  opacity: number;
}

function drawCharToCanvas(ch: string, cellW: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = cellW;
  canvas.height = TEXT_CANVAS_HEIGHT;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.clearRect(0, 0, cellW, TEXT_CANVAS_HEIGHT);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const isCjk = /[\u2E80-\u9FFF\uF900-\uFAFF]/.test(ch);
  // Heavy display weights turn dense CJK strokes into an unreadable blob at
  // particle resolution; a medium weight with cleaner counters stays legible.
  const weight = isCjk ? 500 : 900;
  const family = isCjk
    ? '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", "Source Han Sans SC", sans-serif'
    : '"Arial Black", "Segoe UI Black", "Microsoft YaHei", sans-serif';
  const baseSize = Math.min(300, Math.floor(cellW * (isCjk ? 1.12 : 1.24)));
  ctx.font = `${weight} ${baseSize}px ${family}`;
  const measured = ctx.measureText(ch).width || baseSize;
  const fit = Math.min(1, (cellW * (isCjk ? 0.9 : 0.86)) / measured);
  const size = Math.floor(baseSize * fit);
  ctx.font = `${weight} ${size}px ${family}`;
  ctx.fillText(ch, cellW * 0.5, TEXT_CANVAS_HEIGHT * 0.5 + 2);
  return { canvas, ctx };
}

function sampleCharPoints(ch: string, cellW: number): Float32Array {
  if (!ch || ch.trim() === '') return new Float32Array(0);
  const { canvas, ctx } = drawCharToCanvas(ch, cellW);
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const step = 2;
  const pts: number[] = [];
  for (let y = 2; y < canvas.height; y += step) {
    for (let x = 2; x < canvas.width; x += step) {
      if (data[(y * canvas.width + x) * 4 + 3] > 128) {
        pts.push(x + randRange(-1.1, 1.1), y + randRange(-1.1, 1.1));
      }
    }
  }
  return Float32Array.from(pts);
}

function shufflePairs(pts: Float32Array): void {
  const n = pts.length / 2;
  for (let i = n - 1; i > 0; i--) {
    const j = (Math.random() * (i + 1)) | 0;
    const a = i * 2;
    const b = j * 2;
    const tx = pts[a];
    const ty = pts[a + 1];
    pts[a] = pts[b];
    pts[a + 1] = pts[b + 1];
    pts[b] = tx;
    pts[b + 1] = ty;
  }
}

/**
 * A procedural dust typography layer ("2026 → 2027").
 *
 * Glyphs are sampled from an offscreen 2D canvas into world-space particles.
 * Particles in unchanged character cells share identical A/B targets, so only
 * the differing glyph dissolves and reinvents itself during the morph.
 */
export class TextParticles {
  readonly points: Points;
  private readonly pos: Float32Array;
  private readonly col: Float32Array;
  private readonly size: Float32Array;
  private readonly alpha: Float32Array;
  private readonly seeds: Float32Array;
  private readonly ndcAX: Float32Array;
  private readonly ndcAY: Float32Array;
  private readonly ndcBX: Float32Array;
  private readonly ndcBY: Float32Array;
  private readonly cloudX: Float32Array;
  private readonly cloudY: Float32Array;
  private readonly cloudW: Float32Array;
  private readonly scatterDirX: Float32Array;
  private readonly scatterDirY: Float32Array;
  private readonly scatterDirW: Float32Array;
  private readonly scatterDist: Float32Array;
  private readonly spinTurns: Float32Array;
  private readonly spinDir: Float32Array;
  private readonly arcU: Float32Array;
  private readonly arcV: Float32Array;
  private readonly arcW: Float32Array;
  private readonly revealCoord: Float32Array;
  private readonly baseSize: Float32Array;
  private readonly geometry: BufferGeometry;
  private readonly material: ShaderMaterial;
  private readonly right = new Vector3();
  private readonly up = new Vector3();
  private readonly forward = new Vector3();
  private readonly tmpTarget = new Vector3();

  private count = 0;
  private gather = 0;
  private morph = 0;
  private scatter = 0;
  private reveal = 1;
  private opacity = 0;
  private labelA = '';
  private labelB = '';

  constructor(
    private readonly scene: Scene,
    private readonly camera: PerspectiveCamera,
  ) {
    this.pos = new Float32Array(MAX_TEXT_PARTICLES * 3);
    this.col = new Float32Array(MAX_TEXT_PARTICLES * 3);
    this.size = new Float32Array(MAX_TEXT_PARTICLES);
    this.alpha = new Float32Array(MAX_TEXT_PARTICLES);
    this.seeds = new Float32Array(MAX_TEXT_PARTICLES);
    this.ndcAX = new Float32Array(MAX_TEXT_PARTICLES);
    this.ndcAY = new Float32Array(MAX_TEXT_PARTICLES);
    this.ndcBX = new Float32Array(MAX_TEXT_PARTICLES);
    this.ndcBY = new Float32Array(MAX_TEXT_PARTICLES);
    this.cloudX = new Float32Array(MAX_TEXT_PARTICLES);
    this.cloudY = new Float32Array(MAX_TEXT_PARTICLES);
    this.cloudW = new Float32Array(MAX_TEXT_PARTICLES);
    this.scatterDirX = new Float32Array(MAX_TEXT_PARTICLES);
    this.scatterDirY = new Float32Array(MAX_TEXT_PARTICLES);
    this.scatterDirW = new Float32Array(MAX_TEXT_PARTICLES);
    this.scatterDist = new Float32Array(MAX_TEXT_PARTICLES);
    this.spinTurns = new Float32Array(MAX_TEXT_PARTICLES);
    this.spinDir = new Float32Array(MAX_TEXT_PARTICLES);
    this.arcU = new Float32Array(MAX_TEXT_PARTICLES);
    this.arcV = new Float32Array(MAX_TEXT_PARTICLES);
    this.arcW = new Float32Array(MAX_TEXT_PARTICLES);
    this.revealCoord = new Float32Array(MAX_TEXT_PARTICLES);
    this.baseSize = new Float32Array(MAX_TEXT_PARTICLES);

    this.geometry = new BufferGeometry();
    this.geometry.setAttribute('position', new BufferAttribute(this.pos, 3).setUsage(DynamicDrawUsage));
    this.geometry.setAttribute('aColor', new BufferAttribute(this.col, 3).setUsage(DynamicDrawUsage));
    this.geometry.setAttribute('aSize', new BufferAttribute(this.size, 1).setUsage(DynamicDrawUsage));
    this.geometry.setAttribute('aAlpha', new BufferAttribute(this.alpha, 1).setUsage(DynamicDrawUsage));
    this.geometry.setAttribute('aSeed', new BufferAttribute(this.seeds, 1));
    this.geometry.setDrawRange(0, 0);

    this.material = new ShaderMaterial({
      vertexShader: TEXT_VERTEX,
      fragmentShader: TEXT_FRAGMENT,
      uniforms: { uScale: { value: 900 }, uTime: { value: 0 } },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: CustomBlending,
      blendEquation: 100,
      blendSrc: OneFactor,
      blendDst: OneFactor,
      blendSrcAlpha: OneFactor,
      blendDstAlpha: OneFactor,
    });
    this.points = new Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 7;
    this.points.visible = false;
    this.scene.add(this.points);
  }

  setViewport(cssHeight: number, dpr: number): void {
    const halfFov = (this.camera.fov * Math.PI) / 360;
    this.material.uniforms.uScale.value = cssHeight * dpr * 0.5 / Math.tan(halfFov);
  }

  get particleCount(): number {
    return this.count;
  }

  get labels(): { a: string; b: string } {
    return { a: this.labelA, b: this.labelB };
  }

  /** Read-only snapshot for the E2E harness and visual regression probes. */
  getDiagnostics(): {
    count: number;
    visible: boolean;
    maxAlpha: number;
    opacity: number;
    gather: number;
    morph: number;
    scatter: number;
    reveal: number;
  } {
    let maxAlpha = 0;
    for (let i = 0; i < this.count; i++) {
      if (this.alpha[i] > maxAlpha) maxAlpha = this.alpha[i];
    }
    return {
      count: this.count,
      visible: this.points.visible,
      maxAlpha,
      opacity: this.opacity,
      gather: this.gather,
      morph: this.morph,
      scatter: this.scatter,
      reveal: this.reveal,
    };
  }

  setState(state: Partial<TextVisualState>): void {
    if (state.gather !== undefined) this.gather = clamp(state.gather, 0, 1);
    if (state.morph !== undefined) this.morph = clamp(state.morph, 0, 1);
    if (state.scatter !== undefined) this.scatter = clamp(state.scatter, 0, 1);
    if (state.reveal !== undefined) this.reveal = clamp(state.reveal, 0, 1.4);
    if (state.opacity !== undefined) this.opacity = clamp(state.opacity, 0, 1);
  }

  /**
   * Rebuild particle targets for two labels. Unchanged character cells share
   * identical targets; changed cells get independent A/B sample clouds so the
   * glyph visibly breaks apart and rearranges.
   */
  private buildTargets(a: string, b: string): void {
    const charsA = Array.from(a);
    const charsB = Array.from(b);
    const nChars = Math.max(1, charsA.length, charsB.length);
    const cellW = Math.min(250, Math.floor(1000 / nChars));
    const totalW = cellW * nChars;
    const samplesA: Array<Float32Array> = [];
    const samplesB: Array<Float32Array> = [];
    const cellCounts: number[] = [];
    let rawTotal = 0;

    for (let ci = 0; ci < nChars; ci++) {
      const ca = charsA[ci] ?? '';
      const cb = charsB[ci] ?? '';
      const pa = sampleCharPoints(ca, cellW);
      const pb = sampleCharPoints(cb, cellW);
      samplesA.push(pa);
      samplesB.push(pb);
      const n = ca === cb ? pa.length / 2 : Math.min(pa.length, pb.length) / 2;
      cellCounts.push(n);
      rawTotal += n;
    }

    let total = 0;
    for (const n of cellCounts) total += n;
    if (total === 0) {
      this.count = 0;
      this.labelA = a;
      this.labelB = b;
      this.geometry.setDrawRange(0, 0);
      return;
    }
    const scale = total > MAX_TEXT_PARTICLES ? MAX_TEXT_PARTICLES / total : 1;
    const allocations = cellCounts.map((n) => Math.max(0, Math.floor(n * scale)));
    let used = allocations.reduce((s, n) => s + n, 0);
    // Give any spare capacity to the first cells that still have candidates.
    let ci = 0;
    while (used < MAX_TEXT_PARTICLES && used < Math.floor(total * scale)) {
      const idx = ci % nChars;
      const avail = cellCounts[idx] - (allocations[idx] ?? 0);
      if (avail > 0) {
        allocations[idx]++;
        used++;
      }
      ci++;
      if (ci > nChars * 8) break;
    }

    const accentBag = [
      PALETTE_INDEX.snow,
      PALETTE_INDEX.snow,
      PALETTE_INDEX.snow,
      PALETTE_INDEX.gold,
      PALETTE_INDEX.gold,
      PALETTE_INDEX.gold,
      PALETTE_INDEX.gold,
      PALETTE_INDEX.gold,
      PALETTE_INDEX.peach,
      PALETTE_INDEX.rose,
      PALETTE_INDEX.aqua,
      PALETTE_INDEX.snow,
      PALETTE_INDEX.gold,
    ];
    const halfWorldHeight = TEXT_NDC_HEIGHT * 0.5;
    let p = 0;
    for (let c = 0; c < nChars; c++) {
      const count = allocations[c];
      if (count <= 0) continue;
      const ca = charsA[c] ?? '';
      const cb = charsB[c] ?? '';
      const pa = samplesA[c];
      const pb = samplesB[c];
      shufflePairs(pa);
      if (ca !== cb) shufflePairs(pb);
      const changed = ca !== cb;
      for (let k = 0; k < count && p < MAX_TEXT_PARTICLES; k++, p++) {
        const ax = pa[k * 2];
        const ay = pa[k * 2 + 1];
        const bx = changed ? pb[k * 2] : ax;
        const by = changed ? pb[k * 2 + 1] : ay;
        const gx = c * cellW + ax;
        const gy = c * cellW + ay;
        const gxB = c * cellW + bx;
        const gyB = c * cellW + by;
        this.ndcAX[p] = ((gx - totalW * 0.5) / TEXT_CANVAS_HEIGHT) * TEXT_NDC_HEIGHT * (13 / 24);
        this.ndcAY[p] = TEXT_CENTER_Y + ((TEXT_CANVAS_HEIGHT * 0.5 - ay) / TEXT_CANVAS_HEIGHT) * TEXT_NDC_HEIGHT;
        this.ndcBX[p] = ((gxB - totalW * 0.5) / TEXT_CANVAS_HEIGHT) * TEXT_NDC_HEIGHT * (13 / 24);
        this.ndcBY[p] = TEXT_CENTER_Y + ((TEXT_CANVAS_HEIGHT * 0.5 - by) / TEXT_CANVAS_HEIGHT) * TEXT_NDC_HEIGHT;
        this.revealCoord[p] = clamp(gx / totalW, 0, 1);

        const seed = Math.random();
        this.seeds[p] = seed;
        this.cloudX[p] = randRange(-0.78, 0.78);
        this.cloudY[p] = clamp(TEXT_CENTER_Y + randRange(-0.42, 0.42), -0.02, 0.78);
        this.cloudW[p] = randRange(-7, 5);
        const sa = Math.random() * TAU;
        const sv = randRange(-0.35, 1.2);
        const sw = randRange(-0.7, 0.7);
        const norm = Math.sqrt(1 + sv * sv + sw * sw);
        this.scatterDirX[p] = Math.cos(sa) / norm;
        this.scatterDirY[p] = sv / norm;
        this.scatterDirW[p] = sw / norm;
        this.scatterDist[p] = randRange(9, 31);
        this.spinTurns[p] = randRange(0.32, 0.95);
        this.spinDir[p] = Math.random() < 0.5 ? -1 : 1;
        this.arcU[p] = randRange(-2.2, 2.2);
        this.arcV[p] = randRange(-1.2, 2.6);
        this.arcW[p] = randRange(-2.6, 2.6);

        const paletteIdx = accentBag[(Math.random() * accentBag.length) | 0];
        const pal = PALETTES[paletteIdx].colors;
        const c3 = pal[(Math.random() * pal.length) | 0];
        const bright = randRange(0.78, 1.08);
        this.col[p * 3] = c3[0] * bright;
        this.col[p * 3 + 1] = c3[1] * bright;
        this.col[p * 3 + 2] = c3[2] * bright;
        const sz = Math.random() < 0.08 ? randRange(0.17, 0.26) : randRange(0.065, 0.13);
        this.baseSize[p] = sz;
        this.size[p] = sz;
        this.alpha[p] = 0;
      }
    }
    this.count = p;
    this.labelA = a;
    this.labelB = b;
    this.geometry.setDrawRange(0, p);
    (this.geometry.getAttribute('aColor') as BufferAttribute).needsUpdate = true;
    (this.geometry.getAttribute('aSize') as BufferAttribute).needsUpdate = true;
    (this.geometry.getAttribute('aSeed') as BufferAttribute).needsUpdate = true;
    void halfWorldHeight;
    void this.tmpTarget;
  }

  setLabels(a: string, b: string): void {
    if (a === this.labelA && b === this.labelB) return;
    this.buildTargets(a, b);
  }

  updateBasis(): void {
    this.camera.updateMatrixWorld();
    const e = this.camera.matrixWorld.elements;
    this.right.set(e[0], e[1], e[2]).normalize();
    this.up.set(e[4], e[5], e[6]).normalize();
    this.forward.set(-e[8], -e[9], -e[10]).normalize();
  }

  update(time: number): void {
    this.material.uniforms.uTime.value = time;
    const visible = this.opacity > 0.002 && this.count > 0;
    this.points.visible = visible;
    if (!visible) return;
    this.updateBasis();

    const g = this.gather;
    const mE = easeInOutCubic(this.morph);
    const s = this.scatter;
    const sweep = this.reveal * 1.25 - 0.16;
    const opacity = this.opacity;
    const timeShift = time * 0.9;
    const rx = this.right.x;
    const ry = this.right.y;
    const rz = this.right.z;
    const ux = this.up.x;
    const uy = this.up.y;
    const uz = this.up.z;
    const fx = this.forward.x;
    const fy = this.forward.y;
    const fz = this.forward.z;

    for (let i = 0; i < this.count; i++) {
      const seed = this.seeds[i];
      // Staggered spiral gather from the dust cloud to the start label.
      const delay = seed * 0.26;
      const gp = g <= delay ? 0 : Math.min(1, (g - delay) / (1 - delay));
      const ge = easeOutCubic(gp);
      const uA = this.ndcAX[i] * WORLD_PER_NDC_X;
      const vA = this.ndcAY[i] * WORLD_PER_NDC_Y;
      const wA = 0.7;
      const du = this.cloudX[i] * WORLD_PER_NDC_X - uA;
      const dv = this.cloudY[i] * WORLD_PER_NDC_Y - vA;
      const dw = this.cloudW[i] - wA;
      let u = uA + du * (1 - ge);
      let v = vA + dv * (1 - ge);
      let w = wA + dw * (1 - ge);
      if (ge < 1) {
        const ang = (1 - ge) * this.spinDir[i] * this.spinTurns[i] * TAU
          + Math.sin(timeShift * 0.8 + seed * 31.0) * 0.28 * (1 - ge);
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const ru = du * (1 - ge);
        const rv = dv * (1 - ge);
        u = uA + ru * ca - rv * sa;
        v = vA + ru * sa + rv * ca;
      }

      // Only particles whose glyph changed actually travel during the morph.
      const uB = this.ndcBX[i] * WORLD_PER_NDC_X;
      const vB = this.ndcBY[i] * WORLD_PER_NDC_Y;
      const dx = uB - uA;
      const dy = vB - vA;
      const moved = dx * dx + dy * dy > 0.0004;
      if (moved && this.morph > 0) {
        const arc = Math.sin(Math.PI * mE);
        u = uA + dx * mE + arc * this.arcU[i] + Math.sin(timeShift * 1.7 + seed * 29.0) * 0.14 * arc;
        v = vA + dy * mE + arc * this.arcV[i] + 0.75 * arc;
        w = wA + arc * this.arcW[i] + Math.sin(timeShift * 1.3 + seed * 53.0) * 0.18;
      } else {
        // Unchanged glyphs stay locked in place with only a faint living shimmer.
        u += Math.sin(timeShift * 1.1 + seed * 44.0) * 0.035;
        v += Math.cos(timeShift * 0.95 + seed * 39.0) * 0.035;
      }

      // Final scatter to stardust.
      let sE = 0;
      if (s > 0) {
        const sd = seed * 0.3;
        const sp = s <= sd ? 0 : Math.min(1, (s - sd) / (1 - sd));
        sE = sp * sp * (3 - 2 * sp);
        const d = this.scatterDist[i] * sE;
        u += this.scatterDirX[i] * d;
        v += this.scatterDirY[i] * d + sE * 1.1;
        w += this.scatterDirW[i] * d;
      }

      const i3 = i * 3;
      this.pos[i3] = FOCUS.x + rx * u + ux * v + fx * w;
      this.pos[i3 + 1] = FOCUS.y + ry * u + uy * v + fy * w;
      this.pos[i3 + 2] = FOCUS.z + rz * u + uz * v + fz * w;

      // Reveal sweep: particles outside the light edge stay as dim embers, the
      // wavefront flares hot and then settles into full brightness.
      const diff = sweep - this.revealCoord[i];
      const passed = clamp(diff / 0.055, 0, 1);
      const passedSmooth = passed * passed * (3 - 2 * passed);
      const glint = Math.exp(-Math.pow(diff * 10.5, 2));
      const waveAlpha = (0.14 + 0.86 * passedSmooth) + glint * 1.15;
      const arrive = 0.42 + 0.58 * clamp(ge * 1.3, 0, 1);
      this.alpha[i] = clamp(opacity * waveAlpha * arrive * (1 - sE * 0.96), 0, 2.4);
      this.size[i] = this.baseSize[i] * (1 - sE * 0.55) * (1 + glint * 0.32);
    }

    const posAttr = this.geometry.getAttribute('position') as BufferAttribute;
    const alphaAttr = this.geometry.getAttribute('aAlpha') as BufferAttribute;
    const sizeAttr = this.geometry.getAttribute('aSize') as BufferAttribute;
    posAttr.needsUpdate = true;
    alphaAttr.needsUpdate = true;
    sizeAttr.needsUpdate = true;
    (this.geometry.getAttribute('aColor') as BufferAttribute).needsUpdate = true;
    (this.geometry.getAttribute('aSeed') as BufferAttribute).needsUpdate = true;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.scene.remove(this.points);
  }
}
