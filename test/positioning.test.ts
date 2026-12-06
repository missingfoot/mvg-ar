import { describe, expect, it } from 'vitest';
import { localToGeo } from '../src/core/geo.ts';
import { alignToTrack, angleDiff, bearingOf, findPlatform, GpsMonitor, HeadingGuard } from '../src/core/positioning.ts';
import { net } from './fixtures/network.ts';

const fix = (acc: number, t: number) => ({ lat: 48.1, lon: 11.5, acc, t });

describe('GpsMonitor', () => {
  it('good, then weak when accuracy degrades, then lost after 20 s without a good fix', () => {
    const m = new GpsMonitor();
    m.add(fix(8, 0));
    expect(m.state(0)).toBe('good');
    m.add(fix(65, 5_000)); // Wi-Fi fallback on the stairs
    expect(m.state(5_000)).toBe('weak');
    expect(m.state(19_999)).toBe('weak');
    expect(m.state(20_000)).toBe('lost');
  });

  it('becomes lost when fixes stop arriving entirely', () => {
    const m = new GpsMonitor();
    m.add(fix(5, 0));
    expect(m.state(25_000)).toBe('lost');
  });

  it('needs two good fixes in a row to recover, and a single good fix does not move lastGood', () => {
    const m = new GpsMonitor();
    m.add({ lat: 1, lon: 1, acc: 5, t: 0 });
    expect(m.state(30_000)).toBe('lost');
    m.add({ lat: 2, lon: 2, acc: 10, t: 31_000 });
    expect(m.state(31_000)).toBe('lost');
    expect(m.lastGood!.lat).toBe(1);
    m.add({ lat: 3, lon: 3, acc: 10, t: 32_000 });
    expect(m.state(32_000)).toBe('good');
    expect(m.lastGood!.lat).toBe(3);
  });

  it('a bad fix between good ones resets the recovery streak', () => {
    const m = new GpsMonitor();
    m.add(fix(5, 0));
    m.state(30_000);
    m.add(fix(10, 31_000));
    m.add(fix(200, 32_000));
    m.add(fix(10, 33_000));
    expect(m.state(33_000)).toBe('lost');
  });
});

describe('findPlatform', () => {
  it('finds the nearest tunnel station within the radius with its depth and track bearing', () => {
    const g = localToGeo(1040, 30); // 50 m from station B at (1000, 0)
    const p = findPlatform(net, g.lat, g.lon)!;
    expect(p.name).toBe('Bravo');
    expect(p.distance).toBeCloseTo(50, 0);
    expect(p.trackY).toBeCloseTo(-10);
    expect(p.depth).toBeCloseTo(10);
    expect(p.bearing).toBeCloseTo(90); // line runs east
  });
  it('returns null when no station is close', () => {
    const g = localToGeo(500, 0);
    expect(findPlatform(net, g.lat, g.lon)).toBeNull();
  });
});

describe('heading helpers', () => {
  it('bearingOf three.js directions', () => {
    expect(bearingOf(0, -1)).toBeCloseTo(0); // north = -z
    expect(bearingOf(1, 0)).toBeCloseTo(90);
    expect(bearingOf(0, 1)).toBeCloseTo(180);
  });
  it('angleDiff wraps', () => {
    expect(angleDiff(350, 10)).toBe(-20);
    expect(angleDiff(10, 350)).toBe(20);
  });
  it('alignToTrack picks the nearer of the two track directions', () => {
    expect(alignToTrack(100, 90)).toBe(10); // compass reads 10° too much
    expect(alignToTrack(280, 90)).toBe(10); // pointing the other way along the track
    expect(alignToTrack(45, 90)).toBe(-45);
  });
});

describe('HeadingGuard', () => {
  it('ignores the last seconds before loss and averages angles circularly', () => {
    const h = new HeadingGuard(20_000, 5_000);
    for (let t = 0; t <= 20_000; t += 1000) h.record(t, t < 15_000 ? (t % 2000 ? 3.1 : -3.1) : 1.0);
    // around ±π the circular mean is π, not 0; the disturbed last 5 s (1.0) are skipped
    expect(Math.abs(Math.abs(h.trusted(20_000)!) - Math.PI)).toBeLessThan(0.05);
  });
  it('returns null without samples', () => {
    expect(new HeadingGuard().trusted(0)).toBeNull();
  });
});
