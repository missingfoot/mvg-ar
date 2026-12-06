/**
 * Station depths measured by the user while travelling. Each observation is "how far below the
 * street is this platform", taken on the spot; the app keeps them on the phone, uses them at once,
 * and can export them for the data pipeline (data/manual/depth-log.json), where they replace the
 * automatic estimates.
 *
 * Measurements are of the platform floor (what a person can measure); the track is
 * PLATFORM_ABOVE_RAIL lower. Several observations of one station are combined with the median, so
 * one bad count doesn't spoil it.
 */
import type { StationDepth, StationDepths } from './types.ts';

/** platform edge above the rail head, metres (Munich U-Bahn: high platforms, ~1.1 m; assumption) */
export const PLATFORM_ABOVE_RAIL = 1.1;
/** height of one stair step, metres (typical 15-17 cm; assumption) */
export const STEP_RISE = 0.16;

export type DepthMethod = 'altimeter' | 'steps' | 'estimate';

export interface DepthObservation {
  stationId: string;
  name: string;
  /** platform floor below the street, metres (positive) */
  platformDepth: number;
  method: DepthMethod;
  /** what was entered: metres, or the step count */
  input: number;
  at: string; // ISO time
}

export function observation(stationId: string, name: string, method: DepthMethod, input: number, at = new Date()): DepthObservation {
  const platformDepth = method === 'steps' ? input * STEP_RISE : input;
  return { stationId, name, platformDepth: Math.round(platformDepth * 10) / 10, method, input, at: at.toISOString() };
}

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Track depth per station from all observations (median of the best method available). */
export function combine(log: DepthObservation[]): Map<string, StationDepth & { count: number }> {
  const by = new Map<string, DepthObservation[]>();
  for (const o of log) {
    if (!Number.isFinite(o.platformDepth) || o.platformDepth < 0 || o.platformDepth > 60) continue;
    by.set(o.stationId, [...(by.get(o.stationId) ?? []), o]);
  }
  const rank: Record<DepthMethod, number> = { altimeter: 0, steps: 1, estimate: 2 };
  const out = new Map<string, StationDepth & { count: number }>();
  for (const [id, obs] of by) {
    const best = Math.min(...obs.map((o) => rank[o.method]));
    const use = obs.filter((o) => rank[o.method] === best);
    const depth = Math.round((median(use.map((o) => o.platformDepth)) + PLATFORM_ABOVE_RAIL) * 10) / 10;
    const last = use.map((o) => o.at).sort().pop()!.slice(0, 10);
    out.set(id, {
      name: use[0].name,
      depth_m: depth,
      source: `measured on site (${use.length}× ${use[0].method}, platform ${median(use.map((o) => o.platformDepth)).toFixed(1)} m below street + ${PLATFORM_ABOVE_RAIL} m to rail, last ${last})`,
      confidence: use[0].method === 'estimate' ? 'estimate' : 'sourced',
      count: use.length,
    });
  }
  return out;
}

/** Depths with the measurements applied on top. */
export function applyLog(depths: StationDepths, log: DepthObservation[]): StationDepths {
  const out = { ...depths };
  for (const [id, d] of combine(log)) {
    const { count: _count, ...rest } = d;
    out[id] = rest;
  }
  return out;
}
