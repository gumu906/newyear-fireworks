import {
  AdditiveBlending,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  Mesh,
  Points,
  ShaderMaterial,
  SphereGeometry,
} from 'three';
import { clamp, mulberry32 } from '../core/math';

const SKY_VERTEX = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform float uDim;
  uniform float uFlash;
  uniform vec3 uFlashColor;
  varying vec3 vDir;

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.56);
    return fract(p.x * p.y);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
    for (int i = 0; i < 4; i++) {
      v += a * vnoise(p);
      p = rot * p * 2.03 + vec2(11.7, 5.3);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 dir = normalize(vDir);
    float h = clamp(dir.y, -0.25, 1.0);

    vec3 zenith = vec3(0.0018, 0.0042, 0.019);
    vec3 middle = vec3(0.0070, 0.0140, 0.048);
    vec3 horizon = vec3(0.036, 0.036, 0.094);
    vec3 col = mix(horizon, middle, smoothstep(-0.02, 0.30, h));
    col = mix(col, zenith, smoothstep(0.16, 0.84, h));

    // Faint warm city haze hugging the horizon toward -Z.
    float towardCity = smoothstep(0.20, -0.85, dir.z);
    float cityGlow = exp(-max(h, 0.0) * 8.5) * towardCity;
    col += vec3(0.080, 0.042, 0.034) * cityGlow;
    col += vec3(0.026, 0.016, 0.045) * exp(-abs(h - 0.10) * 10.0);

    // High thin clouds projected on the dome and drifting very slowly.
    vec2 uv = dir.xz / (max(dir.y, 0.0) + 0.28) * 0.82;
    uv += vec2(uTime * 0.0045, uTime * 0.0014);
    float cloud = fbm(uv * 1.35 + vec2(3.1, -1.7));
    cloud = smoothstep(0.48, 0.84, cloud);
    float cloudMask = smoothstep(-0.01, 0.15, h) * (1.0 - smoothstep(0.58, 0.96, h));
    col = mix(col, vec3(0.036, 0.046, 0.092), cloud * cloudMask * 0.62);

    // The moon lives inside the dome so the water mirror reflects it for free.
    vec3 moonDir = normalize(vec3(0.32, 0.46, -0.83));
    float md = max(dot(dir, moonDir), 0.0);
    float disc = smoothstep(0.99942, 0.99972, md);
    float halo = pow(md, 220.0) * 0.52 + pow(md, 24.0) * 0.075;
    col += vec3(0.50, 0.62, 1.0) * halo;
    col = mix(col, vec3(1.05, 0.92, 0.74) * 1.7, disc);

    // Every shell adds a soft wash of its own colour across the sky.
    col += uFlashColor * uFlash * (0.038 + 0.070 * exp(-max(h, 0.0) * 4.0));

    col *= mix(1.0, 0.18, clamp(uDim * 1.12, 0.0, 1.0));
    gl_FragColor = vec4(col, 1.0);
  }
`;

const STAR_VERTEX = /* glsl */ `
  attribute float aSize;
  attribute float aPhase;
  attribute vec3 aColor;
  uniform float uTime;
  uniform float uDpr;
  uniform float uBrightness;
  varying vec3 vColor;
  varying float vTwinkle;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    float tw = 0.70 + 0.30 * sin(uTime * (0.45 + aPhase * 0.55) + aPhase * 19.0);
    gl_PointSize = max(1.0, aSize * uDpr * (0.82 + 0.30 * tw));
    vColor = aColor;
    vTwinkle = tw;
  }
`;

const STAR_FRAGMENT = /* glsl */ `
  uniform float uBrightness;
  varying vec3 vColor;
  varying float vTwinkle;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c) * 2.0;
    if (d > 1.0) discard;
    float a = pow(1.0 - d, 2.4);
    float core = smoothstep(0.42, 0.0, d);
    vec3 col = vColor * (0.55 + 0.65 * vTwinkle) + vec3(0.75) * core;
    gl_FragColor = vec4(col * uBrightness, a);
  }
