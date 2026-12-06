import { describe, expect, it } from 'vitest';
import { toUtm32 } from '../src/core/utm.ts';

// reference values from pyproj (EPSG:4326 -> EPSG:25832)
const REF: [number, number, number, number][] = [
  [48.1374, 11.5755, 691603.032, 5334780.031],
  [48.0, 9.0, 500000.0, 5316300.224],
  [48.25, 11.65, 696713.261, 5347482.341],
  [47.6, 10.2, 590203.777, 5272541.045],
  [48.07, 11.43, 681015.974, 5326937.052],
];

describe('toUtm32', () => {
  it.each(REF)('%f, %f matches pyproj within 1 mm', (lat, lon, e, n) => {
    const u = toUtm32(lat, lon);
    expect(Math.abs(u.e - e)).toBeLessThan(0.001);
    expect(Math.abs(u.n - n)).toBeLessThan(0.001);
  });
});
