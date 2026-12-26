import {
  AdditiveBlending,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Points,
  ShaderMaterial,
} from 'three';
import { clamp, mulberry32 } from '../core/math';

const BUILDING_VERTEX = /* glsl */ `
  attribute float aSeed;
  attribute vec3 aDims;
  attribute vec2 aMeta;
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vWorldPos;
  varying vec3 vDims;
  varying float vSeed;
  varying vec2 vMeta;
  void main() {
    vUv = uv;
    vNormal = normal;
    vDims = aDims;
    vSeed = aSeed;
    vMeta = aMeta;
    vec4 world = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vWorldPos = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const BUILDING_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform float uLights;
  uniform float uFlash;
  uniform float uDim;
  uniform vec3 uFlashColor;
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vWorldPos;
  varying vec3 vDims;
  varying float vSeed;
  varying vec2 vMeta;

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.56);
    return fract(p.x * p.y);
  }

  void main() {
    vec3 an = abs(vNormal);
    float sideWeight = max(an.x, an.z);
    float sideShade = mix(0.70, 0.58 + 0.42 * sideWeight, step(0.35, sideWeight));
    vec3 base = mix(vec3(0.0038, 0.0068, 0.020), vec3(0.013, 0.020, 0.054), smoothstep(0.0, 0.6, vUv.y));
    // Far layers melt into the night haze; near towers stay crisper.
    base *= mix(1.0, 0.55, vMeta.x * 0.5);
    base *= sideShade;
    base += vec3(0.005, 0.008, 0.020) * smoothstep(0.55, 0.58, an.y);

    vec3 emissive = vec3(0.0);
    if (an.y < 0.55) {
      float side = step(an.x, an.z);
      float spanX = mix(vDims.x, vDims.z, side);
      vec2 span = vec2(spanX, vDims.y);
      vec2 meters = vUv * span;
      vec2 margin = span * vec2(0.10, 0.085);
      vec2 cellSize = vec2(1.15, 1.62);
      vec2 grid = (meters - margin) / cellSize;
      vec2 cell = floor(grid);
      vec2 f = fract(grid);
      vec2 colsRows = floor((span - margin * 2.0) / cellSize);
      float inside = step(0.0, grid.x) * (1.0 - step(colsRows.x, grid.x))
                   * step(0.0, grid.y) * (1.0 - step(colsRows.y, grid.y));

      float px = smoothstep(0.13, 0.23, f.x) * (1.0 - smoothstep(0.77, 0.87, f.x));
      float py = smoothstep(0.16, 0.28, f.y) * (1.0 - smoothstep(0.78, 0.90, f.y));
      float h = hash21(cell + vec2(vSeed * 47.0 + side * 13.0, vSeed * 19.0));
      float rowOff = hash21(vec2(cell.y + vSeed * 91.0, vSeed * 7.0));
      float density = vMeta.y * mix(0.55, 1.15, rowOff);
      float lit = step(1.0 - density, h) * px * py * inside;

      float mixWarm = hash21(cell * 1.73 + vec2(vSeed * 3.0, side + 2.0));
      vec3 wcol = mixWarm < 0.64 ? vec3(1.0, 0.56, 0.22)
                : mixWarm < 0.86 ? vec3(1.0, 0.76, 0.42)
                : mixWarm < 0.965 ? vec3(0.28, 0.62, 1.0)
                : vec3(1.0, 0.34, 0.58);
      float level = mix(0.72, 1.55, hash21(cell + 17.3));
      float breathe = 0.9 + 0.1 * sin(uTime * (0.35 + h * 0.8) + h * 37.0);
      emissive = wcol * lit * level * breathe;
      base *= 1.0 - 0.24 * smoothstep(0.88, 0.99, f.y);

      // Signature crown bands — gold, ice blue or rose — on ~32% of towers.
      float crownSel = step(0.68, fract(vSeed * 17.3 + 0.21));
      float bandA = smoothstep(0.815, 0.832, vUv.y) * (1.0 - smoothstep(0.878, 0.896, vUv.y));
      float bandB = smoothstep(0.903, 0.912, vUv.y) * (1.0 - smoothstep(0.922, 0.932, vUv.y));
      vec3 crownCol = fract(vSeed * 3.1) < 0.45 ? vec3(1.0, 0.68, 0.32)
                    : fract(vSeed * 5.7) < 0.50 ? vec3(0.30, 0.72, 1.0)
                    : vec3(1.0, 0.40, 0.60);
      emissive += crownCol * (bandA + bandB * 0.62) * crownSel * 0.95;
    }

    float dist = distance(cameraPosition, vWorldPos);
    float fog = smoothstep(105.0, 340.0, dist);
    base = mix(base, vec3(0.019, 0.025, 0.065), fog * 0.86);
    emissive *= mix(1.0, 0.55, fog) * uLights;

    vec3 col = base + emissive;
    col += uFlashColor * uFlash * (0.016 + 0.05 * sideShade) * (0.4 + 0.6 * an.z);
    col *= mix(1.0, 0.13, clamp(uDim * 1.08, 0.0, 1.0));
    gl_FragColor = vec4(col, 1.0);
  }
`;

