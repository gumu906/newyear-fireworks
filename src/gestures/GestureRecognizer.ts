import { clamp, OneEuroFilter, SmoothedValue } from '../core/math';

export interface Landmark {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
}

export interface HandInput {
  landmarks: Landmark[];
  handedness?: string;
  score?: number;
}

export type GesturePose = 'none' | 'open' | 'fist' | 'point' | 'pinch' | 'unknown';

export type GestureEventType = 'shoot' | 'fist' | 'fistRelease' | 'swipeLeft' | 'swipeRight' | 'heart';

export interface GestureEvent {
  type: GestureEventType;
  /** View-space coordinates: x is mirrored when the preview is mirrored, y is top-down. */
  x: number;
  y: number;
}

export interface GestureSnapshot {
  present: boolean;
  pose: GesturePose;
  rawPose: GesturePose;
  twoHandOpen: boolean;
  /** Smoothed palm centre, normalized 0..1 in view space (y down). */
  palmX: number;
  palmY: number;
  /** Smoothed index fingertip, normalized 0..1 in view space. */
  indexX: number;
  indexY: number;
  pinchRatio: number;
  pointProgress: number;
  swiping: boolean;
  events: GestureEvent[];
}

export interface GestureOptions {
  mirror?: boolean;
  sensitivity?: number;
  pointHoldMs?: number;
}

const dist = (a: Landmark, b: Landmark): number => Math.hypot(a.x - b.x, a.y - b.y);

const FINGER_CHAINS: Array<[number, number, number, number]> = [
  [5, 6, 7, 8], // index
  [9, 10, 11, 12], // middle
  [13, 14, 15, 16], // ring
  [17, 18, 19, 20], // pinky
];

export interface HandFeatures {
  palmX: number;
  palmY: number;
  palmSize: number;
  extended: [boolean, boolean, boolean, boolean];
  thumbOut: boolean;
  pinchRatio: number;
  rawPose: Exclude<GesturePose, 'none'>;
}

/** Stateless geometric features of one hand (exposed for unit tests). */
export function computeHandFeatures(lm: Landmark[]): HandFeatures | null {
  if (!lm || lm.length < 21) return null;
  const wrist = lm[0];
  const palmIndices = [0, 5, 9, 13, 17];
  let px = 0;
  let py = 0;
  for (const i of palmIndices) {
    px += lm[i].x;
    py += lm[i].y;
  }
  px /= palmIndices.length;
  py /= palmIndices.length;
  const palmSize = Math.max(1e-4, dist(lm[0], lm[9]));
  const extended = FINGER_CHAINS.map(([mcp, pip, dip, tip]) => {
    const straight = dist(lm[mcp], lm[tip]) / (dist(lm[mcp], lm[pip]) + dist(lm[pip], lm[tip]) + 1e-6);
    const reach = dist(wrist, lm[tip]) / (dist(wrist, lm[pip]) + 1e-6);
    // A bent DIP is normal in a relaxed open hand, so use the PIP geometry.
    void dip;
    return straight > 0.8 && reach > 1.06;
  }) as [boolean, boolean, boolean, boolean];
  const thumbOut = dist(lm[4], lm[17]) / palmSize > 1.25;
  const pinchRatio = dist(lm[4], lm[8]) / palmSize;
  const extCount = extended.filter(Boolean).length;
  let rawPose: Exclude<GesturePose, 'none'>;
  if (extCount === 4) rawPose = 'open';
  else if (extCount >= 3 && thumbOut) rawPose = 'open';
  else if (extended[0] && !extended[1] && !extended[2] && !extended[3]) rawPose = 'point';
  else if (extCount === 0) rawPose = 'fist';
  else rawPose = 'unknown';
  return { palmX: px, palmY: py, palmSize, extended, thumbOut, pinchRatio, rawPose };
}

const STABLE_MS: Record<GesturePose, number> = {
  none: 0,
  open: 95,
  fist: 95,
  point: 85,
  pinch: 65,
  unknown: 160,
};

/**
 * Turns noisy 21-landmark hands into a debounced gesture state machine with
 * One-Euro palm smoothing, hysteresis pinch detection, hold-to-shoot, swipe
 * detection and cooldowns. Pure and clock-injectable, so it can be tested
 * with synthetic landmarks.
 */
export class GestureRecognizer {
  mirror: boolean;
  sensitivity: number;
  pointHoldMs: number;

  private palmFx = new OneEuroFilter(1.3, 0.04, 1.0);
  private palmFy = new OneEuroFilter(1.3, 0.04, 1.0);
  private indexFx = new OneEuroFilter(1.8, 0.025, 1.0);
  private indexFy = new OneEuroFilter(1.8, 0.025, 1.0);
  private pinchSmooth = new SmoothedValue(0.45);

  private confirmed: GesturePose = 'none';
  private candidate: GesturePose = 'none';
  private candidateSince = 0;
  private pinchActive = false;
  private lostSince: number | null = null;

