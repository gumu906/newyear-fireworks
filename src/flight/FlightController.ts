import { clamp, damp } from '../core/math';
import { FLIGHT_CONFIG, FlightConfig } from './flightConfig';

export interface FlightInputState {
  /** -1 back … +1 forward */
  forward: number;
  /** -1 left … +1 right */
  right: number;
  /** -1 down … +1 up */
  up: number;
  boost: boolean;
  slow: boolean;
  /** radians this tick (positive = turn left) */
  yawDelta: number;
  /** radians this tick (positive = look up) */
  pitchDelta: number;
  /** optional manual roll, radians this tick */
  rollDelta?: number;
}

export interface FlightView {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  fov: number;
  forward: [number, number, number];
  right: [number, number, number];
  up: [number, number, number];
}

export interface FlightState {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  fov: number;
  speed: number;
  verticalSpeed: number;
  boost: boolean;
  atBoundary: boolean;
}

export const EMPTY_FLIGHT_INPUT: FlightInputState = {
  forward: 0,
  right: 0,
  up: 0,
  boost: false,
  slow: false,
  yawDelta: 0,
  pitchDelta: 0,
  rollDelta: 0,
};

function forwardVector(yaw: number, pitch: number): [number, number, number] {
  const cp = Math.cos(pitch);
  return [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];
}

function rightVector(yaw: number): [number, number, number] {
  return [Math.cos(yaw), 0, -Math.sin(yaw)];
}

function upVector(yaw: number, pitch: number, roll: number): [number, number, number] {
  const sy = Math.sin(yaw);
  const cy = Math.cos(yaw);
  const sp = Math.sin(pitch);
  const cp = Math.cos(pitch);
  const sr = Math.sin(roll);
  const cr = Math.cos(roll);
  // Camera local +Y transformed by R_y(yaw) * R_x(pitch) * R_z(roll).
  const x1 = -sr * cp;
  const y1 = cr;
  const z1 = sr * sp;
  // R_y
  return [x1 * cy + z1 * sy, y1, -x1 * sy + z1 * cy];
}

/** Pure, deterministic first-person flight integrator (no DOM, no Three import). */
export class FlightController {
  private config: FlightConfig;
  private pos: { x: number; y: number; z: number } = {
    x: FLIGHT_CONFIG.spawn.x,
    y: FLIGHT_CONFIG.spawn.y,
    z: FLIGHT_CONFIG.spawn.z,
  };
  private view = { yaw: 0, pitch: 0, roll: 0, fov: FLIGHT_CONFIG.fovBase };
  private vel = { x: 0, y: 0, z: 0 };
  private boostActive = false;
  private slowActive = false;
  private atBoundary = false;
  private enabled = false;

  constructor(config: Partial<FlightConfig> = {}) {
    this.config = FLIGHT_CONFIG;
    this.applyConfig(config);
    this.reset();
  }

  private applyConfig(config: Partial<FlightConfig>): void {
    this.config = {
      ...this.config,
      ...config,
      spawn: { ...this.config.spawn, ...(config.spawn ?? {}) },
      bounds: { ...this.config.bounds, ...(config.bounds ?? {}) },
      keys: { ...this.config.keys, ...(config.keys ?? {}) },
    };
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean, resetIfEnabling = false): void {
    if (enabled && resetIfEnabling && !this.enabled) this.reset();
    this.enabled = enabled;
    if (!enabled) {
      this.vel.x = this.vel.y = this.vel.z = 0;
      this.boostActive = false;
      this.slowActive = false;
    }
  }

  reset(): void {
    const s = this.config.spawn;
    this.pos = { x: s.x, y: s.y, z: s.z };
    this.view = { yaw: s.yaw, pitch: s.pitch, roll: 0, fov: this.config.fovBase };
    this.vel = { x: 0, y: 0, z: 0 };
    this.boostActive = false;
    this.slowActive = false;
    this.atBoundary = false;
  }

  setPose(pose: { x?: number; y?: number; z?: number; yaw?: number; pitch?: number }): void {
    if (pose.x !== undefined) this.pos.x = pose.x;
    if (pose.y !== undefined) this.pos.y = pose.y;
    if (pose.z !== undefined) this.pos.z = pose.z;
    if (pose.yaw !== undefined) this.view.yaw = pose.yaw;
    if (pose.pitch !== undefined) this.view.pitch = clamp(pose.pitch, -this.config.maxPitch, this.config.maxPitch);
    this.clampPosition();
  }

