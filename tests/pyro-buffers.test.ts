import { describe, expect, it } from 'vitest';
import type { BufferAttribute } from 'three';
import { RibbonPool } from '../src/pyro/RibbonPool';
import { SparkPool } from '../src/pyro/SparkPool';
import type { PyroBudget } from '../src/pyro/pyroConfig';
import { budgetForTier } from '../src/pyro/pyroConfig';

function spark(overrides: Record<string, number> = {}) {
  return {
    x: 1, y: 2, z: 3, vx: 0.4, vy: 1.2, vz: -0.3,
    r: 1, g: 0.8, b: 0.4, life: 2, trailLen: 2, ...overrides,
  };
}

type TestGeometry = {
  drawRange: { start: number; count: number };
  getAttribute(name: string): BufferAttribute;
};
const readGeometry = (pool: { object: { geometry: unknown } }): TestGeometry =>
  pool.object.geometry as TestGeometry;

describe('SparkPool buffer uploads', () => {
  it('marks only the live prefix dirty for moving attributes', () => {
    const pool = new SparkPool(() => 0.5, 256);
    const ribbons = new RibbonPool(128);
    pool.spawn(spark());
    pool.spawn(spark({ x: -2, trailLen: 0 }));
    ribbons.beginFrame();
    pool.update(1 / 60, ribbons);
    const geo = readGeometry(pool);
    expect(geo.drawRange.count).toBe(2);
    expect(geo.getAttribute('position').updateRanges).toEqual([{ start: 0, count: 2 * 3 }]);
    expect(geo.getAttribute('aParam').updateRanges).toEqual([{ start: 0, count: 2 * 4 }]);
    // Colour and the static parameters only changed at spawn; they need one upload, not one per frame.
    expect(geo.getAttribute('aColor').updateRanges).toEqual([{ start: 0, count: 2 * 3 }]);
    expect(geo.getAttribute('aParam2').updateRanges).toEqual([{ start: 0, count: 2 * 4 }]);
  });

  it('does not re-upload static attributes on later frames, and stops uploading when empty', () => {
    const pool = new SparkPool(() => 0.5, 256);
    const ribbons = new RibbonPool(128);
    pool.spawn(spark());
    ribbons.beginFrame();
    pool.update(1 / 60, ribbons);
    const geo = readGeometry(pool);
    const attributes = {
      position: geo.getAttribute('position'),
      aColor: geo.getAttribute('aColor'),
      aParam: geo.getAttribute('aParam'),
      aParam2: geo.getAttribute('aParam2'),
    };
    for (const a of Object.values(attributes)) a.clearUpdateRanges();
    const versions = Object.fromEntries(Object.entries(attributes).map(([k, a]) => [k, a.version]));

    pool.update(1 / 60, ribbons);
    expect(attributes.position.version).toBeGreaterThan(versions.position);
    expect(attributes.aParam.version).toBeGreaterThan(versions.aParam);
    expect(attributes.aColor.version).toBe(versions.aColor);
    expect(attributes.aParam2.version).toBe(versions.aParam2);
    expect(attributes.aColor.updateRanges).toEqual([]);
    expect(attributes.aParam2.updateRanges).toEqual([]);
    expect(attributes.position.updateRanges).toEqual([{ start: 0, count: 3 }]);
    expect(attributes.aParam.updateRanges).toEqual([{ start: 0, count: 4 }]);

    for (const a of Object.values(attributes)) a.clearUpdateRanges();
    const finalVersions = Object.fromEntries(Object.entries(attributes).map(([k, a]) => [k, a.version]));
    pool.spawn(spark({ life: 0.01, trailLen: 0 }));
    ribbons.beginFrame();
    pool.update(1 / 30, ribbons); // the short-lived spark expires in the same step
    expect(pool.activeCount).toBe(2);
    // A fresh spawn made the static look attributes dirty again, so they refresh once for the new prefix.
    expect(attributes.aColor.version).toBeGreaterThan(finalVersions.aColor);
    expect(attributes.aColor.updateRanges).toEqual([{ start: 0, count: 2 * 3 }]);
    expect(attributes.position.updateRanges).toEqual([{ start: 0, count: 2 * 3 }]);
    expect(geo.drawRange.count).toBe(2);

    const versionBeforeClear = attributes.position.version;
    for (const a of Object.values(attributes)) a.clearUpdateRanges();
    pool.clear();
    pool.update(1 / 60, ribbons);
    expect(geo.drawRange.count).toBe(0);
    expect(attributes.position.version).toBe(versionBeforeClear);
    expect(attributes.position.updateRanges).toEqual([]);
    expect(attributes.aColor.updateRanges).toEqual([]);
  });

  it('refreshes static attributes when a dead head is replaced by the live tail', () => {
    const pool = new SparkPool(() => 0.5, 256);
    const ribbons = new RibbonPool(128);
    pool.spawn(spark({ life: 0.01, trailLen: 0 }));
    pool.spawn(spark({ x: -2, trailLen: 0 }));
    ribbons.beginFrame();
    pool.update(1 / 15, ribbons);
    expect(pool.activeCount).toBe(1);
    const geo = readGeometry(pool);
    expect(geo.drawRange.count).toBe(1);
    expect(geo.getAttribute('aColor').updateRanges).toEqual([{ start: 0, count: 3 }]);
    expect(geo.getAttribute('aParam2').updateRanges).toEqual([{ start: 0, count: 4 }]);
    const pos = geo.getAttribute('position').array as Float32Array;
    expect(pos[0]).toBeCloseTo(-1.9797, 3);
    expect(pos[1]).toBeCloseTo(2.047, 3);
    expect(pos[2]).toBeCloseTo(2.9856, 3);
  });
});

