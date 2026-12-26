import { describe, expect, it } from 'vitest';
import { EMPTY_FLIGHT_INPUT, FlightController } from '../src/flight/FlightController';
import { FLIGHT_CONFIG } from '../src/flight/flightConfig';

const input = (patch: Partial<typeof EMPTY_FLIGHT_INPUT> = {}) => ({ ...EMPTY_FLIGHT_INPUT, ...patch });

describe('FlightController', () => {
  it('does not integrate motion until enabled', () => {
    const f = new FlightController();
    f.update(0.05, input({ forward: 1 }));
    expect(f.getState().z).toBe(FLIGHT_CONFIG.spawn.z);
    expect(f.getState().speed).toBe(0);
  });

  it('flies forward along the view direction with smooth acceleration', () => {
    const f = new FlightController();
    f.setEnabled(true);
    const z0 = f.getState().z;
    f.update(0.016, input({ forward: 1 }));
    const earlySpeed = f.getState().speed;
    for (let i = 0; i < 90; i++) f.update(0.016, input({ forward: 1 }));
    const s = f.getState();
    expect(earlySpeed).toBeGreaterThan(0);
    expect(s.speed).toBeGreaterThan(earlySpeed);
    expect(s.z).toBeLessThan(z0 - 20);
    expect(s.atBoundary).toBe(false);
  });

  it('turns right for negative yaw delta and banks into the turn', () => {
    const f = new FlightController();
    f.setEnabled(true);
    f.update(0.016, input({ forward: 1, yawDelta: -0.28 }));
    const s = f.getState();
    expect(s.yaw).toBeLessThan(0);
    expect(s.roll).toBeLessThan(0);
    expect(Math.abs(s.roll)).toBeLessThanOrEqual(FLIGHT_CONFIG.maxRoll);
    expect(f.getView().forward[0]).toBeGreaterThan(0);
  });

  it('returns the roll toward level after input stops', () => {
    const f = new FlightController();
    f.setEnabled(true);
    for (let i = 0; i < 10; i++) f.update(0.016, input({ right: 1, yawDelta: -0.1 }));
    const banked = Math.abs(f.getState().roll);
    expect(banked).toBeGreaterThan(0.02);
    for (let i = 0; i < 120; i++) f.update(0.016, input({}));
    expect(Math.abs(f.getState().roll)).toBeLessThan(banked * 0.2);
  });

  it('boost raises speed and FOV, slow lowers speed', () => {
    const f = new FlightController();
    f.setEnabled(true);
    for (let i = 0; i < 120; i++) f.update(0.016, input({ forward: 1 }));
    const cruise = f.getState();
    for (let i = 0; i < 120; i++) f.update(0.016, input({ forward: 1, boost: true }));
    const boosted = f.getState();
    expect(boosted.speed).toBeGreaterThan(cruise.speed * 1.8);
    expect(boosted.fov).toBeGreaterThan(FLIGHT_CONFIG.fovBase + 8);
    for (let i = 0; i < 160; i++) f.update(0.016, input({ forward: 1, slow: true }));
    const slow = f.getState();
    expect(slow.fov).toBeLessThan(boosted.fov - 8);
    expect(slow.speed).toBeLessThan(cruise.speed);
  });

  it('clamps pitch and stays inside the flight bounds', () => {
    const f = new FlightController();
    f.setEnabled(true);
    f.update(0.1, input({ pitchDelta: 10 }));
    expect(f.getState().pitch).toBe(FLIGHT_CONFIG.maxPitch);
    f.update(0.1, input({ pitchDelta: -20 }));
    expect(f.getState().pitch).toBe(-FLIGHT_CONFIG.maxPitch);
    f.setPose({ x: 9999, y: -500, z: 9999 });
    const s = f.getState();
    expect(s.x).toBeLessThanOrEqual(FLIGHT_CONFIG.bounds.maxX);
    expect(s.y).toBe(FLIGHT_CONFIG.bounds.minY);
    expect(s.z).toBeLessThanOrEqual(FLIGHT_CONFIG.bounds.maxZ);
    for (let i = 0; i < 300; i++) f.update(0.05, input({ up: -1, forward: -1 }));
    const again = f.getState();
    expect(Number.isFinite(again.x)).toBe(true);
    expect(again.y).toBeGreaterThanOrEqual(FLIGHT_CONFIG.bounds.minY - 1e-6);
    expect(again.z).toBeLessThanOrEqual(FLIGHT_CONFIG.bounds.maxZ + 1e-6);
  });

  it('reset restores the spawn pose and clears velocity', () => {
    const f = new FlightController();
    f.setEnabled(true);
    for (let i = 0; i < 80; i++) f.update(0.03, input({ forward: 1, right: 1, yawDelta: 0.1 }));
    f.reset();
    const s = f.getState();
    expect(s.x).toBe(FLIGHT_CONFIG.spawn.x);
    expect(s.y).toBe(FLIGHT_CONFIG.spawn.y);
    expect(s.z).toBe(FLIGHT_CONFIG.spawn.z);
    expect(s.roll).toBe(0);
    expect(s.speed).toBe(0);
  });
});
