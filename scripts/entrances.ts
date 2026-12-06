/**
 * Station entrances (and lifts) from OpenStreetMap, linked to their U-Bahn station.
 *
 * Linking: stop_area membership first (mappers put entrances and lifts into the station's
 * public_transport=stop_area relation); otherwise the nearest U-Bahn station within 250 m.
 */
import { overpass, type OsmElement } from './lib/overpass.ts';
import { haversine } from '../src/core/geo.ts';
import type { EntranceData, StationData } from '../src/core/types.ts';

const BBOX = '47.95,11.3,48.35,11.85';
const NEAREST_MAX_M = 250;

const QUERY = `[out:json][timeout:180];
node["railway"="subway_entrance"](${BBOX})->.entrances;
.entrances out body;
nwr["railway"="station"]["station"="subway"](${BBOX})->.st;
(relation(bn.st)["public_transport"="stop_area"]; relation(bw.st)["public_transport"="stop_area"];)->.areas;
.areas out body;
node(r.areas)["highway"="elevator"]->.lifts;
.lifts out body;
`;

/** escalators (moving stairs) within 60 m of a subway entrance, with node ids and geometry */
const ESCALATOR_QUERY = `[out:json][timeout:180];
node["railway"="subway_entrance"](${BBOX})->.entrances;
way(around.entrances:60)["highway"="steps"]["conveying"];
out body geom;
`;
const ESCALATOR_MATCH_M = 15;

/**
 * Which way an escalator way carries you relative to an entrance at one of its ends:
 * moving away from the entrance = down into the station (the entrance is at street level).
 */
export function escalatorDirection(conveying: string, entranceAtStart: boolean): 'down' | 'up' | 'both' | 'yes' {
  if (conveying === 'reversible') return 'both';
  if (conveying !== 'forward' && conveying !== 'backward') return 'yes';
  const awayFromEntrance = (conveying === 'forward') === entranceAtStart;
  return awayFromEntrance ? 'down' : 'up';
}

function mergeEscalator(a: EntranceData['escalator'], b: EntranceData['escalator']): EntranceData['escalator'] {
  if (!a || a === b) return b;
  if (a === 'yes') return b;
  if (b === 'yes') return a;
  return 'both'; // down + up, or anything with 'both'
}

export async function buildEntrances(
  rawDir: string,
  refresh: boolean,
  stations: StationData[],
): Promise<{ entrances: EntranceData[]; warnings: string[] }> {
  const warnings: string[] = [];
  const res = await overpass(QUERY, `${rawDir}/overpass-entrances.json`, refresh);
  const stationIds = new Set(stations.map((s) => s.id));

  // member node id -> station id (via stop_area)
  const areaStation = new Map<number, string>();
  for (const a of res.elements.filter((e) => e.type === 'relation')) {
    const st = a.members?.map((m) => `${m.type}/${m.ref}`).find((id) => stationIds.has(id));
    if (!st) continue;
    for (const m of a.members ?? []) if (m.type === 'node' && !areaStation.has(m.ref)) areaStation.set(m.ref, st);
  }

  const nearest = (lat: number, lon: number) => {
    let best: { id: string; d: number } | null = null;
    for (const s of stations) {
      const d = haversine({ lat, lon }, s);
      if (!best || d < best.d) best = { id: s.id, d };
    }
    return best && best.d <= NEAREST_MAX_M ? best : null;
  };

  const entrances: EntranceData[] = [];
  let viaArea = 0;
  let viaNearest = 0;
  let dropped = 0;
  for (const e of res.elements as OsmElement[]) {
    if (e.type !== 'node') continue;
    const t = e.tags ?? {};
    const kind = t.railway === 'subway_entrance' ? 'entrance' : t.highway === 'elevator' ? 'lift' : null;
    if (!kind) continue;
    let stationId = areaStation.get(e.id);
    if (stationId) viaArea++;
    else {
      const n = nearest(e.lat!, e.lon!);
      if (!n) {
        dropped++;
        continue;
      }
      stationId = n.id;
      viaNearest++;
    }
    entrances.push({
      id: `node/${e.id}`,
      kind,
      stationId,
      lat: e.lat!,
      lon: e.lon!,
      name: t.name ?? t.description ?? undefined,
      ref: t.ref ?? undefined,
      wheelchair: t.wheelchair === 'yes' || kind === 'lift' ? true : t.wheelchair === 'no' ? false : undefined,
      exitOnly: t.entrance === 'exit' || undefined,
    });
  }
  // escalators: attach each to the entrance at (or within 15 m of) one of its ends
  try {
    const esc = await overpass(ESCALATOR_QUERY, `${rawDir}/overpass-escalators.json`, refresh);
    let attached = 0;
    for (const w of esc.elements as OsmElement[]) {
      if (w.type !== 'way' || !w.geometry?.length) continue;
      const conveying = w.tags?.conveying ?? 'yes';
      const ends = [w.geometry[0], w.geometry[w.geometry.length - 1]];
      let best: { e: EntranceData; atStart: boolean; d: number } | null = null;
      for (const e of entrances) {
        if (e.kind !== 'entrance') continue;
        ends.forEach((p, k) => {
          const d = haversine(p, e);
          if (d <= ESCALATOR_MATCH_M && (!best || d < best.d)) best = { e, atStart: k === 0, d };
        });
      }
      if (!best) continue;
      const b = best as { e: EntranceData; atStart: boolean };
      b.e.escalator = mergeEscalator(b.e.escalator, escalatorDirection(conveying, b.atStart));
      attached++;
    }
    console.log(`  escalators: ${esc.elements.length} near entrances, ${attached} attached to an entrance`);
  } catch (e) {
    warnings.push(`escalators unavailable (${(e as Error).message})`);
  }
  if (dropped) warnings.push(`${dropped} subway entrances/lifts more than ${NEAREST_MAX_M} m from any U-Bahn station, ignored`);
  console.log(
    `  entrances: ${entrances.filter((e) => e.kind === 'entrance').length}, lifts: ${entrances.filter((e) => e.kind === 'lift').length} ` +
      `(linked via stop_area ${viaArea}, nearest station ${viaNearest}, dropped ${dropped})`,
  );
  return { entrances, warnings };
}
