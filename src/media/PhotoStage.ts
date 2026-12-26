import {
  AdditiveBlending,
  DataTexture,
  LinearFilter,
  Mesh,
  NormalBlending,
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

  void main() {
    vec2 uv = vUv;
    vec2 p = (uv - 0.5) * vec2(uFrameAspect, 1.0);
    float sd = roundedBoxSd(p, vec2(uFrameAspect * 0.5, 0.5), 0.052);
    float mask = 1.0 - smoothstep(-0.0045, 0.0045, sd);

    float m = clamp(uMix, 0.0, 1.0);
    vec3 col = vec3(0.02, 0.025, 0.05);

    if (uMode < 0.5) {
      // Cross-fade
      vec3 ca = texture2D(uTexA, coverUv(layoutUv(uv, uFrameAspect, uScaleA, uOffsetA, uRotA), uAspectA, uFrameAspect)).rgb;
      vec3 cb = texture2D(uTexB, coverUv(layoutUv(uv, uFrameAspect, uScaleB, uOffsetB, uRotB), uAspectB, uFrameAspect)).rgb;
      col = mix(ca, cb, m);
    } else if (uMode < 1.5) {
      // Soft zoom-through: outgoing photo gently expands, incoming settles from larger scale.
      vec2 uva = 0.5 + (uv - 0.5) * (1.0 + 0.12 * m);
      vec2 uvb = 0.5 + (uv - 0.5) * (1.20 - 0.20 * m);
      vec3 ca = texture2D(uTexA, coverUv(layoutUv(uva, uFrameAspect, uScaleA, uOffsetA, uRotA), uAspectA, uFrameAspect)).rgb;
      vec3 cb = texture2D(uTexB, coverUv(layoutUv(uvb, uFrameAspect, uScaleB, uOffsetB, uRotB), uAspectB, uFrameAspect)).rgb;
      float wa = (1.0 - m) * (1.0 - m);
      float wb = m * m;
      col = (ca * wa + cb * wb) / max(0.0001, wa + wb);
      // A brief warm bloom at the midpoint hides the cross-over.
      col += vec3(1.0, 0.72, 0.42) * exp(-pow((m - 0.5) * 5.0, 2.0)) * 0.16;
    } else {
      // Voronoi-like grain dissolve with a bright burnt edge.
      vec2 nuv = uv * vec2(6.5, 5.2);
      float n = fbm(nuv + vec2(1.3, 4.7)) * 0.72 + fbm(nuv * 2.7 + vec2(8.0, 2.0)) * 0.28;
      float t = mix(-0.05, 1.10, m);
      float maskB = 1.0 - smoothstep(t - 0.055, t + 0.055, n);
      vec3 ca = texture2D(uTexA, coverUv(layoutUv(uv, uFrameAspect, uScaleA, uOffsetA, uRotA), uAspectA, uFrameAspect)).rgb;
      vec3 cb = texture2D(uTexB, coverUv(layoutUv(uv, uFrameAspect, uScaleB, uOffsetB, uRotB), uAspectB, uFrameAspect)).rgb;
      col = mix(ca, cb, maskB);
      float edge = exp(-pow((n - t) * 18.0, 2.0));
      col += vec3(1.0, 0.76, 0.45) * edge * 0.85;
    }

    // Gentle colour grading, bloom flash pickup, and an inset warm rim.
    col = col * (1.0 + uFlash * 0.12);
    float rim = exp(-pow((sd + 0.024) / 0.010, 2.0));
    col += vec3(1.0, 0.82, 0.55) * rim * 0.30;
    // Soft inner vignette for a photographic print feel.
    float vig = 1.0 - smoothstep(0.55, 0.92, length((uv - 0.5) * vec2(1.05, 1.0)) * 1.35);
    col *= mix(0.86, 1.0, vig);

    gl_FragColor = vec4(col, mask * uOpacity * uUserOpacity);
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
  varying vec2 vUv;

  float roundedBoxSd(vec2 p, vec2 halfSize, float r) {
    vec2 q = abs(p) - halfSize + r;
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
  }

  void main() {
    vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0);
    float d = roundedBoxSd(p, uPhotoHalf, 0.052);
    if (d < -0.004) discard;
    float pulse = 0.86 + 0.14 * sin(uTime * 1.35 + p.x * 1.8);
    float line = exp(-pow(d / 0.0085, 2.0));
    float halo = exp(-max(d, 0.0) / 0.036) * smoothstep(-0.004, 0.0, d);
    float wide = exp(-max(d, 0.0) / 0.16) * 0.3;
    float intensity = (line * 1.05 + halo * 0.65 + wide) * pulse;
    vec3 warm = vec3(1.0, 0.74, 0.42);
    vec3 cool = vec3(1.0, 0.45, 0.62);
    vec3 tint = mix(cool, warm, 0.5 + 0.5 * sin(p.x * 3.0 + uTime * 0.45));
    vec3 col = mix(warm, tint, 0.55) * intensity * (1.0 + uFlash * 0.4);
    gl_FragColor = vec4(col * uOpacity, intensity * uOpacity);
  }
`;

const GLOW_SCALE = 1.16;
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
    this.glowMaterial = new ShaderMaterial({
      vertexShader: GLOW_VERTEX,
      fragmentShader: GLOW_FRAGMENT,
      uniforms: {
        uTime: { value: 0 },
        uAspect: { value: 1.333 },
        uPhotoHalf: { value: new Vector2(0.5 / 1.333 / GLOW_SCALE, 0.5 / GLOW_SCALE) },
        uOpacity: { value: 0 },
        uFlash: { value: 0 },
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

  update(dt: number, time: number, flash: number): void {
    this.material.uniforms.uTime.value = time;
    this.material.uniforms.uFlash.value = flash;
    this.glowMaterial.uniforms.uTime.value = time;
    this.glowMaterial.uniforms.uFlash.value = flash;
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
    this.glowMaterial.uniforms.uAspect.value = this.frameAspect;
    this.glowMaterial.uniforms.uPhotoHalf.value.set(
      this.frameAspect / (2 * GLOW_SCALE),
      0.5 / GLOW_SCALE,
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
    this.glowMesh.scale.set(w * GLOW_SCALE, h * GLOW_SCALE, 1);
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
