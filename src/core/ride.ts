/**
 * On the train (roadmap 7c): where you are along your trip and when to get off, from the trip's
 * times alone (delay-adjusted where live data exists). Underground there's no GPS to say where
 * the train is, so this follows the timetable. Pure.
 */
import type { PlannerTrip } from './journey.ts';

export interface RideStatus {
  /**
   * waiting: not left the station you got on at yet; riding: on the way; next: your stop is the
   * next one; at: at your stop now (get off); past: it has left your stop (or ended)
   */
  phase: 'waiting' | 'riding' | 'next' | 'at' | 'past';
  /** stops until you get off, 1 = the next stop (0 at it) */
  stops: number;
  /** where you get off: your stop, or the end of the line when you didn't say */
  off: { id: string; name: string; arrMs: number };
  /** the next stop the train comes to (null once it's at or past your stop) */
  next: { name: string; arrMs: number } | null;
}

/** counts as "at" the stop this long before the timetable arrival (trains run a little early) */
const AT_EARLY_MS = 15_000;
/** the last stop has no departure: "past" this long after arriving */
const END_DWELL_MS = 60_000;

/**
 * @param offId the station you get off at, or null (ride to the end)
 * @param boardId the station you got on at, for "waiting" (null: already moving)
 */
export function rideStatus(
  trip: PlannerTrip,
  offId: string | null,
  boardId: string | null,
  nowMs: number,
  nameOf: (id: string) => string,
): RideStatus {
  const last = trip.stations.length - 1;
  const b = boardId ? trip.stations.indexOf(boardId) : -1;
  // your stop: after where you got on (a line can pass the same station twice, e.g. a loop)
  let o = offId ? trip.stations.indexOf(offId, Math.max(0, b + 1)) : -1;
  if (o < 0) o = last;
  const off = { id: trip.stations[o], name: nameOf(trip.stations[o]), arrMs: trip.arr[o] };
  // next stop it hasn't reached yet
  let n = trip.arr.findIndex((a) => a > nowMs);
  if (n < 0) n = last + 1;
  const leaves = o === last ? trip.arr[o] + END_DWELL_MS : trip.dep[o];
  const status = (phase: RideStatus['phase'], stops: number): RideStatus => ({
    phase,
    stops,
    off,
    next: phase === 'riding' || phase === 'waiting' ? { name: nameOf(trip.stations[n]), arrMs: trip.arr[n] } : null,
  });
  if (nowMs > leaves) return status('past', 0);
  if (nowMs >= trip.arr[o] - AT_EARLY_MS) return status('at', 0);
  if (b >= 0 && nowMs < trip.dep[b]) return status('waiting', o - b);
  if (n === o) return status('next', 1);
  return status('riding', o - n + 1);
}
