import { clamp } from '../core/math';
import { FLIGHT_CONFIG, FlightConfig } from './flightConfig';
import type { FlightInputState } from './FlightController';

export interface FlightInputCallbacks {
  onLockChange?: (locked: boolean) => void;
  onExitRequest?: () => void;
  onActivity?: () => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
}

/**
 * Collects keyboard / pointer-lock input for the flight camera.
 * It never moves the camera directly — FlightController consumes plain state.
 */
export class FlightInput {
  private readonly canvas: HTMLCanvasElement;
  private readonly config: FlightConfig;
  private readonly callbacks: FlightInputCallbacks;
  private active = false;
  private locked = false;
  private sensitivity = 1;
  private readonly keys = new Set<string>();
  private readonly codeToAction = new Map<string, keyof FlightConfig['keys']>();
  private pendingDX = 0;
  private pendingDY = 0;
  private fallbackDrag = false;
  private dragPointerId = -1;
  private lastDragX = 0;
  private lastDragY = 0;
  private disposed = false;

  constructor(
    canvas: HTMLCanvasElement,
    callbacks: FlightInputCallbacks = {},
    config: Partial<FlightConfig> = {},
  ) {
    this.canvas = canvas;
    this.config = { ...FLIGHT_CONFIG, ...config, keys: { ...FLIGHT_CONFIG.keys, ...(config.keys ?? {}) } };
    this.callbacks = callbacks;
    for (const [action, codes] of Object.entries(this.config.keys)) {
      for (const code of codes) this.codeToAction.set(code, action as keyof FlightConfig['keys']);
    }
    window.addEventListener('keydown', this.onKeyDown, { passive: false });
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    document.addEventListener('pointerlockerror', this.onPointerLockError);
    document.addEventListener('mousemove', this.onMouseMove);
    document.addEventListener('visibilitychange', this.onVisibility);
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerUp);
  }

  get isLocked(): boolean {
    return this.locked;
  }

  get isActive(): boolean {
    return this.active;
  }

  setSensitivity(value: number): void {
    this.sensitivity = clamp(Number.isFinite(value) ? value : 1, 0.35, 2.2);
  }

  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    this.keys.clear();
    this.pendingDX = 0;
    this.pendingDY = 0;
    this.fallbackDrag = false;
    this.dragPointerId = -1;
    if (!active && document.pointerLockElement === this.canvas) {
      try {
        document.exitPointerLock();
      } catch {
        /* pointer lock may already be released */
      }
    }
  }

  requestLock(): void {
    if (!this.active || this.locked) return;
    if (typeof this.canvas.requestPointerLock !== 'function') return;
    try {
      const result = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      if (result && typeof result.catch === 'function') {
        result.catch(() => {
          /* fallback drag remains available */
        });
      }
    } catch {
      /* fallback drag remains available */
    }
  }

  consume(dt: number): FlightInputState {
    if (!this.active) {
      this.pendingDX = 0;
      this.pendingDY = 0;
      return {
        forward: 0,
        right: 0,
        up: 0,
        boost: false,
        slow: false,
        yawDelta: 0,
        pitchDelta: 0,
      };
    }
    const has = (action: keyof FlightConfig['keys']): boolean => {
      for (const code of this.config.keys[action]) {
        if (this.keys.has(code)) return true;
      }
      return false;
    };
    const forward = (has('forward') ? 1 : 0) - (has('back') ? 1 : 0);
    const right = (has('right') ? 1 : 0) - (has('left') ? 1 : 0);
    const up = (has('up') ? 1 : 0) - (has('down') ? 1 : 0);

    const arrowYaw = (this.keys.has('ArrowLeft') ? 1 : 0) - (this.keys.has('ArrowRight') ? 1 : 0);
    const arrowPitch = (this.keys.has('ArrowUp') ? 1 : 0) - (this.keys.has('ArrowDown') ? 1 : 0);
    const sens = this.sensitivity;
    const yawDelta =
      -this.pendingDX * this.config.mouseYawSensitivity * sens +
      arrowYaw * this.config.keyYawSpeed * clamp(dt, 0, 0.1);
    const pitchDelta =
      -this.pendingDY * this.config.mousePitchSensitivity * sens +
      arrowPitch * this.config.keyPitchSpeed * clamp(dt, 0, 0.1);
    this.pendingDX = 0;
    this.pendingDY = 0;

    return {
      forward,
      right,
      up,
      boost: has('boost'),
      slow: has('slow'),
      yawDelta,
      pitchDelta,
    };
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    if (!this.active || this.disposed) return;
    if (isEditableTarget(event.target)) return;
    const action = this.codeToAction.get(event.code);
    const isSteer = event.code.startsWith('Arrow');
    if (!action && !isSteer) {
      if (event.code === 'Escape' && !this.locked) this.callbacks.onExitRequest?.();
      return;
    }
    if (event.code === 'ArrowLeft' || event.code === 'ArrowRight' || event.code === 'ArrowUp' || event.code === 'ArrowDown') {
      // Arrow steering belongs to the pilot; do not also switch photos.
      event.preventDefault();
    }
    if (action === 'forward' || action === 'back' || action === 'left' || action === 'right' || action === 'up') {
      event.preventDefault();
    }
    this.keys.add(event.code);
    this.callbacks.onActivity?.();
  };

  private onKeyUp = (event: KeyboardEvent): void => {
    this.keys.delete(event.code);
  };

  private onBlur = (): void => {
    this.keys.clear();
    this.fallbackDrag = false;
  };

  private onVisibility = (): void => {
    if (document.hidden) {
      this.keys.clear();
      this.fallbackDrag = false;
    }
  };

  private onPointerLockChange = (): void => {
    const locked = document.pointerLockElement === this.canvas;
    if (locked === this.locked) return;
    this.locked = locked;
    if (locked) this.fallbackDrag = false;
    this.pendingDX = 0;
    this.pendingDY = 0;
    this.callbacks.onLockChange?.(locked);
  };

  private onPointerLockError = (): void => {
    if (this.locked) return;
    this.locked = false;
    this.callbacks.onLockChange?.(false);
  };

  private onMouseMove = (event: MouseEvent): void => {
    if (!this.active || !this.locked) return;
    this.pendingDX += event.movementX || 0;
    this.pendingDY += event.movementY || 0;
    this.callbacks.onActivity?.();
  };

  private onPointerDown = (event: PointerEvent): void => {
    if (!this.active) return;
    this.callbacks.onActivity?.();
    if (event.pointerType === 'mouse' && event.button === 0 && !this.locked) {
      this.requestLock();
    }
    // Touch, pen and failed pointer-lock mice can drag directly on the canvas.
    if (event.pointerType !== 'mouse' || !this.locked) {
      this.fallbackDrag = true;
      this.dragPointerId = event.pointerId;
      this.lastDragX = event.clientX;
      this.lastDragY = event.clientY;
      try {
        this.canvas.setPointerCapture?.(event.pointerId);
      } catch {
        /* capture is best effort */
      }
    }
  };

  private onPointerMove = (event: PointerEvent): void => {
    if (!this.active || !this.fallbackDrag || event.pointerId !== this.dragPointerId) return;
    if (this.locked) return;
    const dx = event.clientX - this.lastDragX;
    const dy = event.clientY - this.lastDragY;
    this.lastDragX = event.clientX;
    this.lastDragY = event.clientY;
    const scale = event.pointerType === 'mouse' ? 1.35 : 2.2;
    // Fallback drag reports CSS pixels; convert to approximate pointer-lock deltas.
    this.pendingDX += dx * scale;
    this.pendingDY += dy * scale;
  };

  private onPointerUp = (event: PointerEvent): void => {
    if (event.pointerId !== this.dragPointerId) return;
    this.fallbackDrag = false;
    this.dragPointerId = -1;
    try {
      if (this.canvas.hasPointerCapture?.(event.pointerId)) this.canvas.releasePointerCapture(event.pointerId);
    } catch {
      /* capture may already be gone */
    }
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.active = false;
    this.keys.clear();
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    document.removeEventListener('pointerlockerror', this.onPointerLockError);
    document.removeEventListener('mousemove', this.onMouseMove);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerUp);
  }
}
