/**
 * Step 1a: track geometry, stations and stop order from OpenStreetMap.
 */
import { overpass, type OsmElement } from './lib/overpass.ts';
import { geoToLocal } from '../src/core/geo.ts';
import { cumulativeDistances, projectOnto, type P2 } from '../src/core/polyline.ts';
import type { LineData, StationData, Structure } from '../src/core/types.ts';

const BBOX = '47.95,11.3,48.35,11.85';
export const LINE_IDS = ['U1', 'U2', 'U3', 'U4', 'U5', 'U6', 'U7', 'U8'];

const QUERY = `[out:json][timeout:180];
relation["route"="subway"]["ref"~"^U[1-8]$"](${BBOX})->.routes;
.routes out body;
way(r.routes)->.ways;
.ways out tags geom;
node(r.routes)->.stops;
.stops out body;
nwr["railway"="station"]["station"="subway"](${BBOX})->.stations;
.stations out center tags;
relation["public_transport"="stop_area"](bn.stops)->.areas;
.areas out body;
`;

const STOP_ROLES = new Set(['stop', 'stop_entry_only', 'stop_exit_only']);
const FALLBACK_COLOUR = '#888888';

export interface OsmBuild {
  lines: LineData[];
  stations: StationData[];
  warnings: string[];
  osmTimestamp?: string;
}

const key = (p: { lat: number; lon: number }) => `${p.lat.toFixed(7)},${p.lon.toFixed(7)}`;
const toP2 = (lon: number, lat: number): P2 => {
  const l = geoToLocal(lat, lon);
  return [l.east, l.north];
};

function structureOf(tags: Record<string, string> = {}): Structure {
  if (tags.tunnel && tags.tunnel !== 'no') return 'T';
  if (tags.bridge && tags.bridge !== 'no') return 'B';
  if (tags.cutting === 'yes' || tags.covered === 'yes') return 'C';
  return 'S';
}

interface Vertex {
  lat: number;
  lon: number;
  structure: Structure;
  layer: number;
}

/** Stitch ordered way members into one continuous vertex list, orienting each way. */
function stitch(ways: OsmElement[], warnings: string[], label: string): Vertex[] {
  const out: Vertex[] = [];
  const geoms = ways.map((w) => w.geometry ?? []);
  for (let i = 0; i < ways.length; i++) {
    let g = geoms[i];
    if (g.length < 2) continue;
    const tags = ways[i].tags ?? {};
    const st = structureOf(tags);
    const layer = Number.parseInt(tags.layer ?? '0', 10) || 0;
    if (out.length === 0) {
      // orient first way towards the second
      const next = geoms[i + 1];
      if (next && next.length) {
        const endKey = key(g[g.length - 1]);
        const startKey = key(g[0]);
        const nk = [key(next[0]), key(next[next.length - 1])];
        if (!nk.includes(endKey) && nk.includes(startKey)) g = [...g].reverse();
      }
    } else {
      const tail = out[out.length - 1];
      const tk = key(tail);
      if (key(g[0]) === tk) {
        // ok
      } else if (key(g[g.length - 1]) === tk) {
        g = [...g].reverse();
      } else {
        const t = toP2(tail.lon, tail.lat);
        const d0 = Math.hypot(...sub(toP2(g[0].lon, g[0].lat), t));
        const d1 = Math.hypot(...sub(toP2(g[g.length - 1].lon, g[g.length - 1].lat), t));
        if (d1 < d0) g = [...g].reverse();
        warnings.push(`${label}: gap of ${Math.round(Math.min(d0, d1))} m before way ${ways[i].id}`);
      }
    }
    for (const p of g) {
      const last = out[out.length - 1];
      if (last && key(last) === key(p)) {
        // shared node: keep the "deeper" structure classification of the two ways
        if (last.structure !== 'T' && st === 'T') last.structure = 'T';
        continue;
      }
      out.push({ lat: p.lat, lon: p.lon, structure: st, layer });
    }
  }
  return out;
}

function sub(a: P2, b: P2): P2 {
  return [a[0] - b[0], a[1] - b[1]];
}

