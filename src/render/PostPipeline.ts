import { HalfFloatType, Vector2, WebGLRenderTarget } from 'three';
import type { PerspectiveCamera, Scene, WebGLRenderer } from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import type { RenderProfile } from './PerformanceGovernor';

/**
 * HDR bloom-only chain. Fireworks, ribbons and lamps are the intended light
 * sources; photos and editing bypass this chain entirely for pixel clarity.
 */
export class PostPipeline {
  readonly composer: EffectComposer;
  readonly renderPass: RenderPass;
  readonly bloomPass: UnrealBloomPass;
  readonly outputPass: OutputPass;
  private readonly renderer: WebGLRenderer;
  private pixelWidth = 1;
  private pixelHeight = 1;
  private bloomScale = 1;
  private bloomStrength = 1.05;

  constructor(
    renderer: WebGLRenderer,
    scene: Scene,
    camera: PerspectiveCamera,
    pixelWidth: number,
    pixelHeight: number,
    profile: RenderProfile,
  ) {
    this.renderer = renderer;
    this.pixelWidth = Math.max(1, Math.floor(pixelWidth));
    this.pixelHeight = Math.max(1, Math.floor(pixelHeight));
    this.bloomScale = profile.bloomScale;
    this.bloomStrength = profile.bloomStrength;

    const target = new WebGLRenderTarget(this.pixelWidth, this.pixelHeight, {
      type: HalfFloatType,
      depthBuffer: true,
      stencilBuffer: false,
      samples: 0,
    });
    target.texture.name = 'newyear.post.hdr';
    this.composer = new EffectComposer(renderer, target);
    this.composer.setPixelRatio(1);
    this.composer.setSize(this.pixelWidth, this.pixelHeight);

    this.renderPass = new RenderPass(scene, camera);
    this.renderPass.clear = true;
    this.renderPass.clearDepth = true;
    this.composer.addPass(this.renderPass);

    this.bloomPass = new UnrealBloomPass(
      new Vector2(this.pixelWidth, this.pixelHeight),
      this.bloomStrength,
      0.62,
      0.38,
    );
    this.bloomPass.threshold = 0.38;
    this.bloomPass.radius = 0.62;
    this.composer.addPass(this.bloomPass);

    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);
    this.applyBloomSize();
  }

  private applyBloomSize(): void {
    // EffectComposer.setSize() resets every pass to full resolution; shrink
    // only the bloom mip chain so the composite output stays sharp.
    const w = Math.max(2, Math.floor(this.pixelWidth * this.bloomScale));
    const h = Math.max(2, Math.floor(this.pixelHeight * this.bloomScale));
    this.bloomPass.setSize(w, h);
  }

  setCamera(camera: PerspectiveCamera): void {
    this.renderPass.camera = camera;
  }

  setSize(pixelWidth: number, pixelHeight: number): void {
    const w = Math.max(1, Math.floor(pixelWidth));
    const h = Math.max(1, Math.floor(pixelHeight));
    if (w === this.pixelWidth && h === this.pixelHeight) return;
    this.pixelWidth = w;
    this.pixelHeight = h;
    this.composer.setSize(w, h);
    this.applyBloomSize();
  }

  setProfile(profile: RenderProfile): void {
    this.bloomScale = profile.bloomScale;
    this.bloomStrength = profile.bloomStrength;
    this.bloomPass.strength = this.bloomStrength;
    this.applyBloomSize();
  }

  render(dt: number): void {
    this.composer.render(dt);
  }

  getBloomResolution(): [number, number] {
    return [
      Math.max(2, Math.floor(this.pixelWidth * this.bloomScale)),
      Math.max(2, Math.floor(this.pixelHeight * this.bloomScale)),
    ];
  }

  dispose(): void {
    this.bloomPass.dispose();
    this.outputPass.dispose();
    this.composer.dispose();
    this.renderer.renderLists.dispose();
  }
}
