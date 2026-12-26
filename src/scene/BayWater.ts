import {
  Color,
  DoubleSide,
  Matrix4,
  Mesh,
  PlaneGeometry,
  ShaderMaterial,
  Texture,
} from 'three';
import { clamp } from '../core/math';

const WATER_VERTEX = /* glsl */ `
  uniform mat4 textureMatrix;
  varying vec4 vReflUv;
  varying vec3 vWorld;
  varying float vViewDist;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    vReflUv = textureMatrix * world;
    vViewDist = distance(cameraPosition, world.xyz);
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const WATER_FRAGMENT = /* glsl */ `
  uniform sampler2D tReflection;
  uniform float uTime;
  uniform float uFlash;
  uniform float uDim;
  uniform vec3 uFlashColor;
  varying vec4 vReflUv;
  varying vec3 vWorld;
  varying float vViewDist;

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

  float waveH(vec2 p, float t) {
    float h = 0.0;
    h += sin(dot(p, vec2(0.160, 0.110)) + t * 1.05) * 0.38;
    h += sin(dot(p, vec2(-0.290, 0.210)) + t * 1.65) * 0.22;
    h += sin(dot(p, vec2(0.520, 0.390)) + t * 2.45) * 0.12;
    h += sin(dot(p, vec2(-0.930, 0.770)) + t * 3.20) * 0.055;
    h += (vnoise(p * 0.55 + vec2(t * 0.19, -t * 0.13)) - 0.5) * 0.30;
    return h;
  }

  vec3 sampleReflection(vec2 uv, vec2 shift) {
    return texture2D(tReflection, clamp(uv + shift, vec2(0.002), vec2(0.998))).rgb;
  }

  void main() {
    vec2 p = vWorld.xz;
    float lod = smoothstep(22.0, 190.0, vViewDist);
    float fadeWaves = mix(1.0, 0.55, lod);

    float eps = mix(0.30, 1.15, lod);
    float hx = waveH(p + vec2(eps, 0.0), uTime) - waveH(p - vec2(eps, 0.0), uTime);
    float hz = waveH(p + vec2(0.0, eps), uTime) - waveH(p - vec2(0.0, eps), uTime);
    vec3 n = normalize(vec3(-hx / (2.0 * eps) * 3.1 * fadeWaves, 1.0, -hz / (2.0 * eps) * 3.1 * fadeWaves));

    vec3 viewDir = normalize(cameraPosition - vWorld);
    float ndv = max(dot(n, viewDir), 0.0);
    float fresnel = pow(1.0 - ndv, 4.0);

    vec2 baseUv = vReflUv.xy / max(vReflUv.w, 0.0001);
    float inFrame = step(0.0, baseUv.x) * step(baseUv.x, 1.0) * step(0.0, baseUv.y) * step(baseUv.y, 1.0);

    // Long swell tilts the mirror image; breath ripples break it into bands.
    vec2 distort = n.xz * (0.060 + 0.055 * lod);
    float ripple = sin(p.x * 0.82 + p.y * 0.31 + uTime * 1.25)
                 + 0.6 * sin(p.x * 1.71 - p.y * 0.57 - uTime * 1.9);
    distort.y += ripple * (0.0045 + 0.004 * lod);
    vec2 uv = clamp(baseUv + distort, vec2(0.002), vec2(0.998));

    // Five short vertical taps read like the skyscraper reflections are
    // stretched down each wavelet — crisp near the horizon, soft near us.
    float lift = 0.010 + 0.016 * lod;
    vec3 refl = sampleReflection(uv, vec2(0.0)) * 0.42;
    refl += sampleReflection(uv, vec2(0.0, lift)) * 0.22;
    refl += sampleReflection(uv, vec2(0.0, -lift * 0.85)) * 0.16;
    refl += sampleReflection(uv, vec2(distort.x * 1.4 + 0.006, lift * 1.8)) * 0.11;
    refl += sampleReflection(uv, vec2(-0.005, -lift * 1.65)) * 0.09;
    refl *= inFrame;

    vec3 deep = mix(vec3(0.0025, 0.007, 0.022), vec3(0.012, 0.034, 0.074), fresnel);
    float reflectionGain = mix(0.40, 1.0, fresnel);
    vec3 col = deep + refl * reflectionGain * 1.18;

    // A cool beam of moon glitter on the moving water.
    vec3 R = reflect(-viewDir, n);
    vec3 moonDir = normalize(vec3(0.32, 0.46, -0.83));
    float moonSpec = pow(max(dot(R, moonDir), 0.0), 150.0);
    vec2 gp = p * vec2(1.7, 1.15) + vec2(uTime * 0.42, -uTime * 0.29);
    float grains = vnoise(gp) * vnoise(gp * 1.9 + 3.7);
    float glint = smoothstep(0.30, 0.58, grains) * (0.35 + 0.65 * fresnel);
    col += vec3(0.72, 0.82, 1.0) * moonSpec * 1.45;
    col += vec3(0.95, 0.84, 0.66) * glint * 0.115;
    col += refl * glint * 0.22;

    // Fireworks wash across both the water body and its reflected lights.
    col *= 1.0 + uFlash * 0.36;
    col += uFlashColor * uFlash * (refl * 0.55 + vec3(0.010, 0.016, 0.034)) * (0.28 + 0.72 * fresnel);

    vec3 haze = vec3(0.021, 0.028, 0.070);
    col = mix(col, haze, smoothstep(170.0, 540.0, vViewDist) * 0.56);
    col *= mix(1.0, 0.20, clamp(uDim * 1.12, 0.0, 1.0));
    gl_FragColor = vec4(col, 1.0);
  }
`;

/**
 * The bay itself: a single mirror-fed shader plane. Base colour, Fresnel,
 * wave-distorted multi-tap reflections, moon glitter and shell flashes all
 * happen in one draw call.
 */
export class BayWater extends Mesh<PlaneGeometry, ShaderMaterial> {
  constructor(reflectionTexture: Texture, textureMatrix: Matrix4) {
    const geometry = new PlaneGeometry(1400, 920, 1, 1);
    geometry.rotateX(-Math.PI / 2);
    const material = new ShaderMaterial({
      uniforms: {
        tReflection: { value: reflectionTexture },
        textureMatrix: { value: textureMatrix },
        uTime: { value: 0 },
        uFlash: { value: 0 },
        uDim: { value: 0 },
        uFlashColor: { value: new Color(1, 0.8, 0.55) },
      },
      vertexShader: WATER_VERTEX,
      fragmentShader: WATER_FRAGMENT,
      side: DoubleSide,
      fog: false,
      transparent: false,
      depthWrite: true,
    });
    super(geometry, material);
    this.name = 'BayWater';
    this.position.set(0, 0, 185);
    this.renderOrder = -1;
    this.frustumCulled = false;
  }

  update(time: number, flash: number, dim: number, flashColor: Color): void {
    const u = this.material.uniforms;
    u.uTime.value = time;
    u.uFlash.value = clamp(flash, 0, 2.4);
    u.uDim.value = clamp(dim, 0, 1);
    (u.uFlashColor.value as Color).copy(flashColor);
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