describe('RibbonPool buffer uploads', () => {
  function budget(ribbons: number): PyroBudget {
    return { ...budgetForTier('high'), ribbonLimit: ribbons };
  }

  it('keeps positions and corners static and uploads only the used quad prefix', () => {
    const pool = new RibbonPool(256);
    pool.setBudget(budget(256));
    const geo = readGeometry(pool);
    const pos = geo.getAttribute('position');
    const corner = geo.getAttribute('aCorner');
    pool.beginFrame();
    expect(pool.addSegment(-1, 0, 0, 1, 0, 0, 1, 0.5, 0.2, 1, 0.4)).toBe(true);
    expect(pool.addSegment(0, 1, 0, 0, 2, 0, 0.4, 0.7, 1, 0.8, 0.1)).toBe(true);
    pool.endFrame();

    expect(geo.drawRange.count).toBe(12);
    expect(pos.version).toBe(0);
    expect(corner.version).toBe(0);
    expect(pos.updateRanges).toEqual([]);
    expect(corner.updateRanges).toEqual([]);
    for (const value of pos.array) expect(value).toBe(0);
    expect(Array.from(corner.array.slice(0, 12))).toEqual([0, -1, 0, 1, 1, -1, 1, -1, 0, 1, 1, 1]);
    // Corners are prebuilt for every capacity slot, so both quads already have their static data.
    expect(Array.from(corner.array.slice(12, 24))).toEqual([0, -1, 0, 1, 1, -1, 1, -1, 0, 1, 1, 1]);
    expect(geo.getAttribute('aA').updateRanges).toEqual([{ start: 0, count: 12 * 3 }]);
    expect(geo.getAttribute('aB').updateRanges).toEqual([{ start: 0, count: 12 * 3 }]);
    expect(geo.getAttribute('aColor').updateRanges).toEqual([{ start: 0, count: 12 * 3 }]);
    expect(geo.getAttribute('aMeta').updateRanges).toEqual([{ start: 0, count: 12 * 4 }]);
    for (const name of ['aA', 'aB', 'aColor', 'aMeta']) {
      expect(geo.getAttribute(name).version).toBe(1);
    }
  });

  it('does not touch GPU attributes for an empty frame and resets the range on the next frame', () => {
    const pool = new RibbonPool(256);
    const geo = readGeometry(pool);
    const names = ['position', 'aCorner', 'aA', 'aB', 'aColor', 'aMeta'];
    pool.beginFrame();
    pool.addSegment(0, 0, 0, 1, 0, 0, 1, 1, 1, 1, 1);
    pool.endFrame();
    for (const name of names) geo.getAttribute(name).clearUpdateRanges();
    const before = Object.fromEntries(names.map((name) => [name, geo.getAttribute(name).version]));

    pool.beginFrame();
    pool.endFrame();
    expect(geo.drawRange.count).toBe(0);
    for (const name of names) expect(geo.getAttribute(name).version).toBe(before[name]);

    pool.beginFrame();
    pool.addSegment(0, 0, 0, 1, 0, 0, 1, 1, 1, 1, 1);
    pool.endFrame();
    expect(geo.drawRange.count).toBe(6);
    expect(geo.getAttribute('aA').updateRanges).toEqual([{ start: 0, count: 6 * 3 }]);
    expect(geo.getAttribute('aMeta').updateRanges).toEqual([{ start: 0, count: 6 * 4 }]);
    expect(geo.getAttribute('position').version).toBe(before.position);
    expect(geo.getAttribute('aCorner').version).toBe(before.aCorner);
  });
});
