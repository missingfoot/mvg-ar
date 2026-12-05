import { describe, expect, it } from 'vitest';
import { buildProfile, stationInterpolatedY } from '../src/core/depth.ts';
import { cumulativeDistances, interpolateAt, pointAtDistance, projectOnto, segmentIndex } from '../src/core/polyline.ts';

const line = (n: number, step: number) => Array.from({ length: n }, (_, i) => i * step);

describe('polyline', () => {
  const pts: [number, number][] = [[0, 0], [100, 0], [100, 100]];
  const cum = cumulativeDistances(pts);
  it('cumulative distances', () => expect(cum).toEqual([0, 100, 200]));
  it('point at distance', () => {
    expect(pointAtDistance(pts, cum, 150)).toEqual([100, 50]);
    expect(pointAtDistance(pts, cum, -5)).toEqual([0, 0]);
    expect(pointAtDistance(pts, cum, 999)).toEqual([100, 100]);
  });
  it('segment index binary search', () => {
    expect(segmentIndex(cum, 0)).toBe(0);
    expect(segmentIndex(cum, 100)).toBe(1);
    expect(segmentIndex(cum, 200)).toBe(1);
  });
  it('projection respects minS (route order on looping lines)', () => {
    const p = projectOnto(pts, cum, [90, 5]);
    expect(p.s).toBeCloseTo(90);
    expect(p.offset).toBeCloseTo(5);
    const q = projectOnto(pts, cum, [90, 5], 120);
    expect(q.s).toBeGreaterThanOrEqual(120);
  });
});

describe('depth interpolation', () => {
  const fixes = [
    { s: 0, depth: 10 },
    { s: 1000, depth: 20 },
  ];
  it('is linear between stations by distance', () => {
    expect(stationInterpolatedY(0, fixes)).toBe(-10);
    expect(stationInterpolatedY(500, fixes)).toBe(-15);
    expect(stationInterpolatedY(250, fixes)).toBe(-12.5);
  });
  it('clamps beyond the end stations', () => {
    expect(stationInterpolatedY(-50, fixes)).toBe(-10);
    expect(stationInterpolatedY(5000, fixes)).toBe(-20);
  });
  it('dip sags mid-way and is zero at stations', () => {
    expect(stationInterpolatedY(500, fixes, 4)).toBe(-19);
    expect(stationInterpolatedY(0, fixes, 4)).toBe(-10);
    expect(stationInterpolatedY(1000, fixes, 4)).toBe(-20);
  });

  it('pins surface vertices to 0 and bridges above ground', () => {
    const cum = line(5, 100);
    const y = buildProfile(cum, 'TTSBT', [{ s: 0, depth: 12 }, { s: 400, depth: 12 }], { maxGrade: 0 });
    expect(y[2]).toBe(0);
    expect(y[3]).toBe(6);
    expect(y[0]).toBe(-12);
  });

  it('ramps tunnel vertices up to a portal at the max grade', () => {
    const cum = line(11, 50); // 0..500 m
    // tunnel station at 0 (12 m deep), track surfaces at 500 m
    const y = buildProfile(cum, 'TTTTTTTTTTS', [{ s: 0, depth: 12 }], { maxGrade: 0.04 });
    expect(y[10]).toBe(0);
    expect(y[9]).toBeCloseTo(-2); // 50 m * 4 %
    expect(y[8]).toBeCloseTo(-4);
    expect(y[0]).toBe(-12); // station stays fixed
    for (let i = 1; i < y.length; i++) expect(Math.abs(y[i] - y[i - 1]) / 50).toBeLessThanOrEqual(0.04 + 1e-9);
  });

  it('interpolateAt between vertices', () => {
    expect(interpolateAt([0, 100], [-10, -20], 25)).toBe(-12.5);
  });
});
