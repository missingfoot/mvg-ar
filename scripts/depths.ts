/**
 * Automatic station depth estimates (track depth below ground), so nobody has to measure
 * 100 stations by hand. In order of preference:
 *
 * 1. hand-maintained values in data/manual/station-depths.json (confidence 'sourced' or 'estimate'
 *    written by a person) are never touched
 * 2. Wikidata "vertical depth" (P4511) of the station item linked from OSM (`wikidata` tag)
 * 3. OSM platform / stop position `level` tags, converted with a linear model calibrated against
 *    the Wikidata depths: depth ≈ LEVEL_BASE + LEVEL_STEP * |level|
 * 4. stations whose OSM track isn't a tunnel stay at ground level (bridges are handled by the
 *    track profile, not here)
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { OsmElement } from './lib/overpass.ts';
import { USER_AGENT } from './lib/overpass.ts';
import type { LineData, StationData, StationDepth, StationDepths } from '../src/core/types.ts';
import { geoToLocal } from '../src/core/geo.ts';
import { cumulativeDistances } from '../src/core/polyline.ts';

/** steepest plausible ramp from a portal down to a station (metro tracks rarely exceed ~4 %) */
export const PORTAL_GRADE = 0.04;
/** track at a portal is roughly this far below ground already (cutting into the portal) */
const PORTAL_DEPTH = 1;

/**
 * Calibration (2026-12-06), Wikidata depth vs OSM platform level:
 *   level -1: 7 (Garching-Forschungszentrum)
 *   level -2: 11.5 (OEZ U1), 12 (Großhadern), 15 (Sendlinger Tor U3/U6), 17 (Garching), 25 (Trudering)
 *   level -3: 16 (Nordfriedhof), 20 (Sendlinger Tor U1/U2)
 * Medians per level: 7, 15, 18 => 4 + 5.5 * |level| fits within the spread. Typical error ±5 m.
 */
export const LEVEL_BASE = 4;
export const LEVEL_STEP = 5.5;

export function depthFromLevel(level: number): number {
  return LEVEL_BASE + LEVEL_STEP * Math.abs(level);
}

/** Deepest platform/stop level (most negative) per station, from stop_area membership. */
export function stationLevels(elements: OsmElement[], stationIds: Set<string>): Map<string, number> {
  const byId = new Map(elements.map((e) => [`${e.type}/${e.id}`, e]));
  const out = new Map<string, number>();
  for (const a of elements) {
    if (a.type !== 'relation' || a.tags?.public_transport !== 'stop_area') continue;
    const st = a.members?.map((m) => `${m.type}/${m.ref}`).find((id) => stationIds.has(id));
    if (!st) continue;
    for (const m of a.members ?? []) {
      const t = byId.get(`${m.type}/${m.ref}`)?.tags;
      if (!t || t.level === undefined) continue;
      const isPlatform = t.railway === 'platform' || t.public_transport === 'platform' || t.public_transport === 'stop_position';
      if (!isPlatform) continue;
      const lv = Number(t.level.split(';')[0]);
      if (!Number.isFinite(lv)) continue;
      out.set(st, Math.min(out.get(st) ?? Infinity, lv));
    }
  }
  return out;
}

async function wikidataDepths(qids: string[], cache: string, refresh: boolean): Promise<Map<string, number[]>> {
  let json: { results: { bindings: { s: { value: string }; depth?: { value: string } }[] } };
  if (!refresh && existsSync(cache)) json = JSON.parse(readFileSync(cache, 'utf8'));
  else {
    const q = `SELECT ?s ?depth WHERE { VALUES ?s { ${qids.map((x) => `wd:${x}`).join(' ')} } ?s wdt:P4511 ?depth }`;
    const r = await fetch(`https://query.wikidata.org/sparql?query=${encodeURIComponent(q)}`, {
      headers: { Accept: 'application/sparql-results+json', 'User-Agent': USER_AGENT },
    });
    if (!r.ok) throw new Error(`Wikidata HTTP ${r.status}`);
    json = await r.json();
    writeFileSync(cache, JSON.stringify(json));
  }
  const out = new Map<string, number[]>();
  for (const b of json.results.bindings) {
    if (!b.depth) continue;
    const q = b.s.value.split('/').pop()!;
    const v = Number(b.depth.value);
    if (!Number.isFinite(v)) continue;
    const l = out.get(q) ?? [];
    if (!l.includes(v)) l.push(v);
    out.set(q, l);
  }
  return out;
}

/**
 * Deepest a station can plausibly be given how close it is to a tunnel portal on any of its lines:
 * PORTAL_DEPTH + PORTAL_GRADE * distance to the nearest point where the track leaves the tunnel.
 */
