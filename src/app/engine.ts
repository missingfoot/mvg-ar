/**
 * Shared runtime for both views: loads the generated data, owns the simulated clock, the trip
 * window, the live feed and the merge of live corrections into train positions.
 */
import linesUrl from '../../data/build/lines.json?url';
import scheduleUrl from '../../data/build/schedule.json?url';
import stationsUrl from '../../data/build/stations.json?url';
import entrancesUrl from '../../data/build/entrances.json?url';
import depthsUrl from '../../data/manual/station-depths.json?url';
import pollUrl from '../../data/manual/live-poll-stations.json?url';
import terrainMetaUrl from '../../data/build/terrain.json?url';
import terrainBinUrl from '../../data/build/terrain.bin?url';
import streetsUrl from '../../data/build/streets.bin?url';
import { localToGeo } from '../core/geo.ts';
import { Terrain, type TerrainMeta } from '../core/terrain.ts';
import { buildNetwork, ELEVATION_DATUM, type Network, type NetworkOptions } from '../core/network.ts';
import {
  activeTrips,
  journeyMark,
  matchDepartures,
  trainPositions,
  tripTimes,
  type Correction,
  type LiveDeparture,
  nextArrivals,
  type ArrivalGroup,
  type JourneyMark,
  type Train,
  type TripInstance,
} from '../core/trains.ts';
import type { EntranceData, LineData, ScheduleFile, StationData, StationDepths } from '../core/types.ts';
import { LiveFeed } from '../live/client.ts';
import type { PlannerTrip } from '../core/journey.ts';

export interface AppData {
  lines: LineData[];
  stations: StationData[];
  entrances: EntranceData[];
  depths: StationDepths;
  schedule: ScheduleFile;
  pollStations: { globalId: string; name: string; lines: string[] }[];
  /** DGM5 ground heights near the network (null if it failed to load) */
  terrain: Terrain | null;
  /** streets for the map view, see scripts/streets.ts for the format (null if it failed to load) */
  streets: Int16Array | null;
}

export async function loadData(): Promise<AppData> {
  const get = async <T>(u: string): Promise<T> => {
    const r = await fetch(u);
    if (!r.ok) throw new Error(`failed to load ${u}: HTTP ${r.status}`);
    return (await r.json()) as T;
  };
  const [lines, stations, entrances, depths, schedule, poll] = await Promise.all([
    get<{ lines: LineData[] }>(linesUrl),
    get<{ stations: StationData[] }>(stationsUrl),
    get<{ entrances: EntranceData[] }>(entrancesUrl),
    get<StationDepths>(depthsUrl),
    get<ScheduleFile>(scheduleUrl),
    get<{ stations: AppData['pollStations'] }>(pollUrl),
  ]);
  let terrain: Terrain | null = null;
  try {
    const [meta, bin] = await Promise.all([get<TerrainMeta>(terrainMetaUrl), fetch(terrainBinUrl).then((r) => r.arrayBuffer())]);
    terrain = new Terrain(meta, new Uint16Array(bin));
  } catch (e) {
    console.warn('terrain not available, assuming flat ground', e);
  }
  let streets: Int16Array | null = null;
  try {
    const r = await fetch(streetsUrl);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const buf: ArrayBuffer = await r.arrayBuffer();
    streets = new Int16Array(buf);
  } catch (e) {
    console.warn('streets not available', e);
  }
  return {
    streets,
    lines: lines.lines,
    stations: stations.stations,
    entrances: entrances.entrances,
    depths,
    schedule,
    pollStations: poll.stations,
    terrain,
  };
}

/** Simulated clock: real time by default; can be offset and sped up for the time scrubber. */
export class SimClock {
  private anchorReal = Date.now();
  private anchorSim = Date.now();
  rate = 1;

  now(): number {
    return this.anchorSim + (Date.now() - this.anchorReal) * this.rate;
  }
  set(simMs: number, rate = this.rate) {
    this.anchorReal = Date.now();
    this.anchorSim = simMs;
    this.rate = rate;
  }
  setRate(rate: number) {
    this.set(this.now(), rate);
  }
  reset() {
    this.set(Date.now(), 1);
  }
  /** true when simulated time is close enough to real time for live data to apply */
  isRealtime(toleranceMs = 90_000): boolean {
    return Math.abs(this.now() - Date.now()) < toleranceMs && this.rate === 1;
  }
}

