/** Shapes of the generated JSON in data/build and data/manual. Shared by pipeline and app. */

/** Per-vertex structure flag: T = tunnel, S = surface / at grade, B = bridge / viaduct. */
/** T tunnel, S at grade, B bridge, C cutting or covered trench (below ground, not a bored/cut-and-cover tunnel) */
export type Structure = 'T' | 'S' | 'B' | 'C';

export interface LineStationRef {
  id: string;
  name: string;
  /** distance along the line polyline in metres */
  s: number;
}

export interface LineData {
  id: string; // "U1"
  name: string; // OSM relation name
  colour: string; // "#46B450"
  colourSource: 'osm' | 'mvg-fallback';
  osmRelation: number;
  from: string;
  to: string;
  /** ordered [lon, lat] track vertices, direction 0 = from -> to */
  coords: [number, number][];
  /** one Structure char per vertex */
  structure: string;
  /** OSM `layer` tag per vertex (0 when absent). Relative stacking order only, NOT depth. */
  layer: number[];
  /** DGM5 ground height (m above sea level) under each vertex; added by scripts/terrain.ts */
  ground?: number[];
  lengthM: number;
  stations: LineStationRef[];
}

export interface StationData {
  id: string; // "node/27214338"
  name: string;
  lon: number;
  lat: number;
  lines: string[];
  /** MVV/MVG global stop id (GTFS parent station, MVG API globalId), when matched */
  globalId: string | null;
  /** structure at the station's position on the track, from OSM tags */
  structure: Structure;
  /** DGM5 ground height (m above sea level) at the station node */
  ground?: number;
}

/** A street-level way into a U-Bahn station (OSM railway=subway_entrance) or a station lift (highway=elevator). */
export interface EntranceData {
  id: string; // "node/123"
  kind: 'entrance' | 'lift';
  stationId: string;
  lat: number;
  lon: number;
  /** OSM name/description, e.g. "Rathaus"; often missing */
  name?: string;
  /** OSM ref, e.g. "A1"; often missing */
  ref?: string;
  /** step-free: wheelchair=yes, or a lift */
  wheelchair?: boolean;
  /** entrance=exit in OSM */
  exitOnly?: boolean;
  /**
   * Escalator at this entrance (OSM highway=steps + conveying, touching or ending within 15 m of
   * the entrance): which way it carries you relative to the street. 'yes' = direction not mapped.
   */
  escalator?: 'down' | 'up' | 'both' | 'yes';
  /** DGM5 ground height (m above sea level) */
  ground?: number;
}

export interface StationDepth {
  name: string;
  /** metres below ground level. 0 = at grade, negative = elevated. */
  depth_m: number;
  source: string;
  confidence: 'placeholder' | 'placeholder-surface' | 'estimate' | 'sourced';
}

export type StationDepths = Record<string, StationDepth>;

export interface SegmentData {
  from: string; // station id
  to: string;
  /** median scheduled run time departure(from) -> arrival(to), seconds */
  runSec: number;
  /** median dwell at `to` (departure - arrival), seconds */
  dwellSec: number;
  samples: number;
}

/** segments[track line][direction]: consecutive stations along that line's polyline */
export type SegmentsFile = Record<string, { '0': SegmentData[]; '1': SegmentData[] }>;

export interface SchedulePattern {
  line: string;
  /** overall direction relative to the service line's own polyline: 0 = increasing s */
  dir: 0 | 1;
  headsign: string;
  stations: string[];
  /**
   * Track used for each hop stations[i] -> stations[i+1]: the line whose geometry carries it
   * (usually the service line, but e.g. U8 trips continue on U2 track) and the direction along it.
   */
  hops: { track: string; dir: 0 | 1 }[];
  /** seconds after trip start, per stop */
  arr: number[];
  dep: number[];
}

export interface ScheduleService {
  /** Mon..Sun as "1111100" */
  days: string;
  start: string; // YYYYMMDD
  end: string;
  added: string[];
  removed: string[];
}

export interface ScheduleFile {
  feed: { source: string; version: string; start: string; end: string; downloaded: string };
  services: Record<string, ScheduleService>;
  patterns: SchedulePattern[];
  /** [patternIndex, startSecondsAfterMidnight (may exceed 86400), serviceId, tripId] */
  trips: [number, number, string, string][];
}