  private lastPalmX = 0.5;
  private lastPalmY = 0.5;
  private lastIndexX = 0.5;
  private lastIndexY = 0.5;
  private lastPinchRatio = 1;
  private lastRawPose: GesturePose = 'none';
  private lastRawPalmX = 0.5;
  private lastRawPalmY = 0.5;

  private pointStart = 0;
  private shotFired = false;
  private pointProgress = 0;
  private lastShot = -1e9;
  private lastFist = -1e9;
  private fistAt = -1e9;
  private lastFistRelease = -1e9;
  private lastSwipe = -1e9;
  private lastHeart = -1e9;
  private swipeSuppressUntil = -1e9;
  private swipeSamples: Array<{ t: number; x: number }> = [];
  private twoHandSince: number | null = null;
  private twoHandOpen = false;

  constructor(options: GestureOptions = {}) {
    this.mirror = options.mirror ?? true;
    this.sensitivity = clamp(options.sensitivity ?? 1, 0.5, 2);
    this.pointHoldMs = options.pointHoldMs ?? 500;
  }

  setMirror(mirror: boolean): void {
    this.mirror = mirror;
  }

  setSensitivity(sensitivity: number): void {
    this.sensitivity = clamp(sensitivity, 0.5, 2);
  }

  reset(): void {
    this.palmFx.reset();
    this.palmFy.reset();
    this.indexFx.reset();
    this.indexFy.reset();
    this.pinchSmooth.reset();
    this.confirmed = 'none';
    this.candidate = 'none';
    this.candidateSince = 0;
    this.pinchActive = false;
    this.lostSince = null;
    this.pointProgress = 0;
    this.shotFired = false;
    this.swipeSamples = [];
    this.twoHandSince = null;
    this.twoHandOpen = false;
  }

  private rawPoseFor(f: HandFeatures): Exclude<GesturePose, 'none'> {
    // Hysteresis so a hovering pinch does not flicker between point and pinch.
    if (this.pinchActive) {
      if (f.pinchRatio > 0.58) this.pinchActive = false;
    } else if (f.pinchRatio < 0.4) {
      this.pinchActive = true;
    }
    return this.pinchActive ? 'pinch' : f.rawPose;
  }

