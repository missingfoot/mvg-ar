/**
 * Train positions: schedule simulation + live delay correction. Pure functions; the clock is
 * always passed in (epoch ms) so everything is testable with a simulated time.
 *
 * Model:
 *  - A trip instance = GTFS trip on a concrete service day. All its times are converted to epoch ms
 *    (Europe/Berlin), which makes midnight rollover (times >= 24:00 on yesterday's service) automatic.
 *  - Between departure from stop i and arrival at stop i+1 the train follows a trapezoidal speed
 *    profile (accelerate, cruise, brake) along the hop's track; while dwelling it holds position.
 *  - Live departures matched to a trip shift that trip's times from the observed stop onward.
 *  - After applying delays, trains on the same track and direction are kept at least `minGap` apart.
 */
import { berlinTime, gtfsToEpoch, serviceRunsOn, shiftDate } from './clock.ts';
import { namesMatch } from './names.ts';
import type { Network } from './network.ts';
import type { ScheduleFile, SchedulePattern } from './types.ts';

export interface TripInstance {
  key: string; // tripId@serviceDay
  tripId: string;
  serviceDay: string;
  pattern: SchedulePattern;
  startMs: number;
}

export interface LiveDeparture {
  stationGlobalId: string;
  line: string;
  destination: string;
  plannedMs: number;
  realtimeMs: number;
  delaySec: number;
  cancelled: boolean;
  /** MVG's own flag: true when the time is from realtime data, false when it is just the plan */
  realtime: boolean;
}

export interface Correction {
  tripKey: string;
  stopIndex: number;
  delaySec: number;
  realtime: boolean;
  cancelled: boolean;
}

export interface Train {
  id: string;
  line: string;
  /** line whose geometry the train is currently on (differs from `line` e.g. for U8 on U2 track) */
  track: string;
  direction: 0 | 1;
  distanceAlongTrack: number;
  delaySeconds: number;
  /** position corrected by a realtime MVG departure */
  isLive: boolean;
  headsign: string;
  state: 'running' | 'dwell' | 'terminus';
  prevStation: string | null;
  nextStation: string | null;
  /** pushed back to keep distance from the train ahead */
  held: boolean;
  /** speed along track, m/s (0 when dwelling) */
  speed: number;
}

/**
 * Does a train still call at any of `stationIds`? Checks its trip's stops from `nextStation` on
 * (a train dwelling at the destination counts: you can still see it there).
 */
/** How a train relates to the user's trip: one to catch, or one that just left without them. */
export type JourneyMark = { kind: 'yours' } | { kind: 'missed'; sinceMs: number };

/**
 * For a user boarding at `boardIds` (the station they're at or nearest to) and going to `destIds`:
 * 'yours' while the train has not yet left the boarding station and calls at the destination after
 * it; 'missed' for `missedMs` after it left the boarding station (you can't catch it any more);
 * otherwise null.
 */
export function journeyMark(
  trip: TripInstance,
  corr: Correction[],
  boardIds: Set<string>,
  destIds: Set<string>,
  nowMs: number,
  missedMs: number,
): JourneyMark | null {
  const st = trip.pattern.stations;
  let b = -1;
  for (let i = 0; i < st.length && b < 0; i++) {
    if (!boardIds.has(st[i])) continue;
    for (let j = i + 1; j < st.length; j++) if (destIds.has(st[j])) {
      b = i;
      break;
    }
  }
  if (b < 0) return null;
  const { dep } = tripTimes(trip, corr);
  if (nowMs < dep[b]) return { kind: 'yours' };
  if (nowMs < dep[b] + missedMs) return { kind: 'missed', sinceMs: nowMs - dep[b] };
  return null;
}

export function trainCallsAt(pattern: SchedulePattern, nextStation: string | null, stationIds: Set<string>): boolean {
  if (!nextStation) return false;
  const i = pattern.stations.indexOf(nextStation);
  if (i < 0) return false;
  for (let k = i; k < pattern.stations.length; k++) if (stationIds.has(pattern.stations[k])) return true;
  return false;
}

export interface SimOptions {
  /** seconds a train stays visible at its terminus after arriving */
  terminusHoldSec: number;
  /** acceleration/braking used for the speed profile, m/s² (assumption, see FINDINGS) */
  accel: number;
  /** minimum distance between trains on the same track and direction, metres */
  minGap: number;
  /** live departure match tolerance on planned time, seconds */
  matchToleranceSec: number;
}

export const DEFAULT_SIM: SimOptions = { terminusHoldSec: 60, accel: 1.0, minGap: 150, matchToleranceSec: 120 };

// ---------------------------------------------------------------------------------------------
// Active trips

interface DayIndex {
  /** trip indices sorted by start second */
  order: number[];
  maxDurationSec: number;
}

