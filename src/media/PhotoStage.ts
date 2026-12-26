import {
  AddEquation,
  AdditiveBlending,
  Color,
  CustomBlending,
  DataTexture,
  LinearFilter,
  Mesh,
  NormalBlending,
  OneFactor,
  OneMinusSrcAlphaFactor,
  OneMinusSrcColorFactor,
  PlaneGeometry,
  PerspectiveCamera,
  Scene,
  ShaderMaterial,
  SRGBColorSpace,
  Texture,
  Vector2,
} from 'three';
import { clamp, lerp } from '../core/math';
import type { PhotoItem, PhotoManager } from './PhotoManager';

export type TransitionMode = 'fade' | 'zoom' | 'dissolve' | 'random';
export type ResolvedTransition = 'fade' | 'zoom' | 'dissolve';

/** Per-photo framing adjustments. Never written back to the original file. */
export interface PhotoLayout {
  /** 1 = full cover, up to 3 = 3× magnified. */
  scale: number;
  /** Horizontal pan, fraction of frame width (-0.6..0.6). */
  offsetX: number;
  /** Vertical pan, fraction of frame height (-0.6..0.6). */
  offsetY: number;
  /** Rotation in radians. */
  rotation: number;
}

export const DEFAULT_PHOTO_LAYOUT: PhotoLayout = { scale: 1, offsetX: 0, offsetY: 0, rotation: 0 };

