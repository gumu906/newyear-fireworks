import { Color, Group, PerspectiveCamera, Scene, WebGLRenderer } from 'three';
import { clamp } from '../core/math';
import type { RenderProfile } from '../render/PerformanceGovernor';
import { BayWater } from './BayWater';
import { SkyDome } from './SkyDome';
import { Skyline } from './Skyline';
import { WaterMirror } from './WaterMirror';

export interface NightWorldStats {
  visible: boolean;
  mirrorWidth: number;
  mirrorHeight: number;
  mirrorUpdates: number;
  reflectionInterval: number;
  reflectionScale: number;
  buildings: number;
}

/**
 * The new high-fidelity night bay:
 *   sky dome + stars + moon  (procedural shaders, half-res reflection)
 *   three layers of towers   (instanced facade shader + light points)
 *   planar water mirror      (reflected camera, oblique near clip)
 *   wave-distorted bay plane (Fresnel, multi-tap reflection, moon glitter)
 *
 * Photos, layout editing and overlays never hide the world themselves; the
 * show director calls setVisible(false) only for the editor's checkerboard.
 */
export class NightWorld {
  readonly group = new Group();
  readonly sky = new SkyDome();
  readonly skyline = new Skyline();
  readonly mirror: WaterMirror;
  readonly water: BayWater;
  private readonly scene: Scene;
  private profile: RenderProfile;
  private bufferPixelWidth = 1600;
  private bufferPixelHeight = 900;
  private lastMirrorFrame = -1_000_000;
  private mirrorUpdates = 0;
  private readonly flashColor = new Color(1, 0.8, 0.55);
  private visible = true;

  constructor(scene: Scene, profile: RenderProfile) {
    this.scene = scene;
    this.profile = profile;
    this.group.name = 'NightWorld';
    this.group.add(this.sky, this.skyline);
    this.mirror = new WaterMirror(
      Math.max(128, this.bufferPixelWidth * profile.reflectionScale),
      Math.max(72, this.bufferPixelHeight * profile.reflectionScale),
    );
    this.water = new BayWater(this.mirror.target.texture, this.mirror.textureMatrix);
    this.group.add(this.water);
    scene.add(this.group);
  }

  setViewport(cssWidth: number, cssHeight: number, renderDpr: number): void {
    this.bufferPixelWidth = Math.max(1, Math.round(cssWidth * renderDpr));
    this.bufferPixelHeight = Math.max(1, Math.round(cssHeight * renderDpr));
    this.sky.setViewport(cssWidth, cssHeight, renderDpr);
    this.skyline.setViewport(cssWidth, cssHeight, renderDpr);
    this.resizeMirror();
  }

  setProfile(profile: RenderProfile, bufferPixelWidth?: number, bufferPixelHeight?: number): void {
    this.profile = profile;
    if (bufferPixelWidth && bufferPixelHeight) {
      this.bufferPixelWidth = bufferPixelWidth;
      this.bufferPixelHeight = bufferPixelHeight;
    }
    this.resizeMirror();
  }

  private resizeMirror(): void {
    const scale = this.profile.reflectionScale;
    this.mirror.setSize(
      Math.max(128, Math.round(this.bufferPixelWidth * scale)),
      Math.max(72, Math.round(this.bufferPixelHeight * scale)),
    );
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.group.visible = visible;
  }

  update(time: number, flash: number, dim: number, lights: number, flashColor: Color): void {
    this.flashColor.copy(flashColor);
    const totalFlash = clamp(flash, 0, 2.4);
    const safeDim = clamp(dim, 0, 1);
    const safeLights = clamp(lights, 0, 1.2);
    this.sky.update(time, totalFlash, safeDim, this.flashColor);
    this.skyline.update(time, totalFlash, safeDim, safeLights, this.flashColor);
    this.water.update(time, totalFlash, safeDim, this.flashColor);
  }

  /**
   * Render the planar reflection. Returns true when a new mirror frame was
   * produced this call. The main renderer must already have scene/camera
   * matrices current; WaterMirror handles renderer target save/restore.
   */
  renderMirror(renderer: WebGLRenderer, camera: PerspectiveCamera, frame: number, force = false): boolean {
    if (!this.group.visible) return false;
    if (!force && frame - this.lastMirrorFrame < this.profile.reflectionInterval) return false;
    this.lastMirrorFrame = frame;
    const ok = this.mirror.update(renderer, this.scene, camera, this.water);
    if (ok) this.mirrorUpdates++;
    return ok;
  }

  getStats(): NightWorldStats {
    return {
      visible: this.visible,
      mirrorWidth: this.mirror.textureWidth,
      mirrorHeight: this.mirror.textureHeight,
      mirrorUpdates: this.mirrorUpdates,
      reflectionInterval: this.profile.reflectionInterval,
      reflectionScale: this.profile.reflectionScale,
      buildings: this.skyline.towerCount,
    };
  }

  dispose(): void {
    this.scene.remove(this.group);
    this.sky.dispose();
    this.skyline.dispose();
    this.water.dispose();
    this.mirror.dispose();
  }
}