`;

/**
 * Deep indigo dome, procedural high clouds, a moon disc with halo and a
 * twinkling star field. Stars skip the mirror pass (see userData.noMirror).
 */
export class SkyDome extends Group {
  private readonly sky: Mesh<SphereGeometry, ShaderMaterial>;
  private readonly stars: Points<BufferGeometry, ShaderMaterial>;
  private readonly starsMaterial: ShaderMaterial;

  constructor() {
    super();
    this.name = 'SkyDome';

    const skyMaterial = new ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uDim: { value: 0 },
        uFlash: { value: 0 },
        uFlashColor: { value: new Color(1, 0.8, 0.55) },
      },
      vertexShader: SKY_VERTEX,
      fragmentShader: SKY_FRAGMENT,
      side: BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
    });
    this.sky = new Mesh(new SphereGeometry(480, 48, 24), skyMaterial);
    this.sky.name = 'SkyDome.shell';
    this.sky.renderOrder = -100;
    this.sky.frustumCulled = false;
    this.add(this.sky);

    const rng = mulberry32(20270101);
    const count = 1700;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const sizes = new Float32Array(count);
    const phases = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const y = 0.035 + Math.pow(rng(), 0.82) * 0.965;
      const theta = rng() * Math.PI * 2;
      const ring = Math.sqrt(Math.max(0, 1 - y * y));
      const radius = 438 + rng() * 10;
      positions[i * 3] = Math.cos(theta) * ring * radius;
      positions[i * 3 + 1] = y * radius;
      positions[i * 3 + 2] = Math.sin(theta) * ring * radius;

      const tint = rng();
      const brightness = 0.55 + rng() * 0.45;
      // Cool white majority with a few cream and ice-blue stars.
      const r = tint < 0.18 ? 1.0 : tint < 0.48 ? 0.82 : 0.72;
      const g = tint < 0.18 ? 0.88 : tint < 0.48 ? 0.90 : 0.86;
      const b = tint < 0.18 ? 0.70 : tint < 0.48 ? 1.0 : 1.0;
      colors[i * 3] = r * brightness;
      colors[i * 3 + 1] = g * brightness;
      colors[i * 3 + 2] = b * brightness;

      const big = rng() > 0.965;
      sizes[i] = big ? 2.2 + rng() * 1.1 : 0.85 + Math.pow(rng(), 2.4) * 1.25;
      phases[i] = rng();
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    geometry.setAttribute('aColor', new BufferAttribute(colors, 3));
    geometry.setAttribute('aSize', new BufferAttribute(sizes, 1));
    geometry.setAttribute('aPhase', new BufferAttribute(phases, 1));
    this.starsMaterial = new ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uDpr: { value: 1 },
        uBrightness: { value: 1 },
      },
      vertexShader: STAR_VERTEX,
      fragmentShader: STAR_FRAGMENT,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: AdditiveBlending,
      fog: false,
    });
    this.stars = new Points(geometry, this.starsMaterial);
    this.stars.name = 'SkyDome.stars';
    this.stars.renderOrder = -50;
    this.stars.frustumCulled = false;
    this.stars.userData.noMirror = true;
    this.add(this.stars);
  }

  setViewport(_cssWidth: number, _cssHeight: number, renderDpr: number): void {
    this.starsMaterial.uniforms.uDpr.value = Math.max(0.75, renderDpr);
  }

  update(time: number, flash: number, dim: number, flashColor: Color): void {
    const uniforms = this.sky.material.uniforms;
    uniforms.uTime.value = time;
    uniforms.uFlash.value = clamp(flash, 0, 2.4);
    (uniforms.uFlashColor.value as Color).copy(flashColor);
    uniforms.uDim.value = clamp(dim, 0, 1);
    const starUniforms = this.stars.material.uniforms;
    starUniforms.uTime.value = time;
    starUniforms.uBrightness.value = 1 - clamp(dim, 0, 0.9) * 0.82;
  }

  dispose(): void {
    this.sky.geometry.dispose();
    this.sky.material.dispose();
    this.stars.geometry.dispose();
    this.stars.material.dispose();
  }
}
