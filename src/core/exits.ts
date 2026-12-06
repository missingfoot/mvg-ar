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
  /** "Thalkirchner Straße Nord" (where the exit leads, from OSM) or "north-east exit" */
  name: string;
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
 * @param stationName to tell a real exit name from the station's own
 */
export function bestExit(
  entrances: EntranceData[],
  local: (e: EntranceData) => Pt,
  place: Pt,
  station: Pt,
  from: Pt | null,
  stationName = '',
): ExitAdvice | null {
  let best: ExitAdvice | null = null;
  for (const e of entrances) {
    if (e.kind !== 'entrance') continue;
    const at = local(e);
    const toPlace = Math.hypot(at.east - place.east, at.north - place.north);
    if (best && toPlace >= best.toPlace) continue;
    best = { entrance: e, at, toPlace, trainEnd: null, name: '' };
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
  best.name = exitName(best.entrance.name, stationName) ?? `${COMPASS[Math.round(bearing / 45) % 8]} exit`;
  return best;
}
