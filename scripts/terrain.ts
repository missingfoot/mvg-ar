/**
 * Ground heights from the Bavarian digital terrain model DGM5 (5 m grid, bare earth: no buildings
 * or trees). © Bayerische Vermessungsverwaltung, www.geodaten.bayern.de, licence CC BY 4.0.
 *
 * Tiles are 1 km x 1 km in UTM zone 32 (EPSG:25832), named "{eastKm}_{northKm}", as zipped XYZ text
 * (cell centres, heights in metres above sea level, DHHN2016). We download the tiles within
 * BUFFER_M of the network, verify them against the official metalink SHA-256 sums, and cache
 * them in data/raw/dgm5/.
 *
 * Outputs:
 * - a full-resolution sampler for the pipeline (track vertices, stations, entrances)
 * - a 25 m client grid of the same tiles (data/build/terrain.bin + terrain.json) so the app can
 *   look up the ground under the user and under anything it draws
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { unzipSync } from 'fflate';
import { toUtm32 } from '../src/core/utm.ts';
import { TERRAIN_STEP, TERRAIN_OFFSET, TERRAIN_SCALE, type TerrainMeta } from '../src/core/terrain.ts';
import { USER_AGENT } from './lib/overpass.ts';

const METALINKS = [
  // Landeshauptstadt München, Landkreis München (Garching etc.)
  'https://geodaten.bayern.de/odd/a/dgm/dgm5xyz/meta/metalink/09162.meta4',
  'https://geodaten.bayern.de/odd/a/dgm/dgm5xyz/meta/metalink/09184.meta4',
];
const TILE_URLS = ['https://download1.bayernwolke.de/a/dgm/dgm5xyz/', 'https://download2.bayernwolke.de/a/dgm/dgm5xyz/'];
const CELLS = 200; // 5 m cells per 1 km tile side
const BUFFER_M = 700;

export interface TerrainSampler {
  /** ground height (m above sea level) at a WGS84 position; NaN outside the downloaded tiles */
  at(lat: number, lon: number): number;
  tiles: string[];
}

async function fetchRetry(url: string, tries = 3): Promise<Response> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
      if (r.ok) return r;
      last = new Error(`HTTP ${r.status}`);
    } catch (e) {
      last = e;
    }
    await new Promise((res) => setTimeout(res, 1000 * (i + 1)));
  }
  throw new Error(`${url}: ${last}`);
}

async function loadHashes(rawDir: string, refresh: boolean): Promise<Map<string, string>> {
  const hashes = new Map<string, string>();
  for (const url of METALINKS) {
    const cache = `${rawDir}/${url.split('/').pop()}`;
    let xml: string;
    if (!refresh && existsSync(cache)) xml = readFileSync(cache, 'utf8');
    else {
      xml = await (await fetchRetry(url)).text();
      writeFileSync(cache, xml);
    }
    for (const m of xml.matchAll(/<file name="([0-9]+_[0-9]+)\.zip">[\s\S]*?<hash type="sha-256">([0-9a-f]+)<\/hash>/g)) hashes.set(m[1], m[2]);
  }
  return hashes;
}

/** Tile keys within `buffer` metres of any of the points. */
export function tilesNear(points: { lat: number; lon: number }[], buffer = BUFFER_M): string[] {
  const keys = new Set<string>();
  for (const p of points) {
    const u = toUtm32(p.lat, p.lon);
    for (let e = Math.floor((u.e - buffer) / 1000); e <= Math.floor((u.e + buffer) / 1000); e++) {
      for (let n = Math.floor((u.n - buffer) / 1000); n <= Math.floor((u.n + buffer) / 1000); n++) keys.add(`${e}_${n}`);
    }
  }
  return [...keys].sort();
}

function parseTile(key: string, zip: Uint8Array): Float32Array {
  const files = unzipSync(zip);
  const name = Object.keys(files).find((f) => f.endsWith('.txt') || f.endsWith('.xyz'));
  if (!name) throw new Error(`tile ${key}: no XYZ file in zip`);
  const [e0, n0] = key.split('_').map((v) => Number(v) * 1000);
  const grid = new Float32Array(CELLS * CELLS).fill(NaN);
  const text = new TextDecoder().decode(files[name]);
  for (const line of text.split('\n')) {
    if (!line) continue;
    const [es, ns, hs] = line.trim().split(/\s+/);
    const i = Math.floor((Number(es) - e0) / 5);
    const j = Math.floor((Number(ns) - n0) / 5);
    if (i >= 0 && i < CELLS && j >= 0 && j < CELLS) grid[j * CELLS + i] = Number(hs);
  }
  return grid;
}

