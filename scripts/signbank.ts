/**
 * U-Bahn sign photo bank (data/manual/signbank.json): ~1000 openly licensed photos, the ones with
 * a U sign in them labelled, for measuring and tuning the sign detector (src/core/signs.ts).
 *
 *   npx tsx scripts/signbank.ts fetch     download the photos into data/raw/signbank (not in git)
 *   npx tsx scripts/signbank.ts eval      how many signs the detector finds, and what else it finds
 *
 * eval runs every photo at 320 px wide (what the app looks at) and every labelled one also
 * washed out (overcast, haze, glare), dark (dusk) and at half size (twice as far away).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import jpeg from 'jpeg-js';
import { findSigns, type SignHit } from '../src/core/signs.ts';

const BANK = new URL('../data/manual/signbank.json', import.meta.url);
const DIR = new URL('../data/raw/signbank/', import.meta.url);
const UA = 'mvg-ar-prototype/0.1 (research; generic client)';
const WIDTH = 320;

type Kind = 'square' | 'wide' | 'cube' | 'letter' | 'close' | 'tiny';
interface Photo {
  id: string;
  url: string;
  page: string;
  by: string;
  license: string;
  title: string;
  ignore?: boolean;
  /** [centre x, centre y, width, height, kind] at 320 px wide */
  signs?: [number, number, number, number, Kind][];
}
const photos: Photo[] = JSON.parse(readFileSync(BANK, 'utf8')).photos;
const file = (p: Photo) => new URL(`${p.id}.jpg`, DIR);

/** a smaller copy to download: Flickr's 640 px size, Wikimedia's 640 px thumbnail */
function smallUrl(u: string): string {
  const flickr = u.match(/^(https:\/\/live\.staticflickr\.com\/.+?_[0-9a-f]+)(_[a-z])?\.jpg$/);
  if (flickr) return `${flickr[1]}_z.jpg`;
  const wm = u.match(/^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\/(\w\/\w\w)\/(.+)$/);
  if (wm) return `https://upload.wikimedia.org/wikipedia/commons/thumb/${wm[1]}/${wm[2]}/640px-${wm[2]}`;
  return u;
}

async function fetchAll() {
  mkdirSync(DIR, { recursive: true });
  let got = 0;
  let failed = 0;
  const todo = photos.filter((p) => !existsSync(file(p)));
  for (let i = 0; i < todo.length; i += 6) {
    await Promise.all(
      todo.slice(i, i + 6).map(async (p) => {
        for (let attempt = 0; attempt < 3; attempt++) {
          const res = await fetch(smallUrl(p.url), { headers: { 'User-Agent': UA } }).catch(() => null);
          if (res?.ok) {
            writeFileSync(file(p), Buffer.from(await res.arrayBuffer()));
            got++;
            return;
          }
          await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
        }
        failed++;
      }),
    );
  }
  console.log(`downloaded ${got}, failed ${failed}, already had ${photos.length - todo.length}`);
}

interface Frame {
  px: Uint8Array;
  w: number;
  h: number;
}

/** decode and scale to `width` wide (area average), RGB */
function load(p: Photo, width = WIDTH): Frame | null {
  if (!existsSync(file(p))) return null;
  let img: { width: number; height: number; data: Uint8Array };
  try {
    img = jpeg.decode(readFileSync(file(p)), { useTArray: true, formatAsRGBA: false, maxMemoryUsageInMB: 512 });
  } catch {
    return null;
  }
  return scale({ px: img.data, w: img.width, h: img.height }, width / img.width);
}

function scale(f: Frame, s: number): Frame {
  const w = Math.max(1, Math.round(f.w * s));
  const h = Math.max(1, Math.round(f.h * s));
  const px = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y / s);
    const y1 = Math.max(y0 + 1, Math.min(f.h, Math.floor((y + 1) / s)));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x / s);
      const x1 = Math.max(x0 + 1, Math.min(f.w, Math.floor((x + 1) / s)));
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = y0; yy < y1; yy++)
        for (let xx = x0; xx < x1; xx++) {
          const q = (yy * f.w + xx) * 3;
          r += f.px[q];
          g += f.px[q + 1];
          b += f.px[q + 2];
          n++;
        }
      const o = (y * w + x) * 3;
      px[o] = r / n;
      px[o + 1] = g / n;
      px[o + 2] = b / n;
    }
  }
  return { px, w, h };
}

