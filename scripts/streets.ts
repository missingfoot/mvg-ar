/**
 * Streets for the map view's faint street layer (OpenStreetMap via Overpass).
 *
 * Roads a visitor would recognise, within 1.5 km of the U-Bahn area: from motorways down to
 * residential streets and pedestrian zones (no service roads, footpaths or tracks). Each way is
 * simplified (Douglas-Peucker, 2 m) and stored in local metres as a compact Int16 file:
 *   [class, n, x0, y0, x1, y1, ...] per way, x = east, y = north, metres from the local origin.
 */
import { writeFileSync } from 'node:fs';
import { geoToLocal } from '../src/core/geo.ts';
import { overpass } from './lib/overpass.ts';

/** U-Bahn stations' extent (48.088–48.265, 11.474–11.703) plus about 1.5 km */
const BBOX = '48.074,11.453,48.279,11.724';

/** road class -> 0 major, 1 medium, 2 minor (drawn fainter) */
export const STREET_CLASS: Record<string, number> = {
  motorway: 0,
  trunk: 0,
  primary: 0,
  secondary: 1,
  tertiary: 1,
  motorway_link: 1,
  trunk_link: 1,
  primary_link: 1,
  residential: 2,
  unclassified: 2,
  living_street: 2,
  pedestrian: 2,
};

const QUERY = `[out:json][timeout:300];
way["highway"~"^(${Object.keys(STREET_CLASS).join('|')})$"](${BBOX});
out geom qt;`;

type P = { x: number; y: number };

/** Douglas-Peucker simplification */
export function simplify(pts: P[], tol: number): P[] {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const A = pts[a];
    const B = pts[b];
    const dx = B.x - A.x;
    const dy = B.y - A.y;
    const len = Math.hypot(dx, dy) || 1;
    let best = -1;
    let bestD = tol;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((pts[i].x - A.x) * dy - (pts[i].y - A.y) * dx) / len;
      if (d > bestD) [best, bestD] = [i, d];
    }
    if (best > 0) {
      keep[best] = 1;
      stack.push([a, best], [best, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

export async function buildStreets(rawDir: string, buildDir: string, refresh: boolean) {
  const res = await overpass(QUERY, `${rawDir}/overpass-streets.json`, refresh);
  const out: number[] = [];
  let ways = 0;
  let verts = 0;
  for (const el of res.elements) {
    if (el.type !== 'way' || !el.geometry) continue;
    const cls = STREET_CLASS[el.tags?.highway ?? ''];
    if (cls === undefined) continue;
    const pts = simplify(
      el.geometry.map((g) => {
        const l = geoToLocal(g.lat, g.lon);
        return { x: Math.round(l.east), y: Math.round(l.north) };
      }),
      2,
    );
    if (pts.length < 2 || pts.length > 32767) continue;
    out.push(cls, pts.length);
    for (const p of pts) out.push(p.x, p.y);
    ways++;
    verts += pts.length;
  }
  const buf = Int16Array.from(out);
  writeFileSync(`${buildDir}/streets.bin`, Buffer.from(buf.buffer));
  console.log(`  streets: ${ways} ways, ${verts} vertices, ${(buf.byteLength / 1e6).toFixed(1)} MB`);
  return { ways, verts, bytes: buf.byteLength };
}
