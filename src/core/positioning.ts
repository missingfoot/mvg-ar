/**
 * Positioning robustness for underground use. Pure logic, no browser APIs.
 *
 * - GpsMonitor classifies the raw GPS stream (good / weak / lost). Underground, iOS falls back to
 *   Wi-Fi/cell positioning with 50-1000 m accuracy, or stops delivering fixes at all.
 * - findPlatform picks the tunnel station whose platform the user most likely went down to.
 * - HeadingGuard remembers the compass correction from while the user was outside (where the
 *   magnetometer is usually fine) so it can be frozen underground, where steel and traction motors
 *   bend the magnetic field. Heading then comes from the gyroscope alone.
 */
import { geoToLocal } from './geo.ts';
import { depthBelowGround, pointAt, type Network } from './network.ts';

export interface RawFix {
  lat: number;
  lon: number;
  /** horizontal accuracy in metres (68 % radius as reported by the browser) */
  acc: number;
  t: number; // ms
}

export type GpsState = 'good' | 'weak' | 'lost';

export interface GpsThresholds {
  /** a fix at or below this accuracy counts as good, metres */
  goodAccuracy: number;
  /** no good fix for this long => lost, ms */
  lostAfterMs: number;
  /** good fixes needed in a row to recover from lost */
  recoverCount: number;
}

// lost after 10 s without a good fix (was 20 s): losing GPS is how the app knows you've gone
// down into a station, so it should switch about when you reach the bottom of the stairs. A
// short dropout in the street (under a bridge) can trip it; two good fixes switch back.
export const DEFAULT_GPS: GpsThresholds = { goodAccuracy: 30, lostAfterMs: 10_000, recoverCount: 2 };

export class GpsMonitor {
  private last: RawFix | null = null;
  lastGood: RawFix | null = null;
  private goodStreak = 0;
  private wasLost = false;

  constructor(private th: GpsThresholds = DEFAULT_GPS) {}

  add(f: RawFix) {
    this.last = f;
    if (f.acc <= this.th.goodAccuracy) {
      this.goodStreak++;
      if (!this.wasLost || this.goodStreak >= this.th.recoverCount) {
        this.lastGood = f;
      }
    } else {
      this.goodStreak = 0;
    }
  }

  state(now: number): GpsState {
    const sinceGood = this.lastGood ? now - this.lastGood.t : Infinity;
    let s: GpsState;
    if (this.wasLost) {
      // need recoverCount consecutive good fixes, the last one recent
      s = this.goodStreak >= this.th.recoverCount && sinceGood < this.th.lostAfterMs ? 'good' : 'lost';
    } else if (sinceGood >= this.th.lostAfterMs) {
      s = 'lost';
    } else if (this.last && this.last.acc > this.th.goodAccuracy) {
      s = 'weak';
    } else {
      s = 'good';
    }
    // entering 'lost': good fixes from before the loss must not count toward recovery
    if (s === 'lost' && !this.wasLost) this.goodStreak = 0;
    this.wasLost = s === 'lost';
    return s;
  }

  get latest(): RawFix | null {
    return this.last;
  }
}

export interface Platform {
  stationId: string;
  name: string;
  line: string;
  s: number;
  east: number;
  north: number;
  /** track (rail) height in the network's height frame (see NetworkOptions.heightMode) */
  trackY: number;
  /** track depth below the ground above it, metres (positive = underground) */
  depth: number;
  /** compass bearing of the track at the platform, degrees (direction 0 of the line) */
  bearing: number;
  /** distance from the reference fix to the station, metres */
  distance: number;
}

/**
 * Nearest underground station platform within `radius` metres of a position.
 * Uses the station's position along each line it serves (several lines at one OSM station node
 * share a platform level). Surface stations are skipped: GPS doesn't fail there.
 */
export function findPlatform(net: Network, lat: number, lon: number, radius = 150): Platform | null {
  const p = geoToLocal(lat, lon);
  let best: Platform | null = null;
  for (const g of net.lines.values()) {
    for (const ref of g.data.stations) {
      const st = net.stations.get(ref.id);
      if (!st || st.structure !== 'T') continue;
      const tp = pointAt(net, g.id, 0, ref.s, 0);
      const d = Math.hypot(tp.x - p.east, -tp.z - p.north);
      if (d > radius || (best && d >= best.distance)) continue;
      best = {
        stationId: ref.id,
        name: ref.name,
        line: g.id,
        s: ref.s,
        east: tp.x,
        north: -tp.z,
        trackY: tp.y,
        depth: depthBelowGround(net, g.id, ref.s),
        bearing: bearingOf(tp.dirX, tp.dirZ),
        distance: d,
      };
    }
  }
  return best;
}