/** how long a live correction is kept after it was last seen in the feed */
const REMEMBER_MS = 20 * 60_000;

/** how far ahead station countdowns look */
const LOOKAHEAD_MS = 30 * 60_000;

export type DataMode = 'live' | 'partial' | 'simulated';

export class Engine {
  net: Network;
  readonly clock = new SimClock();
  readonly live = new LiveFeed();
  private trips: TripInstance[] = [];
  private tripByKey = new Map<string, TripInstance>();
  private tripWindow: [number, number] = [0, 0];
  private corrections: Correction[] = [];
  /**
   * Live corrections remembered per trip stop. A departure drops out of MVG's list once the train
   * has left that station; without this memory the train's delay fell back to the timetable and it
   * jumped about a minute ahead, then back again when the next station reported the delay.
   */
  private remembered = new Map<string, { c: Correction; seen: number }>();
  unmatched: LiveDeparture[] = [];
  private gidOf: (id: string) => string | null | undefined;
  liveEnabled = true;
  /**
   * Trains (and countdowns) are computed this far ahead of the clock. MVG's realtime times are
   * whole minutes, so the model can trail the real train; a small lead makes up for it.
   */
  leadMs = 0;

  constructor(
    public data: AppData,
    netOptions: NetworkOptions = {},
  ) {
    this.net = buildNetwork(data.lines, data.stations, data.depths, netOptions);
    const st = new Map(data.stations.map((s) => [s.id, s.globalId]));
    this.gidOf = (id) => st.get(id);
    this.live.onUpdate = () => this.rematch();
  }

  setNetworkOptions(o: NetworkOptions) {
    this.net = buildNetwork(this.data.lines, this.data.stations, this.data.depths, { ...this.net.options, ...o });
  }

  private ensureTrips(now: number) {
    const [a, b] = this.tripWindow;
    // keep at least LOOKAHEAD_MS of upcoming trips loaded (station countdowns need them)
    if (now >= a && now <= b - LOOKAHEAD_MS) return;
    // the selector itself adds slack for trips already running
    this.tripWindow = [now - 5 * 60_000, now + LOOKAHEAD_MS + 10 * 60_000];
    this.trips = activeTrips(this.data.schedule, this.tripWindow[0], this.tripWindow[1]);
    this.tripByKey = new Map(this.trips.map((t) => [t.key, t]));
    this.rematch();
  }

  private rematch() {
    if (!this.liveEnabled || !this.clock.isRealtime()) {
      this.corrections = [];
      this.unmatched = [];
      return;
    }
    const m = matchDepartures(this.trips, this.live.departures(), this.gidOf);
    const now = Date.now();
    for (const c of m.corrections) this.remembered.set(`${c.tripKey}#${c.stopIndex}`, { c, seen: now });
    for (const [k, v] of this.remembered) if (now - v.seen > REMEMBER_MS || !this.tripByKey.has(v.c.tripKey)) this.remembered.delete(k);
    this.corrections = [...this.remembered.values()].map((v) => v.c);
    this.unmatched = m.unmatched;
  }

  /** Is this train one to catch from `boardIds` to `destIds`, or one that just left (missed)? */
  trainMark(t: Train, boardIds: Set<string>, destIds: Set<string>, missedMs: number): JourneyMark | null {
    const trip = this.tripByKey.get(t.id);
    if (!trip) return null;
    const corr = this.corrections.filter((c) => c.tripKey === trip.key);
    return journeyMark(trip, corr, boardIds, destIds, this.clock.now() + this.leadMs, missedMs);
  }

  /**
   * Trips for the journey planner: everything running in the next `horizonMs` (2 h), with live
   * delays where the feed has them. Trips beyond the countdown window are timetable only.
   */
  plannerTrips(horizonMs = 2 * 3600_000): PlannerTrip[] {
    const now = this.clock.now() + this.leadMs;
    this.ensureTrips(now);
    const byTrip = new Map<string, Correction[]>();
    for (const c of this.corrections) {
      const l = byTrip.get(c.tripKey);
      if (l) l.push(c);
      else byTrip.set(c.tripKey, [c]);
    }
    return activeTrips(this.data.schedule, now, now + horizonMs).map((t) => {
      const { arr, dep } = tripTimes(t, byTrip.get(t.key) ?? []);
      return { key: t.key, line: t.pattern.line, headsign: t.pattern.headsign, stations: t.pattern.stations, arr, dep };
    });
  }