const PHOTO_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const PHOTO_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D uTexA;
  uniform sampler2D uTexB;
  uniform float uMix;
  uniform float uMode;
  uniform float uAspectA;
  uniform float uAspectB;
  uniform float uFrameAspect;
  uniform float uOpacity;
  uniform float uUserOpacity;
  uniform float uTime;
  uniform float uFlash;
  uniform float uBlend;
  uniform float uWarmth;
  uniform float uScreen;
  uniform vec3 uFlashTint;
  uniform float uScaleA;
  uniform float uScaleB;
  uniform vec2 uOffsetA;
  uniform vec2 uOffsetB;
  uniform float uRotA;
  uniform float uRotB;
  varying vec2 vUv;

  float hash21(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
               mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * noise(p);
      p = p * 2.03 + vec2(9.1, 3.7);
      a *= 0.5;
    }
    return v;
  }

  // object-fit: cover. Keeps photos uncropped once settled in their own aspect.
  vec2 coverUv(vec2 uv, float texAspect, float frameAspect) {
    vec2 o = uv - 0.5;
    if (frameAspect > texAspect) {
      o.y *= texAspect / frameAspect;
    } else {
      o.x *= frameAspect / texAspect;
    }
    return clamp(o + 0.5, vec2(0.004), vec2(0.996));
  }

  // Inverse per-photo transform: pan, rotate, then zoom around the frame centre.
  vec2 layoutUv(vec2 uv, float frameAspect, float scale, vec2 offset, float rot) {
    vec2 p = (uv - 0.5) * vec2(frameAspect, 1.0);
    p -= offset * vec2(frameAspect, 1.0);
    float c = cos(rot);
    float s = sin(rot);
    p = vec2(c * p.x + s * p.y, -s * p.x + c * p.y);
    p /= max(scale, 0.05);
    return p / vec2(frameAspect, 1.0) + 0.5;
  }

  float roundedBoxSd(vec2 p, vec2 halfSize, float r) {
    vec2 q = abs(p) - halfSize + r;
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
  }

  float quadSd(vec2 p, float aspect) {
    vec2 q = abs(p) - vec2(aspect * 0.5, 0.5);
    return max(q.x, q.y);
  }

  void main() {
    vec2 uv = vUv;
    vec2 p = (uv - 0.5) * vec2(uFrameAspect, 1.0);
    float blend = clamp(uBlend, 0.0, 1.0);
    float warmth = clamp(uWarmth, 0.0, 1.0);

    // blend = 0 is the crisp rounded print card. As blend rises the card melts
    // into a wobbly superellipse ("memory puff"), which deliberately has no
    // straight sides or corners. The shape is kept inside the quad so it can
    // never be clipped by the plane edges.
    float grain = fbm(p * vec2(4.4, 3.6) + vec2(uTime * 0.026, -uTime * 0.020) + vec2(3.1, 7.4)) - 0.5;
    float sd = roundedBoxSd(p, vec2(uFrameAspect * 0.5, 0.5), 0.052) + 0.003;
    float cardMask = 1.0 - smoothstep(-0.0045, 0.0, sd);
    vec2 q = abs(p) / vec2(uFrameAspect * 0.5, 0.5);
    float puff = pow(pow(q.x, 3.0) + pow(q.y, 3.0), 1.0 / 3.0);
    float organic = puff * 1.03 + grain * 0.10 * blend;
    // A broad feather (opaque only near the centre, gone well before the quad
    // edge) is what makes the photo read as light dissolving into the night
    // rather than as a dark oval plate covering the harbour.
    float inner = mix(0.998, 0.56, blend);
    float softMask = 1.0 - smoothstep(inner, 1.0, organic);
    float mask = mix(cardMask, softMask, smoothstep(0.0, 0.35, blend));
    float edgeBand = 1.0 - mask;
    // Gently zoom the content while the border dissolves so the photograph's
    // centre and captions stay whole even though the outline eats into it.
    vec2 sampleUv = 0.5 + (uv - 0.5) * (1.0 + 0.32 * blend);

    float m = clamp(uMix, 0.0, 1.0);
    vec3 col = vec3(0.02, 0.025, 0.05);

    if (uMode < 0.5) {
      // Cross-fade
      vec3 ca = texture2D(uTexA, coverUv(layoutUv(sampleUv, uFrameAspect, uScaleA, uOffsetA, uRotA), uAspectA, uFrameAspect)).rgb;
      vec3 cb = texture2D(uTexB, coverUv(layoutUv(sampleUv, uFrameAspect, uScaleB, uOffsetB, uRotB), uAspectB, uFrameAspect)).rgb;
      col = mix(ca, cb, m);
    } else if (uMode < 1.5) {
      // Soft zoom-through: outgoing photo gently expands, incoming settles from larger scale.
      vec2 uva = 0.5 + (sampleUv - 0.5) * (1.0 + 0.12 * m);
      vec2 uvb = 0.5 + (sampleUv - 0.5) * (1.20 - 0.20 * m);
      vec3 ca = texture2D(uTexA, coverUv(layoutUv(uva, uFrameAspect, uScaleA, uOffsetA, uRotA), uAspectA, uFrameAspect)).rgb;
      vec3 cb = texture2D(uTexB, coverUv(layoutUv(uvb, uFrameAspect, uScaleB, uOffsetB, uRotB), uAspectB, uFrameAspect)).rgb;
      float wa = (1.0 - m) * (1.0 - m);
      float wb = m * m;
      col = (ca * wa + cb * wb) / max(0.0001, wa + wb);
      // A brief warm bloom at the midpoint hides the cross-over.
      col += vec3(1.0, 0.72, 0.42) * exp(-pow((m - 0.5) * 5.0, 2.0)) * 0.16;
    } else {
      // Voronoi-like grain dissolve with a bright burnt edge.
      vec2 nuv = sampleUv * vec2(6.5, 5.2);
      float n = fbm(nuv + vec2(1.3, 4.7)) * 0.72 + fbm(nuv * 2.7 + vec2(8.0, 2.0)) * 0.28;
      float t = mix(-0.05, 1.10, m);
      float maskB = 1.0 - smoothstep(t - 0.055, t + 0.055, n);
      vec3 ca = texture2D(uTexA, coverUv(layoutUv(sampleUv, uFrameAspect, uScaleA, uOffsetA, uRotA), uAspectA, uFrameAspect)).rgb;
      vec3 cb = texture2D(uTexB, coverUv(layoutUv(sampleUv, uFrameAspect, uScaleB, uOffsetB, uRotB), uAspectB, uFrameAspect)).rgb;
      col = mix(ca, cb, maskB);
      float edge = exp(-pow((n - t) * 18.0, 2.0));
      col += vec3(1.0, 0.76, 0.45) * edge * 0.85;
    }

    // Night-scene colour harmonisation. Keep contrast and most of the original
    // colour: only the shadows lean blue, the warm lights pick up harbour amber,
    // and the dissolving rim drops quietly into dusk instead of glowing white.
    if (blend > 0.001) {
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(luma), col, 1.0 - 0.09 * blend);
      float shadow = 1.0 - smoothstep(0.04, 0.46, luma);
      col = mix(col, col * vec3(0.92, 0.96, 1.06) + vec3(0.006, 0.010, 0.020), shadow * 0.32 * blend);
      float warmLift = mix(0.78, 1.0, smoothstep(0.08, 0.85, luma));
      col *= mix(vec3(1.0), vec3(1.055, 0.995, 0.915), blend * warmth * warmLift);
      float highlight = smoothstep(0.58, 1.0, luma);
      col += vec3(1.0, 0.55, 0.26) * highlight * blend * warmth * 0.045;

      // The outer feather leans toward blue dusk (or amber when warmed), with a
      // low, wide inner light-wrap — a tint, never a bright outline.
      vec3 dusk = mix(vec3(0.20, 0.26, 0.48), vec3(0.62, 0.40, 0.24), warmth);
      col = mix(col, col * vec3(0.86, 0.91, 1.02) + dusk * 0.035, edgeBand * blend * 0.55);
      float wrap = sin(edgeBand * 3.14159265);
      col += vec3(1.0, 0.72, 0.42) * wrap * blend * (0.022 + 0.016 * warmth);
    }

    // Gentle bloom pickup, with the real firework tint; the bright inset rim is
    // only part of the classic print card and fades out with blend.
    col *= 1.0 + uFlash * 0.06;
    col += uFlashTint * (uFlash * blend * (0.020 + 0.025 * warmth));
    float rimT = (sd + 0.024) / 0.010;
    float rim = exp(-rimT * rimT);
    col += vec3(1.0, 0.82, 0.55) * rim * 0.30 * (1.0 - blend);
    // Soft inner vignette for a photographic print feel.
    float vig = 1.0 - smoothstep(0.55, 0.96, length((uv - 0.5) * vec2(1.05, 1.0)) * 1.35);
    col *= mix(0.90, 1.0, vig);

    // Classic print: fully opaque card with normal alpha blending.
    // Night blend: luminous double-exposure (screen) compositing. The photo's
    // dark sky contributes almost nothing, while its sun, sea and letters add
    // softly over the live harbour; fireworks and city lights stay visible
    // through it, so no dark card-shaped occlusion can appear.
    float bodyAlpha = mix(1.0, 0.92, blend);
    float alpha = mask * bodyAlpha * uOpacity * uUserOpacity;
    float screenMix = smoothstep(0.002, 0.10, blend) * uScreen;
    vec3 rgb = mix(col, col * alpha, screenMix);
    gl_FragColor = vec4(rgb, alpha);
    #include <colorspace_fragment>
  }