  update(hands: HandInput[], nowMs: number): GestureSnapshot {
    const events: GestureEvent[] = [];
    const nowSec = nowMs / 1000;
    const primary = hands.find((h) => h.landmarks && h.landmarks.length >= 21);
    const mirrorX = (x: number): number => (this.mirror ? 1 - x : x);

    if (!primary) {
      if (this.lostSince === null) this.lostSince = nowMs;
      const lostFor = nowMs - this.lostSince;
      if (lostFor >= 140) {
        if (this.confirmed !== 'none') this.confirmed = 'none';
        this.candidate = 'none';
        this.pointProgress = 0;
        this.shotFired = false;
        this.pinchActive = false;
        this.palmFx.reset();
        this.palmFy.reset();
        this.indexFx.reset();
        this.indexFy.reset();
        this.pinchSmooth.reset();
        this.swipeSamples = [];
      }
      this.twoHandSince = null;
      this.twoHandOpen = false;
      this.lastRawPose = 'none';
      return {
        present: false,
        pose: 'none',
        rawPose: 'none',
        twoHandOpen: false,
        palmX: this.lastPalmX,
        palmY: this.lastPalmY,
        indexX: this.lastIndexX,
        indexY: this.lastIndexY,
        pinchRatio: this.lastPinchRatio,
        pointProgress: 0,
        swiping: false,
        events,
      };
    }

    this.lostSince = null;
    const f = computeHandFeatures(primary.landmarks)!;
    const rawPose = this.rawPoseFor(f);
    this.lastRawPose = rawPose;

    // View-space coordinates (x mirrored like the selfie preview).
    const viewPalmX = mirrorX(f.palmX);
    const viewPalmY = f.palmY;
    const viewIndexX = mirrorX(primary.landmarks[8].x);
    const viewIndexY = primary.landmarks[8].y;

    if (this.confirmed === 'none' && this.candidate === 'none' && !this.pinchSmooth.isValid) {
      // Seed the filters on the first frame to avoid a slow fly-in from (0,0).
      this.palmFx.reset();
      this.palmFy.reset();
      this.indexFx.reset();
      this.indexFy.reset();
      this.palmFx.filter(viewPalmX, nowSec);
      this.palmFy.filter(viewPalmY, nowSec);
      this.indexFx.filter(viewIndexX, nowSec);
      this.indexFy.filter(viewIndexY, nowSec);
    }
    this.lastRawPalmX = viewPalmX;
    this.lastRawPalmY = viewPalmY;
    this.lastPalmX = this.palmFx.filter(viewPalmX, nowSec);
    this.lastPalmY = this.palmFy.filter(viewPalmY, nowSec);
    this.lastIndexX = this.indexFx.filter(viewIndexX, nowSec);
    this.lastIndexY = this.indexFy.filter(viewIndexY, nowSec);
    this.lastPinchRatio = this.pinchSmooth.update(f.pinchRatio);

    // Debounce candidate poses.
    if (rawPose !== this.candidate) {
      this.candidate = rawPose;
      this.candidateSince = nowMs;
    }
    const prevConfirmed = this.confirmed;
    if (this.candidate !== this.confirmed && nowMs - this.candidateSince >= STABLE_MS[this.candidate]) {
      this.confirmed = this.candidate;
    }

    if (this.confirmed !== prevConfirmed) {
      if (this.confirmed === 'point') {
        this.pointStart = nowMs;
        this.shotFired = false;
        this.pointProgress = 0;
      } else if (this.confirmed === 'fist') {
        this.fistAt = nowMs;
        if (nowMs - this.lastFist >= 1150) {
          this.lastFist = nowMs;
          events.push({ type: 'fist', x: this.lastPalmX, y: this.lastPalmY });
        }
      } else if (this.confirmed === 'open' && prevConfirmed === 'fist') {
        const heldFor = nowMs - this.fistAt;
        if (heldFor >= 80 && heldFor <= 3200 && nowMs - this.lastFistRelease >= 900) {
          this.lastFistRelease = nowMs;
          events.push({ type: 'fistRelease', x: this.lastPalmX, y: this.lastPalmY });
        }
      }
    }

    // Hold index finger to launch one firework.
    if (this.confirmed === 'point') {
      const elapsed = nowMs - this.pointStart;
      this.pointProgress = clamp(elapsed / this.pointHoldMs, 0, 1);
      if (!this.shotFired && elapsed >= this.pointHoldMs && nowMs - this.lastShot >= 620) {
        this.lastShot = nowMs;
        this.shotFired = true;
        this.pointProgress = 1;
        events.push({ type: 'shoot', x: this.lastIndexX, y: this.lastIndexY });
      }
    } else {
      this.pointProgress = 0;
    }

    // Second open hand (or two handed heart pose) → heart firework.
    const second = hands.filter((h) => h.landmarks && h.landmarks.length >= 21)[1];
    let bothOpen = false;
    if (second) {
      const f2 = computeHandFeatures(second.landmarks);
      if (f2) {
        const p2 = f2.rawPose;
        bothOpen = rawPose === 'open' && p2 === 'open';
      }
    }
    if (bothOpen) {
      if (this.twoHandSince === null) this.twoHandSince = nowMs;
      if (nowMs - this.twoHandSince >= 120) this.twoHandOpen = true;
      const midX = this.lastPalmX;
      const midY = this.lastPalmY;
      if (this.twoHandOpen && nowMs - this.lastHeart >= 4000) {
        this.lastHeart = nowMs;
        events.push({ type: 'heart', x: midX, y: Math.max(0.15, midY - 0.12) });
      }
    } else {
      this.twoHandSince = null;
      this.twoHandOpen = false;
    }

    // Swipe: palm open, short horizontal displacement inside a 240 ms window.
    const rawViewX = viewPalmX;
    this.swipeSamples.push({ t: nowMs, x: rawViewX });
    while (this.swipeSamples.length && nowMs - this.swipeSamples[0].t > 240) this.swipeSamples.shift();
    if (this.confirmed === 'open' && !this.twoHandOpen) {
      const oldest = this.swipeSamples[0];
      const dx = rawViewX - oldest.x;
      const dts = Math.max(0.05, (nowMs - oldest.t) / 1000);
      const vx = dx / dts;
      const sensRoot = Math.sqrt(this.sensitivity);
      const dxThreshold = 0.16 / sensRoot;
      const vxThreshold = 0.72 / sensRoot;
      if (nowMs - this.lastSwipe >= 900 && nowMs - this.lastSwipe >= 900) {
        if (dx < -dxThreshold && vx < -vxThreshold) {
          this.lastSwipe = nowMs;
          this.swipeSuppressUntil = nowMs + 260;
          this.swipeSamples = [];
          events.push({ type: 'swipeLeft', x: this.lastPalmX, y: this.lastPalmY });
        } else if (dx > dxThreshold && vx > vxThreshold) {
          this.lastSwipe = nowMs;
          this.swipeSuppressUntil = nowMs + 260;
          this.swipeSamples = [];
          events.push({ type: 'swipeRight', x: this.lastPalmX, y: this.lastPalmY });
        }
      }
    }

    return {
      present: true,
      pose: this.confirmed,
      rawPose: this.lastRawPose,
      twoHandOpen: this.twoHandOpen,
      palmX: this.lastPalmX,
      palmY: this.lastPalmY,
      indexX: this.lastIndexX,
      indexY: this.lastIndexY,
      pinchRatio: this.lastPinchRatio,
      pointProgress: this.pointProgress,
      swiping: nowMs < this.swipeSuppressUntil,
      events,
    };
  }
}