  /** One running trip's stops and times, delay-adjusted (for a tapped train). */
  tripInfo(key: string): PlannerTrip | null {
    const t = this.trips.find((x) => x.key === key);
    if (!t) return null;
    const { arr, dep } = tripTimes(t, this.corrections.filter((c) => c.tripKey === key));
    return { key, line: t.pattern.line, headsign: t.pattern.headsign, stations: t.pattern.stations, arr, dep };
  }

  /** Train positions at the simulated time. */
  update(): Train[] {
    const now = this.clock.now() + this.leadMs;
    this.ensureTrips(now);
    if (!this.clock.isRealtime() && this.corrections.length) this.rematch();
    return trainPositions(this.trips, this.corrections, this.net, now);
  }

  /** Next trains at a station, per line and direction, at the simulated time. */
  arrivals(stationId: string, horizonMs = LOOKAHEAD_MS): ArrivalGroup[] {
    const now = this.clock.now() + this.leadMs;
    this.ensureTrips(now);
    return nextArrivals(this.trips, this.corrections, stationId, now, horizonMs);
  }

  get mode(): DataMode {
    if (!this.liveEnabled || !this.clock.isRealtime()) return 'simulated';
    if (this.live.status === 'ok' && this.corrections.some((c) => c.realtime)) return 'live';
    if (this.live.status === 'ok' || this.live.status === 'degraded') return 'partial';
    return 'simulated';
  }

  get stats() {
    return {
      trips: this.trips.length,
      corrections: this.corrections.length,
      realtimeCorrections: this.corrections.filter((c) => c.realtime).length,
      unmatched: this.unmatched.length,
      liveStatus: this.live.status,
      requests: this.live.requests,
      polled: this.live.stations.length,
    };
  }

  /**
   * Ground height at a local position in the network's height frame: 0 in 'relative' mode (heights
   * are already relative to the ground above), elevation - ELEVATION_DATUM in 'absolute' mode.
   * Outside the terrain data, the nearest station's ground is used.
   */
  groundY(east: number, north: number): number {
    if (this.net.options.heightMode !== 'absolute') return 0;
    const g = localToGeo(east, north);
    let h = this.data.terrain?.at(g.lat, g.lon) ?? NaN;
    if (Number.isNaN(h)) {
      let best = Infinity;
      for (const s of this.data.stations) {
        if (s.ground === undefined || Number.isNaN(s.ground)) continue;
        const d = (s.lat - g.lat) ** 2 + ((s.lon - g.lon) * 0.67) ** 2;
        if (d < best) [best, h] = [d, s.ground];
      }
    }
    return Number.isNaN(h) ? 0 : h - ELEVATION_DATUM;
  }

  stationName(id: string | null): string {
    return (id && this.net.stations.get(id)?.name) || '–';
  }
}

/** Real-world sizes used for rendering (see FINDINGS for sources). */
export const TRAIN_DIMENSIONS = {
  /** Siemens C2 datasheet: length over couplers 115,060 mm (six cars) */
  length: 115.06,
  /** Siemens C2 datasheet: width of car 2,900 mm */
  width: 2.9,
  /** ASSUMPTION: not in the datasheet (floor 1.1 m above rail + ~2.4 m body) */
  height: 3.5,
  /** Siemens C2 datasheet: six-car trains */
  cars: 6,
  /** Siemens C2 datasheet: floor height above top of rail 1,100 mm */
  floor: 1.1,
  /** Siemens C2 datasheet: three doors per side per car ("6 passenger doors per car"), opening width 1,400 mm */
  doorsPerSide: 3,
  doorWidth: 1.4,
  /** ASSUMPTION: door opening height, not in the datasheet */
  doorHeight: 1.95,
  /** Siemens C2 datasheet: open gangways, clear width approx. 1,600 mm. Gap length between car bodies is an ASSUMPTION. */
  gangwayWidth: 1.6,
  gangwayGap: 0.8,
};
