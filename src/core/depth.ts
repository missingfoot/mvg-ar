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
 * Ground is assumed flat (Munich's centre varies only a few metres; noted in FINDINGS).
 */

export interface ProfileOptions {
  /** extra sag between stations in metres (0 = straight line) */
  dip?: number;
  /** maximum gradient used to shape portal ramps (0.04 = 4 %) */
  maxGrade?: number;
  /** height of bridge vertices above ground, metres */
  bridgeHeight?: number;
}

export interface StationFix {
  /** distance along track, metres */
  s: number;
  /** metres below ground (positive = underground) */
  depth: number;
}

export const DEFAULT_PROFILE: Required<ProfileOptions> = { dip: 0, maxGrade: 0.04, bridgeHeight: 6 };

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
 * @param cum cumulative distance per vertex
 * @param structure one char per vertex: T tunnel, S surface, B bridge
 * @param fixes station depths sorted by s
 */
export function buildProfile(
  cum: number[],
  structure: string,
  fixes: StationFix[],
  opts: ProfileOptions = {},
): number[] {
  const o = { ...DEFAULT_PROFILE, ...opts };
  const sorted = [...fixes].sort((a, b) => a.s - b.s);
  const n = cum.length;
  const y = new Array<number>(n);
  const fixed = new Array<boolean>(n).fill(false);

  for (let i = 0; i < n; i++) {
    const st = structure[i] ?? 'T';
    if (st === 'S') {
      y[i] = 0;
      fixed[i] = true;
    } else if (st === 'B') {
      y[i] = o.bridgeHeight;
      fixed[i] = true;
    } else {
      y[i] = stationInterpolatedY(cum[i], sorted, o.dip);
    }
  }
  // vertices closest to stations stay where the station says
  for (const f of sorted) {
    let best = 0;
    for (let i = 1; i < n; i++) if (Math.abs(cum[i] - f.s) < Math.abs(cum[best] - f.s)) best = i;
    if (structure[best] === 'T' || structure[best] === undefined) fixed[best] = true;
  }

  if (o.maxGrade > 0) {
    // forward then backward: y[i] >= y[j] - g * |s_i - s_j| for neighbours, only raising free vertices
    for (let i = 1; i < n; i++) {
      if (fixed[i]) continue;
      y[i] = Math.max(y[i], y[i - 1] - o.maxGrade * (cum[i] - cum[i - 1]));
    }
    for (let i = n - 2; i >= 0; i--) {
      if (fixed[i]) continue;
      y[i] = Math.max(y[i], y[i + 1] - o.maxGrade * (cum[i + 1] - cum[i]));
    }
  }
  return y;
}
