import { PerspectiveCamera, Raycaster, Vector2 } from 'three';
import { clamp, pickOne, randRange } from '../core/math';
import {
  GRAND_SHELLS,
  PALETTE_NAMES,
  SHELL_CATALOG,
  SOLO_SHELLS,
  getFireworkPalette,
  isPaletteName,
  isShellType,
  type PaletteName,
  type ShellType,
} from './FireworkCatalog';
import { PyroEngine } from './PyroEngine';
import type { PyroBudget } from './pyroConfig';
import type { FinaleClimaxShot } from './FinaleClimax';

type LegacyKind = 'sphere' | 'willow' | 'ring' | 'heart' | 'double' | 'twinkle';
type FireworkKind = LegacyKind;
const LEGACY_SHELL: Record<LegacyKind, ShellType> = {
  sphere: 'peony',
  willow: 'willow',
  ring: 'ring',
  heart: 'heart',
  double: 'doubleRing',
  twinkle: 'glitter',
};

interface PendingLaunch {
  at: number;
  run: () => void;
}

export interface FireworkBurstLight {
  intensity: number;
  r: number;
  g: number;
  b: number;
  type: ShellType;
}

/**
 * The bridge between the UI / choreography and the pooled GPU pyro engine.
 * It accepts the legacy NDC call sites (launchAt / salvo / burstAtNdc) while
 * emitting physically-placed 3D shells in front of whatever camera is active,
 * so the same calls work in the orbit salon, the ritual, the layout editor and
 * the free-flight simulator.
 */
export class FireworkDirector {
  readonly engine = new PyroEngine();
  emission = 1;
  readonly points = { visible: true };
  readonly reflectionPoints = { visible: true };
  onBurst?: (light: FireworkBurstLight) => void;

  private readonly camera: PerspectiveCamera;
  private readonly raycaster = new Raycaster();
  private readonly ndc = new Vector2();
  private pending: PendingLaunch[] = [];
  private clock = 0;
  private burstCounter = 0;
  private climaxScheduledCount = 0;

  constructor(scene: { add: (object: PyroEngine['group']) => unknown }, camera: PerspectiveCamera) {
    this.camera = camera;
    scene.add(this.engine.group);
    this.engine.onBurst = (e) => {
      this.burstCounter += 1;
      this.onBurst?.({
        intensity: e.intensity,
        r: e.r,
        g: e.g,
        b: e.b,
        type: e.type,
      });
    };
  }

  setBudget(budget: PyroBudget): void {
    this.engine.setBudget(budget);
  }

  setViewport(bufferWidthPx: number, bufferHeightPx: number, dpr: number, fovDeg: number): void {
    this.engine.setViewport(bufferWidthPx, bufferHeightPx, dpr, fovDeg);
  }

  setVisible(visible: boolean): void {
    this.engine.group.visible = visible;
    this.points.visible = visible;
    this.reflectionPoints.visible = visible;
  }

  get particleCount(): number {
    const s = this.engine.stats;
    return s.sparks + s.ribbons + s.rockets + s.smoke;
  }

  get reflectionCountNow(): number {
    return Math.round(this.engine.stats.sparks * 0.18);
  }

