/**
 * Vertical profile of a line: y (metres, up positive, 0 = ground) per polyline vertex.
 *
 * 1. Station depths are fixed points (from data/manual/station-depths.json).
 * 2. Between stations, depth is linearly interpolated by distance along track, plus an optional
 *    "dip": a parabolic sag (metres) that is 0 at both stations and maximal mid-way.
 * 3. Vertices whose OSM way is not a tunnel are pinned to the surface (0) or bridge height.
 * 4. A maximum-grade pass raises tunnel vertices near fixed points so the track ramps up to
 *    portals instead of jumping (only raises, never deepens; stations stay fixed).
 *
 * With terrain (DGM5) everything is computed in absolute elevation; see buildProfile.
 */
import { interpolateAt } from './polyline.ts';

export interface ProfileOptions {
  /** extra sag between stations in metres (0 = straight line) */
  dip?: number;
  /** maximum gradient used to shape portal ramps (0.04 = 4 %) */
  maxGrade?: number;
  /** minimum rail height above the ground under a bridge, metres (ASSUMPTION: ~5 m road clearance + deck) */
  bridgeHeight?: number;
  /** minimum rail depth below ground in a tunnel away from portals, metres (ASSUMPTION) */
  minCover?: number;
}

export interface StationFix {
  /** distance along track, metres */
  s: number;
  /** metres below ground (positive = underground) */
  depth: number;
}

export const DEFAULT_PROFILE: Required<ProfileOptions> = { dip: 0, maxGrade: 0.04, bridgeHeight: 6, minCover: 6 };

/** Linear interpolation of station depths with optional sag; returns y (negative = below ground). */
export function stationInterpolatedY(s: number, fixes: StationFix[], dip = 0): number {
  if (fixes.length === 0) return 0;
  if (s <= fixes[0].s) return -fixes[0].depth;
  const last = fixes[fixes.length - 1];
  if (s >= last.s) return -last.depth;
  let i = 0;
  while (i < fixes.length - 2 && fixes[i + 1].s < s) i++;
  const a = fixes[i];
  const b = fixes[i + 1];
  const span = b.s - a.s;
  const t = span > 0 ? (s - a.s) / span : 0;
  const depth = a.depth + (b.depth - a.depth) * t + dip * 4 * t * (1 - t);
  return -depth;
}

/**
 * Track elevation per vertex.
 *
 * Works in absolute elevation when `ground` (terrain height under each vertex) is given, otherwise
 * with flat ground at 0. Returns the absolute track elevation (rail level); callers subtract the
 * ground (heights relative to the street above) or a fixed datum (AR).
 *
 * - S at grade: on the ground. May be raised into an embankment by the grade pass (approaches to
 *   bridges), never lowered.
 * - C cutting / covered trench: CUTTING_DEPTH below ground (ASSUMPTION), may be raised likewise.
 * - B bridge: deck interpolated between the ground at both abutments (a bridge over a dip or the
 *   river stays level), but its inner vertices at least `bridgeHeight` above the ground below
 *   (road clearance). End vertices start at abutment level and are lifted by the grade pass.
 * - T tunnel: interpolated in absolute elevation between station track levels (ground at the
 *   station minus its depth), kept at least `minCover` below ground, then ramped up to portals.
 * - A max-grade pass (forward + backward, raising only) removes kinks: tunnels climb to portals and
 *   surface track climbs onto bridges at no more than `maxGrade`. Station vertices stay fixed.
 *
 * @param cum cumulative distance per vertex
 * @param structure one char per vertex: T tunnel, S surface, B bridge, C cutting
 * @param fixes station depths sorted by s
 * @param ground terrain height per vertex (NaN/undefined = unknown: neighbours are used)
 */
export const CUTTING_DEPTH = 5;

