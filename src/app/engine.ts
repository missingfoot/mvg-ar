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
import { buildNetwork, type Network, type NetworkOptions } from '../core/network.ts';
import {
  activeTrips,
  matchDepartures,
  trainPositions,
  type Correction,
  type LiveDeparture,
  nextArrivals,
  type ArrivalGroup,
  type Train,
  type TripInstance,
} from '../core/trains.ts';
import type { EntranceData, LineData, ScheduleFile, StationData, StationDepths } from '../core/types.ts';
import { LiveFeed } from '../live/client.ts';

export interface AppData {
  lines: LineData[];
  stations: StationData[];
  entrances: EntranceData[];
  depths: StationDepths;
  schedule: ScheduleFile;
  pollStations: { globalId: string; name: string; lines: string[] }[];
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
  return { lines: lines.lines, stations: stations.stations, entrances: entrances.entrances, depths, schedule, pollStations: poll.stations };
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

/** how far ahead station countdowns look */
const LOOKAHEAD_MS = 30 * 60_000;

export type DataMode = 'live' | 'partial' | 'simulated';

export class Engine {
  net: Network;
  readonly clock = new SimClock();
  readonly live = new LiveFeed();
  private trips: TripInstance[] = [];
  private tripWindow: [number, number] = [0, 0];
  private corrections: Correction[] = [];
  unmatched: LiveDeparture[] = [];
  private gidOf: (id: string) => string | null | undefined;
  liveEnabled = true;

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
    this.rematch();
  }

  private rematch() {
    if (!this.liveEnabled || !this.clock.isRealtime()) {
      this.corrections = [];
      this.unmatched = [];
      return;
    }
    const m = matchDepartures(this.trips, this.live.departures(), this.gidOf);
    this.corrections = m.corrections;
    this.unmatched = m.unmatched;
  }

  /** Train positions at the simulated time. */
  update(): Train[] {
    const now = this.clock.now();
    this.ensureTrips(now);
    if (!this.clock.isRealtime() && this.corrections.length) this.rematch();
    return trainPositions(this.trips, this.corrections, this.net, now);
  }

  /** Next trains at a station, per line and direction, at the simulated time. */
  arrivals(stationId: string, horizonMs = LOOKAHEAD_MS): ArrivalGroup[] {
    const now = this.clock.now();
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
