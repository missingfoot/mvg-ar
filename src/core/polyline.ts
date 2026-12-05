/** 2D polyline helpers in the local metric frame (x = east, y = north). Pure, no three.js. */

export type P2 = [number, number];

export function cumulativeDistances(pts: P2[]): number[] {
  const out = new Array<number>(pts.length);
  out[0] = 0;
  for (let i = 1; i < pts.length; i++) {
    out[i] = out[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  return out;
}

export interface Projection {
  /** distance along the polyline of the closest point */
  s: number;
  /** perpendicular (lateral) distance from the point to the polyline */
  offset: number;
  segment: number;
}

/**
 * Project p onto the polyline. If minS is given, only positions at or after minS are
 * considered (used to keep stations in route order on lines that loop back near themselves).
 */
export function projectOnto(pts: P2[], cum: number[], p: P2, minS = -Infinity): Projection {
  let best: Projection = { s: NaN, offset: Infinity, segment: -1 };
  for (let i = 0; i < pts.length - 1; i++) {
    if (cum[i + 1] < minS) continue;
    const [ax, ay] = pts[i];
    const [bx, by] = pts[i + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? ((p[0] - ax) * dx + (p[1] - ay) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    let s = cum[i] + t * Math.sqrt(len2);
    if (s < minS) {
      s = minS;
      t = len2 > 0 ? (minS - cum[i]) / Math.sqrt(len2) : 0;
    }
    const qx = ax + t * dx;
    const qy = ay + t * dy;
    const d = Math.hypot(p[0] - qx, p[1] - qy);
    if (d < best.offset) best = { s, offset: d, segment: i };
  }
  return best;
}

/** Index i such that cum[i] <= s < cum[i+1] (clamped). Binary search. */
export function segmentIndex(cum: number[], s: number): number {
  if (s <= cum[0]) return 0;
  const last = cum.length - 1;
  if (s >= cum[last]) return Math.max(0, last - 1);
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= s) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Linear interpolation of a per-vertex value (e.g. x, y or depth) at distance s. */
export function interpolateAt(cum: number[], values: number[], s: number): number {
  const i = segmentIndex(cum, s);
  const span = cum[i + 1] - cum[i];
  const t = span > 0 ? Math.max(0, Math.min(1, (s - cum[i]) / span)) : 0;
  return values[i] + (values[i + 1] - values[i]) * t;
}

export function pointAtDistance(pts: P2[], cum: number[], s: number): P2 {
  const i = segmentIndex(cum, s);
  const span = cum[i + 1] - cum[i];
  const t = span > 0 ? Math.max(0, Math.min(1, (s - cum[i]) / span)) : 0;
  return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t];
}
