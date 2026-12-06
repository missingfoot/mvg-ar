/**
 * Tap to identify (roadmap 11): which thing on screen a tap meant, and what to say about a train.
 * Pure.
 */
import type { PlannerTrip } from './journey.ts';

export interface TapTarget<T> {
  /** screen position, px */
  x: number;
  y: number;
  /** or a box (a label): a tap anywhere inside counts as a direct hit */
  box?: { l: number; t: number; r: number; b: number };
  /** counts as this many px nearer (a train beats the station it's standing in) */
  bias?: number;
  item: T;
}

/**
 * The target nearest the tap, within `radius` px (fingers are imprecise: ~40 px is a fingertip on
 * a phone). A tap inside a target's box wins outright.
 */
export function pickTarget<T>(x: number, y: number, targets: TapTarget<T>[], radius = 40): T | null {
  let best: T | null = null;
  let bd = radius;
  // (a biased target still has to be within the radius itself)
  for (const t of targets) {
    const inBox = t.box && x >= t.box.l && x <= t.box.r && y >= t.box.t && y <= t.box.b;
    const d = (inBox ? 0 : Math.hypot(t.x - x, t.y - y)) - (t.bias ?? 0);
    if (d <= bd && d + (t.bias ?? 0) <= radius) [bd, best] = [d, t.item];
  }
  return best;
}

export interface TrainFacts {
  /** the stop it's heading for (or standing at), and when it gets there */
  next: { name: string; arrMs: number; here: boolean } | null;
  /** where it ends, and when */
  end: { name: string; arrMs: number };
  /** stops still to come, counting `next` */
  stopsLeft: number;
}

/** what a tapped train is doing, from its trip's times; `nextId` is the train's next station */
export function trainFacts(trip: PlannerTrip, nextId: string | null, nowMs: number, nameOf: (id: string) => string): TrainFacts {
  const last = trip.stations.length - 1;
  // the next stop it hasn't left yet (its departure is still to come)
  let i = nextId ? trip.stations.indexOf(nextId) : -1;
  if (i < 0) i = trip.dep.findIndex((d, k) => k === last || d > nowMs);
  const here = trip.arr[i] <= nowMs && nowMs <= trip.dep[i];
  return {
    next: i >= 0 ? { name: nameOf(trip.stations[i]), arrMs: trip.arr[i], here } : null,
    end: { name: nameOf(trip.stations[last]), arrMs: trip.arr[last] },
    stopsLeft: i >= 0 ? last - i + 1 : 0,
  };
}
