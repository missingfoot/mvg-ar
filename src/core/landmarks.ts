/**
 * Landmarks you can always find, whichever way you face: the city centre and the airport.
 *
 * - City centre: the main station (Hauptbahnhof). Placed at the U-Bahn station's position from the
 *   network data (see main.ts), so it isn't listed here.
 * - Airport: Munich Airport's reference point, 48°21′14″N 11°47′10″E (published aerodrome
 *   coordinates, as given on Wikipedia). It's about 28 km north-east of Marienplatz, between the
 *   two terminals; good enough for "which way is the airport".
 */
import { geoToLocal } from './geo.ts';

export interface Landmark {
  /** 'centre', 'airport', or one that isn't a Settings layer (e.g. 'exit') */
  key: string;
  /** big text */
  title: string;
  /** small text before the distance */
  sub: string;
  east: number;
  north: number;
  /** pin colour; amber by default */
  colour?: string;
  /** the Settings layer that switches it off, when not `key` (e.g. 'pins') */
  layer?: string;
  /** shown only within this distance, metres */
  maxM?: number;
}

export const AIRPORT = { lat: 48.3539, lon: 11.7861 } as const;

export function airportLandmark(): Landmark {
  const l = geoToLocal(AIRPORT.lat, AIRPORT.lon);
  return { key: 'airport', title: '✈ Airport', sub: 'MUC', east: l.east, north: l.north };
}

export function centreLandmark(east: number, north: number): Landmark {
  return { key: 'centre', title: 'City centre', sub: 'Hauptbahnhof', east, north };
}
