/**
 * Step 1b: timetable from the MVV GTFS feed.
 * - filters to U-Bahn routes U1..U8
 * - matches GTFS stops to OSM stations (name + proximity, per line)
 * - builds median segment run/dwell times and a compact schedule
 */
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { localDistance } from '../src/core/geo.ts';
import type {
  LineData,
  ScheduleFile,
  SchedulePattern,
  ScheduleService,
  SegmentData,
  SegmentsFile,
  StationData,
} from '../src/core/types.ts';
import { gtfsTime, median, parseCsv, parseCsvLine } from './lib/csv.ts';
import { USER_AGENT } from './lib/overpass.ts';
import { streamZipLines } from './lib/zip.ts';

export const GTFS_SOURCES = [
  { name: 'MVV GTFS-MVV-Gesamt', url: 'https://www.mvv-muenchen.de/fileadmin/mediapool/developer/opendata/gesamt_gtfs.zip' },
  { name: 'MVG google_transit', url: 'https://www.mvg.de/static/gtfs/google_transit.zip' },
];

const MATCH_RADIUS_M = 150;

export interface UnmatchedStop {
  line: string;
  gtfsStopId: string;
  gtfsName: string;
  lat: number;
  lon: number;
  nearest?: { id: string; name: string; distM: number };
  trips: number;
}

export interface GtfsBuild {
  segments: SegmentsFile;
  schedule: ScheduleFile;
  unmatched: UnmatchedStop[];
  matched: number;
  warnings: string[];
  stats: Record<string, number | string>;
}

export function normaliseName(s: string): string {
  return s
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/\bmuenchen\b/g, ' ')
    .replace(/\bu-bahn\b/g, ' ')
    .replace(/\bstr\./g, 'strasse')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\bst\b/g, 'sankt')
    .trim();
}

