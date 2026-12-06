/**
 * Journey planner over the U-Bahn timetable: from where you are to a destination, with changes.
 * Pure. Round-based (like RAPTOR): round k finds the earliest arrival at every station using at
 * most k rides, so the result holds the best journey for each number of changes. Of those, the one
 * with the fewest changes wins unless it's much slower (see `pickJourney`).
 *
 * Stations are grouped by name (Odeonsplatz U3/U6 and U4/U5 are separate OSM nodes, one station).
 */

export interface PlannerTrip {
  key: string;
  line: string;
  headsign: string;
  /** station ids, in order */
  stations: string[];
  /** absolute times, epoch ms (delay-adjusted where live data exists) */
  arr: number[];
  dep: number[];
}

export interface Ride {
  tripKey: string;
  line: string;
  headsign: string;
  /** station ids where you get on and off */
  from: string;
  to: string;
  /** names of those stations */
  fromName: string;
  toName: string;
  depMs: number;
  arrMs: number;
  /** stops ridden (1 = the next stop) */
  stops: number;
}

export interface Journey {
  rides: Ride[];
  /** when you set off from where you are (walking to the first station included) */
  leaveMs: number;
  /** when you reach the destination (walking from the last station included) */
  arriveMs: number;
  changes: number;
  /** walking at the start and at the end, seconds */
  walkStartSec: number;
  walkEndSec: number;
}

export interface PlanOptions {
  /** most rides in one journey (3 = up to two changes) */
  maxRides?: number;
  /** time to change between trains at a station, seconds */
  changeSec?: number;
  /**
   * shortest change still accepted when moving a change earlier along the route (see
   * `earlierChanges`): a cross-platform change takes about a minute
   */
  minChangeSec?: number;
}

export interface Endpoint {
  /** station name -> walking seconds between you (or the place) and that station */
  walk: Map<string, number>;
}

/**
 * Best journey for each number of rides (index 0 = direct), or null where none exists.
 * `origin.walk` holds the stations you could start from; `dest.walk` the stations near the target.
 */
export function planJourneys(
  trips: PlannerTrip[],
  nameOf: (id: string) => string,
  origin: Endpoint,
  dest: Endpoint,
  nowMs: number,
  opts: PlanOptions = {},
): (Journey | null)[] {
  const maxRides = opts.maxRides ?? 3;
  const changeMs = (opts.changeSec ?? 180) * 1000;
  // best[k]: station name -> earliest arrival with at most k rides; parents to rebuild the rides
  type Parent = { trip: PlannerTrip; board: number; alight: number; prev: string } | null;
  const best: Map<string, number>[] = [new Map()];
  const parent: Map<string, Parent>[] = [new Map()];
  for (const [name, sec] of origin.walk) {
    best[0].set(name, nowMs + sec * 1000);
    parent[0].set(name, null);
  }
  const names = trips.map((t) => t.stations.map(nameOf));
  for (let k = 1; k <= maxRides; k++) {
    const prev = best[k - 1];
    const cur = new Map(prev);
    const par = new Map<string, Parent>();
    const wait = k === 1 ? 0 : changeMs;
    let improved = false;
    trips.forEach((t, ti) => {
      const n = names[ti];
      let board = -1;
      for (let i = 0; i < t.stations.length; i++) {
        if (board >= 0) {
          const g = n[i];
          if (g !== n[board] && t.arr[i] < (cur.get(g) ?? Infinity)) {
            cur.set(g, t.arr[i]);
            par.set(g, { trip: t, board, alight: i, prev: n[board] });
            improved = true;
          }
        }
        // get on here? (earliest stop you can catch it at; staying on is never worse)
        if (board < 0 && i < t.stations.length - 1) {
          const ready = prev.get(n[i]);
          if (ready !== undefined && ready + wait <= t.dep[i]) board = i;
        }
      }
    });
    best.push(cur);
    parent.push(par);
    if (!improved) break;
  }

  const out: (Journey | null)[] = [];
  for (let k = 1; k < best.length; k++) {
    // best arrival at the target over its nearby stations, counting the walk from the station
    let bestAt = Infinity;
    let bestName: string | null = null;
    for (const [name, sec] of dest.walk) {
      const p = parent[k].get(name);
      if (!p) continue; // not reached by a ride in this round
      const t = best[k].get(name)! + sec * 1000;
      if (t < bestAt) [bestAt, bestName] = [t, name];
    }
    if (!bestName) {
      out.push(null);
      continue;
    }
    // rebuild: walk the parents back through the rounds
    const rides: Ride[] = [];
    const legs: { trip: PlannerTrip; board: number; alight: number }[] = [];
    let name = bestName;
    for (let r = k; r >= 1; r--) {
      const p = parent[r].get(name);
      if (!p) continue; // reached in an earlier round: look there
      const { trip, board, alight } = p;
      legs.unshift({ trip, board, alight });
      rides.unshift({
        tripKey: trip.key,
        line: trip.line,
        headsign: trip.headsign,
        from: trip.stations[board],
        to: trip.stations[alight],
        fromName: nameOf(trip.stations[board]),
        toName: nameOf(trip.stations[alight]),
        depMs: trip.dep[board],
        arrMs: trip.arr[alight],
        stops: alight - board,
      });
      name = p.prev;
    }
    earlierChanges(legs, (opts.minChangeSec ?? 90) * 1000);
    legs.forEach((l, i) => Object.assign(rides[i], rideOf(l.trip, l.board, l.alight, nameOf)));
    const walkStartSec = origin.walk.get(rides[0].fromName) ?? 0;
    const walkEndSec = dest.walk.get(bestName) ?? 0;
    out.push({
      rides,
      leaveMs: rides[0].depMs - walkStartSec * 1000,
      arriveMs: bestAt,
      changes: rides.length - 1,
      walkStartSec,
      walkEndSec,
    });
  }
  return out;
}