/** variants a phone camera also sees */
const VARIANTS: Record<string, { s: number; map: (v: number) => number }> = {
  original: { s: 1, map: (v) => v },
  // overcast or hazy: colours pulled 45 % towards a light grey
  washed: { s: 1, map: (v) => v * 0.55 + 190 * 0.45 },
  // dusk, or exposed for a bright sky
  dark: { s: 1, map: (v) => v * 0.45 },
  // twice as far away
  half: { s: 0.5, map: (v) => v },
};

function variant(f: Frame, name: string): Frame {
  const v = VARIANTS[name];
  const g = v.s === 1 ? { ...f, px: Uint8Array.from(f.px) } : scale(f, v.s);
  for (let i = 0; i < g.px.length; i++) g.px[i] = Math.max(0, Math.min(255, v.map(g.px[i])));
  return g;
}

const inside = (q: SignHit, b: [number, number, number, number, Kind], pad: number, s: number) =>
  Math.abs(q.x - b[0] * s) <= (b[2] / 2) * s + pad && Math.abs(q.y - b[1] * s) <= (b[3] / 2) * s + pad;

function evaluate() {
  const found: Record<string, Record<string, [number, number]>> = {};
  const missed: string[] = [];
  const fpBy: [string, number][] = [];
  let fp = 0;
  let fpPhotos = 0;
  let n = 0;
  let ms = 0;
  for (const p of photos) {
    if (p.ignore) continue;
    const f = load(p);
    if (!f) continue;
    n++;
    for (const name of p.signs ? Object.keys(VARIANTS) : ['original']) {
      const g = variant(f, name);
      const s = VARIANTS[name].s;
      const t0 = performance.now();
      const hits = findSigns(g.px, g.w, g.h, 3);
      if (name === 'original') ms += performance.now() - t0;
      const explained = new Set<number>();
      for (const b of p.signs ?? []) {
        const kind = b[4];
        // a sign too small to matter at this size isn't counted
        if (Math.min(b[2], b[3]) * s < 6) continue;
        found[name] ??= {};
        found[name][kind] ??= [0, 0];
        found[name][kind][1]++;
        const j = hits.findIndex((q) => inside(q, b, 2, s));
        if (j >= 0) found[name][kind][0]++;
        else if (name === 'original') missed.push(`${p.id.slice(0, 8)}:${kind}`);
        // hits on the same sign (part of it, the panel below it) don't count against it
        hits.forEach((q, m) => {
          if (Math.abs(q.x - b[0] * s) <= (b[2] / 2) * s + 4 && q.y >= (b[1] - b[3] / 2) * s - 4 && q.y <= (b[1] + b[3] * 1.5) * s + 4)
            explained.add(m);
        });
      }
      if (name !== 'original') continue;
      const extra = hits.length - explained.size;
      if (extra) {
        fp += extra;
        fpPhotos++;
        fpBy.push([p.id.slice(0, 8), extra]);
      }
    }
  }
  console.log(`${n} photos, ${(ms / n).toFixed(1)} ms each at ${WIDTH} px`);
  for (const [name, kinds] of Object.entries(found)) {
    const all = Object.values(kinds).reduce((a, [x, y]) => [a[0] + x, a[1] + y], [0, 0]);
    console.log(
      `found ${name.padEnd(8)} ${String(all[0]).padStart(3)}/${all[1]}  ` +
        Object.entries(kinds)
          .map(([k, [x, y]]) => `${k} ${x}/${y}`)
          .join('  '),
    );
  }
  console.log(`false hits: ${fp} on ${fpPhotos} photos`);
  if (process.argv.includes('-v')) {
    console.log('missed', missed.join(' '));
    console.log('false', fpBy.sort((a, b) => b[1] - a[1]).map(([k, c]) => `${k}×${c}`).join(' '));
  }
}

const cmd = process.argv[2];
if (cmd === 'fetch') await fetchAll();
else if (cmd === 'eval') evaluate();
else console.log('usage: tsx scripts/signbank.ts fetch|eval [-v]');