`;

const GLOW_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const GLOW_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform float uTime;
  uniform float uAspect;
  uniform vec2 uPhotoHalf;
  uniform float uOpacity;
  uniform float uFlash;
  uniform float uBlend;
  uniform float uWarmth;
  uniform vec3 uFlashTint;
  varying vec2 vUv;

  float hash21(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
               mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 3; i++) {
      v += a * noise(p);
      p = p * 2.03 + vec2(9.1, 3.7);
      a *= 0.5;
    }
    return v;
  }
  float roundedBoxSd(vec2 p, vec2 halfSize, float r) {
    vec2 q = abs(p) - halfSize + r;
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
  }
  float quadSd(vec2 p, float aspect) {
    vec2 q = abs(p) - vec2(aspect * 0.5, 0.5);
    return max(q.x, q.y);
  }

  void main() {
    vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0);
    float blend = clamp(uBlend, 0.0, 1.0);
    float warmth = clamp(uWarmth, 0.0, 1.0);
    float sd = roundedBoxSd(p, uPhotoHalf, 0.058);
    float grain = fbm(p * vec2(5.0, 4.2) + vec2(uTime * 0.04, -uTime * 0.03) + vec2(5.2, 1.7)) - 0.5;
    float d = sd + grain * 0.05 * blend;
    if (d < mix(-0.004, -0.095, blend)) discard;

    // The classic glowing frame fades out quickly as blend rises. The blended
    // look carries no frame line or wide halo at all — only sparse dust motes.
    float legacy = clamp(1.0 - blend * 2.05, 0.0, 1.0);
    legacy *= legacy;
    float boundaryFade = smoothstep(0.0, 0.055, -quadSd(p, uAspect));
    float pulse = 0.86 + 0.14 * sin(uTime * 1.35 + p.x * 1.8);
    float lineT = d / 0.0085;
    float line = exp(-lineT * lineT) * legacy;
    float halo = exp(-max(d, 0.0) / mix(0.036, 0.060, blend)) * smoothstep(-0.004, 0.012, d) * legacy;
    float wide = exp(-max(d, 0.0) / mix(0.16, 0.24, blend)) * smoothstep(-0.004, 0.03, d) * mix(0.30, 0.42, blend) * legacy;
    float intensity = (line * 1.05 + halo * 0.65 + wide) * pulse * boundaryFade;
    vec3 warm = vec3(1.0, 0.74, 0.42);
    vec3 cool = vec3(0.48, 0.66, 1.0);
    vec3 rose = vec3(1.0, 0.48, 0.64);
    float wave = 0.5 + 0.5 * sin(p.x * 3.0 + uTime * 0.45);
    vec3 mist = mix(mix(cool, rose, wave), warm, clamp(warmth * (0.68 + 0.32 * wave), 0.0, 1.0));
    vec3 tint = mix(warm, mist, 0.55);
    vec3 col = tint * intensity * (1.0 + uFlash * 0.4);
    col += uFlashTint * uFlash * blend * (halo * 0.20 + wide * 0.30);

    // Sparse fireflies drifting around the melted edge, reacting to flashes.
    float sparkle = 0.0;
    if (blend > 0.01) {
      vec2 grid = vec2(21.0, 14.0);
      vec2 cell = floor(vUv * grid);
      vec2 f = fract(vUv * grid) - 0.5;
      float r1 = hash21(cell + vec2(3.7, 1.1));
      float r2 = hash21(cell + vec2(11.3, 7.9));
      float r3 = hash21(cell + vec2(5.9, 13.2));
      // Keep every mote close to its cell centre so the Gaussian is already
      // zero at the cell border (otherwise the additive cells read as squares).
      vec2 jitter = (vec2(r1, r2) - 0.5) * 0.22;
      float q = length(f - jitter);
      float tw = 0.55 + 0.45 * sin(uTime * (1.1 + r1 * 2.6) + r2 * 31.0);
      float star = exp(-q * q * 42.0) * step(0.76, r1) * tw
                 + exp(-q * q * 190.0) * step(0.86, r2) * tw * 1.1;
      // Hard circular window inside the cell: guarantees zero contribution at
      // the cell border on every GPU and driver.
      star *= 1.0 - smoothstep(0.24, 0.42, length(f));
      vec2 qp = abs(p) / uPhotoHalf;
      float puff = pow(pow(qp.x, 2.6) + pow(qp.y, 2.6), 1.0 / 2.6);
      float organicD = puff + (grain + (r3 - 0.5) * 0.6) * 0.15 * blend;
      float ringT = (organicD - 0.985) / (0.060 + 0.025 * blend);
      float ring = exp(-ringT * ringT);
      sparkle = star * ring * blend * boundaryFade;
    }
    vec3 dustCol = mix(vec3(1.0, 0.82, 0.58), vec3(1.0, 0.68, 0.84), 0.35 + 0.25 * sin(uTime * 0.6 + p.y * 4.0));
    col += dustCol * sparkle * (0.55 + 0.30 * uFlash);
    float alpha = clamp((intensity + sparkle * 0.65) * uOpacity, 0.0, 1.0);
    gl_FragColor = vec4(col * uOpacity, alpha);
  }
`;

