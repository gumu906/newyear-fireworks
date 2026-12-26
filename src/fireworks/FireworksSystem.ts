import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CustomBlending,
  DynamicDrawUsage,
  OneFactor,
  OneMinusSrcAlphaFactor,
  Points,
  Scene,
  ShaderMaterial,
  Vector3,
  type PerspectiveCamera,
} from 'three';
import { clamp, randRange } from '../core/math';
import { PALETTES, PALETTE_INDEX } from './palettes';

export type FireworkKind = 'sphere' | 'willow' | 'ring' | 'heart' | 'double' | 'twinkle';

const MAX_PARTICLES = 22000;
const REFLECTION_CAPACITY = 5000;
const MAX_ROCKETS = 48;
const MAX_IMPLOSIONS = 8;
const SKY_FOCUS = new Vector3(0, 14.2, -8);

const PARTICLE_VERTEX = /* glsl */ `
  uniform float uScale;
  attribute vec3 aColor;
  attribute float aSize;
  attribute float aAlpha;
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
    gl_PointSize = clamp(aSize * uScale / dist, 1.0, 130.0);
    vColor = aColor;
    vAlpha = aAlpha;
  }
`;

const PARTICLE_FRAGMENT = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 q = gl_PointCoord - vec2(0.5);
    float d = length(q) * 2.0;
    if (d > 1.0) discard;
    float core = exp(-d * d * 7.0);
    float halo = pow(max(0.0, 1.0 - d), 2.2) * 0.5;
    float intensity = (core * 1.65 + halo) * vAlpha;
    gl_FragColor = vec4(vColor * intensity, intensity);
  }
`;

const REFLECTION_VERTEX = /* glsl */ `
  uniform float uScale;
  uniform float uTime;
  attribute vec3 aColor;
  attribute float aSize;
  attribute float aAlpha;
  attribute float aSeed;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vSeed;
  void main() {
    if (aAlpha < 0.002 || aSize < 0.0005) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      vColor = vec3(0.0);
      vAlpha = 0.0;
      vSeed = aSeed;
      return;
    }
    vec3 p = position;
    float depth = abs(p.y);
    p.x += sin(uTime * 1.35 + p.y * 0.75 + p.z * 0.28 + aSeed * 3.0) * (0.10 + depth * 0.012);
    p.y += sin(uTime * 2.1 + p.x * 0.55 + aSeed) * 0.07;
    vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    float dist = max(-mvPosition.z, 0.2);
    gl_PointSize = clamp(aSize * uScale / dist * 1.35, 2.0, 150.0);
    vColor = aColor;
    float shimmer = 0.72 + 0.28 * sin(uTime * 1.15 + p.x * 0.8 + aSeed * 2.0);
    vAlpha = aAlpha * shimmer;
    vSeed = aSeed;
  }
`;

const REFLECTION_FRAGMENT = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  varying float vSeed;
  void main() {
    vec2 q = (gl_PointCoord - vec2(0.5)) * 2.0;
    q.y *= 0.38;
    float d = length(q);
    if (d > 1.0) discard;
    float glow = pow(max(0.0, 1.0 - d), 2.0) * 0.9 + exp(-d * d * 9.0) * 0.5;
    float stripes = 0.78 + 0.22 * sin(gl_PointCoord.y * 20.0 + vSeed);
    float intensity = glow * stripes * vAlpha;
    gl_FragColor = vec4(vColor * intensity, intensity);
  }
`;

interface Rocket {
  active: boolean;
  startX: number;
  startY: number;
  startZ: number;
  vx: number;
  vy: number;
  vz: number;
  time: number;
  fuse: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  kind: FireworkKind;
  scale: number;
  palette: number;
  trailNext: number;
  seed: number;
}

interface Implosion {
  active: boolean;
  time: number;
  delay: number;
  x: number;
  y: number;
  z: number;
  scale: number;
  palette: number;
  kind: FireworkKind;
}

const standardWeights: Array<[number, number]> = [
  [PALETTE_INDEX.gold, 0.2],
  [PALETTE_INDEX.rose, 0.19],
  [PALETTE_INDEX.violet, 0.15],
  [PALETTE_INDEX.aqua, 0.15],
  [PALETTE_INDEX.crimson, 0.1],
  [PALETTE_INDEX.snow, 0.08],
  [PALETTE_INDEX.peach, 0.13],
];

function pickWeighted(weights: Array<[number, number]>): number {
  let r = Math.random();
  for (const [value, weight] of weights) {
    r -= weight;
    if (r <= 0) return value;
  }
  return weights[weights.length - 1][0];
}

function randomUnit(): [number, number, number] {
  const z = Math.random() * 2 - 1;
  const a = Math.random() * Math.PI * 2;
  const s = Math.sqrt(Math.max(0, 1 - z * z));
  return [s * Math.cos(a), z, s * Math.sin(a)];
}

/**
 * Pooled GPU fireworks engine.
 *
 * Everything is stored in typed arrays sized once at construction. Updating,
 * fading, recycling and the fake water reflection allocate zero objects per
 * frame. Types: peony sphere, weeping willow, ring, heart, double sphere and
 * twinkling stars. Rockets leave glowing comets, reach their apex and burst.
 */
