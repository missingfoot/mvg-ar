/**
 * Area-of-interest selection for live polling ("game-style" interest management).
 *
 * The city is divided into square grid cells in the local metric frame. The viewer's interest area
 * is every cell within `radius` of them plus a cone of cells in front (where the camera looks).
 * Stations in those cells are polled, plus the adjacent stations on every line through them:
 * a train about to pass under the viewer left the previous station a minute or two ago, and that
 * departure is the observation that confirms its position.
 *
 * The result is capped at `budget` stations, ranked by distance (in-front cells count as closer),
 * and kept stable with hysteresis so small head turns don't churn requests.
 */
import { geoToLocal } from './geo.ts';
import type { LineData, StationData } from './types.ts';

export interface InterestOptions {
  cellSize: number; // metres
  radius: number; // all cells within this distance
  aheadDistance: number; // cone length in front
  coneHalfAngleDeg: number;
  budget: number; // max stations polled
  /** keep a station selected this long after it drops out, ms */
  stickyMs: number;
}

export const DEFAULT_INTEREST: InterestOptions = {
  cellSize: 250,
  radius: 600,
  aheadDistance: 1500,
  coneHalfAngleDeg: 45,
  budget: 6,
  stickyMs: 60_000,
};

export interface Viewer {
  east: number;
  north: number;
  /** compass heading in degrees (0 = north, 90 = east); omit for no cone */
  headingDeg?: number;
}

export interface Cell {
  i: number;
  j: number;
  reason: 'radius' | 'cone';
}

export interface Selection {
  globalId: string;
  name: string;
  score: number;
  reason: 'in-area' | 'upstream' | 'sticky';
}

export interface InterestIndex {
  cellSize: number;
  stations: { st: StationData; east: number; north: number }[];
  byCell: Map<string, number[]>;
  /** station id -> neighbouring station ids on any line */
  neighbours: Map<string, Set<string>>;
}

export const cellKey = (i: number, j: number) => `${i},${j}`;

export function buildInterestIndex(stations: StationData[], lines: LineData[], cellSize = DEFAULT_INTEREST.cellSize): InterestIndex {
  const list = stations.map((st) => {
    const p = geoToLocal(st.lat, st.lon);
    return { st, east: p.east, north: p.north };
  });
  const byCell = new Map<string, number[]>();
  list.forEach((s, k) => {
    const key = cellKey(Math.floor(s.east / cellSize), Math.floor(s.north / cellSize));
    const arr = byCell.get(key);
    if (arr) arr.push(k);
    else byCell.set(key, [k]);
  });
  const neighbours = new Map<string, Set<string>>();
  for (const l of lines) {
    l.stations.forEach((ref, i) => {
      const set = neighbours.get(ref.id) ?? new Set<string>();
      if (i > 0) set.add(l.stations[i - 1].id);
      if (i < l.stations.length - 1) set.add(l.stations[i + 1].id);
      neighbours.set(ref.id, set);
    });
  }
  return { cellSize, stations: list, byCell, neighbours };
}

/** Cells of interest for a viewer. */
export function interestCells(v: Viewer, o: InterestOptions = DEFAULT_INTEREST): Cell[] {
  const cs = o.cellSize;
  const reach = Math.max(o.radius, v.headingDeg === undefined ? 0 : o.aheadDistance);
  const ci = Math.floor(v.east / cs);
  const cj = Math.floor(v.north / cs);
  const r = Math.ceil(reach / cs) + 1;
  const out: Cell[] = [];
  const h = v.headingDeg === undefined ? null : (v.headingDeg * Math.PI) / 180;
  const cosHalf = Math.cos((o.coneHalfAngleDeg * Math.PI) / 180);
  for (let i = ci - r; i <= ci + r; i++) {
    for (let j = cj - r; j <= cj + r; j++) {
      // nearest point of the cell to the viewer, and the cell centre for the cone test
      const nx = Math.max(i * cs, Math.min(v.east, (i + 1) * cs)) - v.east;
      const ny = Math.max(j * cs, Math.min(v.north, (j + 1) * cs)) - v.north;
      const dNear = Math.hypot(nx, ny);
      if (dNear <= o.radius) {
        out.push({ i, j, reason: 'radius' });
        continue;
      }
      if (h === null) continue;
      const cx = (i + 0.5) * cs - v.east;
      const cy = (j + 0.5) * cs - v.north;
      const dc = Math.hypot(cx, cy);
      if (dc > o.aheadDistance + cs * 0.7) continue;
      const along = (cx * Math.sin(h) + cy * Math.cos(h)) / (dc || 1);
      if (along >= cosHalf) out.push({ i, j, reason: 'cone' });
    }
  }
  return out;
}

