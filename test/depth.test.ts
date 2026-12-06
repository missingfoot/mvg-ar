import { describe, expect, it } from 'vitest';
import { buildProfile, CUTTING_DEPTH, stationInterpolatedY } from '../src/core/depth.ts';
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

  describe('with terrain', () => {
    const maxGradeOk = (cum: number[], z: number[], g = 0.04) => {
      for (let i = 1; i < z.length; i++) expect(Math.abs(z[i] - z[i - 1]) / (cum[i] - cum[i - 1])).toBeLessThanOrEqual(g + 1e-9);
    };

    it('a bridge over a dip stays level with its abutments', () => {
      const cum = line(6, 50);
      const ground = [500, 500, 488, 488, 500, 500];
      const z = buildProfile(cum, 'SSBBSS', [], {}, ground);
      expect(z[2]).toBeCloseTo(500);
      expect(z[3]).toBeCloseTo(500);
      expect(z[2] - ground[2]).toBeCloseTo(12); // 12 m above the valley floor
      expect(z[0]).toBe(500);
    });

    it('a bridge over a road on flat ground gets embankment ramps instead of a kink', () => {
      const cum = line(11, 50);
      const ground = new Array(11).fill(500);
      const z = buildProfile(cum, 'SSSSSBSSSSS', [], { maxGrade: 0.04 }, ground);
      expect(z[5]).toBe(506); // clearance
      expect(z[4]).toBeCloseTo(504);
      expect(z[3]).toBeCloseTo(502);
      expect(z[2]).toBe(500);
      maxGradeOk(cum, z);
    });

    it('tunnels interpolate in absolute elevation between stations (a hill makes them deeper)', () => {
      const cum = line(5, 250); // stations at 0 and 1000
      const ground = [510, 512, 530, 505, 500];
      const z = buildProfile(cum, 'TTTTT', [{ s: 0, depth: 10 }, { s: 1000, depth: 10 }], { maxGrade: 0.04 }, ground);
      expect(z[0]).toBe(500);
      expect(z[4]).toBe(490);
      expect(z[2]).toBeCloseTo(495); // straight line, not following the hill
      expect(ground[2] - z[2]).toBeCloseTo(35); // 35 m below the hilltop
    });

    it('keeps tunnels under the ground, and cuttings below it', () => {
      const cum = line(3, 500);
      const z = buildProfile(cum, 'TTT', [{ s: 0, depth: 2 }, { s: 1000, depth: 2 }], { maxGrade: 0 }, [500, 500, 500]);
      expect(z[1]).toBeLessThanOrEqual(500 - 6); // min cover between stations
      const c = buildProfile(line(3, 50), 'SCS', [], { maxGrade: 0 }, [500, 500, 500]);
      expect(c[1]).toBe(500 - CUTTING_DEPTH);
    });
  });
});