const LIGHT_VERTEX = /* glsl */ `
  attribute vec3 aColor;
  attribute float aSize;
  attribute float aPhase;
  attribute float aKind;
  uniform float uTime;
  uniform float uDpr;
  uniform float uScale;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    float dist = max(12.0, -mv.z);
    float blink = aKind < 0.5
      ? 0.20 + 0.80 * pow(0.5 + 0.5 * sin(uTime * 1.75 + aPhase * 6.2831), 7.0)
      : 0.92 + 0.08 * sin(uTime * 0.9 + aPhase * 6.2831);
    vColor = aColor;
    vAlpha = blink;
    gl_PointSize = clamp(aSize * uScale / dist, 1.5, 12.0) * uDpr;
  }
`;

const LIGHT_FRAGMENT = /* glsl */ `
  uniform float uLights;
  uniform float uDim;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c) * 2.0;
    if (d > 1.0) discard;
    float halo = pow(1.0 - d, 2.2);
    float core = smoothstep(0.34, 0.0, d);
    vec3 col = vColor * (0.75 + 1.5 * core) * uLights;
    float brightness = 1.0 - clamp(uDim, 0.0, 1.0) * 0.80;
    gl_FragColor = vec4(col * brightness, halo * vAlpha);
  }
`;

interface BuildingSpec {
  x: number;
  z: number;
  w: number;
  h: number;
  d: number;
  layer: number;
  density: number;
  seed: number;
}

function createLightPoints(
  entries: Array<{ x: number; y: number; z: number; r: number; g: number; b: number; size: number; phase: number; kind: number }>,
  flashColorUniform: { value: Color },
): Points<BufferGeometry, ShaderMaterial> {
  const count = entries.length;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const phases = new Float32Array(count);
  const kinds = new Float32Array(count);
  entries.forEach((e, i) => {
    positions[i * 3] = e.x;
    positions[i * 3 + 1] = e.y;
    positions[i * 3 + 2] = e.z;
    colors[i * 3] = e.r;
    colors[i * 3 + 1] = e.g;
    colors[i * 3 + 2] = e.b;
    sizes[i] = e.size;
    phases[i] = e.phase;
    kinds[i] = e.kind;
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('aColor', new BufferAttribute(colors, 3));
  geometry.setAttribute('aSize', new BufferAttribute(sizes, 1));
  geometry.setAttribute('aPhase', new BufferAttribute(phases, 1));
  geometry.setAttribute('aKind', new BufferAttribute(kinds, 1));
  const material = new ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uDpr: { value: 1 },
      uScale: { value: 800 },
      uLights: { value: 1 },
      uDim: { value: 0 },
      uFlashColor: flashColorUniform,
    },
    vertexShader: LIGHT_VERTEX,
    fragmentShader: LIGHT_FRAGMENT,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: AdditiveBlending,
    fog: false,
  });
  const points = new Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = 2;
  return points;
}

/**
 * Three layers of instanced towers with procedural facade windows, skyline
 * crown bands, red rooftop beacons and a warm/cool promenade string.
 */
export class Skyline extends Group {
  private readonly buildings: InstancedMesh<BoxGeometry, ShaderMaterial>;
  private readonly facadeMaterial: ShaderMaterial;
  private readonly beacons: Points<BufferGeometry, ShaderMaterial>;
  private readonly promenade: Points<BufferGeometry, ShaderMaterial>;
  private readonly flashColorUniform = { value: new Color(1, 0.8, 0.55) };

