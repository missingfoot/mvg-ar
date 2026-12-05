/**
 * npm run data [-- --refresh]
 * Runs the whole offline pipeline: OSM -> GTFS -> depths -> summary.
 * --refresh re-downloads Overpass and GTFS instead of using data/raw caches.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { StationDepths } from '../src/core/types.ts';
import { buildGtfs } from './gtfs.ts';
import { buildOsm } from './osm.ts';
import { buildEntrances } from './entrances.ts';

const RAW = 'data/raw';
const BUILD = 'data/build';
const MANUAL = 'data/manual';
const PLACEHOLDER_DEPTH_M = 12;
const MAX_GAP = 4;

const refresh = process.argv.includes('--refresh');
const write = (p: string, v: unknown, pretty = true) =>
  writeFileSync(p, JSON.stringify(v, null, pretty ? 1 : undefined) + '\n');

async function main() {
  mkdirSync(BUILD, { recursive: true });
  mkdirSync(MANUAL, { recursive: true });
  const warnings: string[] = [];

  console.log('1a. OpenStreetMap (Overpass)');
  const osm = await buildOsm(RAW, refresh);
  warnings.push(...osm.warnings);

  console.log('1a2. Station entrances and lifts (Overpass)');
  const ent = await buildEntrances(RAW, refresh, osm.stations);
  warnings.push(...ent.warnings);

  console.log('1b. GTFS timetable');
  const gtfs = await buildGtfs(RAW, refresh, osm.lines, osm.stations);
  warnings.push(...gtfs.warnings);

  for (const u of gtfs.unmatched) {
    warnings.push(
      `UNMATCHED GTFS stop ${u.gtfsStopId} "${u.gtfsName}" on ${u.line} (${u.trips} trips dropped)` +
        (u.nearest ? `; nearest OSM station "${u.nearest.name}" at ${u.nearest.distM} m` : ''),
    );
  }

  write(`${BUILD}/lines.json`, { generated: new Date().toISOString(), osmTimestamp: osm.osmTimestamp, lines: osm.lines }, false);
  write(`${BUILD}/stations.json`, { generated: new Date().toISOString(), stations: osm.stations });
  write(`${BUILD}/entrances.json`, { generated: new Date().toISOString(), source: 'OpenStreetMap (ODbL)', entrances: ent.entrances });
  write(`${BUILD}/segments.json`, gtfs.segments);
  write(`${BUILD}/schedule.json`, gtfs.schedule, false);
  write(`${BUILD}/unmatched-stops.json`, gtfs.unmatched);

  console.log('1c. Station depths');
  const depthPath = `${MANUAL}/station-depths.json`;
  const depths: StationDepths = existsSync(depthPath) ? JSON.parse(readFileSync(depthPath, 'utf8')) : {};
  let added = 0;
  for (const s of osm.stations) {
    if (depths[s.id]) continue; // never overwrite hand-maintained values
    added++;
    depths[s.id] =
      s.structure === 'T'
        ? { name: s.name, depth_m: PLACEHOLDER_DEPTH_M, source: 'PLACEHOLDER - not a real figure', confidence: 'placeholder' }
        : {
            name: s.name,
            depth_m: 0,
            source: `PLACEHOLDER - OSM track at station is not tagged tunnel (structure=${s.structure})`,
            confidence: 'placeholder-surface',
          };
  }
  const orphans = Object.keys(depths).filter((id) => !osm.stations.some((s) => s.id === id));
  for (const id of orphans) warnings.push(`station-depths.json has ${id} (${depths[id].name}) which is no longer in OSM data`);
  const sorted = Object.fromEntries(Object.entries(depths).sort((a, b) => a[1].name.localeCompare(b[1].name)));
  write(depthPath, sorted);

  // Live polling list: interchanges first (one request covers several lines), then fill gaps so no
  // line has more than MAX_GAP consecutive unpolled stations. Written once; edit freely afterwards.
  const pollPath = `${MANUAL}/live-poll-stations.json`;
  if (!existsSync(pollPath) || refresh) {
    const byId = new Map(osm.stations.map((s) => [s.id, s]));
    const picked = new Set<string>(); // globalIds
    // big interchanges first: one request covers many lines
    for (const s of osm.stations) if (s.lines.length >= 5 && s.globalId) picked.add(s.globalId);
    for (const l of osm.lines) {
      let gap = 0;
      l.stations.forEach((ref, i) => {
        const gid = byId.get(ref.id)?.globalId;
        if (!gid) return;
        const last = i === l.stations.length - 1;
        if (picked.has(gid)) gap = 0;
        else if (++gap > MAX_GAP || (last && gap > 1)) {
          picked.add(gid);
          gap = 0;
        }
      });
    }
    const out = [...picked].map((gid) => {
      const sts = osm.stations.filter((s) => s.globalId === gid);
      return { globalId: gid, name: sts[0].name, lines: [...new Set(sts.flatMap((s) => s.lines))].sort() };
    });
    write(pollPath, {
      note: 'Stations the app polls for live departures (each cached 30 s by the proxy). Edit freely; regenerated only with --refresh.',
      stations: out,
    });
    console.log(`  wrote ${pollPath} (${out.length} stations)`);
  }

  // Summary
  const placeholders = Object.values(depths).filter((d) => d.confidence.startsWith('placeholder')).length;
  const withGid = osm.stations.filter((s) => s.globalId).length;
  const report = {
    generated: new Date().toISOString(),
    osmTimestamp: osm.osmTimestamp,
    gtfsFeed: gtfs.schedule.feed,
    lines: osm.lines.map((l) => ({
      id: l.id,
      lengthKm: +(l.lengthM / 1000).toFixed(2),
      stations: l.stations.length,
      vertices: l.coords.length,
      tunnelShare: +([...l.structure].filter((c) => c === 'T').length / l.structure.length).toFixed(2),
      segments: [gtfs.segments[l.id]['0'].length, gtfs.segments[l.id]['1'].length],
    })),
    stations: osm.stations.length,
    stationsWithGlobalId: withGid,
    gtfsStopMatches: gtfs.matched,
    gtfsStopsUnmatched: gtfs.unmatched.length,
    gtfs: gtfs.stats,
    depths: { total: Object.keys(depths).length, addedThisRun: added, placeholders },
    warnings,
  };
  write(`${BUILD}/report.json`, report);

  console.log('\n================ SUMMARY ================');
  console.log(`OSM data as of ${osm.osmTimestamp}; GTFS ${gtfs.schedule.feed.source} v${gtfs.schedule.feed.version} (${gtfs.schedule.feed.start}-${gtfs.schedule.feed.end})`);
  console.table(report.lines);
  console.log(`Stations: ${osm.stations.length} (with MVV global id: ${withGid})`);
  console.log(`GTFS stop matches: ${gtfs.matched} matched, ${gtfs.unmatched.length} unmatched (see ${BUILD}/unmatched-stops.json)`);
  console.log(`GTFS: ${JSON.stringify(gtfs.stats)}`);
  console.log(`Depths: ${Object.keys(depths).length} stations, ${added} added this run, ${placeholders} still placeholders`);
  console.log(`Warnings: ${warnings.length}`);
  for (const w of warnings) console.log(`  ! ${w}`);
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  if (gtfs.schedule.feed.end && today > gtfs.schedule.feed.end) {
    console.log(`  !! GTFS feed expired on ${gtfs.schedule.feed.end}; run with --refresh`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
