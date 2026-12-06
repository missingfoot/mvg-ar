/**
 * Best exit at the destination station (roadmap 7d): the entrance nearest the place you're going,
 * and which end of the train to ride in to come out near it. Pure.
 *
 * Train end is a heuristic: the exit's position along the direction the train arrives in, measured
 * from the station node (taken as the middle of the platform). Stairs usually rise near the end
 * of the platform their exit is at, but not always.
 */
import type { EntranceData } from './types.ts';

export interface Pt {
  east: number;
  north: number;
}

export interface ExitAdvice {
  entrance: EntranceData;
  /** where it is, local metres */
  at: Pt;
  /** walk from the exit to the place, straight line, metres */
  toPlace: number;
  /** which part of the train is nearest the exit; null when the direction is unknown */
  trainEnd: 'front' | 'middle' | 'back' | null;
  /** "Thalkirchner Straße Nord" (where the exit leads, from OSM) or "north-east exit" / "north-east lift" */
  name: string;
  /** a lift, or an entrance mapped as wheelchair accessible */
  stepFree: boolean;
}

/** exits further than this along the platform from its middle count as front/back, metres */
const END_M = 20;

/**
 * An OSM entrance name worth showing: where the exit leads. Most are the station's own name
 * ("U-Bahnhof Giselastraße") or describe a lift ("Verbindet Oberfläche mit Zwischengeschoss");
 * those say nothing. "Ausgang Richtung Domagkstraße" ("exit towards") becomes "Domagkstraße".
 * Letters (OSM `ref`, "A", "B") aren't used: they aren't reliably on the signs.
 */
export function exitName(name: string | undefined, stationName: string): string | null {
  if (!name) return null;
  const n = name.replace(/^(Ausgang|Eingang)( Aufzug)?( Richtung| zur?)?\s+/i, '').trim();
  if (!n || (stationName && n.includes(stationName)) || /U-?Bahn|Oberfläche|Zwischengeschoss|Bahnsteig|Lift|Aufzug|stairs|escalator|\bU\d/i.test(n)) return null;
  return n;
}

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];

/**
 * @param entrances the destination station's entrances (lifts are skipped: an entrance with
 *   stairs or escalators is the usual way out; step-free ones are marked by the caller if needed)
 * @param local     position of an entrance in local metres
 * @param station   the platform's middle (station node)
 * @param from      the station the train arrives from (for its direction), or null
 * @param opts.stationName to tell a real exit name from the station's own
 * @param opts.stepFree only lifts and step-free entrances (falls back to any, with stepFree false,
 *   when the station has none mapped)
 */
export function bestExit(
  entrances: EntranceData[],
  local: (e: EntranceData) => Pt,
  place: Pt,
  station: Pt,
  from: Pt | null,
  opts: { stationName?: string; stepFree?: boolean } = {},
): ExitAdvice | null {
  const isStepFree = (e: EntranceData) => e.kind === 'lift' || e.wheelchair === true;
  // step-free wanted: lifts and step-free entrances; otherwise the usual way out (stairs and
  // escalators), and a lift only where nothing else is mapped
  const pools = opts.stepFree
    ? [entrances.filter(isStepFree), entrances.filter((e) => e.kind === 'entrance')]
    : [entrances.filter((e) => e.kind === 'entrance'), entrances];
  let best: ExitAdvice | null = null;
  for (const pool of pools) {
    for (const e of pool) {
      const at = local(e);
      const toPlace = Math.hypot(at.east - place.east, at.north - place.north);
      if (best && toPlace >= best.toPlace) continue;
      best = { entrance: e, at, toPlace, trainEnd: null, name: '', stepFree: isStepFree(e) };
    }
    if (best) break;
  }
  if (!best) return null;
  const dx = best.at.east - station.east;
  const dy = best.at.north - station.north;
  if (from) {
    const fx = station.east - from.east;
    const fy = station.north - from.north;
    const len = Math.hypot(fx, fy);
    if (len > 1) {
      const along = (dx * fx + dy * fy) / len; // positive: ahead, where the front of the train stops
      best.trainEnd = along > END_M ? 'front' : along < -END_M ? 'back' : 'middle';
    }
  }
  const bearing = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
  const compass = COMPASS[Math.round(bearing / 45) % 8];
  best.name =
    best.entrance.kind === 'lift' ? `${compass} lift` : exitName(best.entrance.name, opts.stationName ?? '') ?? `${compass} exit`;
  return best;
}
