/**
 * Runtime model of the network in the local frame: per line a 2D polyline, cumulative distance,
 * vertical profile and station positions. Pure (no three.js) so it can be unit tested and
 * shared by the desktop and AR views.
 *
 * distanceAlongTrack (s) is ALWAYS measured along the line polyline from its first vertex
 * (direction-0 origin). Direction only changes heading and which side the track is on.
 */
import { geoToLocal } from './geo.ts';
import { buildProfile, fillGround, type ProfileOptions, type StationFix } from './depth.ts';
import { cumulativeDistances, interpolateAt, pointAtDistance, type P2 } from './polyline.ts';
import type { LineData, StationData, StationDepths } from './types.ts';

export interface LineGeom {
  id: string;
  colour: string;
  data: LineData;
  pts: P2[]; // [east, north]
  cum: number[];
  /** up, metres: relative to the ground above (heightMode 'relative') or to ELEVATION_DATUM ('absolute') */
  y: number[];
  /** ground height under each vertex (m above sea level), or 0 everywhere without terrain data */
  ground: number[];
  length: number;
  stationS: Map<string, number>;
}

export interface NetworkOptions extends ProfileOptions {
  /** lateral offset of each direction's track from the centreline, metres (right-hand running) */
  trackOffset?: number;
  /**
   * 'relative' (default): y = height relative to the ground directly above (0 = street level),
   * as on a flat map. 'absolute': y = elevation - ELEVATION_DATUM, so terrain shape is kept (AR).
   */
  heightMode?: 'relative' | 'absolute';
}

/** Reference elevation for 'absolute' heights, metres above sea level (Munich is ~475-550 m). */
export const ELEVATION_DATUM = 500;

export interface Network {
  lines: Map<string, LineGeom>;
  stations: Map<string, StationData>;
  depths: StationDepths;
  options: Required<Pick<NetworkOptions, 'trackOffset'>> & NetworkOptions;
}

/** World point in three.js convention plus heading info. */
export interface TrackPoint {
  x: number; // east
  y: number; // up
  z: number; // south (-north)
  /** unit direction of travel in the x/z plane */
  dirX: number;
  dirZ: number;
  /** gradient dy/ds in direction of travel */
  grade: number;
}

export function buildNetwork(
  lines: LineData[],
  stations: StationData[],
  depths: StationDepths,
  options: NetworkOptions = {},
): Network {
  const opts = { trackOffset: 2, ...options };
  const out = new Map<string, LineGeom>();
  for (const l of lines) {
    const pts = l.coords.map(([lon, lat]) => {
      const p = geoToLocal(lat, lon);
      return [p.east, p.north] as P2;
    });
    const cum = cumulativeDistances(pts);
    const fixes: StationFix[] = l.stations
      .map((st) => ({ s: st.s, depth: depths[st.id]?.depth_m }))
      .filter((f): f is StationFix => typeof f.depth === 'number' && Number.isFinite(f.depth));
    const hasGround = !!l.ground?.some((v) => Number.isFinite(v));
    const ground = fillGround(hasGround ? l.ground : undefined, cum.length);
    const z = buildProfile(cum, l.structure, fixes, opts, hasGround ? ground : undefined);
    const ref = (i: number) => (opts.heightMode === 'absolute' ? (hasGround ? ELEVATION_DATUM : 0) : ground[i]);
    const y = z.map((v, i) => v - ref(i));
    out.set(l.id, {
      id: l.id,
      colour: l.colour,
      data: l,
      pts,
      cum,
      y,
      ground,
      length: cum[cum.length - 1],
      stationS: new Map(l.stations.map((s) => [s.id, s.s])),
    });
  }
  return { lines: out, stations: new Map(stations.map((s) => [s.id, s])), depths, options: opts };
}

/** Rebuild only the vertical profiles (e.g. after editing depths or dip in the UI). */
export function withProfile(net: Network, depths: StationDepths, options: NetworkOptions): Network {
  return buildNetwork(
    [...net.lines.values()].map((l) => l.data),
    [...net.stations.values()],
    depths,
    { ...net.options, ...options },
  );
}

const HEADING_WINDOW = 15; // metres either side used to smooth the heading at polyline vertices

/**
 * Position on a line's track at distance s (clamped), for travel direction dir.
 * lateral: extra offset in metres to the right of travel (defaults to network trackOffset).
 */
