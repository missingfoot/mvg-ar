import { describe, expect, it } from 'vitest';
import { airportLandmark } from '../src/core/landmarks.ts';

describe('landmarks', () => {
  it('puts the airport about 28 km north-east of Marienplatz', () => {
    const a = airportLandmark();
    const d = Math.hypot(a.east, a.north);
    expect(d).toBeGreaterThan(26_000);
    expect(d).toBeLessThan(30_000);
    const bearing = (Math.atan2(a.east, a.north) * 180) / Math.PI;
    expect(bearing).toBeGreaterThan(25);
    expect(bearing).toBeLessThan(45);
  });
});
