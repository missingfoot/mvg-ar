import { describe, expect, it } from 'vitest';
import { geoToLocal, geoToWorld, haversine, localDistance, localToGeo, localProjection, ORIGIN } from '../src/core/geo.ts';

// Reference values: WGS84 geodesic (Vincenty inverse), computed independently in Python.
const MARIENPLATZ = { lat: 48.1374, lon: 11.5755 };
const HBF = { lat: 48.1402, lon: 11.56 };
const MUENCHNER_FREIHEIT = { lat: 48.1617, lon: 11.5866 };
const GARCHING_FZ = { lat: 48.2654, lon: 11.6714 };

describe('local ENU frame', () => {
  it('origin is Marienplatz', () => {
    const p = geoToLocal(ORIGIN.lat, ORIGIN.lon, 0);
    expect(p.east).toBeCloseTo(0, 9);
    expect(p.north).toBeCloseTo(0, 9);
  });

  it('Marienplatz to Hauptbahnhof matches the WGS84 geodesic (1194.86 m) within 0.5 m', () => {
    expect(localDistance(MARIENPLATZ, HBF)).toBeCloseTo(1194.86, -0.3);
    expect(Math.abs(localDistance(MARIENPLATZ, HBF) - 1194.86)).toBeLessThan(0.5);
  });

  it('stays within 0.05 % at the edge of the network (Garching-Forschungszentrum, 15.9 km)', () => {
    const d = localDistance(MARIENPLATZ, GARCHING_FZ);
    expect(Math.abs(d - 15918.3) / 15918.3).toBeLessThan(0.0005);
    expect(Math.abs(localDistance(MARIENPLATZ, MUENCHNER_FREIHEIT) - 2825.41)).toBeLessThan(1.5);
  });

  it('is consistent with an independent haversine within 0.3 % (sphere vs ellipsoid)', () => {
    expect(Math.abs(localDistance(MARIENPLATZ, HBF) / haversine(MARIENPLATZ, HBF) - 1)).toBeLessThan(0.003);
  });

  it('axes: Hbf is west and slightly north; Münchner Freiheit is north', () => {
    const h = geoToLocal(HBF.lat, HBF.lon);
    expect(h.east).toBeLessThan(-1100);
    expect(h.north).toBeGreaterThan(300);
    const [x, y, z] = geoToWorld(MUENCHNER_FREIHEIT.lat, MUENCHNER_FREIHEIT.lon, -12);
    expect(z).toBeLessThan(-2600); // north = -z
    expect(x).toBeGreaterThan(0);
    expect(y).toBe(-12);
  });

  it('round-trips localToGeo(geoToLocal(p))', () => {
    for (const p of [HBF, MUENCHNER_FREIHEIT, GARCHING_FZ]) {
      const l = geoToLocal(p.lat, p.lon, 5);
      const g = localToGeo(l.east, l.north, l.up);
      expect(g.lat).toBeCloseTo(p.lat, 10);
      expect(g.lon).toBeCloseTo(p.lon, 10);
      expect(g.alt).toBe(5);
    }
  });

  it('LocAR projection adapter round-trips', () => {
    const [e, n] = localProjection.project(HBF.lon, HBF.lat);
    const [lon, lat] = localProjection.unproject([e, n]);
    expect(lon).toBeCloseTo(HBF.lon, 10);
    expect(lat).toBeCloseTo(HBF.lat, 10);
  });
});