export function portalCaps(lines: LineData[]): Map<string, { cap: number; distance: number; line: string }> {
  const out = new Map<string, { cap: number; distance: number; line: string }>();
  for (const l of lines) {
    const pts = l.coords.map(([lon, lat]) => {
      const p = geoToLocal(lat, lon);
      return [p.east, p.north] as [number, number];
    });
    const cum = cumulativeDistances(pts);
    const portals: number[] = [];
    for (let i = 1; i < l.structure.length; i++) if ((l.structure[i] === 'T') !== (l.structure[i - 1] === 'T')) portals.push(cum[i]);
    if (!portals.length) continue;
    for (const st of l.stations) {
      const d = Math.min(...portals.map((p) => Math.abs(p - st.s)));
      const cap = PORTAL_DEPTH + PORTAL_GRADE * d;
      const cur = out.get(st.id);
      if (!cur || cap < cur.cap) out.set(st.id, { cap, distance: d, line: l.id });
    }
  }
  return out;
}

export async function estimateDepths(
  rawDir: string,
  refresh: boolean,
  stations: StationData[],
  existing: StationDepths,
  lines: LineData[] = [],
): Promise<{ depths: StationDepths; counts: Record<string, number>; warnings: string[] }> {
  const warnings: string[] = [];
  const osm = JSON.parse(readFileSync(`${rawDir}/overpass-ubahn.json`, 'utf8')) as { elements: OsmElement[] };
  const ids = new Set(stations.map((s) => s.id));
  const levels = stationLevels(osm.elements, ids);
  const qidOf = new Map<string, string>();
  for (const e of osm.elements) {
    const id = `${e.type}/${e.id}`;
    if (ids.has(id) && e.tags?.wikidata) qidOf.set(id, e.tags.wikidata);
  }
  let wd = new Map<string, number[]>();
  try {
    wd = await wikidataDepths([...new Set(qidOf.values())], `${rawDir}/wikidata-depths.json`, refresh);
  } catch (e) {
    warnings.push(`Wikidata depths unavailable (${(e as Error).message}); using OSM levels only`);
  }

  // one Wikidata item can cover several OSM station nodes (one per platform level), with one depth
  // per level: hand the depths out shallow to deep in the order of the nodes' OSM levels
  const wdFor = new Map<string, number>();
  const byQid = new Map<string, string[]>();
  for (const [id, q] of qidOf) byQid.set(q, [...(byQid.get(q) ?? []), id]);
  for (const [q, nodes] of byQid) {
    const vals = [...(wd.get(q) ?? [])].sort((a, b) => a - b);
    if (!vals.length) continue;
    const ordered = [...nodes].sort((a, b) => -(levels.get(a) ?? -2) + (levels.get(b) ?? -2)); // shallow first
    if (vals.length === 1 && ordered.length > 1) {
      wdFor.set(ordered[0], vals[0]); // ambiguous: only the shallowest node, others use their level
      continue;
    }
    ordered.forEach((id, i) => {
      if (i < vals.length) wdFor.set(id, vals[i]);
    });
  }

  const counts: Record<string, number> = { kept: 0, wikidata: 0, level: 0, surface: 0, default: 0, portalCapped: 0 };
  const caps = portalCaps(lines);
  const depths: StationDepths = { ...existing };
  for (const s of stations) {
    const cur = existing[s.id];
    if (cur && !cur.confidence.startsWith('placeholder') && !cur.source.startsWith('AUTO')) {
      counts.kept++;
      continue;
    }
    let d: StationDepth;
    const lv = levels.get(s.id);
    if (s.structure !== 'T') {
      d = { name: s.name, depth_m: 0, source: `AUTO: OSM track at the station is not a tunnel (structure ${s.structure})`, confidence: 'estimate' };
      counts.surface++;
    } else if (wdFor.has(s.id)) {
      d = { name: s.name, depth_m: wdFor.get(s.id)!, source: `AUTO: Wikidata ${qidOf.get(s.id)} vertical depth (P4511)`, confidence: 'sourced' };
      counts.wikidata++;
    } else if (lv !== undefined && lv < 0) {
      d = {
        name: s.name,
        depth_m: depthFromLevel(lv),
        source: `AUTO: estimated from OSM platform level ${lv} (${LEVEL_BASE} m + ${LEVEL_STEP} m per level, ±5 m)`,
        confidence: 'estimate',
      };
      counts.level++;
    } else {
      d = { name: s.name, depth_m: depthFromLevel(-2), source: 'AUTO: no OSM level; typical two-level station assumed (±5 m)', confidence: 'estimate' };
      counts.default++;
    }
    const cap = caps.get(s.id);
    if (cap && d.confidence === 'estimate' && d.depth_m > cap.cap) {
      d = {
        ...d,
        depth_m: Math.round(cap.cap * 2) / 2,
        source: `${d.source}; capped: tunnel portal ${Math.round(cap.distance)} m away on ${cap.line} allows at most ~${Math.round(cap.cap)} m at a ${PORTAL_GRADE * 100} % ramp`,
      };
      counts.portalCapped++;
    }
    if (cap && d.confidence === 'sourced' && d.depth_m > cap.cap + 3) {
      warnings.push(`${s.name}: sourced depth ${d.depth_m} m needs a ramp steeper than ${PORTAL_GRADE * 100} % from the portal ${Math.round(cap.distance)} m away on ${cap.line}`);
    }
    depths[s.id] = d;
  }
  return { depths, counts, warnings };
}
