/**
 * Address and place search (any street address, shop, hotel...) with Photon: komoot's free
 * geocoder built on OpenStreetMap data, which allows search-as-you-type (OSM's own Nominatim does
 * not). Limited to the Munich area. The typed text is sent to photon.komoot.io.
 */

export interface Place {
  /** "Leopoldstraße 50" or "Papa Benz" */
  label: string;
  /** "Leopoldstraße 50, 80802 München" style, for telling results apart */
  detail: string;
  lat: number;
  lon: number;
}

/** Munich and around, a little wider than the U-Bahn network: west, south, east, north */
export const SEARCH_BBOX = [11.36, 48.06, 11.79, 48.25] as const;
const API = 'https://photon.komoot.io/api/';

interface PhotonFeature {
  properties: {
    name?: string;
    street?: string;
    housenumber?: string;
    postcode?: string;
    city?: string;
    district?: string;
    locality?: string;
    osm_key?: string;
    osm_value?: string;
  };
  geometry: { coordinates: [number, number] };
}

/** Photon's GeoJSON -> places, without duplicates (the same label at the same spot) */
export function parsePhoton(json: { features?: PhotonFeature[] }): Place[] {
  const out: Place[] = [];
  for (const f of json.features ?? []) {
    const p = f.properties;
    const [lon, lat] = f.geometry.coordinates;
    const street = p.street ? `${p.street}${p.housenumber ? ` ${p.housenumber}` : ''}` : '';
    const label = p.name ?? street;
    if (!label) continue;
    const area = [p.postcode, p.city ?? p.district].filter(Boolean).join(' ');
    const detail = [p.name && street ? street : '', p.district ?? p.locality ?? '', area].filter(Boolean).join(', ');
    if (out.some((o) => o.label === label && Math.abs(o.lat - lat) < 0.0005 && Math.abs(o.lon - lon) < 0.0005)) continue;
    out.push({ label, detail, lat, lon });
  }
  return out;
}

export async function searchPlaces(query: string, signal?: AbortSignal, limit = 6): Promise<Place[]> {
  const u = new URL(API);
  u.searchParams.set('q', query);
  u.searchParams.set('limit', String(limit));
  u.searchParams.set('bbox', SEARCH_BBOX.join(','));
  // results near the centre first
  u.searchParams.set('lat', '48.1374');
  u.searchParams.set('lon', '11.5755');
  const r = await fetch(u, { signal });
  if (!r.ok) throw new Error(`place search: HTTP ${r.status}`);
  return parsePhoton((await r.json()) as { features?: PhotonFeature[] });
}