  get stats() {
    return this.engine.stats;
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  /** Number of authored cues registered by the most recent playClimax call. */
  get climaxShots(): number {
    return this.climaxScheduledCount;
  }

  clear(): void {
    this.pending.length = 0;
    this.engine.clear();
    this.burstCounter = 0;
    this.climaxScheduledCount = 0;
  }

  update(dt: number, _time?: number): void {
    this.clock += dt;
    if (this.pending.length) {
      let fired = 0;
      for (let i = 0; i < this.pending.length && fired < 12;) {
        if (this.pending[i].at <= this.clock) {
          const job = this.pending.splice(i, 1)[0];
          job.run();
          fired += 1;
        } else {
          i += 1;
        }
      }
      if (this.pending.length > 600) this.pending.length = 600;
    }
    this.engine.update(dt);
  }

  /** Map screen NDC to a world point in the style of the old 2D sky. */
  private targetFromNdc(ndcX: number, ndcY: number, distance = 82): { x: number; y: number; z: number } {
    this.ndc.set(clamp(ndcX, -1, 1), clamp(ndcY, -1, 1));
    this.camera.updateMatrixWorld();
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const dir = this.raycaster.ray.direction;
    const d = clamp(distance, 28, 180);
    return {
      x: this.camera.position.x + dir.x * d,
      y: clamp(this.camera.position.y + dir.y * d, 10, 190),
      z: this.camera.position.z + dir.z * d,
    };
  }

  private resolvePalette(palette?: number | PaletteName): PaletteName {
    if (typeof palette === 'string' && isPaletteName(palette)) return palette;
    if (typeof palette === 'number' && Number.isFinite(palette)) {
      return PALETTE_NAMES[Math.abs(Math.round(palette)) % PALETTE_NAMES.length];
    }
    return pickOne(PALETTE_NAMES);
  }

  private normalizeKind(kind?: string): ShellType {
    if (kind && kind in LEGACY_SHELL) return LEGACY_SHELL[kind as LegacyKind];
    if (isShellType(kind)) return kind;
    return pickOne(GRAND_SHELLS);
  }

  private spawnAtNdc(
    ndcX: number, ndcY: number, kind: string | undefined, scale: number, palette: number | PaletteName | undefined,
    opts: { direct?: boolean; distance?: number; delay?: number; travel?: number; countScale?: number } = {},
  ): void {
    const shell = this.normalizeKind(kind);
    const spec = SHELL_CATALOG[shell];
    const primary = getFireworkPalette(this.resolvePalette(palette));
    let alternate = getFireworkPalette(pickOne(PALETTE_NAMES));
    if (alternate.name === primary.name) alternate = primary;
    const target = this.targetFromNdc(ndcX, ndcY, opts.distance ?? randRange(74, 96));
    const safeScale = clamp(scale, 0.55, 1.7);
    const safeCountScale = clamp(opts.countScale ?? 1, 0.3, 1.4);
    const run = (): void => {
      if (!this.engine.group.visible || this.emission <= 0) return;
      if (opts.direct) {
        this.engine.explode({
          x: target.x, y: Math.max(12, target.y), z: target.z,
          spec, primary, alternate, scale: safeScale, countScale: safeCountScale,
        });
      } else {
        this.engine.launch({
          targetX: target.x, targetY: Math.max(14, target.y), targetZ: target.z,
          spec, primary, alternate,
          countScale: safeCountScale,
          scale: safeScale,
          startX: target.x + randRange(-9, 9),
          startY: 1.1,
          startZ: target.z + randRange(26, 42),
          travelTime: opts.travel ?? randRange(0.82, 1.7),
          curl: randRange(2.5, 7),
        });
      }
    };
    const at = this.clock + Math.max(0, opts.delay ?? 0);
    if ((opts.delay ?? 0) <= 0.001) run();
    else this.pending.push({ at, run });
  }

  /** Legacy sign-on: fire a shell rising from the bay. */
  launchAt(
    ndcX: number, ndcY: number,
    kind?: FireworkKind | ShellType | string,
    scale = 1,
    palette?: number | PaletteName,
  ): void {
    this.spawnAtNdc(ndcX, ndcY, kind, scale, palette);
  }

  /** Legacy instant burst. */
  burstAtNdc(
    ndcX: number, ndcY: number,
    kind?: FireworkKind | ShellType | string,
    scale = 1,
    palette?: number | PaletteName,
    countScale = 1,
  ): void {
    this.spawnAtNdc(ndcX, ndcY, kind, scale, palette, { direct: true, countScale });
  }

  /** A bigger, slightly delayed halo used for intro implosion moments. */
  implodeAtNdc(ndcX: number, ndcY: number, scale = 1, countScale = 1): void {
    const palette = pickOne(PALETTE_NAMES);
    this.spawnAtNdc(ndcX, ndcY, 'doubleRing', scale, palette, { direct: true, countScale });
    this.spawnAtNdc(ndcX + 0.08, ndcY + 0.07, 'peony', scale * 0.78, pickOne(PALETTE_NAMES), {
      direct: true,
      countScale: countScale * 0.85,
    });
  }

  /** Legacy volley: a timed bouquet arranged around an NDC anchor. */
  salvo(count: number, scale = 1, center: { x?: number; y?: number } = {}): void {
    const n = Math.max(1, Math.min(26, Math.floor(count * (0.62 + 0.38 * clamp(this.emission, 0, 1.8)))));
    const cx = center.x ?? 0;
    const cy = center.y ?? 0.25;
    for (let i = 0; i < n; i++) {
      const spreadX = n > 4 ? 0.6 : 0.32;
      const spreadY = n > 4 ? 0.3 : 0.16;
      const dx = (i / Math.max(1, n - 1) - 0.5) * 2 * spreadX + randRange(-0.07, 0.07);
      const dy = randRange(-spreadY, spreadY) + (i % 2 ? 0.05 : -0.02);
      const kind = i % 4 === 0 && n >= 4 ? pickOne(SOLO_SHELLS) : pickOne(GRAND_SHELLS);
      const delay = i * randRange(0.09, 0.2) + randRange(0, 0.1);
      const distance = randRange(72, 100);
      this.spawnAtNdc(cx + dx, cy + dy, kind, scale * randRange(0.86, 1.14), pickOne(PALETTE_NAMES), { delay, distance });
    }
  }

  /**
   * Run an authored finale cue sheet. Instant cues ('burst') explode right at
   * `at`, while shells lift off after their `at` delay and use a fixed travel
   * time so the bloom lands on the choreographed beat.
   */
  playClimax(shots: readonly FinaleClimaxShot[]): void {
    this.climaxScheduledCount = shots.length;
    for (const shot of shots) {
      this.spawnAtNdc(shot.x, shot.y, shot.kind, shot.scale, shot.palette, {
        direct: shot.mode === 'burst',
        distance: shot.distance,
        delay: shot.at,
        travel: shot.travel,
        countScale: shot.countScale,
      });
    }
  }

  /** Server-cleared shot count for HUD / debug. */
  get burstsFired(): number {
    return this.burstCounter;
  }

  dispose(): void {
    this.clear();
    this.engine.dispose();
  }
}