export async function buildTerrain(
  rawDir: string,
  buildDir: string,
  refresh: boolean,
  points: { lat: number; lon: number }[],
): Promise<{ sampler: TerrainSampler; warnings: string[] }> {
  const warnings: string[] = [];
  const dir = `${rawDir}/dgm5`;
  mkdirSync(dir, { recursive: true });
  const hashes = await loadHashes(rawDir, refresh);
  const keys = tilesNear(points);
  const grids = new Map<string, Float32Array>();
  let downloaded = 0;
  const queue = [...keys];
  const worker = async () => {
    for (let key = queue.shift(); key; key = queue.shift()) {
      const path = `${dir}/${key}.zip`;
      const want = hashes.get(key);
      let zip: Uint8Array | null = existsSync(path) ? new Uint8Array(readFileSync(path)) : null;
      const ok = (z: Uint8Array) => !want || createHash('sha256').update(z).digest('hex') === want;
      if (!zip || !ok(zip)) {
        zip = null;
        for (const base of TILE_URLS) {
          try {
            const z = new Uint8Array(await (await fetchRetry(base + key + '.zip')).arrayBuffer());
            if (!ok(z)) throw new Error('SHA-256 mismatch');
            zip = z;
            break;
          } catch (e) {
            warnings.push(`DGM5 tile ${key} from ${base}: ${(e as Error).message}`);
          }
        }
        if (!zip) continue;
        writeFileSync(path, zip);
        downloaded++;
      }
      if (!want) warnings.push(`DGM5 tile ${key} not in the metalinks used; no checksum`);
      grids.set(key, parseTile(key, zip));
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  console.log(`  DGM5: ${grids.size}/${keys.length} tiles (${downloaded} downloaded, rest cached)`);

  /** bilinear interpolation between cell centres, across tile borders */
  const cell = (ci: number, cj: number): number => {
    const key = `${Math.floor(ci / CELLS)}_${Math.floor(cj / CELLS)}`;
    const g = grids.get(key);
    if (!g) return NaN;
    return g[(((cj % CELLS) + CELLS) % CELLS) * CELLS + (((ci % CELLS) + CELLS) % CELLS)];
  };
  const atUtm = (e: number, n: number) => {
    const fx = (e - 2.5) / 5;
    const fy = (n - 2.5) / 5;
    const i = Math.floor(fx);
    const j = Math.floor(fy);
    const tx = fx - i;
    const ty = fy - j;
    const h00 = cell(i, j);
    const h10 = cell(i + 1, j);
    const h01 = cell(i, j + 1);
    const h11 = cell(i + 1, j + 1);
    const v = (1 - tx) * (1 - ty) * h00 + tx * (1 - ty) * h10 + (1 - tx) * ty * h01 + tx * ty * h11;
    if (!Number.isNaN(v)) return v;
    // at a missing neighbour, fall back to the nearest valid of the four
    for (const h of [h00, h10, h01, h11]) if (!Number.isNaN(h)) return h;
    return NaN;
  };
  const sampler: TerrainSampler = {
    at(lat, lon) {
      const u = toUtm32(lat, lon);
      return atUtm(u.e, u.n);
    },
    tiles: [...grids.keys()].sort(),
  };

  // client grid: same tiles at TERRAIN_STEP m (cell centres), Uint16 = (h - offset) / scale, 0 = no data
  const per = 1000 / TERRAIN_STEP;
  const buf = new Uint16Array(sampler.tiles.length * per * per);
  sampler.tiles.forEach((key, t) => {
    const [e0, n0] = key.split('_').map((v) => Number(v) * 1000);
    for (let j = 0; j < per; j++) {
      for (let i = 0; i < per; i++) {
        const h = atUtm(e0 + (i + 0.5) * TERRAIN_STEP, n0 + (j + 0.5) * TERRAIN_STEP);
        buf[t * per * per + j * per + i] = Number.isNaN(h) ? 0 : Math.max(1, Math.round((h - TERRAIN_OFFSET) / TERRAIN_SCALE));
      }
    }
  });
  writeFileSync(`${buildDir}/terrain.bin`, new Uint8Array(buf.buffer));
  const meta: TerrainMeta = {
    source: 'DGM5, © Bayerische Vermessungsverwaltung (www.geodaten.bayern.de), CC BY 4.0',
    crs: 'EPSG:25832',
    step: TERRAIN_STEP,
    offset: TERRAIN_OFFSET,
    scale: TERRAIN_SCALE,
    tiles: sampler.tiles,
  };
  writeFileSync(`${buildDir}/terrain.json`, JSON.stringify(meta) + '\n');
  console.log(`  client terrain grid: ${sampler.tiles.length} tiles at ${TERRAIN_STEP} m, ${(buf.byteLength / 1024).toFixed(0)} KB`);
  return { sampler, warnings };
}