export class FireworksSystem {
  readonly points: Points;
  readonly reflectionPoints: Points;

  private readonly pos: Float32Array;
  private readonly col: Float32Array;
  private readonly sizeAttr: Float32Array;
  private readonly alphaAttr: Float32Array;
  private readonly velX: Float32Array;
  private readonly velY: Float32Array;
  private readonly velZ: Float32Array;
  private readonly age: Float32Array;
  private readonly life: Float32Array;
  private readonly drag: Float32Array;
  private readonly gravity: Float32Array;
  private readonly baseSize: Float32Array;
  private readonly flickerDepth: Float32Array;
  private readonly flickerFreq: Float32Array;
  private readonly flickerPhase: Float32Array;
  private readonly trailRate: Float32Array;
  private readonly trailNext: Float32Array;
  private readonly trailLife: Float32Array;
  private readonly trailSize: Float32Array;
  private readonly alive: Uint8Array;
  private readonly activeList: Int32Array;
  private readonly freeStack: Int32Array;
  private activeCount = 0;
  private freeCount = MAX_PARTICLES;

  private readonly rockets: Rocket[];
  private readonly implosions: Implosion[];
  private readonly tmpRight = new Vector3();
  private readonly tmpUp = new Vector3();
  private readonly tmpForward = new Vector3();

  private readonly material: ShaderMaterial;
  private readonly reflectionMaterial: ShaderMaterial;
  private readonly reflPos: Float32Array;
  private readonly reflCol: Float32Array;
  private readonly reflSize: Float32Array;
  private readonly reflAlpha: Float32Array;
  private readonly reflSeed: Float32Array;
  private reflectionCount = 0;

  /** Emission multiplier from settings density × automatic quality level. */
  emission = 1;
  private readonly goldRgb: [number, number, number];
  private readonly whiteRgb: [number, number, number];

