import { describe, expect, it } from 'vitest';
import { localToGeo } from '../src/core/geo.ts';
import { buildInterestIndex, DEFAULT_INTEREST, interestCells, selectStations } from '../src/core/interest.ts';
import type { LineData, StationData } from '../src/core/types.ts';

// A north-south line with a station every 500 m from y = -5000 to +5000, plus one east-west line.
function fixture() {
  const stations: StationData[] = [];
  const ns: LineData['stations'] = [];
  for (let k = -10; k <= 10; k++) {
    const g = localToGeo(0, k * 500);
    const id = `ns/${k}`;
    stations.push({ id, name: id, lon: g.lon, lat: g.lat, lines: ['N'], globalId: `g:${id}`, structure: 'T' });
    ns.push({ id, name: id, s: (k + 10) * 500 });
  }
  const ew: LineData['stations'] = [];
  for (let k = 1; k <= 6; k++) {
    const g = localToGeo(k * 700, 0);
    const id = `ew/${k}`;
    stations.push({ id, name: id, lon: g.lon, lat: g.lat, lines: ['E'], globalId: `g:${id}`, structure: 'T' });
    ew.push({ id, name: id, s: k * 700 });
  }
  const mk = (id: string, st: LineData['stations']): LineData => ({
    id, name: id, colour: '#000', colourSource: 'osm', osmRelation: 0, from: '', to: '', coords: [], structure: '', layer: [], lengthM: 0, stations: st,
  });
  return buildInterestIndex(stations, [mk('N', ns), mk('E', ew)]);
}

describe('interest cells', () => {
  it('without heading: only a disc around the viewer', () => {
    const cells = interestCells({ east: 0, north: 0 });
    expect(cells.every((c) => c.reason === 'radius')).toBe(true);
    const far = cells.some((c) => Math.abs(c.i * 250) > 1000 || Math.abs(c.j * 250) > 1000);
    expect(far).toBe(false);
  });
  it('with heading: adds a cone in front only', () => {
    const cells = interestCells({ east: 0, north: 0, headingDeg: 0 }); // facing north
    const cone = cells.filter((c) => c.reason === 'cone');
    expect(cone.length).toBeGreaterThan(0);
    expect(cone.every((c) => c.j >= 2)).toBe(true); // all north of the radius disc
  });
});

describe('selectStations', () => {
  const idx = fixture();

  it('stays within budget and prefers what is in front', () => {
    const mem = new Map<string, number>();
    const north = selectStations(idx, { east: 0, north: 0, headingDeg: 0 }, 0, mem).selection;
    expect(north.length).toBeLessThanOrEqual(DEFAULT_INTEREST.budget);
    const ys = north.map((s) => Number(s.globalId.split('/')[1]));
    const ahead = ys.filter((k) => k > 0).length;
    const behind = ys.filter((k) => k < 0).length;
    expect(ahead).toBeGreaterThan(behind);
  });

  it('includes the upstream neighbour of in-area stations', () => {
    const mem = new Map<string, number>();
    const { selection } = selectStations(idx, { east: 0, north: 0 }, 0, mem, { ...DEFAULT_INTEREST, radius: 200, budget: 10 });
    const ids = selection.map((s) => s.globalId);
    expect(ids).toContain('g:ns/0');
    expect(ids).toContain('g:ns/1'); // 500 m away: outside the 200 m area but adjacent on the line
    expect(selection.find((s) => s.globalId === 'g:ns/1')!.reason).toBe('upstream');
  });

  it('a viewer between stations far from any still gets the nearest two', () => {
    const mem = new Map<string, number>();
    const { selection } = selectStations(idx, { east: -4000, north: 0 }, 0, mem, { ...DEFAULT_INTEREST, radius: 100 });
    expect(selection).toHaveLength(2);
  });

  it('hysteresis: stations stay selected for stickyMs after turning away', () => {
    const mem = new Map<string, number>();
    const o = { ...DEFAULT_INTEREST, budget: 2 };
    const a = selectStations(idx, { east: 0, north: 0, headingDeg: 0 }, 0, mem, o).selection.map((s) => s.globalId);
    const b = selectStations(idx, { east: 0, north: 0, headingDeg: 180 }, 10_000, mem, o).selection;
    expect(a).toEqual(['g:ns/0', 'g:ns/1']); // facing north
    const sticky = b.filter((s) => s.reason === 'sticky').map((s) => s.globalId);
    expect(sticky).toEqual(['g:ns/1']); // still polled briefly after turning south
    expect(sticky.length).toBeGreaterThan(0);
    expect(sticky.every((g) => a.includes(g))).toBe(true);
    expect(b.length).toBeLessThanOrEqual(Math.ceil(o.budget * 1.5));
    const c = selectStations(idx, { east: 0, north: 0, headingDeg: 180 }, 10_000 + o.stickyMs + 1, mem, o).selection;
    expect(c.some((s) => s.reason === 'sticky' && !b.some((x) => x.globalId === s.globalId && x.reason !== 'sticky'))).toBe(false);
  });
});