export async function buildOsm(rawDir: string, refresh: boolean): Promise<OsmBuild> {
  const warnings: string[] = [];
  const res = await overpass(QUERY, `${rawDir}/overpass-ubahn.json`, refresh);
  const byId = new Map<string, OsmElement>();
  for (const e of res.elements) byId.set(`${e.type}/${e.id}`, e);

  const routes = res.elements.filter((e) => e.type === 'relation' && e.tags?.route === 'subway');
  const stopAreas = res.elements.filter((e) => e.type === 'relation' && e.tags?.public_transport === 'stop_area');
  const stationEls = res.elements.filter((e) => e.tags?.railway === 'station' && e.tags?.station === 'subway');

  // stop_position node -> station element, via stop_area membership
  const stopToStation = new Map<number, OsmElement>();
  for (const area of stopAreas) {
    const st = area.members
      ?.map((m) => byId.get(`${m.type}/${m.ref}`))
      .find((el) => el?.tags?.railway === 'station' && el.tags?.station === 'subway');
    if (!st) continue;
    for (const m of area.members ?? []) if (m.type === 'node') stopToStation.set(m.ref, st);
  }

  const stationPos = (el: OsmElement) =>
    el.type === 'node' ? { lat: el.lat!, lon: el.lon! } : { lat: (el as any).center.lat, lon: (el as any).center.lon };

  const stations = new Map<string, StationData>();
  const lines: LineData[] = [];

  for (const ref of LINE_IDS) {
    const rels = routes.filter((r) => r.tags?.ref === ref);
    if (rels.length === 0) {
      warnings.push(`${ref}: no route relation found`);
      continue;
    }
    // Main variant = most stops (short-turn variants such as U3 Olympiazentrum are subsets).
    const countStops = (r: OsmElement) => r.members!.filter((m) => STOP_ROLES.has(m.role)).length;
    rels.sort((a, b) => countStops(b) - countStops(a) || a.id - b.id);
    const rel = rels[0];
    const label = `${ref} (rel ${rel.id})`;

    const wayMembers = rel.members!
      .filter((m) => m.type === 'way' && (m.role === '' || m.role === 'forward' || m.role === 'backward'))
      .map((m) => byId.get(`way/${m.ref}`))
      .filter((w): w is OsmElement => !!w && w.tags?.railway !== 'platform');
    const verts = stitch(wayMembers, warnings, label);
    const pts = verts.map((v) => toP2(v.lon, v.lat));
    const cum = cumulativeDistances(pts);

    const lineStations: LineData['stations'] = [];
    let minS = 0;
    for (const m of rel.members!) {
      if (m.type !== 'node' || !STOP_ROLES.has(m.role)) continue;
      const stop = byId.get(`node/${m.ref}`);
      if (!stop) continue;
      let st = stopToStation.get(m.ref);
      if (!st) {
        // fallback: nearest subway station with the same name within 300 m
        const name = stop.tags?.name;
        const cands = stationEls
          .filter((s) => s.tags?.name === name)
          .map((s) => ({ s, d: Math.hypot(...sub(toP2(stationPos(s).lon, stationPos(s).lat), toP2(stop.lon!, stop.lat!))) }))
          .filter((c) => c.d < 300)
          .sort((a, b) => a.d - b.d);
        st = cands[0]?.s;
        if (st) warnings.push(`${label}: stop ${stop.id} "${name}" not in a stop_area; matched station by name+distance`);
      }
      if (!st) {
        warnings.push(`${label}: stop ${stop.id} "${stop.tags?.name}" has no station; skipped`);
        continue;
      }
      const id = `${st.type}/${st.id}`;
      const proj = projectOnto(pts, cum, toP2(stop.lon!, stop.lat!), minS);
      if (proj.offset > 30) warnings.push(`${label}: stop "${st.tags?.name}" is ${Math.round(proj.offset)} m off the track`);
      minS = proj.s;
      if (lineStations.some((x) => x.id === id)) continue;
      lineStations.push({ id, name: st.tags?.name ?? '?', s: Math.round(proj.s * 10) / 10 });

      const pos = stationPos(st);
      const existing = stations.get(id);
      if (existing) {
        if (!existing.lines.includes(ref)) existing.lines.push(ref);
      } else {
        stations.set(id, {
          id,
          name: st.tags?.name ?? '?',
          lon: round6(pos.lon),
          lat: round6(pos.lat),
          lines: [ref],
          globalId: st.tags?.['ref:IFOPT'] ?? null,
          structure: verts[Math.min(proj.segment, verts.length - 1)]?.structure ?? 'T',
        });
      }
    }

    const colour = rel.tags?.colour;
    if (!colour) warnings.push(`${ref}: no colour tag in OSM, using neutral fallback ${FALLBACK_COLOUR}`);
    lines.push({
      id: ref,
      name: rel.tags?.name ?? ref,
      colour: colour ?? FALLBACK_COLOUR,
      colourSource: colour ? 'osm' : 'mvg-fallback',
      osmRelation: rel.id,
      from: rel.tags?.from ?? lineStations[0]?.name ?? '',
      to: rel.tags?.to ?? lineStations.at(-1)?.name ?? '',
      coords: verts.map((v) => [round6(v.lon), round6(v.lat)]),
      structure: verts.map((v) => v.structure).join(''),
      layer: verts.map((v) => v.layer),
      lengthM: Math.round(cum[cum.length - 1]),
      stations: lineStations,
    });
  }

  return { lines, stations: [...stations.values()], warnings, osmTimestamp: res.osm3s?.timestamp_osm_base };
}

function round6(x: number) {
  return Math.round(x * 1e6) / 1e6;
}