export function namesMatch(a: string, b: string): boolean {
  const x = normaliseName(a);
  const y = normaliseName(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const tx = x.split(' ');
  const ty = y.split(' ');
  return tx.every((t) => ty.includes(t)) || ty.every((t) => tx.includes(t));
}

async function download(rawDir: string, refresh: boolean): Promise<{ path: string; source: string; downloaded: string }> {
  mkdirSync(rawDir, { recursive: true });
  const errors: string[] = [];
  for (const src of GTFS_SOURCES) {
    const path = `${rawDir}/${src.url.split('/').pop()}`;
    if (!refresh && existsSync(path) && statSync(path).size > 1e6) {
      return { path, source: src.name, downloaded: statSync(path).mtime.toISOString() };
    }
    try {
      console.log(`  downloading ${src.url}`);
      const res = await fetch(src.url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(300_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error('not a zip');
      writeFileSync(path, buf);
      return { path, source: src.name, downloaded: new Date().toISOString() };
    } catch (e) {
      errors.push(`${src.name}: ${(e as Error).message}`);
    }
  }
  throw new Error(`GTFS download failed:\n  ${errors.join('\n  ')}`);
}

export async function buildGtfs(
  rawDir: string,
  refresh: boolean,
  lines: LineData[],
  stations: StationData[],
): Promise<GtfsBuild> {
  const warnings: string[] = [];
  const { path, source, downloaded } = await download(rawDir, refresh);

  // Pass 1: small tables
  const small: Record<string, string[]> = {};
  const SMALL = new Set(['routes.txt', 'trips.txt', 'stops.txt', 'calendar.txt', 'calendar_dates.txt', 'feed_info.txt']);
  await streamZipLines(path, (n) => SMALL.has(n), (n, l) => (small[n] ??= []).push(l));
  const table = (n: string) => (small[n] ? parseCsv(small[n].join('\n')) : []);

  const feedInfo = table('feed_info.txt')[0] ?? {};
  const routes = table('routes.txt').filter((r) => r.route_type === '1' || /^U[1-8]$/.test(r.route_short_name));
  const lineIds = new Set(lines.map((l) => l.id));
  const routeLine = new Map<string, string>();
  for (const r of routes) {
    if (lineIds.has(r.route_short_name)) routeLine.set(r.route_id, r.route_short_name);
    else warnings.push(`GTFS route ${r.route_id} short_name "${r.route_short_name}" is not U1..U8; ignored`);
  }

  const tripInfo = new Map<string, { line: string; service: string; headsign: string }>();
  for (const t of table('trips.txt')) {
    const line = routeLine.get(t.route_id);
    if (line) tripInfo.set(t.trip_id, { line, service: t.service_id, headsign: t.trip_headsign });
  }

  const stops = new Map<string, { name: string; lat: number; lon: number; parent: string }>();
  for (const s of table('stops.txt')) {
    stops.set(s.stop_id, { name: s.stop_name, lat: +s.stop_lat, lon: +s.stop_lon, parent: s.parent_station || s.stop_id });
  }

  // Pass 2: stream stop_times, keep U-Bahn rows only
  const tripStops = new Map<string, { seq: number; stop: string; arr: number; dep: number }[]>();
  let header: string[] | null = null;
  let col: Record<string, number> = {};
  let rows = 0;
  await streamZipLines(
    path,
    (n) => n === 'stop_times.txt',
    (_n, l) => {
      if (!header) {
        header = parseCsvLine(l.replace(/^﻿/, ''));
        col = Object.fromEntries(header.map((h, i) => [h, i]));
        return;
      }
      rows++;
      // cheap prefilter on the trip id before full parse
      const q = l.charCodeAt(0) === 34 ? l.indexOf('"', 1) : l.indexOf(',');
      const tripId = l.charCodeAt(0) === 34 ? l.slice(1, q) : l.slice(0, q);
      if (!tripInfo.has(tripId)) return;
      const f = parseCsvLine(l);
      const arr = gtfsTime(f[col.arrival_time] || f[col.departure_time]);
      const dep = gtfsTime(f[col.departure_time] || f[col.arrival_time]);
      let list = tripStops.get(tripId);
      if (!list) tripStops.set(tripId, (list = []));
      list.push({ seq: +f[col.stop_sequence], stop: f[col.stop_id], arr, dep });
    },
  );

  // GTFS stop -> candidate OSM stations (network-wide): name match AND within radius of the
  // platform or its parent station. Several candidates are possible (e.g. Hauptbahnhof has
  // separate OSM station nodes for the U1/U2 and U4/U5 levels); trip routing picks one.
  const candCache = new Map<string, string[]>();
  const unmatchedMap = new Map<string, UnmatchedStop>();
  const globalIds = new Map<string, Set<string>>(); // station id -> GTFS parent ids
  const stationById = new Map(stations.map((s) => [s.id, s]));
  const stationIndexOnLine = new Map<string, Map<string, number>>(); // line -> station -> index
  for (const l of lines) stationIndexOnLine.set(l.id, new Map(l.stations.map((x, i) => [x.id, i])));

  const candidates = (stopId: string): string[] => {
    const hit = candCache.get(stopId);
    if (hit) return hit;
    const st = stops.get(stopId);
    const parent = st ? stops.get(st.parent) : undefined;
    let out: string[] = [];
    if (st) {
      const name = parent?.name ?? st.name;
      out = stations
        .map((s) => ({ s, d: Math.min(localDistance(s, st), parent ? localDistance(s, parent) : Infinity) }))
        .filter((c) => c.d <= MATCH_RADIUS_M && namesMatch(c.s.name, name))
        .sort((a, b) => a.d - b.d)
        .map((c) => c.s.id);
    }
    candCache.set(stopId, out);
    return out;
  };

  /** Find the track (line) and direction for a hop a -> b. Prefers the trip's own line, then the shortest hop. */
  const hopTrack = (own: string, a: string, b: string): { track: string; dir: 0 | 1; gap: number } | null => {
    let best: { track: string; dir: 0 | 1; gap: number; own: boolean } | null = null;
    for (const [lid, idx] of stationIndexOnLine) {
      const ia = idx.get(a);
      const ib = idx.get(b);
      if (ia === undefined || ib === undefined || ia === ib) continue;
      const cand = { track: lid, dir: (ib > ia ? 0 : 1) as 0 | 1, gap: Math.abs(ib - ia), own: lid === own };
      if (!best || (cand.own && !best.own) || (cand.own === best.own && cand.gap < best.gap)) best = cand;
    }
    return best;
  };

  /** Choose one OSM station per stop such that every hop lies on some line. Depth-first, tiny branching. */
  const routeTrip = (own: string, stopIds: string[]) => {
    const cands = stopIds.map(candidates);
    const chosen: string[] = [];
    const hops: { track: string; dir: 0 | 1 }[] = [];
    const dfs = (i: number): boolean => {
      if (i === stopIds.length) return true;
      for (const c of cands[i]) {
        if (i > 0) {
          const h = hopTrack(own, chosen[i - 1], c);
          if (!h || h.gap > 3) continue;
          hops[i - 1] = { track: h.track, dir: h.dir };
        }
        chosen[i] = c;
        if (dfs(i + 1)) return true;
      }
      return false;
    };
    return dfs(0) ? { stations: chosen.slice(), hops: hops.slice() } : null;
  };

  // Build patterns
  const patternIndex = new Map<string, number>();
  const patterns: SchedulePattern[] = [];
  const trips: ScheduleFile['trips'] = [];
  const usedServices = new Set<string>();
  const segSamples = new Map<string, { run: number[]; dwell: number[] }>();
  let droppedTrips = 0;
  let offLineHops = 0;
  const routingFailures = new Map<string, number>();

  for (const [tripId, list] of tripStops) {
    const info = tripInfo.get(tripId)!;
    list.sort((a, b) => a.seq - b.seq);
    if (list.length < 2) {
      droppedTrips++;
      continue;
    }
    let ok = true;
    for (const st of list) {
      if (candidates(st.stop).length === 0) {
        ok = false;
        const k = `${info.line}|${st.stop}`;
        let u = unmatchedMap.get(k);
        if (!u) {
          const s = stops.get(st.stop);
          const near = s
            ? stations.map((o) => ({ o, d: localDistance(o, s) })).sort((x, y) => x.d - y.d)[0]
            : undefined;
          u = {
            line: info.line,
            gtfsStopId: st.stop,
            gtfsName: s ? (stops.get(s.parent)?.name ?? s.name) : '(unknown stop id)',
            lat: s?.lat ?? NaN,
            lon: s?.lon ?? NaN,
            nearest: near && { id: near.o.id, name: near.o.name, distM: Math.round(near.d) },
            trips: 0,
          };
          unmatchedMap.set(k, u);
        }
        u.trips++;
      }
    }
    const routed = ok ? routeTrip(info.line, list.map((x) => x.stop)) : null;
    if (!routed) {
      droppedTrips++;
      if (ok) {
        const k = `${info.line}: ${list.map((x) => stops.get(x.stop)?.name).join(' > ')}`;
        routingFailures.set(k, (routingFailures.get(k) ?? 0) + 1);
      }
      continue;
    }
    const ids = routed.stations;
    routed.stations.forEach((id, i) => {
      const gid = stops.get(list[i].stop)?.parent;
      if (!gid) return;
      if (!globalIds.has(id)) globalIds.set(id, new Set());
      globalIds.get(id)!.add(gid);
    });
    const own = stationIndexOnLine.get(info.line)!;
    const dir: 0 | 1 =
      own.has(ids[0]) && own.has(ids[ids.length - 1])
        ? own.get(ids[ids.length - 1])! >= own.get(ids[0])! ? 0 : 1
        : routed.hops[0].dir;
    offLineHops += routed.hops.filter((h) => h.track !== info.line).length;

    const t0 = list[0].dep;
    const arr = list.map((x) => x.arr - t0);
    const dep = list.map((x) => x.dep - t0);
    const hopKey = routed.hops.map((h) => h.track + h.dir).join(',');
    const pk = `${info.line}|${dir}|${info.headsign}|${ids.join(',')}|${hopKey}|${arr.join(',')}|${dep.join(',')}`;
    let pi = patternIndex.get(pk);
    if (pi === undefined) {
      pi = patterns.length;
      patternIndex.set(pk, pi);
      patterns.push({ line: info.line, dir, headsign: info.headsign, stations: ids, hops: routed.hops, arr, dep });
    }
    trips.push([pi, t0, info.service, tripId]);
    usedServices.add(info.service);

    for (let i = 0; i + 1 < list.length; i++) {
      const h = routed.hops[i];
      const sk = `${h.track}|${h.dir}|${ids[i]}|${ids[i + 1]}`;
      let smp = segSamples.get(sk);
      if (!smp) segSamples.set(sk, (smp = { run: [], dwell: [] }));
      smp.run.push(list[i + 1].arr - list[i].dep);
      smp.dwell.push(list[i + 1].dep - list[i + 1].arr);
    }
  }
  trips.sort((a, b) => a[1] - b[1]);
  for (const [k, n] of routingFailures) warnings.push(`could not route ${n} trip(s) over the OSM network: ${k}`);

  // Segments in track order (samples come from every service line using that track)
  const segments: SegmentsFile = {};
  const noService: string[] = [];
  for (const line of lines) {
    const out: { '0': SegmentData[]; '1': SegmentData[] } = { '0': [], '1': [] };
    for (const dir of [0, 1] as const) {
      const order = dir === 0 ? line.stations : [...line.stations].reverse();
      for (let i = 0; i + 1 < order.length; i++) {
        const smp = segSamples.get(`${line.id}|${dir}|${order[i].id}|${order[i + 1].id}`);
        if (!smp) {
          noService.push(`${line.id}/${dir} ${order[i].name}-${order[i + 1].name}`);
          continue;
        }
        out[dir].push({
          from: order[i].id,
          to: order[i + 1].id,
          runSec: median(smp.run),
          dwellSec: median(smp.dwell),
          samples: smp.run.length,
        });
      }
    }
    segments[line.id] = out;
  }

  if (noService.length) warnings.push(`track segments with no scheduled service in this feed (${noService.length}): ${noService.join('; ')}`);

  // Calendar for the services we use
  const services: Record<string, ScheduleService> = {};
  for (const c of table('calendar.txt')) {
    if (!usedServices.has(c.service_id)) continue;
    services[c.service_id] = {
      days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((d) => c[d]).join(''),
      start: c.start_date,
      end: c.end_date,
      added: [],
      removed: [],
    };
  }
  for (const d of table('calendar_dates.txt')) {
    if (!usedServices.has(d.service_id)) continue;
    const s = (services[d.service_id] ??= { days: '0000000', start: d.date, end: d.date, added: [], removed: [] });
    (d.exception_type === '1' ? s.added : s.removed).push(d.date);
  }

  // Write GTFS global ids back onto stations
  for (const [id, set] of globalIds) {
    const s = stationById.get(id)!;
    const ids = [...set];
    if (ids.length > 1) warnings.push(`station ${s.name} (${id}) matched several GTFS parents: ${ids.join(', ')}`);
    if (s.globalId && !ids.includes(s.globalId)) {
      warnings.push(`station ${s.name}: OSM ref:IFOPT ${s.globalId} differs from GTFS ${ids[0]}; using GTFS`);
    }
    s.globalId = ids[0];
  }

  const unmatched = [...unmatchedMap.values()].sort((a, b) => b.trips - a.trips);
  return {
    segments,
    schedule: {
      feed: {
        source,
        version: feedInfo.feed_version ?? '',
        start: feedInfo.feed_start_date ?? '',
        end: feedInfo.feed_end_date ?? '',
        downloaded,
      },
      services,
      patterns,
      trips,
    },
    unmatched,
    matched: [...candCache.values()].filter((c) => c.length).length,
    warnings,
    stats: {
      stopTimeRows: rows,
      ubahnTrips: tripInfo.size,
      keptTrips: trips.length,
      droppedTrips,
      offLineHops,
      patterns: patterns.length,
      services: Object.keys(services).length,
    },
  };
}
