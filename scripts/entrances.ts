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
  if (dropped) warnings.push(`${dropped} subway entrances/lifts more than ${NEAREST_MAX_M} m from any U-Bahn station, ignored`);
  console.log(
    `  entrances: ${entrances.filter((e) => e.kind === 'entrance').length}, lifts: ${entrances.filter((e) => e.kind === 'lift').length} ` +
      `(linked via stop_area ${viaArea}, nearest station ${viaNearest}, dropped ${dropped})`,
  );
  return { entrances, warnings };
}