/**
 * Did you just go down into a station? Judged from the last good GPS fix before GPS was lost:
 * 1. within `entranceM` of one of an underground station's entrances or lifts (you went down the
 *    stairs there); or
 * 2. over the platform itself: within `alongM` of its middle along the track and `acrossM` either
 *    side (entrances inside buildings, or not mapped).
 * Anywhere else it's just lost GPS. Defaults: 20 m (street GPS is good to ~5-15 m and the last
 * fix is a few seconds old), the half length of a 120 m platform, and 12 m.
 */
export function platformEnteredAt(
  net: Network,
  entrances: { lat: number; lon: number; stationId: string }[],
  lat: number,
  lon: number,
  opts: { entranceM?: number; alongM?: number; acrossM?: number } = {},
): Platform | null {
  const { entranceM = 20, alongM = 60, acrossM = 12 } = opts;
  const p = geoToLocal(lat, lon);
  let near: { lat: number; lon: number } | null = null;
  let bd = entranceM;
  for (const e of entrances) {
    const st = net.stations.get(e.stationId);
    if (!st || st.structure !== 'T') continue;
    const l = geoToLocal(e.lat, e.lon);
    const d = Math.hypot(l.east - p.east, l.north - p.north);
    if (d <= bd) [bd, near] = [d, st];
  }
  if (near) return findPlatform(net, near.lat, near.lon, 5);
  let best: { lat: number; lon: number; d: number } | null = null;
  for (const g of net.lines.values()) {
    for (const ref of g.data.stations) {
      const st = net.stations.get(ref.id);
      if (!st || st.structure !== 'T') continue;
      const tp = pointAt(net, g.id, 0, ref.s, 0);
      const dx = p.east - tp.x;
      const dy = p.north + tp.z;
      const along = Math.abs(dx * tp.dirX - dy * tp.dirZ);
      const across = Math.abs(dx * -tp.dirZ - dy * tp.dirX);
      if (along <= alongM && across <= acrossM && (!best || across < best.d)) best = { lat: st.lat, lon: st.lon, d: across };
    }
  }
  return best ? findPlatform(net, best.lat, best.lon, 5) : null;
}

/** Compass bearing (0 = north, 90 = east) of a three.js x/z direction. */
export function bearingOf(dirX: number, dirZ: number): number {
  return ((Math.atan2(dirX, -dirZ) * 180) / Math.PI + 360) % 360;
}

/** Signed smallest difference a - b in degrees, in (-180, 180]. */
export function angleDiff(a: number, b: number): number {
  let d = (((a - b) % 360) + 360) % 360;
  if (d > 180) d -= 360;
  return d;
}

/**
 * Heading correction that makes the camera look along the track. The user points the phone along
 * the platform in either direction; we pick whichever track direction is closer.
 * Returns the calibration offset in degrees (content-frame heading = compass heading - offset).
 */
export function alignToTrack(cameraHeading: number, trackBearing: number): number {
  const a = angleDiff(cameraHeading, trackBearing);
  const b = angleDiff(cameraHeading, trackBearing + 180);
  return Math.abs(a) <= Math.abs(b) ? a : b;
}

/**
 * Remembers recent values of an angle (radians, e.g. LocAR's alphaOffset) while it is trusted and
 * returns a robust circular mean, ignoring the most recent `skipMs` (the walk down the stairs,
 * where the magnetometer is already being disturbed).
 */
export class HeadingGuard {
  private samples: { t: number; a: number }[] = [];

  constructor(
    private windowMs = 20_000,
    private skipMs = 5_000,
  ) {}

  record(t: number, angle: number) {
    this.samples.push({ t, a: angle });
    const cut = t - this.windowMs - this.skipMs;
    while (this.samples.length && this.samples[0].t < cut) this.samples.shift();
  }

  /** Trusted angle as of time `now` (usually the time GPS was lost), or null without data. */
  trusted(now: number): number | null {
    let use = this.samples.filter((s) => s.t < now - this.skipMs && s.t >= now - this.skipMs - this.windowMs);
    if (use.length === 0) use = this.samples.filter((s) => s.t <= now);
    if (use.length === 0) return null;
    let x = 0;
    let y = 0;
    for (const s of use) {
      x += Math.cos(s.a);
      y += Math.sin(s.a);
    }
    return Math.atan2(y, x);
  }

  clear() {
    this.samples = [];
  }
}
