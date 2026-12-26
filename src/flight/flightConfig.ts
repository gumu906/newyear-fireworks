export type FlightQuality = 'auto' | 'high' | 'medium' | 'low';
export type FlightFrameCap = 'auto' | 30 | 60 | 90 | 120 | 144;

export interface FlightKeyMap {
  forward: string[];
  back: string[];
  left: string[];
  right: string[];
  up: string[];
  down: string[];
  boost: string[];
  slow: string[];
}

export interface FlightConfig {
  spawn: { x: number; y: number; z: number; yaw: number; pitch: number };
  baseSpeed: number;
  boostMultiplier: number;
  slowMultiplier: number;
  verticalSpeed: number;
  forwardAccel: number;
  strafeAccel: number;
  verticalAccel: number;
  velocityDrag: number;
  mouseYawSensitivity: number;
  mousePitchSensitivity: number;
  keyYawSpeed: number;
  keyPitchSpeed: number;
  maxPitch: number;
  maxRoll: number;
  rollReturn: number;
  bounds: {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    minZ: number;
    maxZ: number;
  };
  fovBase: number;
  fovBoost: number;
  fovDamping: number;
  keys: FlightKeyMap;
  storageKey: string;
  defaultQuality: FlightQuality;
  defaultFrameCap: FlightFrameCap;
}

export const FLIGHT_CONFIG: FlightConfig = {
  spawn: { x: 0, y: 19, z: 42, yaw: 0, pitch: -0.04 },
  baseSpeed: 24,
  boostMultiplier: 3.1,
  slowMultiplier: 0.32,
  verticalSpeed: 15,
  forwardAccel: 5.5,
  strafeAccel: 4.2,
  verticalAccel: 3.6,
  velocityDrag: 4.6,
  mouseYawSensitivity: 0.0021,
  mousePitchSensitivity: 0.0019,
  keyYawSpeed: 1.45,
  keyPitchSpeed: 1.15,
  maxPitch: 1.45,
  maxRoll: 0.62,
  rollReturn: 5,
  bounds: {
    minX: -185,
    maxX: 185,
    minY: 3.2,
    maxY: 150,
    minZ: -205,
    maxZ: 125,
  },
  fovBase: 58,
  fovBoost: 73,
  fovDamping: 5,
  keys: {
    forward: ['KeyW'],
    back: ['KeyS'],
    left: ['KeyA'],
    right: ['KeyD'],
    up: ['Space', 'KeyE'],
    down: ['KeyQ', 'KeyC'],
    boost: ['ShiftLeft', 'ShiftRight'],
    slow: ['ControlLeft', 'ControlRight'],
  },
  storageKey: 'newyear-fireworks-flight-v1',
  defaultQuality: 'auto',
  defaultFrameCap: 'auto',
};

export interface FlightPersisted {
  quality: FlightQuality;
  frameCap: FlightFrameCap;
  sensitivity: number;
}

export function normalizeFlightQuality(value: unknown): FlightQuality {
  return value === 'auto' || value === 'high' || value === 'medium' || value === 'low'
    ? value
    : FLIGHT_CONFIG.defaultQuality;
}

export function normalizeFrameCap(value: unknown): FlightFrameCap {
  return value === 'auto' || value === 30 || value === 60 || value === 90 || value === 120 || value === 144
    ? value
    : FLIGHT_CONFIG.defaultFrameCap;
}

export function normalizeFlightSensitivity(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 1;
  return Math.min(2.2, Math.max(0.35, n));
}

export function loadFlightPrefs(): FlightPersisted {
  const fallback: FlightPersisted = {
    quality: FLIGHT_CONFIG.defaultQuality,
    frameCap: FLIGHT_CONFIG.defaultFrameCap,
    sensitivity: 1,
  };
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(FLIGHT_CONFIG.storageKey);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<FlightPersisted>;
    return {
      quality: normalizeFlightQuality(parsed.quality),
      frameCap: normalizeFrameCap(parsed.frameCap),
      sensitivity: normalizeFlightSensitivity(parsed.sensitivity),
    };
  } catch {
    return fallback;
  }
}

export function saveFlightPrefs(prefs: FlightPersisted): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(FLIGHT_CONFIG.storageKey, JSON.stringify(prefs));
  } catch {
    /* storage unavailable: prefs remain in memory */
  }
}
