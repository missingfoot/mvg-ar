/**
 * Local East-North-Up frame in metres, centred on Marienplatz.
 *
 * Equirectangular approximation, but using the WGS84 radii of curvature at the
 * origin latitude (meridional radius M for north, prime-vertical radius N·cosφ for
 * east) instead of a mean sphere. Error is well under 0.1 % across the U-Bahn
 * network (~15 km from the origin).
 *
 * three.js convention used throughout the app: x = east, y = up, z = south (-north).
 */

export const ORIGIN = { lat: 48.1374, lon: 11.5755 } as const; // Marienplatz

const WGS84_A = 6378137.0;
const WGS84_E2 = 6.69437999014e-3;

const DEG = Math.PI / 180;

function radii(lat0: number) {
  const s = Math.sin(lat0 * DEG);
  const w = Math.sqrt(1 - WGS84_E2 * s * s);
  const N = WGS84_A / w; // prime vertical
  const M = (WGS84_A * (1 - WGS84_E2)) / (w * w * w); // meridional
  return { mPerDegLat: M * DEG, mPerDegLon: N * Math.cos(lat0 * DEG) * DEG };
}

const R0 = radii(ORIGIN.lat);
export const M_PER_DEG_LAT = R0.mPerDegLat;
export const M_PER_DEG_LON = R0.mPerDegLon;

export interface Enu {
  east: number;
  north: number;
  up: number;
}

export function geoToLocal(lat: number, lon: number, alt = 0): Enu {
  return {
    east: (lon - ORIGIN.lon) * M_PER_DEG_LON,
    north: (lat - ORIGIN.lat) * M_PER_DEG_LAT,
    up: alt,
  };
}

export function localToGeo(east: number, north: number, up = 0): { lat: number; lon: number; alt: number } {
  return {
    lat: ORIGIN.lat + north / M_PER_DEG_LAT,
    lon: ORIGIN.lon + east / M_PER_DEG_LON,
    alt: up,
  };
}

/** three.js world position [x, y, z] for a geo point; y = up. */
export function geoToWorld(lat: number, lon: number, up = 0): [number, number, number] {
  const p = geoToLocal(lat, lon, up);
  return [p.east, p.up, -p.north];
}

/** Planar distance in metres between two lat/lon points via the local frame. */
export function localDistance(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const pa = geoToLocal(a.lat, a.lon);
  const pb = geoToLocal(b.lat, b.lon);
  return Math.hypot(pa.east - pb.east, pa.north - pb.north);
}

/** Great-circle distance on a 6371 km sphere; independent reference for tests and sanity checks. */
export function haversine(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6371008.8;
  const dLat = (b.lat - a.lat) * DEG;
  const dLon = (b.lon - a.lon) * DEG;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Projection object compatible with LocAR's `Projection` interface: [lon, lat] -> [east, north]. */
export const localProjection = {
  project: (lon: number, lat: number): [number, number] => {
    const p = geoToLocal(lat, lon);
    return [p.east, p.north];
  },
  unproject: ([e, n]: [number, number]): [number, number] => {
    const g = localToGeo(e, n);
    return [g.lon, g.lat];
  },
};