function rideOf(trip: PlannerTrip, board: number, alight: number, nameOf: (id: string) => string): Ride {
  return {
    tripKey: trip.key,
    line: trip.line,
    headsign: trip.headsign,
    from: trip.stations[board],
    to: trip.stations[alight],
    fromName: nameOf(trip.stations[board]),
    toName: nameOf(trip.stations[alight]),
    depMs: trip.dep[board],
    arrMs: trip.arr[alight],
    stops: alight - board,
  };
}

/**
 * The search changes wherever the timing first works, which can mean riding past the junction and
 * coming back on the next train (U6 to Giselastraße, then U3 back through Münchner Freiheit).
 * Move each change to the earliest station on the first train that the second train passes through
 * after where you'd board it, with at least `minChangeMs` to change. Same trains, so the arrival
 * time doesn't change.
 */
export function earlierChanges(legs: { trip: PlannerTrip; board: number; alight: number }[], minChangeMs: number) {
  for (let i = 0; i + 1 < legs.length; i++) {
    const a = legs[i];
    const b = legs[i + 1];
    for (let j = a.board + 1; j < a.alight; j++) {
      const m = b.trip.stations.indexOf(a.trip.stations[j]);
      if (m > b.board && m < b.alight && b.trip.dep[m] >= a.trip.arr[j] + minChangeMs) {
        a.alight = j;
        b.board = m;
        break;
      }
    }
  }
}

/**
 * Fewest changes wins, unless it gets you there much later than the fastest journey: more than
 * `slackMin` minutes or `slackFrac` of the fastest journey's length, whichever is larger.
 */
export function pickJourney(options: (Journey | null)[], nowMs: number, slackMin = 10, slackFrac = 0.3): Journey | null {
  const js = options.filter((j): j is Journey => !!j);
  if (!js.length) return null;
  const fastest = js.reduce((a, b) => (b.arriveMs < a.arriveMs ? b : a));
  const slack = Math.max(slackMin * 60_000, slackFrac * (fastest.arriveMs - nowMs));
  return js.filter((j) => j.arriveMs <= fastest.arriveMs + slack).sort((a, b) => a.changes - b.changes || a.arriveMs - b.arriveMs)[0];
}

/** walking time for a straight-line distance: 4.5 km/h, and 1.3× for streets not being straight */
export function walkSec(metres: number): number {
  return (metres * 1.3) / (4500 / 3600);
}
