import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// overpass-api.de resets connections from some networks; mirrors are tried in order.
// Some mirrors answer HTTP 200 with an HTML error page, so the body must parse as JSON.
export const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

export const USER_AGENT = 'mvg-ar-prototype/0.1 (private non-commercial feasibility study)';

export interface OsmElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  tags?: Record<string, string>;
  lat?: number;
  lon?: number;
  nodes?: number[];
  geometry?: { lat: number; lon: number }[];
  members?: { type: 'node' | 'way' | 'relation'; ref: number; role: string }[];
}

export interface OverpassResult {
  osm3s?: { timestamp_osm_base?: string };
  elements: OsmElement[];
}

/** Run an Overpass query, caching the raw response at cachePath. Pass refresh=true to re-query. */
export async function overpass(query: string, cachePath: string, refresh = false): Promise<OverpassResult> {
  if (!refresh && existsSync(cachePath)) {
    return JSON.parse(readFileSync(cachePath, 'utf8')) as OverpassResult;
  }
  const errors: string[] = [];
  for (const url of OVERPASS_ENDPOINTS) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT },
        body: new URLSearchParams({ data: query }),
        signal: AbortSignal.timeout(180_000),
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      let json: OverpassResult;
      try {
        json = JSON.parse(text) as OverpassResult;
      } catch {
        throw new Error(`non-JSON response: ${text.slice(0, 120).replace(/\s+/g, ' ')}`);
      }
      if (!Array.isArray(json.elements) || json.elements.length === 0) throw new Error('empty result');
      mkdirSync(dirname(cachePath), { recursive: true });
      writeFileSync(cachePath, text);
      console.log(`  overpass: ${json.elements.length} elements from ${new URL(url).host} (OSM base ${json.osm3s?.timestamp_osm_base})`);
      return json;
    } catch (e) {
      errors.push(`${new URL(url).host}: ${(e as Error).message}`);
    }
  }
  throw new Error(`All Overpass endpoints failed:\n  ${errors.join('\n  ')}`);
}