const GLOW_SCALE = 1.16;
const BLENDED_GLOW_SCALE = 1.24;
const PHOTO_DEPTH = 18;
const TRANSITION_SECONDS = 0.82;

/**
 * Camera-attached photo billboard with a live glowing frame and three
 * transition modes. The frame always faces the viewer and keeps each photo's
 * aspect ratio while fitting inside a generous centre-upper safe box.
 */
export class PhotoStage {
  readonly photoMesh: Mesh;
  readonly glowMesh: Mesh;
  readonly material: ShaderMaterial;
  readonly glowMaterial: ShaderMaterial;
  private readonly geometry = new PlaneGeometry(1, 1);
  private readonly placeholder: DataTexture;
  private readonly textureCache = new Map<string, Texture>();

  private texA: Texture;
  private texB: Texture;
  private idA = '';
  private idB = '';
  private layoutA: PhotoLayout = { ...DEFAULT_PHOTO_LAYOUT };
  private layoutB: PhotoLayout = { ...DEFAULT_PHOTO_LAYOUT };
  private readonly layouts = new Map<string, PhotoLayout>();
  private aspectA = 4 / 3;
  private aspectB = 4 / 3;
  private frameAspect = 4 / 3;
  private transitioning = false;
  private transitionElapsed = 0;
  private transitionDuration = TRANSITION_SECONDS;
  private modeIndex = 0; // 0 fade, 1 zoom, 2 dissolve
  private preference: TransitionMode = 'random';
  private _currentIndex = -1;
  private hasPhoto = false;
  private requestToken = 0;
  private _opacity = 0;
  private userOpacity = 1;
  private _blend = 0.8;
  private _warmth = 0.65;
  private checkerBackdrop = false;
  private disposed = false;
  /** Screen-space overlay rendered after the HDR stage so photos stay crisp and colour-true. */
  readonly overlayScene = new Scene();
  readonly overlayCamera: PerspectiveCamera;

