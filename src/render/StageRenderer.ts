import {
  ACESFilmicToneMapping,
  NoToneMapping,
  PerspectiveCamera,
  Scene,
  SRGBColorSpace,
  WebGLRenderer,
} from 'three';
import { clamp } from '../core/math';
import type { RenderProfile } from './PerformanceGovernor';
import { PostPipeline } from './PostPipeline';

/** Keep a crisp 2560×1600 buffer at 1× DPR while still capping 4K/Retina buffers. */
export const MAX_BASE_PIXELS = 4_200_000;

export function computeBaseDpr(width: number, height: number, deviceDpr: number): number {
  const wanted = clamp(Number.isFinite(deviceDpr) ? deviceDpr : 1, 1, 2);
  const pixels = Math.max(1, width * height * wanted * wanted);
  if (pixels <= MAX_BASE_PIXELS) return wanted;
  const scaled = Math.sqrt(MAX_BASE_PIXELS / Math.max(1, width * height));
  return clamp(Math.min(wanted, scaled), 0.6, wanted);
}

export interface StageRendererStats {
  baseDpr: number;
  renderDpr: number;
  renderScale: number;
  pixelWidth: number;
  pixelHeight: number;
  clarityMode: boolean;
  toneMapping: 'aces' | 'none';
  bloomResolution: [number, number];
}

/**
 * Owns the WebGL renderer and switches between the HDR bloom chain and the
 * crisp, raw tone-neutral path used for photos and the layout editor.
 */
export class StageRenderer {
  readonly renderer: WebGLRenderer;
  private readonly scene: Scene;
  private readonly camera: PerspectiveCamera;
  private readonly post: PostPipeline;
  private cssWidth = 1;
  private cssHeight = 1;
  private baseDpr = 1;
  private renderScale = 1;
  private pixelWidth = 1;
  private pixelHeight = 1;
  private clarityMode = false;
  private disposed = false;
  private overlayScene: Scene | null = null;
  private overlayCamera: PerspectiveCamera | null = null;

  constructor(canvas: HTMLCanvasElement, scene: Scene, camera: PerspectiveCamera) {
    this.scene = scene;
    this.camera = camera;
    this.renderer = new WebGLRenderer({
      canvas,
      antialias: false,
      alpha: true,
      powerPreference: 'high-performance',
      stencil: false,
      depth: true,
    });
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.autoClear = true;
    this.post = new PostPipeline(this.renderer, scene, camera, 1, 1, {
      level: 'high',
      label: '高画质',
      maxParticles: 80_000,
      particleScale: 1,
      smokeScale: 1,
      bloomScale: 1,
      bloomStrength: 0.72,
      reflectionInterval: 1,
      reflectionScale: 0.5,
      renderScale: 1,
    });

  }

  get dpr(): number {
    return this.baseDpr * this.renderScale;
  }

  get bufferWidth(): number {
    return this.pixelWidth;
  }

  get bufferHeight(): number {
    return this.pixelHeight;
  }

  get isClarityMode(): boolean {
    return this.clarityMode;
  }

  resize(cssWidth: number, cssHeight: number, deviceDpr: number): void {
    const w = Math.max(320, Math.floor(cssWidth));
    const h = Math.max(320, Math.floor(cssHeight));
    this.cssWidth = w;
    this.cssHeight = h;
    this.baseDpr = computeBaseDpr(w, h, deviceDpr);
    this.applyResolution();
  }

  private applyResolution(): void {
    if (this.disposed) return;
    const effective = this.baseDpr * this.renderScale;
    this.renderer.setPixelRatio(effective);
    this.renderer.setSize(this.cssWidth, this.cssHeight, false);
    this.pixelWidth = Math.max(1, Math.round(this.cssWidth * effective));
    this.pixelHeight = Math.max(1, Math.round(this.cssHeight * effective));
    this.post.setSize(this.pixelWidth, this.pixelHeight);
  }

  setProfile(profile: RenderProfile): void {
    const nextScale = profile.renderScale;
    this.post.setProfile(profile);
    if (Math.abs(nextScale - this.renderScale) > 0.0001) {
      this.renderScale = nextScale;
      this.applyResolution();
    }
  }

  /** When true the frame goes straight to the canvas: no bloom, no tone crush. */
  setClarityMode(enabled: boolean): void {
    this.clarityMode = enabled;
  }

  /** Screen-space photos rendered after the main stage, bypassing bloom and ACES. */
  setOverlay(scene: Scene, camera: PerspectiveCamera): void {
    this.overlayScene = scene;
    this.overlayCamera = camera;
  }

  private renderOverlay(): void {
    if (!this.overlayScene || !this.overlayCamera) return;
    const autoClear = this.renderer.autoClear;
    this.renderer.autoClear = false;
    this.renderer.toneMapping = NoToneMapping;
    this.renderer.setRenderTarget(null);
    this.renderer.clearDepth();
    this.renderer.render(this.overlayScene, this.overlayCamera);
    this.renderer.autoClear = autoClear;
  }

  render(dt: number): void {
    if (this.disposed) return;
    if (this.clarityMode) {
      // The photo shader and the checkerboard export already author their
      // colours in display space, so bypass post-processing entirely. This is
      // the same raw path the editor used before the HDR stage was introduced.
      this.renderer.toneMapping = NoToneMapping;
      this.renderer.setRenderTarget(null);
      this.renderer.render(this.scene, this.camera);
      this.renderOverlay();
      return;
    }
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.post.render(dt);
    this.renderOverlay();
  }

  /** Re-render and synchronously copy the frame for screenshots. */
  captureDataUrl(type = 'image/png', quality = 0.94): string {
    this.render(0);
    return this.renderer.domElement.toDataURL(type, quality);
  }

  getStats(): StageRendererStats {
    return {
      baseDpr: this.baseDpr,
      renderDpr: this.dpr,
      renderScale: this.renderScale,
      pixelWidth: this.pixelWidth,
      pixelHeight: this.pixelHeight,
      clarityMode: this.clarityMode,
      toneMapping: this.clarityMode ? 'none' : 'aces',
      bloomResolution: this.post.getBloomResolution(),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.post.dispose();
    this.renderer.dispose();
  }
}