  update(dtRaw: number, input: FlightInputState): void {
    if (!this.enabled) return;
    const dt = clamp(Number.isFinite(dtRaw) ? dtRaw : 0, 0, 0.1);
    if (dt <= 0) return;
    const c = this.config;

    this.view.yaw += input.yawDelta;
    this.view.pitch = clamp(this.view.pitch + input.pitchDelta, -c.maxPitch, c.maxPitch);
    // A/D strafe; arrow keys steer through explicit yaw/pitch deltas from FlightInput.

    this.boostActive = input.boost && input.forward > 0.1;
    this.slowActive = input.slow;
    const speedMul = this.boostActive ? c.boostMultiplier : this.slowActive ? c.slowMultiplier : 1;
    const f = forwardVector(this.view.yaw, this.view.pitch);
    const r = rightVector(this.view.yaw);
    const fwd = clamp(input.forward, -1, 1);
    const right = clamp(input.right, -1, 1);
    const up = clamp(input.up, -1, 1);

    const desiredVx =
      f[0] * fwd * c.baseSpeed * speedMul + r[0] * right * c.baseSpeed * 0.72;
    const desiredVy =
      f[1] * fwd * c.baseSpeed * speedMul +
      up * c.verticalSpeed * (this.boostActive ? 1.75 : 1);
    const desiredVz =
      f[2] * fwd * c.baseSpeed * speedMul + r[2] * right * c.baseSpeed * 0.72;

    const accel = Math.abs(fwd) > 0.01 ? c.forwardAccel : c.velocityDrag;
    const strafeAccel = Math.abs(right) > 0.01 ? c.strafeAccel : c.velocityDrag;
    const vertAccel = Math.abs(up) > 0.01 ? c.verticalAccel : c.velocityDrag;
    this.vel.x = damp(this.vel.x, desiredVx, Math.max(accel, strafeAccel), dt);
    this.vel.y = damp(this.vel.y, desiredVy, Math.max(accel, vertAccel), dt);
    this.vel.z = damp(this.vel.z, desiredVz, Math.max(accel, strafeAccel), dt);

    this.pos.x += this.vel.x * dt;
    this.pos.y += this.vel.y * dt;
    this.pos.z += this.vel.z * dt;
    this.clampPosition();

    // Bank into strafes and turns; roll is purely visual and springs back to level.
    const localRightSpeed = this.vel.x * r[0] + this.vel.z * r[2];
    const yawRate = input.yawDelta / Math.max(dt, 0.001);
    const turnBank = clamp(yawRate * 0.23, -0.32, 0.32);
    const strafeBank = clamp(-localRightSpeed / Math.max(c.baseSpeed, 1), -1, 1) * 0.46;
    const targetRoll =
      clamp(strafeBank + turnBank + (input.rollDelta ?? 0) * 0.8, -c.maxRoll, c.maxRoll);
    this.view.roll = damp(this.view.roll, targetRoll, c.rollReturn, dt);

    const boostFov = this.boostActive ? (c.fovBoost - c.fovBase) : 0;
    this.view.fov = damp(this.view.fov, c.fovBase + boostFov, c.fovDamping, dt);
  }

  private clampPosition(): void {
    const b = this.config.bounds;
    let hit = false;
    if (this.pos.x < b.minX) {
      this.pos.x = b.minX;
      this.vel.x = Math.max(0, this.vel.x) * 0.1;
      hit = true;
    } else if (this.pos.x > b.maxX) {
      this.pos.x = b.maxX;
      this.vel.x = Math.min(0, this.vel.x) * 0.1;
      hit = true;
    }
    if (this.pos.y < b.minY) {
      this.pos.y = b.minY;
      this.vel.y = Math.max(0, this.vel.y) * 0.1;
      hit = true;
    } else if (this.pos.y > b.maxY) {
      this.pos.y = b.maxY;
      this.vel.y = Math.min(0, this.vel.y) * 0.1;
      hit = true;
    }
    if (this.pos.z < b.minZ) {
      this.pos.z = b.minZ;
      this.vel.z = Math.max(0, this.vel.z) * 0.1;
      hit = true;
    } else if (this.pos.z > b.maxZ) {
      this.pos.z = b.maxZ;
      this.vel.z = Math.min(0, this.vel.z) * 0.1;
      hit = true;
    }
    this.atBoundary = hit;
  }

  getView(): FlightView {
    return {
      x: this.pos.x,
      y: this.pos.y,
      z: this.pos.z,
      yaw: this.view.yaw,
      pitch: this.view.pitch,
      roll: this.view.roll,
      fov: this.view.fov,
      forward: forwardVector(this.view.yaw, this.view.pitch),
      right: rightVector(this.view.yaw),
      up: upVector(this.view.yaw, this.view.pitch, this.view.roll),
    };
  }

  getState(): FlightState {
    const b = this.config.bounds;
    return {
      x: this.pos.x,
      y: this.pos.y,
      z: this.pos.z,
      yaw: this.view.yaw,
      pitch: this.view.pitch,
      roll: this.view.roll,
      fov: this.view.fov,
      speed: Math.hypot(this.vel.x, this.vel.y, this.vel.z),
      verticalSpeed: this.vel.y,
      boost: this.boostActive,
      atBoundary:
        this.atBoundary ||
        this.pos.x <= b.minX ||
        this.pos.x >= b.maxX ||
        this.pos.y <= b.minY ||
        this.pos.y >= b.maxY ||
        this.pos.z <= b.minZ ||
        this.pos.z >= b.maxZ,
    };
  }

  getConfig(): FlightConfig {
    return this.config;
  }
}