export function pointAt(net: Network, lineId: string, dir: 0 | 1, s: number, lateral?: number): TrackPoint {
  const g = net.lines.get(lineId);
  if (!g) throw new Error(`unknown line ${lineId}`);
  const sc = Math.max(0, Math.min(g.length, s));
  const [e, n] = pointAtDistance(g.pts, g.cum, sc);
  const y = interpolateAt(g.cum, g.y, sc);

  const a = pointAtDistance(g.pts, g.cum, Math.max(0, sc - HEADING_WINDOW));
  const b = pointAtDistance(g.pts, g.cum, Math.min(g.length, sc + HEADING_WINDOW));
  let de = b[0] - a[0];
  let dn = b[1] - a[1];
  const len = Math.hypot(de, dn) || 1;
  de /= len;
  dn /= len;
  const sign = dir === 0 ? 1 : -1;
  de *= sign;
  dn *= sign;
  // right-hand side of travel in east/north: (dn, -de)
  const off = lateral ?? net.options.trackOffset;
  const east = e + dn * off;
  const north = n - de * off;

  const ya = interpolateAt(g.cum, g.y, Math.max(0, sc - HEADING_WINDOW));
  const yb = interpolateAt(g.cum, g.y, Math.min(g.length, sc + HEADING_WINDOW));
  const ds = Math.min(g.length, sc + HEADING_WINDOW) - Math.max(0, sc - HEADING_WINDOW);
  const grade = ds > 0 ? (sign * (yb - ya)) / ds : 0;

  return { x: east, y, z: -north, dirX: de, dirZ: -dn, grade };
}

/** Station position (centre of the line at the station's distance along track). */
export function stationPoint(net: Network, lineId: string, stationId: string): TrackPoint | null {
  const s = net.lines.get(lineId)?.stationS.get(stationId);
  return s === undefined ? null : pointAt(net, lineId, 0, s, 0);
}

/** Closest point on any line to a local (east, north) position; used for "distance to nearest tunnel". */
export function nearestTrack(
  net: Network,
  east: number,
  north: number,
): { line: string; s: number; horizontal: number; depth: number } | null {
  let best: { line: string; s: number; horizontal: number; depth: number } | null = null;
  for (const g of net.lines.values()) {
    for (let i = 0; i < g.pts.length - 1; i++) {
      const [ax, ay] = g.pts[i];
      const [bx, by] = g.pts[i + 1];
      const dx = bx - ax;
      const dy = by - ay;
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((east - ax) * dx + (north - ay) * dy) / l2)) : 0;
      const d = Math.hypot(east - (ax + t * dx), north - (ay + t * dy));
      if (!best || d < best.horizontal) {
        const s = g.cum[i] + t * Math.sqrt(l2);
        best = { line: g.id, s, horizontal: d, depth: depthBelowGround(net, g.id, s) };
      }
    }
  }
  return best;
}

/** Track depth below the ground directly above it (positive = underground), in either height mode. */
export function depthBelowGround(net: Network, line: string, s: number): number {
  const g = net.lines.get(line)!;
  const y = interpolateAt(g.cum, g.y, s);
  if (net.options.heightMode !== 'absolute') return -y;
  const hasGround = g.ground.some((v) => v !== 0);
  return interpolateAt(g.cum, g.ground, s) - (y + (hasGround ? ELEVATION_DATUM : 0));
}

/**
 * The track a train takes through `stationIds` (in order), as points every `stepM` metres on the
 * side of the track it runs on. Each hop between two stations uses a line that has both, preferring
 * `prefer` (a line can run on another's track, e.g. the U8 on U2 track). Hops no line has are
 * skipped. Groundwork for drawing your route and for the heading on the train.
 */
export function pathAlong(net: Network, stationIds: string[], prefer: string, stepM = 10): TrackPoint[] {
  const out: TrackPoint[] = [];
  for (let i = 0; i + 1 < stationIds.length; i++) {
    const a = stationIds[i];
    const b = stationIds[i + 1];
    const lines = [net.lines.get(prefer), ...net.lines.values()].filter((g): g is LineGeom => !!g && g.stationS.has(a) && g.stationS.has(b));
    const g = lines[0];
    if (!g) continue;
    const sa = g.stationS.get(a)!;
    const sb = g.stationS.get(b)!;
    const dir: 0 | 1 = sb >= sa ? 0 : 1;
    const n = Math.max(1, Math.ceil(Math.abs(sb - sa) / stepM));
    // (each hop's first point is the previous hop's last: skip it after the first hop)
    for (let k = out.length ? 1 : 0; k <= n; k++) out.push(pointAt(net, g.id, dir, sa + ((sb - sa) * k) / n));
  }
  return out;
}

/** Index of the point on `path` nearest a local (east, north) position, and how far away. */
export function nearestOnPath(path: TrackPoint[], east: number, north: number): { i: number; d: number } {
  let best = { i: -1, d: Infinity };
  path.forEach((p, i) => {
    const d = Math.hypot(p.x - east, -p.z - north);
    if (d < best.d) best = { i, d };
  });
  return best;
}