  constructor(
    scene: Scene,
    private readonly camera: PerspectiveCamera,
    private readonly manager: PhotoManager,
  ) {
    this.placeholder = new DataTexture(new Uint8Array([16, 20, 36, 255]), 1, 1);
    this.placeholder.needsUpdate = true;
    this.texA = this.placeholder;
    this.texB = this.placeholder;

    this.material = new ShaderMaterial({
      vertexShader: PHOTO_VERTEX,
      fragmentShader: PHOTO_FRAGMENT,
      uniforms: {
        uTexA: { value: this.texA },
        uTexB: { value: this.texB },
        uMix: { value: 1 },
        uMode: { value: 0 },
        uAspectA: { value: 1.333 },
        uAspectB: { value: 1.333 },
        uFrameAspect: { value: 1.333 },
        uOpacity: { value: 0 },
        uUserOpacity: { value: 1 },
        uTime: { value: 0 },
        uFlash: { value: 0 },
        uBlend: { value: this._blend },
        uWarmth: { value: this._warmth },
        uScreen: { value: 1 },
        uFlashTint: { value: new Color(1, 0.82, 0.58) },
        uScaleA: { value: 1 },
        uScaleB: { value: 1 },
        uOffsetA: { value: new Vector2(0, 0) },
        uOffsetB: { value: new Vector2(0, 0) },
        uRotA: { value: 0 },
        uRotB: { value: 0 },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: NormalBlending,
    });
    this.applyCompositeBlending();
    this.glowMaterial = new ShaderMaterial({
      vertexShader: GLOW_VERTEX,
      fragmentShader: GLOW_FRAGMENT,
      uniforms: {
        uTime: { value: 0 },
        uAspect: { value: 1.333 },
        uPhotoHalf: { value: new Vector2(0.5 / 1.333 / GLOW_SCALE, 0.5 / GLOW_SCALE) },
        uOpacity: { value: 0 },
        uFlash: { value: 0 },
        uBlend: { value: this._blend },
        uWarmth: { value: this._warmth },
        uFlashTint: { value: new Color(1, 0.82, 0.58) },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: AdditiveBlending,
    });

    this.glowMesh = new Mesh(this.geometry, this.glowMaterial);
    this.glowMesh.frustumCulled = false;
    this.glowMesh.renderOrder = 6;
    this.glowMesh.visible = false;
    this.photoMesh = new Mesh(this.geometry, this.material);
    this.photoMesh.frustumCulled = false;
    this.photoMesh.renderOrder = 6.1;
    this.photoMesh.visible = false;
    this.overlayCamera = new PerspectiveCamera(camera.fov, camera.aspect, 0.1, 100);
    this.overlayScene.add(this.glowMesh, this.photoMesh);
    void scene;
  }

  get currentIndex(): number {
    return this._currentIndex;
  }

  get isTransitioning(): boolean {
    return this.transitioning;
  }

  get opacity(): number {
    return this._opacity;
  }

  get loadedTextureCount(): number {
    return this.textureCache.size;
  }

  get currentTransition(): ResolvedTransition {
    return (['fade', 'zoom', 'dissolve'] as ResolvedTransition[])[this.modeIndex] ?? 'fade';
  }

  setOpacity(value: number): void {
    this._opacity = clamp(value, 0, 1);
  }

  /** Overall layout opacity (0..1) applied on top of layer fades. */
  setUserOpacity(value: number): void {
    this.userOpacity = clamp(value, 0, 1);
  }

  get blend(): number {
    return this._blend;
  }

  get warmth(): number {
    return this._warmth;
  }

  /** 0 = crisp rounded classic card, 1 = fully melted soft-edged night projection. */
  setBlend(value: number): void {
    this._blend = clamp(value, 0, 1);
    this.material.uniforms.uBlend.value = this._blend;
    this.glowMaterial.uniforms.uBlend.value = this._blend;
    this.applyCompositeBlending();
  }

  /**
   * Classic print mode uses normal alpha compositing. As soon as night blending
   * is switched on, use a premultiplied screen equation
   *   out = src.rgb + dst.rgb * (1 - src.rgb)
   * with src.rgb already multiplied by the feathered mask in the shader.
   * Dark photo regions then add almost nothing instead of painting a dark blob
   * over the city and fireworks; bright regions behave like a soft projection.
   */
  private applyCompositeBlending(): void {
    const material = this.material;
    if (this._blend > 0.002 && !this.checkerBackdrop) {
      material.blending = CustomBlending;
      material.blendEquation = AddEquation;
      material.blendSrc = OneFactor;
      material.blendDst = OneMinusSrcColorFactor;
      material.blendEquationAlpha = AddEquation;
      material.blendSrcAlpha = OneFactor;
      material.blendDstAlpha = OneMinusSrcAlphaFactor;
    } else {
      material.blending = NormalBlending;
    }
  }

  /** Strength of the warm lantern / firework colour wash (0..1). */
  setWarmth(value: number): void {
    this._warmth = clamp(value, 0, 1);
    this.material.uniforms.uWarmth.value = this._warmth;
    this.glowMaterial.uniforms.uWarmth.value = this._warmth;
  }

  /**
   * The framing editor's checkerboard is a light backing plate, not a night
   * sky. Screen blending over white would erase almost the whole photo, so in
   * that preview the same soft-edged photo is shown with ordinary translucency;
   * switching to "scene" or closing the editor restores the luminous night
   * composite automatically.
   */
  setCheckerBackdrop(enabled: boolean): void {
    if (this.checkerBackdrop === enabled) return;
    this.checkerBackdrop = enabled;
    this.material.uniforms.uScreen.value = enabled ? 0 : 1;
    this.applyCompositeBlending();
  }

  getLayout(id: string): PhotoLayout {
    return { ...(this.layouts.get(id) ?? DEFAULT_PHOTO_LAYOUT) };
  }

  /**
   * Screen-space rectangle (in canvas pixels) of the centred photo print.
   * The framing editor uses it for direct manipulation hit-testing and for
   * converting pointer deltas into normalised pan offsets.
   */
  getFrameRectPixels(viewWidth: number, viewHeight: number): {
    centerX: number;
    centerY: number;
    width: number;
    height: number;
  } {
    const halfFov = (this.camera.fov * Math.PI) / 360;
    const halfH = Math.tan(halfFov) * PHOTO_DEPTH;
    const halfW = halfH * this.camera.aspect;
    const maxW = halfW * 2 * 0.66;
    const maxH = halfH * 2 * 0.42;
    const a = this.frameAspect;
    const scale = Math.min(maxW / a, maxH);
    const w = Math.max(0.01, a * scale);
    const h = Math.max(0.01, scale);
    return {
      centerX: viewWidth * 0.5,
      centerY: viewHeight * 0.47,
      width: viewWidth * 0.66 * (w / maxW),
      height: viewHeight * 0.42 * (h / maxH),
    };
  }

  /** Update and live-apply framing for one photo. */
  setLayout(id: string, patch: Partial<PhotoLayout>): PhotoLayout {
    const current = this.getLayout(id);
    const next: PhotoLayout = {
      scale: clamp(patch.scale ?? current.scale, 1, 3),
      offsetX: clamp(patch.offsetX ?? current.offsetX, -0.6, 0.6),
      offsetY: clamp(patch.offsetY ?? current.offsetY, -0.6, 0.6),
      rotation: patch.rotation ?? current.rotation,
    };
    this.layouts.set(id, next);
    if (id === this.idA) {
      this.layoutA = { ...next };
      this.pushLayout('A', next);
    }
    if (id === this.idB) {
      this.layoutB = { ...next };
      this.pushLayout('B', next);
    }
    return { ...next };
  }

  private pushLayout(slot: 'A' | 'B', layout: PhotoLayout): void {
    const u = this.material.uniforms;
    u[`uScale${slot}`].value = layout.scale;
    u[`uOffset${slot}`].value.set(layout.offsetX, layout.offsetY);
    u[`uRot${slot}`].value = layout.rotation;
  }

  resetLayout(id: string): PhotoLayout {
    this.layouts.delete(id);
    return this.setLayout(id, { ...DEFAULT_PHOTO_LAYOUT });
  }

  resetAllLayouts(): void {
    this.layouts.clear();
    this.layoutA = { ...DEFAULT_PHOTO_LAYOUT };
    this.layoutB = { ...DEFAULT_PHOTO_LAYOUT };
    this.pushLayout('A', this.layoutA);
    this.pushLayout('B', this.layoutB);
  }

  /** Forget layout memory for photos that were removed from the library. */
  retainLayouts(ids: Set<string>): void {
    for (const id of Array.from(this.layouts.keys())) {
      if (!ids.has(id)) this.layouts.delete(id);
    }
  }

  setTransitionPreference(mode: TransitionMode): void {
    this.preference = mode;
  }

  private resolveMode(): number {
    let mode: ResolvedTransition;
    if (this.preference === 'random') {
      const modes: ResolvedTransition[] = ['fade', 'zoom', 'dissolve'];
      mode = modes[(Math.random() * modes.length) | 0];
    } else {
      mode = this.preference;
    }
    return mode === 'fade' ? 0 : mode === 'zoom' ? 1 : 2;
  }

  private async ensureTexture(item: PhotoItem): Promise<Texture> {
    const cached = this.textureCache.get(item.id);
    if (cached) return cached;
    const img = new Image();
    img.decoding = 'async';
    const loaded = new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('photo texture load failed'));
    });
    img.src = item.url;
    await loaded;
    try {
      await img.decode();
    } catch {
      // onload already confirmed the bitmap is usable; decode() is only a hint.
    }
    const existing = this.textureCache.get(item.id);
    if (existing) return existing;
    const tex = new Texture(img);
    tex.colorSpace = SRGBColorSpace;
    tex.minFilter = LinearFilter;
    tex.magFilter = LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    this.textureCache.set(item.id, tex);
    return tex;
  }

  private finishTransition(): void {
    if (!this.transitioning) return;
    this.transitioning = false;
    this.transitionElapsed = this.transitionDuration;
    this.texA = this.texB;
    this.idA = this.idB;
    this.layoutA = { ...this.layoutB };
    this.pushLayout('A', this.layoutA);
    this.aspectA = this.aspectB;
    this.material.uniforms.uMix.value = 1;
    this.material.uniforms.uTexA.value = this.texA;
  }

  /** Show photo at index (wraps around). Returns when the texture is ready. */
  async show(index: number, animate = true): Promise<void> {
    if (this.disposed) return;
    const token = ++this.requestToken;
    const items = this.manager.items;
    if (!items.length) {
      this.reset();
      return;
    }
    const n = items.length;
    const target = ((index % n) + n) % n;
    const item = items[target];
    let tex: Texture;
    try {
      tex = await this.ensureTexture(item);
    } catch {
      return;
    }
    if (this.disposed || token !== this.requestToken) return;
    // The library may have changed while the texture was decoding.
    const stillThere = this.manager.items.findIndex((p) => p.id === item.id);
    if (stillThere < 0) return;
    const finalIndex = stillThere;

    if (!this.hasPhoto) {
      this.hasPhoto = true;
      this._currentIndex = finalIndex;
      this.texA = tex;
      this.texB = tex;
      this.idA = item.id;
      this.idB = item.id;
      this.layoutA = this.getLayout(item.id);
      this.layoutB = { ...this.layoutA };
      this.pushLayout('A', this.layoutA);
      this.pushLayout('B', this.layoutB);
      this.aspectA = item.aspect;
      this.aspectB = item.aspect;
      this.frameAspect = item.aspect;
      this.transitioning = false;
      this.modeIndex = 0;
      this.material.uniforms.uTexA.value = tex;
      this.material.uniforms.uTexB.value = tex;
      this.material.uniforms.uAspectA.value = item.aspect;
      this.material.uniforms.uAspectB.value = item.aspect;
      this.material.uniforms.uMix.value = 1;
      return;
    }

    const currentTex = this.transitioning ? this.texB : this.texA;
    if (tex === currentTex) {
      this.finishTransition();
      this._currentIndex = finalIndex;
      return;
    }
    this.finishTransition();
    this._currentIndex = finalIndex;
    this.texB = tex;
    this.idB = item.id;
    this.layoutB = this.getLayout(item.id);
    this.pushLayout('B', this.layoutB);
    this.aspectB = item.aspect;
    this.modeIndex = this.resolveMode();
    this.transitionElapsed = 0;
    this.transitionDuration = animate ? TRANSITION_SECONDS : 0.0001;
    this.transitioning = true;
    this.material.uniforms.uTexA.value = this.texA;
    this.material.uniforms.uTexB.value = this.texB;
    this.material.uniforms.uAspectA.value = this.aspectA;
    this.material.uniforms.uAspectB.value = this.aspectB;
    this.material.uniforms.uMode.value = this.modeIndex;
    this.material.uniforms.uMix.value = 0;
  }

  next(animate = true): Promise<void> {
    if (!this.manager.count) return Promise.resolve();
    const base = this.hasPhoto ? this._currentIndex : -1;
    return this.show(base + 1, animate);
  }

  prev(animate = true): Promise<void> {
    if (!this.manager.count) return Promise.resolve();
    const base = this.hasPhoto ? this._currentIndex : 0;
    return this.show(base - 1, animate);
  }

  reset(): void {
    this.requestToken++;
    this.finishTransition();
    this.hasPhoto = false;
    this._currentIndex = -1;
    this.texA = this.placeholder;
    this.texB = this.placeholder;
    this.idA = '';
    this.idB = '';
    this.layoutA = { ...DEFAULT_PHOTO_LAYOUT };
    this.layoutB = { ...DEFAULT_PHOTO_LAYOUT };
    this.pushLayout('A', this.layoutA);
    this.pushLayout('B', this.layoutB);
    this.transitioning = false;
    this.material.uniforms.uTexA.value = this.placeholder;
    this.material.uniforms.uTexB.value = this.placeholder;
    this.material.uniforms.uMix.value = 1;
    this.photoMesh.visible = false;
    this.glowMesh.visible = false;
  }

  private cleanupTextures(): void {
    const live = new Set(this.manager.items.map((p) => p.id));
    for (const [id, tex] of this.textureCache) {
      if (!live.has(id) && tex !== this.texA && tex !== this.texB) {
        tex.dispose();
        this.textureCache.delete(id);
      }
    }
    // Once a transition has settled, texA === texB; release a removed photo's
    // texture that was retained only because it was the outgoing frame.
    if (!this.transitioning) {
      for (const [id, tex] of this.textureCache) {
        if (!live.has(id) && tex !== this.texA) {
          tex.dispose();
          this.textureCache.delete(id);
        }
      }
    }
  }

  update(dt: number, time: number, flash: number, flashTint?: Color): void {
    this.material.uniforms.uTime.value = time;
    this.material.uniforms.uFlash.value = flash;
    this.material.uniforms.uBlend.value = this._blend;
    this.material.uniforms.uWarmth.value = this._warmth;
    this.glowMaterial.uniforms.uTime.value = time;
    this.glowMaterial.uniforms.uFlash.value = flash;
    this.glowMaterial.uniforms.uBlend.value = this._blend;
    this.glowMaterial.uniforms.uWarmth.value = this._warmth;
    if (flashTint) {
      this.material.uniforms.uFlashTint.value.copy(flashTint);
      this.glowMaterial.uniforms.uFlashTint.value.copy(flashTint);
    }
    this.cleanupTextures();

    if (this.transitioning) {
      this.transitionElapsed += dt;
      const k = clamp(this.transitionElapsed / this.transitionDuration, 0, 1);
      const eased = k * k * (3 - 2 * k);
      this.material.uniforms.uMix.value = eased;
      this.frameAspect = lerp(this.aspectA, this.aspectB, eased);
      if (k >= 1) this.finishTransition();
    } else {
      this.frameAspect = this.aspectB;
      this.material.uniforms.uMix.value = 1;
    }
    this.material.uniforms.uFrameAspect.value = this.frameAspect;
    const glowScale = lerp(GLOW_SCALE, BLENDED_GLOW_SCALE, this._blend);
    this.glowMaterial.uniforms.uAspect.value = this.frameAspect;
    this.glowMaterial.uniforms.uPhotoHalf.value.set(
      this.frameAspect / (2 * glowScale),
      0.5 / glowScale,
    );

    const active = this.hasPhoto && this.manager.count > 0 && this._opacity > 0.002;
    this.photoMesh.visible = active;
    this.glowMesh.visible = active;
    if (this.overlayCamera.fov !== this.camera.fov || this.overlayCamera.aspect !== this.camera.aspect) {
      this.overlayCamera.fov = this.camera.fov;
      this.overlayCamera.aspect = this.camera.aspect;
      this.overlayCamera.updateProjectionMatrix();
    }
    this.material.uniforms.uOpacity.value = this._opacity;
    this.material.uniforms.uUserOpacity.value = this.userOpacity;
    this.glowMaterial.uniforms.uOpacity.value = this._opacity * this.userOpacity;
    if (!active) {
      if (this.manager.count === 0 && this.hasPhoto) this.reset();
      return;
    }

    const halfFov = (this.camera.fov * Math.PI) / 360;
    const halfH = Math.tan(halfFov) * PHOTO_DEPTH;
    const halfW = halfH * this.camera.aspect;
    const maxW = halfW * 2 * 0.66;
    const maxH = halfH * 2 * 0.42;
    const a = this.frameAspect;
    const scale = Math.min(maxW / a, maxH);
    const w = Math.max(0.01, a * scale);
    const h = Math.max(0.01, scale);
    const y = halfH * 0.06;
    this.photoMesh.position.set(0, y, -PHOTO_DEPTH);
    this.photoMesh.scale.set(w, h, 1);
    this.glowMesh.position.set(0, y, -PHOTO_DEPTH);
    this.glowMesh.scale.set(w * glowScale, h * glowScale, 1);
  }

  dispose(): void {
    this.disposed = true;
    this.overlayScene.remove(this.photoMesh, this.glowMesh);
    this.geometry.dispose();
    this.material.dispose();
    this.glowMaterial.dispose();
    this.placeholder.dispose();
    for (const tex of this.textureCache.values()) tex.dispose();
    this.textureCache.clear();
  }
}