  constructor(
    private readonly scene: Scene,
    private readonly camera: PerspectiveCamera,
  ) {
    this.pos = new Float32Array(MAX_PARTICLES * 3);
    this.col = new Float32Array(MAX_PARTICLES * 3);
    this.sizeAttr = new Float32Array(MAX_PARTICLES);
    this.alphaAttr = new Float32Array(MAX_PARTICLES);
    this.velX = new Float32Array(MAX_PARTICLES);
    this.velY = new Float32Array(MAX_PARTICLES);
    this.velZ = new Float32Array(MAX_PARTICLES);
    this.age = new Float32Array(MAX_PARTICLES);
    this.life = new Float32Array(MAX_PARTICLES);
    this.drag = new Float32Array(MAX_PARTICLES);
    this.gravity = new Float32Array(MAX_PARTICLES);
    this.baseSize = new Float32Array(MAX_PARTICLES);
    this.flickerDepth = new Float32Array(MAX_PARTICLES);
    this.flickerFreq = new Float32Array(MAX_PARTICLES);
    this.flickerPhase = new Float32Array(MAX_PARTICLES);
    this.trailRate = new Float32Array(MAX_PARTICLES);
    this.trailNext = new Float32Array(MAX_PARTICLES);
    this.trailLife = new Float32Array(MAX_PARTICLES);
    this.trailSize = new Float32Array(MAX_PARTICLES);
    this.alive = new Uint8Array(MAX_PARTICLES);
    this.activeList = new Int32Array(MAX_PARTICLES);
    this.freeStack = new Int32Array(MAX_PARTICLES);
    for (let i = 0; i < MAX_PARTICLES; i++) this.freeStack[i] = i;

    this.rockets = Array.from({ length: MAX_ROCKETS }, () => ({
      active: false,
      startX: 0,
      startY: 0,
      startZ: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      time: 0,
      fuse: 1,
      targetX: 0,
      targetY: 0,
      targetZ: 0,
      kind: 'sphere' as FireworkKind,
      scale: 1,
      palette: 0,
      trailNext: 0,
      seed: 0,
    }));
    this.implosions = Array.from({ length: MAX_IMPLOSIONS }, () => ({
      active: false,
      time: 0,
      delay: 0.62,
      x: 0,
      y: 0,
      z: 0,
      scale: 1,
      palette: 0,
      kind: 'double' as FireworkKind,
    }));

    const geometry = new BufferGeometry();
    const posAttr = new BufferAttribute(this.pos, 3).setUsage(DynamicDrawUsage);
    const colAttr = new BufferAttribute(this.col, 3).setUsage(DynamicDrawUsage);
    const sizeAttr = new BufferAttribute(this.sizeAttr, 1).setUsage(DynamicDrawUsage);
    const alphaAttr = new BufferAttribute(this.alphaAttr, 1).setUsage(DynamicDrawUsage);
    geometry.setAttribute('position', posAttr);
    geometry.setAttribute('aColor', colAttr);
    geometry.setAttribute('aSize', sizeAttr);
    geometry.setAttribute('aAlpha', alphaAttr);
    geometry.boundingSphere = null;

    this.material = new ShaderMaterial({
      vertexShader: PARTICLE_VERTEX,
      fragmentShader: PARTICLE_FRAGMENT,
      uniforms: { uScale: { value: 900 } },
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: CustomBlending,
      blendEquation: 100, // AddEquation
      blendSrc: OneFactor,
      blendDst: OneFactor,
      blendSrcAlpha: OneFactor,
      blendDstAlpha: OneFactor,
    });
    this.points = new Points(geometry, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
    this.scene.add(this.points);

    // Reflection layer: a mirrored copy of active particles with ripple wobble.
    this.reflPos = new Float32Array(REFLECTION_CAPACITY * 3);
    this.reflCol = new Float32Array(REFLECTION_CAPACITY * 3);
    this.reflSize = new Float32Array(REFLECTION_CAPACITY);
    this.reflAlpha = new Float32Array(REFLECTION_CAPACITY);
    this.reflSeed = new Float32Array(REFLECTION_CAPACITY);
    const reflGeo = new BufferGeometry();
    reflGeo.setAttribute('position', new BufferAttribute(this.reflPos, 3).setUsage(DynamicDrawUsage));
    reflGeo.setAttribute('aColor', new BufferAttribute(this.reflCol, 3).setUsage(DynamicDrawUsage));
    reflGeo.setAttribute('aSize', new BufferAttribute(this.reflSize, 1).setUsage(DynamicDrawUsage));
    reflGeo.setAttribute('aAlpha', new BufferAttribute(this.reflAlpha, 1).setUsage(DynamicDrawUsage));
    reflGeo.setAttribute('aSeed', new BufferAttribute(this.reflSeed, 1).setUsage(DynamicDrawUsage));
    reflGeo.setDrawRange(0, 0);
    this.reflectionMaterial = new ShaderMaterial({
      vertexShader: REFLECTION_VERTEX,
      fragmentShader: REFLECTION_FRAGMENT,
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
    this.reflectionPoints = new Points(reflGeo, this.reflectionMaterial);
    this.reflectionPoints.frustumCulled = false;
    this.reflectionPoints.renderOrder = 5.5;
    this.scene.add(this.reflectionPoints);

    this.goldRgb = [...PALETTES[PALETTE_INDEX.gold].colors[1]] as [number, number, number];
    this.whiteRgb = [...PALETTES[PALETTE_INDEX.snow].colors[1]] as [number, number, number];
  }

  /** World-space point in the sky plane that corresponds to normalized screen coordinates. */
  targetFromNdc(ndcX: number, ndcY: number): Vector3 {
    return new Vector3()
      .copy(SKY_FOCUS)
      .addScaledVector(this.tmpRight, ndcX * 24)
      .addScaledVector(this.tmpUp, ndcY * 13);
  }

  private updateBasis(): void {
    this.camera.updateMatrixWorld();
    const e = this.camera.matrixWorld.elements;
    this.tmpRight.set(e[0], e[1], e[2]).normalize();
    this.tmpUp.set(e[4], e[5], e[6]).normalize();
    this.tmpForward.set(-e[8], -e[9], -e[10]).normalize();
  }

  setViewport(cssHeight: number, dpr: number): void {
    const halfFov = (this.camera.fov * Math.PI) / 360;
    const scale = cssHeight * dpr * 0.5 / Math.tan(halfFov);
    this.material.uniforms.uScale.value = scale;
    this.reflectionMaterial.uniforms.uScale.value = scale;
  }

  get particleCount(): number {
    return this.activeCount;
  }

  clear(): void {
    for (let ai = 0; ai < this.activeCount; ai++) {
      const i = this.activeList[ai];
      this.alive[i] = 0;
      this.alphaAttr[i] = 0;
      this.sizeAttr[i] = 0;
      this.freeStack[this.freeCount++] = i;
    }
    this.activeCount = 0;
    for (const r of this.rockets) r.active = false;
    for (const im of this.implosions) im.active = false;
    this.reflectionCount = 0;
  }

  // ───────────────────────────── particle pool ─────────────────────────────

  private emit(
    px: number,
    py: number,
    pz: number,
    vx: number,
    vy: number,
    vz: number,
    r: number,
    g: number,
    b: number,
    size: number,
    life: number,
    drag: number,
    gravity: number,
    flickerDepth = 0,
    flickerFreq = 0,
    flickerPhase = 0,
  ): number {
    if (this.freeCount <= 0) return -1;
    const i = this.freeStack[--this.freeCount];
    const i3 = i * 3;
    this.pos[i3] = px;
    this.pos[i3 + 1] = py;
    this.pos[i3 + 2] = pz;
    this.col[i3] = r;
    this.col[i3 + 1] = g;
    this.col[i3 + 2] = b;
    this.velX[i] = vx;
    this.velY[i] = vy;
    this.velZ[i] = vz;
    this.age[i] = 0;
    this.life[i] = life;
    this.drag[i] = drag;
    this.gravity[i] = gravity;
    this.baseSize[i] = size;
    this.sizeAttr[i] = size;
    this.alphaAttr[i] = 1;
    this.flickerDepth[i] = flickerDepth;
    this.flickerFreq[i] = flickerFreq;
    this.flickerPhase[i] = flickerPhase;
    this.trailRate[i] = 0;
    this.trailNext[i] = 0;
    this.trailLife[i] = 0;
    this.trailSize[i] = 0;
    this.alive[i] = 1;
    this.activeList[this.activeCount++] = i;
    return i;
  }

  private emitTrailChild(parent: number): void {
    const p = parent * 3;
    const life = this.trailLife[parent] * randRange(0.7, 1.15);
    const size = this.trailSize[parent] * randRange(0.7, 1.25);
    const px = this.pos[p] + randRange(-0.09, 0.09);
    const py = this.pos[p + 1] + randRange(-0.09, 0.09);
    const pz = this.pos[p + 2] + randRange(-0.09, 0.09);
    const f = randRange(0.03, 0.1);
    this.emit(
      px,
      py,
      pz,
      this.velX[parent] * f + randRange(-0.35, 0.35),
      this.velY[parent] * f + randRange(-0.25, 0.25),
      this.velZ[parent] * f + randRange(-0.25, 0.25),
      this.col[p],
      this.col[p + 1],
      this.col[p + 2],
      size,
      life,
      2.1,
      1.9,
      randRange(0.35, 0.75),
      randRange(8, 20),
      Math.random() * Math.PI * 2,
    );
  }

  private countFor(base: number, scale: number): number {
    return Math.max(6, Math.round(base * this.emission * (0.76 + 0.24 * scale)));
  }

  private colorFrom(paletteIndex: number): [number, number, number] {
    const colors = PALETTES[paletteIndex % PALETTES.length].colors;
    return colors[(Math.random() * colors.length) | 0];
  }

  // ─────────────────────────────── rockets ────────────────────────────────

  launchAt(ndcX: number, ndcY: number, kind: FireworkKind, scale = 1, palette = -1): void {
    const target = this.targetFromNdc(clamp(ndcX, -0.86, 0.86), clamp(ndcY, -0.08, 0.8));
    let slot: Rocket | null = null;
    for (const r of this.rockets) {
      if (!r.active) {
        slot = r;
        break;
      }
    }
    if (!slot) {
      this.burstAtWorld(target.x, target.y, target.z, kind, scale, palette);
      return;
    }
    const g = 6.0;
    const sx = target.x * 0.82 + randRange(-1.6, 1.6);
    const sy = 0.25;
    const sz = target.z + randRange(8.5, 11.5);
    const rise = clamp((target.y - 9) / 22, 0, 1);
    const T = 0.96 + rise * 0.46 + randRange(-0.05, 0.1);
    slot.active = true;
    slot.startX = sx;
    slot.startY = sy;
    slot.startZ = sz;
    slot.vx = (target.x - sx) / T;
    slot.vy = (target.y - sy + 0.5 * g * T * T) / T;
    slot.vz = (target.z - sz) / T;
    slot.time = 0;
    slot.fuse = T;
    slot.targetX = target.x;
    slot.targetY = target.y;
    slot.targetZ = target.z;
    slot.kind = kind;
    slot.scale = scale;
    slot.palette = palette;
    slot.trailNext = 0;
    slot.seed = Math.random() * 100;
  }

  private updateRockets(dt: number): void {
    const g = 6.0;
    for (const r of this.rockets) {
      if (!r.active) continue;
      r.time += dt;
      if (r.time >= r.fuse) {
        r.active = false;
        this.burstAtWorld(r.targetX, r.targetY, r.targetZ, r.kind, r.scale, r.palette);
        continue;
      }
      const t = r.time;
      const wobble = Math.sin(t * 16 + r.seed) * 0.08 * (1 - t / r.fuse);
      const x = r.startX + r.vx * t + wobble;
      const y = r.startY + r.vy * t - 0.5 * g * t * t;
      const z = r.startZ + r.vz * t;
      const vyNow = r.vy - g * t;
      r.trailNext -= dt;
      let guard = 0;
      while (r.trailNext <= 0 && guard < 4) {
        guard++;
        if (this.freeCount > 160) {
          // Glowing head + warm comet tail.
          this.emit(
            x + randRange(-0.04, 0.04),
            y + randRange(-0.04, 0.04),
            z,
            r.vx * 0.05 + randRange(-0.4, 0.4),
            vyNow * 0.05 + randRange(-0.35, 0.35),
            randRange(-0.25, 0.25),
            this.whiteRgb[0],
            this.whiteRgb[1],
            this.whiteRgb[2],
            randRange(0.24, 0.34),
            0.1,
            0.7,
            0.4,
            0.25,
            28,
            Math.random() * 6.28,
          );
          this.emit(
            x - r.vx * 0.02 + randRange(-0.12, 0.12),
            y - vyNow * 0.02 + randRange(-0.12, 0.12),
            z + randRange(-0.2, 0.2),
            r.vx * 0.06 + randRange(-0.6, 0.6),
            vyNow * 0.06 + randRange(-0.5, 0.4),
            randRange(-0.3, 0.3),
            this.goldRgb[0],
            this.goldRgb[1],
            this.goldRgb[2],
            randRange(0.06, 0.15),
            randRange(0.32, 0.68),
            1.8,
            0.9,
            0.45,
            randRange(12, 25),
            Math.random() * 6.28,
          );
        }
        r.trailNext += 0.0105;
      }
    }
  }

  // ─────────────────────────────── bursts ─────────────────────────────────

  private resolvePalette(kind: FireworkKind, given: number): number {
    if (given >= 0) return given % PALETTES.length;
    switch (kind) {
      case 'willow':
        return Math.random() < 0.78 ? PALETTE_INDEX.gold : PALETTE_INDEX.peach;
      case 'heart':
        return PALETTE_INDEX.rose;
      case 'double':
        return pickWeighted([
          [PALETTE_INDEX.violet, 0.36],
          [PALETTE_INDEX.aqua, 0.3],
          [PALETTE_INDEX.rose, 0.24],
          [PALETTE_INDEX.royal, 0.1],
        ]);
      case 'twinkle':
        return pickWeighted([
          [PALETTE_INDEX.snow, 0.4],
          [PALETTE_INDEX.aqua, 0.24],
          [PALETTE_INDEX.gold, 0.24],
          [PALETTE_INDEX.violet, 0.12],
        ]);
      default:
        return pickWeighted(standardWeights);
    }
  }

  private burstFlash(x: number, y: number, z: number, paletteIndex: number): void {
    const c = this.colorFrom(paletteIndex);
    for (let i = 0; i < 9; i++) {
      const [dx, dy, dz] = randomUnit();
      const s = randRange(0.5, 2.2);
      const light = Math.random() < 0.55;
      this.emit(
        x, y, z,
        dx * s, dy * s, dz * s,
        light ? this.whiteRgb[0] : c[0],
        light ? this.whiteRgb[1] : c[1],
        light ? this.whiteRgb[2] : c[2],
        randRange(0.32, 0.55),
        randRange(0.22, 0.42),
        2.2,
        0.2,
        0.2,
        26,
        Math.random() * 6.28,
      );
    }
  }

  burstAtWorld(x: number, y: number, z: number, kind: FireworkKind, scale = 1, palette = -1): void {
    scale = clamp(scale, 0.3, 2.4);
    const paletteIndex = this.resolvePalette(kind, palette);
    const sizeF = 0.85 + 0.15 * scale;
    this.burstFlash(x, y, z, paletteIndex);
    const t = (r: number, g: number, b: number): [number, number, number] => [r, g, b];
    void t;

    if (kind === 'sphere') {
      const n = this.countFor(230, scale);
      for (let i = 0; i < n; i++) {
        const [dx, dy, dz] = randomUnit();
        const speed = randRange(7.1, 9.1) * scale * (0.86 + Math.random() * 0.18);
        const c = this.colorFrom(paletteIndex);
        const flick = Math.random() < 0.22 ? randRange(0.25, 0.45) : 0;
        this.emit(
          x + dx * 0.08, y + dy * 0.08, z + dz * 0.08,
          dx * speed, dy * speed, dz * speed,
          c[0], c[1], c[2],
          randRange(0.16, 0.34) * sizeF,
          randRange(1.75, 2.6),
          1.72,
          3.25,
          flick,
          flick ? randRange(14, 32) : 0,
          Math.random() * 6.28,
        );
      }
      return;
    }

    if (kind === 'willow') {
      const n = this.countFor(68, scale);
      for (let i = 0; i < n; i++) {
        const [dx, dy, dz] = randomUnit();
        const speed = randRange(4.2, 6.7) * scale;
        const c = this.colorFrom(Math.random() < 0.7 ? paletteIndex : PALETTE_INDEX.gold);
        const idx = this.emit(
          x + dx * 0.06, y + dy * 0.06, z + dz * 0.06,
          dx * speed, dy * speed * 1.05 + 0.35, dz * speed,
          c[0], c[1], c[2],
          randRange(0.2, 0.36) * sizeF,
          randRange(2.9, 4.1),
          1.05,
          5.4,
          randRange(0.15, 0.35),
          randRange(8, 18),
          Math.random() * 6.28,
        );
        if (idx >= 0) {
          this.trailRate[idx] = randRange(0.05, 0.072);
          this.trailNext[idx] = this.trailRate[idx] * randRange(0.2, 1);
          this.trailLife[idx] = randRange(0.55, 0.98);
          this.trailSize[idx] = randRange(0.07, 0.14) * sizeF;
        }
      }
      return;
    }

    if (kind === 'ring') {
      const n = this.countFor(180, scale);
      const tilt = randRange(-0.55, 0.55);
      const ct = Math.cos(tilt);
      const st = Math.sin(tilt);
      const phase = Math.random() * Math.PI * 2;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + phase + randRange(-0.025, 0.025);
        const lx = Math.cos(a) * ct - Math.sin(a) * st;
        const ly = Math.cos(a) * st + Math.sin(a) * ct;
        const speed = randRange(6.6, 7.7) * scale;
        const depthJitter = randRange(-0.035, 0.035) * speed;
        const vx = this.tmpRight.x * lx * speed + this.tmpUp.x * ly * speed + this.tmpForward.x * depthJitter;
        const vy = this.tmpRight.y * lx * speed + this.tmpUp.y * ly * speed + this.tmpForward.y * depthJitter;
        const vz = this.tmpRight.z * lx * speed + this.tmpUp.z * ly * speed + this.tmpForward.z * depthJitter;
        // Mostly primary hue, alternating with a second palette color around the ring.
        const paletteColors = PALETTES[paletteIndex].colors;
        const c = Math.random() < 0.72 ? paletteColors[i % 2] : this.colorFrom(paletteIndex);
        const flick = Math.random() < 0.3 ? randRange(0.25, 0.45) : 0;
        this.emit(
          x + this.tmpRight.x * lx * 0.08, y + this.tmpUp.y * ly * 0.08, z,
          vx, vy, vz,
          c[0], c[1], c[2],
          randRange(0.16, 0.3) * sizeF,
          randRange(1.9, 2.5),
          1.65,
          1.15,
          flick,
          flick ? randRange(13, 26) : 0,
          Math.random() * 6.28,
        );
      }
      return;
    }

    if (kind === 'heart') {
      const n = this.countFor(210, scale);
      const tilt = randRange(-0.2, 0.2);
      const ct = Math.cos(tilt);
      const st = Math.sin(tilt);
      for (let i = 0; i < n; i++) {
        const tt = (i / n) * Math.PI * 2 + randRange(-0.02, 0.02);
        const hx = 16 * Math.pow(Math.sin(tt), 3);
        const hy = 13 * Math.cos(tt) - 5 * Math.cos(2 * tt) - 2 * Math.cos(3 * tt) - Math.cos(4 * tt);
        const fill = Math.random() < 0.24 ? Math.sqrt(Math.random()) * 0.8 : randRange(0.96, 1.04);
        const lx = (hx * fill * ct - (hy + 2.5) * fill * st) * 0.33 * scale;
        const ly = (hx * fill * st + (hy + 2.5) * fill * ct) * 0.33 * scale;
        const depth = randRange(-0.18, 0.18) * scale;
        const vx = this.tmpRight.x * lx + this.tmpUp.x * ly + this.tmpForward.x * depth;
        const vy = this.tmpRight.y * lx + this.tmpUp.y * ly + this.tmpForward.y * depth;
        const vz = this.tmpRight.z * lx + this.tmpUp.z * ly + this.tmpForward.z * depth;
        const c = this.colorFrom(paletteIndex);
        const flick = Math.random() < 0.2 ? randRange(0.2, 0.38) : 0;
        this.emit(
          x, y, z,
          vx, vy, vz,
          c[0], c[1], c[2],
          randRange(0.18, 0.33) * sizeF,
          randRange(2.05, 2.75),
          1.55,
          0.72,
          flick,
          flick ? randRange(12, 24) : 0,
          Math.random() * 6.28,
        );
      }
      return;
    }

    if (kind === 'double') {
      const inner = this.countFor(135, scale);
      for (let i = 0; i < inner; i++) {
        const [dx, dy, dz] = randomUnit();
        const speed = randRange(4.25, 4.95) * scale;
        const c = this.colorFrom(PALETTE_INDEX.gold);
        this.emit(
          x, y, z,
          dx * speed, dy * speed, dz * speed,
          c[0], c[1], c[2],
          randRange(0.16, 0.28) * sizeF,
          randRange(1.55, 2.05),
          1.55,
          2.65,
          randRange(0.3, 0.55),
          randRange(15, 28),
          Math.random() * 6.28,
        );
      }
      const outer = this.countFor(220, scale);
      for (let i = 0; i < outer; i++) {
        const [dx, dy, dz] = randomUnit();
        const speed = randRange(7.6, 9.1) * scale;
        const c = this.colorFrom(paletteIndex);
        this.emit(
          x, y, z,
          dx * speed, dy * speed, dz * speed,
          c[0], c[1], c[2],
          randRange(0.16, 0.32) * sizeF,
          randRange(2.15, 2.8),
          1.42,
          3.15,
          Math.random() < 0.35 ? randRange(0.3, 0.55) : 0,
          randRange(13, 27),
          Math.random() * 6.28,
        );
      }
      return;
    }

    // twinkle
    const n = this.countFor(128, scale);
    for (let i = 0; i < n; i++) {
      const [dx, dy, dz] = randomUnit();
      const speed = randRange(2.2, 7.2) * scale * (0.75 + Math.random() * 0.3);
      const c = this.colorFrom(paletteIndex);
      this.emit(
        x + dx * 0.08, y + dy * 0.08, z + dz * 0.08,
        dx * speed, dy * speed, dz * speed,
        c[0], c[1], c[2],
        randRange(0.2, 0.4) * sizeF,
        randRange(2.3, 4.3),
        1.02,
        1.35,
        randRange(0.65, 0.95),
        randRange(7, 18),
        Math.random() * 6.28,
      );
    }
  }

  burstAtNdc(ndcX: number, ndcY: number, kind: FireworkKind, scale = 1, palette = -1): void {
    const target = this.targetFromNdc(clamp(ndcX, -0.86, 0.86), clamp(ndcY, -0.08, 0.8));
    this.burstAtWorld(target.x, target.y, target.z, kind, scale, palette);
  }

  /** A volley of simultaneous bursts spread around the view, with two rising follow-ups. */
  salvo(count = 7, power = 1, center?: { x: number; y: number }): void {
    const n = Math.max(3, Math.round(count));
    const cx = center?.x ?? randRange(-0.08, 0.08);
    const cy = center?.y ?? randRange(0.34, 0.46);
    const kinds: FireworkKind[] = ['sphere', 'ring', 'heart', 'double', 'twinkle', 'sphere', 'willow', 'ring', 'double', 'heart'];
    for (let i = 0; i < n; i++) {
      const angle = (i / n) * Math.PI * 2 + Math.PI * 0.25;
      const radius = i === 0 ? 0 : 0.3 + (i % 2) * 0.12;
      const ndcX = clamp(cx + Math.cos(angle) * radius * 1.65, -0.76, 0.76);
      const ndcY = clamp(cy + Math.sin(angle) * radius * 0.82, 0.04, 0.74);
      const kind = kinds[i % kinds.length];
      const scale = power * randRange(0.78, 1.02) * (i === 0 ? 1.12 : 0.92);
      const palette = kind === 'heart' ? PALETTE_INDEX.rose : kind === 'willow' ? PALETTE_INDEX.gold : -1;
      this.burstAtNdc(ndcX, ndcY, kind, scale, palette);
    }
    this.launchAt(clamp(cx - 0.24, -0.7, 0.7), clamp(cy - 0.16, 0.05, 0.6), 'sphere', 0.82 * power);
    this.launchAt(clamp(cx + 0.22, -0.7, 0.7), clamp(cy - 0.13, 0.05, 0.6), 'willow', 0.78 * power);
  }

  /** Fist → open: particles first swirl inward, then detonate at the focal point. */
  implodeAtNdc(ndcX: number, ndcY: number, scale = 1.25): void {
    const target = this.targetFromNdc(clamp(ndcX, -0.7, 0.7), clamp(ndcY, 0.05, 0.7));
    let slot: Implosion | null = null;
    for (const im of this.implosions) {
      if (!im.active) {
        slot = im;
        break;
      }
    }
    if (!slot) {
      this.burstAtWorld(target.x, target.y, target.z, 'double', scale * 1.2);
      return;
    }
    const delay = 0.62;
    slot.active = true;
    slot.time = 0;
    slot.delay = delay;
    slot.x = target.x;
    slot.y = target.y;
    slot.z = target.z;
    slot.scale = scale;
    slot.palette = PALETTE_INDEX.royal;
    slot.kind = 'double';

    const n = this.countFor(210, scale);
    const colors = [PALETTE_INDEX.gold, PALETTE_INDEX.rose, PALETTE_INDEX.violet, PALETTE_INDEX.aqua];
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = randRange(5.5, 10.5) * scale;
      const depth = randRange(-2.5, 2.5);
      const px = target.x + this.tmpRight.x * Math.cos(a) * r + this.tmpUp.x * Math.sin(a) * r * 0.75 + this.tmpForward.x * depth;
      const py = target.y + this.tmpRight.y * Math.cos(a) * r + this.tmpUp.y * Math.sin(a) * r * 0.75 + this.tmpForward.y * depth + 0.6;
      const pz = target.z + this.tmpRight.z * Math.cos(a) * r + this.tmpUp.z * Math.sin(a) * r * 0.75 + this.tmpForward.z * depth;
      // Aim slightly ahead of the centre so the cloud curls into a luminous knot.
      const vx = (target.x - px) / delay + -Math.sin(a) * r * 0.55 + this.tmpRight.x * Math.cos(a) * r * 0.55;
      const vy = (target.y - py) / delay + Math.cos(a) * r * 0.55 + this.tmpUp.y * Math.sin(a) * r * 0.55;
      const vz = (target.z - pz) / delay;
      const c = this.colorFrom(colors[i % colors.length]);
      this.emit(
        px, py, pz,
        vx, vy, vz,
        c[0], c[1], c[2],
        randRange(0.12, 0.24) * (0.85 + 0.15 * scale),
        delay + randRange(0.02, 0.12),
        0.35,
        0.15,
        randRange(0.2, 0.4),
        randRange(12, 24),
        Math.random() * 6.28,
      );
    }
  }

  private updateImplosions(dt: number): void {
    for (const im of this.implosions) {
      if (!im.active) continue;
      im.time += dt;
      if (im.time >= im.delay) {
        im.active = false;
        this.burstAtWorld(im.x, im.y, im.z, im.kind, im.scale * 1.5, im.palette);
        this.burstAtWorld(im.x + randRange(-1, 1), im.y + randRange(0.5, 2), im.z - 1, 'twinkle', im.scale * 0.95, PALETTE_INDEX.snow);
      }
    }
  }

  // ─────────────────────────────── simulation ─────────────────────────────

  update(dt: number, time: number): void {
    this.updateBasis();
    this.updateImplosions(dt);
    this.updateRockets(dt);
    this.updateParticles(dt);
    this.updateReflection(time);
  }

  private updateParticles(dt: number): void {
    const snapshot = this.activeCount;
    for (let ai = 0; ai < snapshot; ai++) {
      const i = this.activeList[ai];
      if (!this.alive[i]) continue;
      this.age[i] += dt;
      const age = this.age[i];
      if (age >= this.life[i]) {
        this.alive[i] = 0;
        this.alphaAttr[i] = 0;
        this.sizeAttr[i] = 0;
        continue;
      }
      const dragF = this.drag[i] > 0 ? Math.exp(-this.drag[i] * dt) : 1;
      let vx = this.velX[i] * dragF;
      let vy = (this.velY[i] - this.gravity[i] * dt) * dragF;
      let vz = this.velZ[i] * dragF;
      this.velX[i] = vx;
      this.velY[i] = vy;
      this.velZ[i] = vz;
      const i3 = i * 3;
      this.pos[i3] += vx * dt;
      this.pos[i3 + 1] += vy * dt;
      this.pos[i3 + 2] += vz * dt;

      const k = age / this.life[i];
      const fadeIn = Math.min(1, age / 0.035);
      let alpha = fadeIn * Math.pow(1 - k, 1.18);
      const fd = this.flickerDepth[i];
      if (fd > 0) {
        const wave = 0.5 + 0.5 * Math.sin(age * this.flickerFreq[i] + this.flickerPhase[i]);
        const tw = wave * wave;
        alpha *= 1 - fd + fd * (0.16 + 0.84 * tw);
      }
      this.alphaAttr[i] = alpha;
      this.sizeAttr[i] = this.baseSize[i] * (0.72 + 0.28 * (1 - k));

      const rate = this.trailRate[i];
      if (rate > 0) {
        if (this.freeCount > 180) {
          this.trailNext[i] -= dt;
          let guard = 0;
          while (this.trailNext[i] <= 0 && guard < 3) {
            guard++;
            this.emitTrailChild(i);
            this.trailNext[i] += rate;
          }
        } else {
          this.trailNext[i] = rate;
        }
      }
    }

    // Compact the active list and recycle dead slots without allocating.
    let w = 0;
    for (let j = 0; j < this.activeCount; j++) {
      const i = this.activeList[j];
      if (this.alive[i]) {
        this.activeList[w++] = i;
      } else {
        this.freeStack[this.freeCount++] = i;
      }
    }
    this.activeCount = w;
  }

  private updateReflection(time: number): void {
    this.reflectionMaterial.uniforms.uTime.value = time;
    let w = 0;
    for (let ai = 0; ai < this.activeCount && w < REFLECTION_CAPACITY; ai++) {
      const i = this.activeList[ai];
      const alpha = this.alphaAttr[i];
      if (alpha < 0.02) continue;
      const i3 = i * 3;
      const py = this.pos[i3 + 1];
      if (py < 0.6) continue;
      const w3 = w * 3;
      // Mirror across the water plane; the shader adds ripples and vertical smearing.
      this.reflPos[w3] = this.pos[i3];
      this.reflPos[w3 + 1] = -py;
      this.reflPos[w3 + 2] = this.pos[i3 + 2];
      this.reflCol[w3] = this.col[i3];
      this.reflCol[w3 + 1] = this.col[i3 + 1];
      this.reflCol[w3 + 2] = this.col[i3 + 2];
      this.reflSize[w] = this.sizeAttr[i] * 1.15;
      this.reflAlpha[w] = alpha * 0.26;
      this.reflSeed[w] = (i * 0.6180339887) % 6.2831853;
      w++;
    }
    this.reflectionCount = w;
    const geo = this.reflectionPoints.geometry;
    geo.setDrawRange(0, w);
    (geo.getAttribute('position') as BufferAttribute).needsUpdate = true;
    (geo.getAttribute('aColor') as BufferAttribute).needsUpdate = true;
    (geo.getAttribute('aSize') as BufferAttribute).needsUpdate = true;
    (geo.getAttribute('aAlpha') as BufferAttribute).needsUpdate = true;
    (geo.getAttribute('aSeed') as BufferAttribute).needsUpdate = true;
  }

  /** Called after the simulation loop so freshly spawned particles are uploaded. */
  flushAttributes(): void {
    const geo = this.points.geometry;
    (geo.getAttribute('position') as BufferAttribute).needsUpdate = true;
    (geo.getAttribute('aColor') as BufferAttribute).needsUpdate = true;
    (geo.getAttribute('aSize') as BufferAttribute).needsUpdate = true;
    (geo.getAttribute('aAlpha') as BufferAttribute).needsUpdate = true;
  }

  get reflectionCountNow(): number {
    return this.reflectionCount;
  }
}