export function buildProfile(
  cum: number[],
  structure: string,
  fixes: StationFix[],
  opts: ProfileOptions = {},
  ground?: number[],
): number[] {
  const o = { ...DEFAULT_PROFILE, ...opts };
  const n = cum.length;
  const g = fillGround(ground, n);
  const gAt = (s: number) => interpolateAt(cum, g, s);
  const sorted = [...fixes].sort((a, b) => a.s - b.s);
  // station track elevation (absolute), interpolated between stations with optional sag
  const abs = sorted.map((f) => ({ s: f.s, depth: -(gAt(f.s) - f.depth) }));
  const z = new Array<number>(n);
  const fixed = new Array<boolean>(n).fill(false);
  const raisable = new Array<boolean>(n).fill(false);

  for (let i = 0; i < n; i++) {
    const st = structure[i] ?? 'T';
    if (st === 'S') {
      z[i] = g[i];
      raisable[i] = true;
    } else if (st === 'C') {
      z[i] = g[i] - CUTTING_DEPTH;
      raisable[i] = true;
    } else if (st === 'B') {
      z[i] = NaN; // below, per bridge run
      fixed[i] = true;
    } else {
      const zi = abs.length ? stationInterpolatedY(cum[i], abs, o.dip) : g[i] - o.minCover;
      z[i] = Math.min(zi, g[i] - o.minCover);
      raisable[i] = true;
    }
  }
  // bridges: level between abutments, with clearance
  for (let i = 0; i < n; i++) {
    if (structure[i] !== 'B') continue;
    let j = i;
    while (j + 1 < n && structure[j + 1] === 'B') j++;
    const ga = g[Math.max(0, i - 1)];
    const gb = g[Math.min(n - 1, j + 1)];
    for (let k = i; k <= j; k++) {
      const t = cum[j] > cum[i] ? (cum[k] - cum[i]) / (cum[j] - cum[i]) : 0;
      const level = ga + (gb - ga) * t;
      if (j - i >= 2 && (k === i || k === j)) {
        // end vertices sit on the abutments: start level with them and let the grade pass lift them
        // as far as the ramp to the clearance-holding middle needs (no spike at the ends)
        z[k] = level;
        fixed[k] = false;
        raisable[k] = true;
      } else {
        z[k] = Math.max(level, g[k] + o.bridgeHeight);
      }
    }
    i = j;
  }
  // stations stay where the station says (tunnel stations only; others follow their structure)
  for (const f of sorted) {
    let best = 0;
    for (let i = 1; i < n; i++) if (Math.abs(cum[i] - f.s) < Math.abs(cum[best] - f.s)) best = i;
    if ((structure[best] ?? 'T') === 'T') {
      z[best] = gAt(f.s) - f.depth;
      fixed[best] = true;
    }
  }
  if (o.maxGrade > 0) {
    for (let i = 1; i < n; i++) {
      if (fixed[i] || !raisable[i]) continue;
      z[i] = Math.max(z[i], z[i - 1] - o.maxGrade * (cum[i] - cum[i - 1]));
    }
    for (let i = n - 2; i >= 0; i--) {
      if (fixed[i] || !raisable[i]) continue;
      z[i] = Math.max(z[i], z[i + 1] - o.maxGrade * (cum[i + 1] - cum[i]));
    }
  }
  return z;
}

/** Ground per vertex with gaps filled from the nearest known value (0 if nothing is known). */
export function fillGround(ground: number[] | undefined, n: number): number[] {
  const g = new Array<number>(n).fill(NaN);
  if (ground) for (let i = 0; i < n; i++) g[i] = ground[i] ?? NaN;
  if (g.every((v) => !Number.isFinite(v))) return g.fill(0);
  let last = NaN;
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(g[i])) last = g[i];
    else if (Number.isFinite(last)) g[i] = last;
  }
  last = NaN;
  for (let i = n - 1; i >= 0; i--) {
    if (Number.isFinite(g[i])) last = g[i];
    else g[i] = last;
  }
  return g;
}