const indexCache = new WeakMap<ScheduleFile, DayIndex>();

function dayIndex(schedule: ScheduleFile): DayIndex {
  let idx = indexCache.get(schedule);
  if (!idx) {
    const order = schedule.trips.map((_, i) => i).sort((a, b) => schedule.trips[a][1] - schedule.trips[b][1]);
    let maxDurationSec = 0;
    for (const p of schedule.patterns) maxDurationSec = Math.max(maxDurationSec, p.arr[p.arr.length - 1]);
    idx = { order, maxDurationSec };
    indexCache.set(schedule, idx);
  }
  return idx;
}

/**
 * Trip instances that may be visible in [fromMs, toMs]. `slackSec` widens the window for delays
 * and terminus holds. Considers yesterday's service day (for trips running past midnight) and today's.
 */
export function activeTrips(schedule: ScheduleFile, fromMs: number, toMs: number, slackSec = 1800): TripInstance[] {
  const { order, maxDurationSec } = dayIndex(schedule);
  const today = berlinTime(fromMs);
  const days = [shiftDate(today.ymd, -1), { ymd: today.ymd, weekday: today.weekday }];
  const toDay = berlinTime(toMs);
  if (toDay.ymd !== today.ymd) days.push({ ymd: toDay.ymd, weekday: toDay.weekday });

  const out: TripInstance[] = [];
  for (const day of days) {
    const base = gtfsToEpoch(day.ymd, 0);
    const lo = (fromMs - base) / 1000 - maxDurationSec - slackSec;
    const hi = (toMs - base) / 1000 + slackSec;
    // binary search first trip with start >= lo
    let a = 0;
    let b = order.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if (schedule.trips[order[m]][1] < lo) a = m + 1;
      else b = m;
    }
    for (let k = a; k < order.length; k++) {
      const [pi, start, svc, tripId] = schedule.trips[order[k]];
      if (start > hi) break;
      const service = schedule.services[svc];
      if (!service || !serviceRunsOn(service, day.ymd, day.weekday)) continue;
      const pattern = schedule.patterns[pi];
      const startMs = base + start * 1000;
      const endMs = startMs + pattern.arr[pattern.arr.length - 1] * 1000;
      if (endMs + slackSec * 1000 < fromMs || startMs - slackSec * 1000 > toMs) continue;
      out.push({ key: `${tripId}@${day.ymd}`, tripId, serviceDay: day.ymd, pattern, startMs });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Live matching

/**
 * Match live departures to trip instances by line, station, destination and planned time.
 * Each departure matches at most one trip stop (closest planned time within tolerance).
 */
export function matchDepartures(
  trips: TripInstance[],
  departures: LiveDeparture[],
  globalIdOf: (stationId: string) => string | null | undefined,
  toleranceSec = DEFAULT_SIM.matchToleranceSec,
): { corrections: Correction[]; unmatched: LiveDeparture[] } {
  const corrections: Correction[] = [];
  const unmatched: LiveDeparture[] = [];
  const used = new Set<string>();
  for (const d of departures) {
    let best: { trip: TripInstance; stop: number; diff: number } | null = null;
    for (const t of trips) {
      if (t.pattern.line !== d.line) continue;
      if (!namesMatch(t.pattern.headsign, d.destination)) continue;
      const p = t.pattern;
      for (let i = 0; i < p.stations.length; i++) {
        if (globalIdOf(p.stations[i]) !== d.stationGlobalId) continue;
        const k = `${t.key}#${i}`;
        if (used.has(k)) continue;
        const diff = Math.abs(t.startMs + p.dep[i] * 1000 - d.plannedMs) / 1000;
        if (diff <= toleranceSec && (!best || diff < best.diff)) best = { trip: t, stop: i, diff };
      }
    }
    if (!best) {
      unmatched.push(d);
      continue;
    }
    used.add(`${best.trip.key}#${best.stop}`);
    corrections.push({
      tripKey: best.trip.key,
      stopIndex: best.stop,
      delaySec: d.delaySec,
      realtime: d.realtime,
      cancelled: d.cancelled,
    });
  }
  return { corrections, unmatched };
}

// ---------------------------------------------------------------------------------------------
// Motion

/**
 * Fraction of hop distance covered at fraction u of hop time, with a trapezoidal speed profile:
 * constant acceleration a, cruise, constant braking a. Falls back to a smooth cubic when the hop
 * is too long for its time at that acceleration (then no trapezoid fits).
 */
export function travelFraction(u: number, distance: number, duration: number, accel: number): number {
  const t = Math.max(0, Math.min(1, u));
  if (distance <= 0 || duration <= 0) return t;
  const T = duration;
  const disc = accel * accel * T * T - 4 * accel * distance;
  if (disc < 0) return t * t * (3 - 2 * t); // smoothstep fallback
  const v = (accel * T - Math.sqrt(disc)) / 2; // cruise speed
  const ta = v / accel; // accel (and brake) time
  const time = t * T;
  let x: number;
  if (time < ta) x = 0.5 * accel * time * time;
  else if (time <= T - ta) x = 0.5 * accel * ta * ta + v * (time - ta);
  else {
    const r = T - time;
    x = distance - 0.5 * accel * r * r;
  }
  return Math.max(0, Math.min(1, x / distance));
}

/** Delay in seconds in effect at stop i: the latest correction at or before i. */
function delayAtStop(corr: Correction[], i: number): Correction | null {
  let c: Correction | null = null;
  for (const x of corr) if (x.stopIndex <= i && (!c || x.stopIndex >= c.stopIndex)) c = x;
  return c;
}

/** Absolute (delay-adjusted, monotonic) arrival/departure times of a trip instance. */
export function tripTimes(trip: TripInstance, corr: Correction[]): { arr: number[]; dep: number[]; delay: number[] } {
  const p = trip.pattern;
  const n = p.stations.length;
  const arr = new Array<number>(n);
  const dep = new Array<number>(n);
  const delay = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const c = delayAtStop(corr, i);
    delay[i] = c?.delaySec ?? 0;
    arr[i] = trip.startMs + (p.arr[i] + delay[i]) * 1000;
    dep[i] = trip.startMs + (p.dep[i] + delay[i]) * 1000;
    if (i > 0) {
      // a smaller later delay must not make the train travel backwards in time
      const minRun = 0.5 * (p.arr[i] - p.dep[i - 1]) * 1000;
      arr[i] = Math.max(arr[i], dep[i - 1] + minRun);
    }
    dep[i] = Math.max(dep[i], arr[i]);
  }
  return { arr, dep, delay };
}

export function trainPositions(
  trips: TripInstance[],
  corrections: Correction[],
  net: Network,
  nowMs: number,
  options: Partial<SimOptions> = {},
): Train[] {
  const o = { ...DEFAULT_SIM, ...options };
  const byTrip = new Map<string, Correction[]>();
  for (const c of corrections) {
    const l = byTrip.get(c.tripKey);
    if (l) l.push(c);
    else byTrip.set(c.tripKey, [c]);
  }
  const trains: Train[] = [];

  for (const trip of trips) {
    const corr = byTrip.get(trip.key) ?? [];
    if (corr.some((c) => c.cancelled)) continue;
    const p = trip.pattern;
    const n = p.stations.length;
    const { arr, dep, delay } = tripTimes(trip, corr);
    if (nowMs < dep[0] || nowMs > arr[n - 1] + o.terminusHoldSec * 1000) continue;
    const isLive = corr.some((c) => c.realtime);

    const sOn = (track: string, station: string) => net.lines.get(track)?.stationS.get(station);
    const base = {
      id: trip.key,
      line: p.line,
      isLive,
      headsign: p.headsign,
      held: false,
    };

    // locate: running on hop i-1 -> i, or dwelling at i
    for (let i = 1; i < n; i++) {
      const hop = p.hops[i - 1];
      if (nowMs < arr[i]) {
        const sA = sOn(hop.track, p.stations[i - 1]);
        const sB = sOn(hop.track, p.stations[i]);
        if (sA === undefined || sB === undefined) break;
        const dur = (arr[i] - dep[i - 1]) / 1000;
        const u = dur > 0 ? (nowMs - dep[i - 1]) / 1000 / dur : 1;
        const dist = Math.abs(sB - sA);
        const f = travelFraction(u, dist, dur, o.accel);
        const f2 = travelFraction(u + 0.5 / Math.max(dur, 1), dist, dur, o.accel);
        trains.push({
          ...base,
          track: hop.track,
          direction: hop.dir,
          distanceAlongTrack: sA + (sB - sA) * f,
          delaySeconds: delay[i],
          state: 'running',
          prevStation: p.stations[i - 1],
          nextStation: p.stations[i],
          speed: Math.max(0, ((f2 - f) * dist) / 0.5),
        });
        break;
      }
      if (nowMs < dep[i] || i === n - 1) {
        // dwell (or terminus hold): use the incoming hop's track
        const s = sOn(hop.track, p.stations[i]);
        if (s === undefined) break;
        const terminus = i === n - 1;
        trains.push({
          ...base,
          track: hop.track,
          direction: hop.dir,
          distanceAlongTrack: s,
          delaySeconds: delay[i],
          state: terminus ? 'terminus' : 'dwell',
          prevStation: p.stations[i - 1],
          nextStation: terminus ? null : p.stations[i + 1],
          speed: 0,
        });
        break;
      }
    }
  }
  return separateTrains(trains, o.minGap);
}

/**
 * Keep trains on the same track and direction at least minGap apart by holding followers back.
 * Trains at a terminus are exempt (several can legitimately stand in the turnback area).
 */
export function separateTrains(trains: Train[], minGap: number): Train[] {
  const groups = new Map<string, Train[]>();
  for (const t of trains) {
    if (t.state === 'terminus') continue;
    const k = `${t.track}|${t.direction}`;
    const g = groups.get(k);
    if (g) g.push(t);
    else groups.set(k, [t]);
  }
  for (const g of groups.values()) {
    const sign = g[0].direction === 0 ? 1 : -1;
    // leader first (furthest along direction of travel)
    g.sort((a, b) => sign * (b.distanceAlongTrack - a.distanceAlongTrack));
    for (let i = 1; i < g.length; i++) {
      const ahead = g[i - 1];
      const t = g[i];
      const gap = sign * (ahead.distanceAlongTrack - t.distanceAlongTrack);
      if (gap < minGap) {
        t.distanceAlongTrack = ahead.distanceAlongTrack - sign * minGap;
        t.held = true;
        t.speed = Math.min(t.speed, ahead.speed);
      }
    }
  }
  return trains;
}

// ---------------------------------------------------------------------------------------------
// Station countdowns

export interface Arrival {
  line: string;
  /** pattern direction relative to the line's own polyline (0 = increasing s) */
  dir: 0 | 1;
  headsign: string;
  /** delay-adjusted arrival at the station, epoch ms */
  arrMs: number;
  /** delay-adjusted departure, epoch ms (arrMs <= now <= depMs: train is in the station) */
  depMs: number;
  delaySec: number;
  isLive: boolean;
  tripKey: string;
  /** station ids this train calls at after this station, in order (last = where it ends) */
  ahead: string[];
  /** delay-adjusted arrival at each of `ahead`, epoch ms */
  aheadArr: number[];
}

export interface ArrivalGroup {
  line: string;
  dir: 0 | 1;
  /** next trains this way, soonest first (at most `perGroup`) */
  arrivals: Arrival[];
}

/**
 * Next trains calling at a station within `horizonMs`, grouped by line and direction ("each way").
 * Trips ending at this station are skipped (you can't board them). Cancelled trips are skipped.
 */
export function nextArrivals(
  trips: TripInstance[],
  corrections: Correction[],
  stationId: string,
  nowMs: number,
  horizonMs = 30 * 60_000,
  perGroup = 2,
): ArrivalGroup[] {
  const byTrip = new Map<string, Correction[]>();
  for (const c of corrections) {
    const l = byTrip.get(c.tripKey);
    if (l) l.push(c);
    else byTrip.set(c.tripKey, [c]);
  }
  const groups = new Map<string, ArrivalGroup>();
  for (const trip of trips) {
    const p = trip.pattern;
    const i = p.stations.indexOf(stationId);
    if (i < 0 || i === p.stations.length - 1) continue;
    // quick reject on the timetable before the (more expensive) delay calculation
    if (trip.startMs + p.arr[i] * 1000 > nowMs + horizonMs + 3_600_000) continue;
    const corr = byTrip.get(trip.key) ?? [];
    if (corr.some((c) => c.cancelled)) continue;
    const t = tripTimes(trip, corr);
    if (t.dep[i] < nowMs || t.arr[i] > nowMs + horizonMs) continue;
    const key = `${p.line}|${p.dir}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { line: p.line, dir: p.dir, arrivals: [] }));
    g.arrivals.push({
      line: p.line,
      dir: p.dir,
      headsign: p.headsign,
      arrMs: t.arr[i],
      depMs: t.dep[i],
      delaySec: t.delay[i],
      isLive: corr.some((c) => c.realtime),
      tripKey: trip.key,
      ahead: p.stations.slice(i + 1),
      aheadArr: t.arr.slice(i + 1),
    });
  }
  const out = [...groups.values()];
  for (const g of out) {
    g.arrivals.sort((a, b) => a.arrMs - b.arrMs);
    g.arrivals.length = Math.min(g.arrivals.length, perGroup);
  }
  return out.sort((a, b) => a.line.localeCompare(b.line, 'en', { numeric: true }) || a.dir - b.dir);
}

/**
 * Countdown text: "now" while in the station, else whole minutes rounded up ("1 min" .. "N min").
 * Not "m:ss": a visitor reads "5:06" as a clock time.
 */
export function countdown(a: Pick<Arrival, 'arrMs' | 'depMs'>, nowMs: number): string {
  if (nowMs >= a.arrMs) return 'now';
  return `${Math.max(1, Math.ceil((a.arrMs - nowMs) / 60_000))} min`;
}
