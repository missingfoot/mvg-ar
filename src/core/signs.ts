/**
 * Finding U-Bahn signs in a camera frame: a blue square with a white "U". Pure (works on RGBA or
 * RGB pixels).
 *
 * The blue is MVG's sign blue (hue ~205-215°). In the camera it's often washed out: on an overcast
 * day at ~40 m, 20-40 % saturation (measured on a photo at Alte Heide). Grey façades and sky are
 * under ~15 %, so "blue hue, a little saturation" separates them. A candidate must be a blue blob
 * that is roughly square, not solid (the white letter sits inside it), with white pixels in its
 * middle. That also matches other blue square signs with a white symbol (parking "P"), which is
 * why matches are only used near an entrance the map says is there (see main.ts).
 */

export interface SignHit {
  /** centre and size in frame pixels */
  x: number;
  y: number;
  w: number;
  h: number;
  /** 0..1, higher = more sign-like */
  score: number;
}

const isBlue = (r: number, g: number, b: number) => {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max !== b || max < 56) return false; // blue must lead; not too dark
  const s = (max - min) / max;
  if (s < 0.2) return false;
  // hue between ~195° and ~232°: green a little below blue, red well below
  const hue = 240 - (60 * (g - r)) / (max - min);
  return hue >= 195 && hue <= 232;
};
const isWhite = (r: number, g: number, b: number) => {
  const max = Math.max(r, g, b);
  return max >= 165 && max - Math.min(r, g, b) <= 0.22 * max;
};

/**
 * @param px pixels, row by row
 * @param channels 4 (RGBA, from a canvas) or 3 (RGB)
 * @param minSize smallest sign side, px
 */
export function findSigns(px: Uint8Array | Uint8ClampedArray, width: number, height: number, channels = 4, minSize = 5): SignHit[] {
  const n = width * height;
  const mask = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += channels) if (isBlue(px[p], px[p + 1], px[p + 2])) mask[i] = 1;
  // connected blobs (4-neighbour flood fill)
  const label = new Int32Array(n).fill(-1);
  const stack: number[] = [];
  const out: SignHit[] = [];
  let id = 0;
  for (let i = 0; i < n; i++) {
    if (!mask[i] || label[i] >= 0) continue;
    let x0 = width, y0 = height, x1 = -1, y1 = -1;
    label[i] = id;
    stack.push(i);
    while (stack.length) {
      const j = stack.pop()!;
      const x = j % width;
      const y = (j - x) / width;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (const k of [x > 0 ? j - 1 : -1, x < width - 1 ? j + 1 : -1, y > 0 ? j - width : -1, y < height - 1 ? j + width : -1]) {
        if (k >= 0 && mask[k] && label[k] < 0) {
          label[k] = id;
          stack.push(k);
        }
      }
    }
    const blob = id++;
    const w = x1 - x0 + 1;
    if (w < minSize || y1 - y0 + 1 < minSize) continue;
    // a sign often sits above another blue panel (stairs, lift) or on a blue post, which makes the
    // blob tall: then judge the square at its top
    if (w / (y1 - y0 + 1) < 0.6) y1 = Math.min(y1, y0 + w - 1);
    const hit = judge(px, width, channels, label, blob, x0, y0, x1, y1);
    if (hit) out.push(hit);
  }
  return out.sort((a, b) => b.score - a.score);
}

/** score the box x0..x1, y0..y1 as a sign made of blob `blob`, or null */
function judge(
  px: Uint8Array | Uint8ClampedArray,
  width: number,
  channels: number,
  label: Int32Array,
  blob: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): SignHit | null {
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const aspect = w / h;
  if (aspect < 0.6 || aspect > 1.7) return null;
  let count = 0;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (label[y * width + x] === blob) count++;
  const fill = count / (w * h);
  if (fill < 0.3 || fill > 0.92) return null;
  // white letter in the middle (inner 60 % of the box)
  let white = 0;
  let inner = 0;
  for (let y = y0 + Math.floor(h * 0.2); y <= y1 - Math.floor(h * 0.2); y++) {
    for (let x = x0 + Math.floor(w * 0.2); x <= x1 - Math.floor(w * 0.2); x++) {
      inner++;
      const p = (y * width + x) * channels;
      if (isWhite(px[p], px[p + 1], px[p + 2])) white++;
    }
  }
  const whiteFrac = inner ? white / inner : 0;
  if (whiteFrac < 0.12) return null;
  // best: square, about 60 % blue, a good share of white inside
  const score = Math.max(0, 1 - Math.abs(Math.log(aspect)) * 1.5) * Math.min(1, whiteFrac / 0.3) * (1 - Math.abs(fill - 0.6));
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, w, h, score };
}