/**
 * Pick stations to poll. `memory` maps globalId -> last time selected (ms) and is updated in place,
 * giving hysteresis. Pass the same Map on every call.
 */
export function selectStations(
  idx: InterestIndex,
  v: Viewer,
  nowMs: number,
  memory: Map<string, number>,
  o: InterestOptions = DEFAULT_INTEREST,
): { selection: Selection[]; cells: Cell[] } {
  const cells = interestCells(v, o);
  const score = new Map<string, Selection>();
  const byId = new Map(idx.stations.map((s) => [s.st.id, s]));
  const consider = (stationId: string, reason: Selection['reason'], penalty: number) => {
    const s = byId.get(stationId);
    if (!s?.st.globalId) return;
    let d = Math.hypot(s.east - v.east, s.north - v.north);
    if (v.headingDeg !== undefined && d > 1) {
      const h = (v.headingDeg * Math.PI) / 180;
      const along = ((s.east - v.east) * Math.sin(h) + (s.north - v.north) * Math.cos(h)) / d;
      d *= along > 0 ? 1 - 0.4 * along : 1; // in front counts as up to 40 % closer
    }
    const sc = d + penalty;
    const prev = score.get(s.st.globalId);
    if (!prev || sc < prev.score) score.set(s.st.globalId, { globalId: s.st.globalId, name: s.st.name, score: sc, reason });
  };

  const inArea = new Set<string>();
  for (const c of cells) for (const k of idx.byCell.get(cellKey(c.i, c.j)) ?? []) inArea.add(idx.stations[k].st.id);
  for (const id of inArea) consider(id, 'in-area', 0);
  for (const id of inArea) for (const nb of idx.neighbours.get(id) ?? []) if (!inArea.has(nb)) consider(nb, 'upstream', 300);
  // A viewer far from any station (between stops) still needs the stations bracketing the tunnel:
  if (inArea.size === 0) {
    const nearest = [...idx.stations]
      .sort((a, b) => Math.hypot(a.east - v.east, a.north - v.north) - Math.hypot(b.east - v.east, b.north - v.north))
      .slice(0, 2);
    for (const s of nearest) consider(s.st.id, 'upstream', 0);
  }

  const ranked = [...score.values()].sort((a, b) => a.score - b.score);
  const chosen = ranked.slice(0, o.budget);
  const chosenIds = new Set(chosen.map((s) => s.globalId));
  // hysteresis: keep recently selected stations (still within budget * 1.5)
  for (const [gid, t] of memory) {
    if (chosenIds.has(gid) || nowMs - t > o.stickyMs || chosen.length >= Math.ceil(o.budget * 1.5)) continue;
    const s = idx.stations.find((x) => x.st.globalId === gid);
    chosen.push({ globalId: gid, name: s?.st.name ?? gid, score: Infinity, reason: 'sticky' });
    chosenIds.add(gid);
  }
  for (const s of chosen) if (s.reason !== 'sticky') memory.set(s.globalId, nowMs);
  for (const [gid, t] of memory) if (nowMs - t > o.stickyMs) memory.delete(gid);
  return { selection: chosen, cells };
}