  constructor() {
    super();
    this.name = 'Skyline';
    const rng = mulberry32(202701);
    const specs: BuildingSpec[] = [];

    const addLayer = (
      count: number,
      zNear: number,
      zFar: number,
      wMin: number,
      wMax: number,
      hMin: number,
      hMax: number,
      dMin: number,
      dMax: number,
      density: number,
      layer: number,
      spireChance: number,
    ): void => {
      for (let i = 0; i < count; i++) {
        const slot = -246 + ((i + 0.5) / count) * 492;
        const x = slot + (rng() - 0.5) * (492 / count) * 0.62;
        const z = zNear + rng() * (zFar - zNear);
        const w = wMin + rng() * (wMax - wMin);
        const d = dMin + rng() * (dMax - dMin);
        const cluster = 1 + 0.48 * Math.exp(-((x + 6) * (x + 6)) / (105 * 105));
        let h = (hMin + Math.pow(rng(), 1.65) * (hMax - hMin)) * cluster;
        if (rng() < spireChance) h = Math.min(hMax * 1.18, Math.max(h, hMax * (0.72 + rng() * 0.3)));
        specs.push({ x, z, w, h, d, layer, density, seed: rng() * 10 });
      }
    };

    addLayer(88, -182, -146, 5.0, 12.0, 7.0, 25.0, 6.0, 13.0, 0.15, 2, 0.02);
    addLayer(104, -143, -111, 5.5, 13.5, 8.0, 40.0, 7.0, 15.0, 0.24, 1, 0.12);
    addLayer(62, -101, -88, 5.0, 10.5, 3.6, 15.0, 6.0, 12.0, 0.20, 0, 0.0);

    const count = specs.length;
    const geometry = new BoxGeometry(1, 1, 1);
    const seeds = new Float32Array(count);
    const dims = new Float32Array(count * 3);
    const metas = new Float32Array(count * 2);
    this.facadeMaterial = new ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uLights: { value: 1 },
        uFlash: { value: 0 },
        uDim: { value: 0 },
        uFlashColor: this.flashColorUniform,
      },
      vertexShader: BUILDING_VERTEX,
      fragmentShader: BUILDING_FRAGMENT,
      fog: false,
    });
    this.buildings = new InstancedMesh(geometry, this.facadeMaterial, count);
    this.buildings.name = 'Skyline.towers';
    this.buildings.frustumCulled = false;
    const matrix = new Matrix4();
    const beaconEntries: Array<{ x: number; y: number; z: number; r: number; g: number; b: number; size: number; phase: number; kind: number }> = [];

    specs.forEach((b, i) => {
      matrix.makeScale(b.w, b.h, b.d);
      matrix.setPosition(b.x, b.h / 2, b.z);
      this.buildings.setMatrixAt(i, matrix);
      seeds[i] = b.seed;
      dims[i * 3] = b.w;
      dims[i * 3 + 1] = b.h;
      dims[i * 3 + 2] = b.d;
      metas[i * 2] = b.layer;
      metas[i * 2 + 1] = b.density;
      if (b.h > 27 && (b.h > 36 || rng() < 0.55)) {
        const amber = rng() < 0.24;
        beaconEntries.push({
          x: b.x,
          y: b.h + 0.55,
          z: b.z,
          r: 1.0,
          g: amber ? 0.54 : 0.16,
          b: amber ? 0.24 : 0.10,
          size: 1.35 + rng() * 0.45,
          phase: rng(),
          kind: 0,
        });
      }
    });
    geometry.setAttribute('aSeed', new InstancedBufferAttribute(seeds, 1));
    geometry.setAttribute('aDims', new InstancedBufferAttribute(dims, 3));
    geometry.setAttribute('aMeta', new InstancedBufferAttribute(metas, 2));
    this.buildings.instanceMatrix.needsUpdate = true;
    this.buildings.computeBoundingSphere();
    this.add(this.buildings);

    this.beacons = createLightPoints(beaconEntries, this.flashColorUniform);
    this.beacons.name = 'Skyline.beacons';
    this.add(this.beacons);

    const promenadeEntries: Array<{ x: number; y: number; z: number; r: number; g: number; b: number; size: number; phase: number; kind: number }> = [];
    const lampCount = 92;
    for (let i = 0; i < lampCount; i++) {
      const x = -232 + (i / (lampCount - 1)) * 464;
      const cool = i % 4 === 1 || i % 4 === 2;
      promenadeEntries.push({
        x,
        y: 2.3,
        z: -82.4,
        r: cool ? 0.36 : 1.0,
        g: cool ? 0.72 : 0.64,
        b: cool ? 1.0 : 0.30,
        size: cool ? 0.92 : 1.12,
        phase: (i * 0.371) % 1,
        kind: 1,
      });
    }
    this.promenade = createLightPoints(promenadeEntries, this.flashColorUniform);
    this.promenade.name = 'Skyline.promenade';
    this.add(this.promenade);
  }

  setViewport(_cssWidth: number, cssHeight: number, renderDpr: number): void {
    for (const points of [this.beacons, this.promenade]) {
      points.material.uniforms.uDpr.value = Math.max(0.75, renderDpr);
      points.material.uniforms.uScale.value = Math.max(380, cssHeight) * 0.92;
    }
  }

  get towerCount(): number {
    return this.buildings.count;
  }

  update(time: number, flash: number, dim: number, lights: number, flashColor: Color): void {
    this.flashColorUniform.value.copy(flashColor);
    const facade = this.facadeMaterial.uniforms;
    facade.uTime.value = time;
    facade.uFlash.value = clamp(flash, 0, 2.4);
    facade.uDim.value = clamp(dim, 0, 1);
    facade.uLights.value = clamp(lights, 0, 1.2);
    for (const points of [this.beacons, this.promenade]) {
      const u = points.material.uniforms;
      u.uTime.value = time;
      u.uLights.value = clamp(lights, 0, 1.2);
      u.uDim.value = clamp(dim, 0, 1);
    }
  }

  dispose(): void {
    this.buildings.geometry.dispose();
    this.facadeMaterial.dispose();
    for (const points of [this.beacons, this.promenade]) {
      points.geometry.dispose();
      points.material.dispose();
    }
  }
}
