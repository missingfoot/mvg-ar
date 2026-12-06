/**
 * Finding U-Bahn signs in a camera frame: a blue square with a white "U". Pure (works on RGBA or
 * RGB pixels).
 *
 * 1. Blue pixels: blue the strongest channel, hue ~190-235°, some saturation. In the camera the
 *    sign is often washed out (20-40 % saturation on an overcast day at Alte Heide) or dark (dusk),
 *    so the thresholds are loose. Grey façades and sky mostly fail the saturation test.
 * 2. Connected blobs of blue pixels, roughly square. A sign above another blue panel (stairs, lift)
 *    or on a blue post makes a tall blob: then the square at its top is tried.
 * 3. The letter: inside the box, "light" pixels (clearly brighter and greyer than the sign's own
 *    blue, so it works in the dark and in haze) must make a U: light down the left and right and
 *    along the bottom, blue in the top middle. That's what tells it from blue cars, jeans, sky
 *    between branches and other blue signs.
 *
 * Tuned on the photo bank (data/manual/signbank.json, `npx tsx scripts/signbank.ts eval`).
 * Other blue square signs with a white U-ish symbol can still match, which is why the app only
 * uses a match near an entrance the map says is there.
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

export interface SignParams {
  /** blue: least saturation, least brightness (0-255), hue range */
  minSat: number;
  minVal: number;
  hueLo: number;
  hueHi: number;
  /** smallest sign side, px */
  minSize: number;
  /** box shape and how much of it is blue */
  minAspect: number;
  maxAspect: number;
  minFill: number;
  maxFill: number;
  /** light: this far from the blue's brightness towards the brightest pixel in the box (0-1) */
  lightStep: number;
  /** the U's strokes: at least this share light; the hole: at most `holeRatio` of that */
  minStroke: number;
  holeRatio: number;
  minScore: number;
  /** signs smaller than this (px) are judged without the notch; their border must be this blue */
  smallSize: number;
  smallEdge: number;
  /** letter path: light = saturation at most this, brightness at least `lightMin` */
  lightSat: number;
  lightMin: number;
  /** blue share wanted in the U's notch and in the ring around the letter */
  notchBlue: number;
  ringBlue: number;
  /** which paths to run (for measuring) */
  useBlob: boolean;
  useLetter: boolean;
}

export const SIGN_PARAMS: SignParams = {
  minSat: 0.2,
  minVal: 30,
  hueLo: 190,
  hueHi: 235,
  minSize: 7,
  minAspect: 0.6,
  maxAspect: 1.7,
  minFill: 0.3,
  maxFill: 0.92,
  lightStep: 0.4,
  minStroke: 0.4,
  holeRatio: 0.4,
  minScore: 0,
  smallSize: 14,
  smallEdge: 0.7,
  lightSat: 0.3,
  lightMin: 50,
  notchBlue: 0.5,
  ringBlue: 0.4,
  useBlob: true,
  useLetter: true,
};

/**
 * @param px pixels, row by row
 * @param channels 4 (RGBA, from a canvas) or 3 (RGB)
 */
export function findSigns(
  px: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  channels = 4,
  params: Partial<SignParams> = {},
): SignHit[] {
  const P = { ...SIGN_PARAMS, ...params };
  const n = width * height;
  const mask = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += channels) {
    const r = px[p], g = px[p + 1], b = px[p + 2];
    if (b < r || b < g || b < P.minVal) continue; // blue must lead; not too dark
    const min = r < g ? r : g;
    if (b - min < P.minSat * b) continue;
    // hue between hueLo and hueHi (blue = 240, cyan = 180)
    const hue = 240 - (60 * (g - r)) / (b - min);
    if (hue >= P.hueLo && hue <= P.hueHi) mask[i] = 1;
  }
  const out: SignHit[] = [];
  if (P.useBlob) blobPath(px, width, height, channels, mask, P, out);
  // the letter both ways: bluish white counted as light (lit signs, whose white looks blue), and
  // only what isn't blue (faded signs, whose blue looks greyish)
  if (P.useLetter) for (const strict of [false, true]) letterPath(px, width, height, channels, mask, P, strict, out);
  // one hit per sign: drop any whose centre is inside a better one
  out.sort((a, b) => b.score - a.score);
  const kept: SignHit[] = [];
  for (const h of out) if (!kept.some((k) => Math.abs(k.x - h.x) < k.w / 2 && Math.abs(k.y - h.y) < k.h / 2)) kept.push(h);
  return kept;
}

/** connected components of `mask` (4-neighbour); calls `each(id, x0, y0, x1, y1, count)` */
function components(
  mask: Uint8Array,
  width: number,
  height: number,
  label: Int32Array,
  each: (id: number, x0: number, y0: number, x1: number, y1: number, count: number) => void,
) {
  const n = width * height;
  const stack: number[] = [];
  let id = 0;
  for (let i = 0; i < n; i++) {
    if (!mask[i] || label[i] >= 0) continue;
    let x0 = width, y0 = height, x1 = -1, y1 = -1, count = 0;
    label[i] = id;
    stack.push(i);
    while (stack.length) {
      const j = stack.pop()!;
      const x = j % width;
      const y = (j - x) / width;
      count++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (x > 0 && mask[j - 1] && label[j - 1] < 0) (label[j - 1] = id), stack.push(j - 1);
      if (x < width - 1 && mask[j + 1] && label[j + 1] < 0) (label[j + 1] = id), stack.push(j + 1);
      if (y > 0 && mask[j - width] && label[j - width] < 0) (label[j - width] = id), stack.push(j - width);
      if (y < height - 1 && mask[j + width] && label[j + width] < 0) (label[j + width] = id), stack.push(j + width);
    }
    each(id++, x0, y0, x1, y1, count);
  }
}

/** blue blobs that look like a sign */
function blobPath(
  px: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  channels: number,
  mask: Uint8Array,
  P: SignParams,
  out: SignHit[],
) {
  const label = new Int32Array(width * height).fill(-1);
  components(mask, width, height, label, (blob, x0, y0, x1, y1) => {
    const w = x1 - x0 + 1;
    if (w < P.minSize || y1 - y0 + 1 < P.minSize) return;
    // a sign often sits above another blue panel (stairs, lift) or on a blue post, which makes the
    // blob tall: then judge the square at its top
    if (w / (y1 - y0 + 1) < P.minAspect) y1 = Math.min(y1, y0 + w - 1);
    const hit = judge(px, width, channels, label, blob, x0, y0, x1, y1, P);
    if (hit) out.push(hit);
  });
}

/**
 * Light blobs shaped like a U with blue in the notch and blue around: finds signs whose blue
 * runs into blue sky or a blue wall, or whose frame is too faint to hold the blue together.
 */
function letterPath(
  px: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  channels: number,
  blue: Uint8Array,
  P: SignParams,
  strict: boolean,
  out: SignHit[],
) {
  const n = width * height;
  const light = new Uint8Array(n);
  const val = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += channels) {
    const r = px[p], g = px[p + 1], b = px[p + 2];
    const max = r > g ? (r > b ? r : b) : g > b ? g : b;
    const min = r < g ? (r < b ? r : b) : g < b ? g : b;
    val[i] = max;
    if (!(strict && blue[i]) && max >= P.lightMin && max - min <= P.lightSat * max) light[i] = 1;
  }
  const label = new Int32Array(n).fill(-1);
  const minLetter = Math.max(3, Math.round(P.minSize * 0.5));
  components(light, width, height, label, (id, x0, y0, x1, y1, count) => {
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    if (w < minLetter || h < minLetter || w > width / 2 || h > height / 2) return;
    const aspect = w / h;
    if (aspect < 0.45 || aspect > 1.6) return;
    const fill = count / (w * h);
    if (fill < 0.3 || fill > 0.8) return;
    // shape on a 3×3 grid of the letter's box: the notch (top two middle cells) empty and blue,
    // the bottom row and both sides full
    const cell = new Float32Array(9), cellN = new Float32Array(9);
    let notch = 0, notchBlue = 0;
    for (let y = y0; y <= y1; y++) {
      const cy = Math.min(2, Math.floor(((y - y0 + 0.5) / h) * 3));
      for (let x = x0; x <= x1; x++) {
        const cx = Math.min(2, Math.floor(((x - x0 + 0.5) / w) * 3));
        const j = y * width + x;
        const on = label[j] === id ? 1 : 0;
        cell[cy * 3 + cx] += on;
        cellN[cy * 3 + cx]++;
        if (cx === 1 && cy < 2 && !on) {
          notch++;
          notchBlue += blue[j];
        }
      }
    }
    for (let c = 0; c < 9; c++) cell[c] /= cellN[c] || 1;
    const hole = (cell[1] + cell[4]) / 2;
    const left = (cell[0] + cell[3] + cell[6]) / 3;
    const right = (cell[2] + cell[5] + cell[8]) / 3;
    const bottom = cell[7];
    if (hole > 0.35 || left < 0.45 || right < 0.45 || bottom < 0.4) return;
    if (!notch || notchBlue / notch < P.notchBlue) return;
    // a ring of blue around the letter (the sign's field), brighter letter than field
    const m = Math.max(1, Math.round(0.3 * Math.max(w, h)));
    let ring = 0, ringBlue = 0, ringV = 0, letterV = 0, letterN = 0;
    for (let y = Math.max(0, y0 - m); y <= Math.min(height - 1, y1 + m); y++)
      for (let x = Math.max(0, x0 - m); x <= Math.min(width - 1, x1 + m); x++) {
        const j = y * width + x;
        if (x >= x0 && x <= x1 && y >= y0 && y <= y1) {
          if (label[j] === id) (letterV += val[j]), letterN++;
          continue;
        }
        ring++;
        if (blue[j]) (ringBlue++, (ringV += val[j]));
      }
    if (!ring || ringBlue / ring < P.ringBlue) return;
    if (letterV / letterN < ringV / ringBlue + 0.15 * (255 - ringV / ringBlue)) return;
    const side = Math.max(w, h) + 2 * m;
    const shape = Math.min(left, right, bottom) * (1 - hole);
    const score = Math.min(1, shape * (ringBlue / ring) * 1.6);
    if (score < P.minScore) return;
    out.push({ x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: side, h: side, score });
  });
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
  P: SignParams,
): SignHit | null {
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const aspect = w / h;
  if (aspect < P.minAspect || aspect > P.maxAspect) return null;
  // the blue: how much of the box, and how bright it is
  let count = 0;
  let blueV = 0;
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++)
      if (label[y * width + x] === blob) {
        count++;
        blueV += px[(y * width + x) * channels + 2];
      }
  const fill = count / (w * h);
  if (fill < P.minFill || fill > P.maxFill) return null;
  blueV /= count;
  // light: clearly brighter than the blue (part way to the brightest pixel in the box, so it
  // works at dusk and in haze), and greyer: the letter is white, or what's left of it
  let top = 0;
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const p = (y * width + x) * channels;
      const v = Math.max(px[p], px[p + 1], px[p + 2]);
      if (v > top) top = v;
    }
  if (top < blueV * 1.1) return null;
  const lightV = blueV + P.lightStep * (top - blueV);
  const isLight = (j: number) => {
    const p = j * channels;
    const max = Math.max(px[p], px[p + 1], px[p + 2]);
    return max >= lightV && max - Math.min(px[p], px[p + 1], px[p + 2]) <= 0.35 * max;
  };
  // the letter in a 3×3 grid over the middle 60 % of the box: strokes left, right and bottom,
  // the hole in the top two middle cells
  const cells = new Float32Array(9);
  const cellN = new Float32Array(9);
  const ix0 = x0 + w * 0.2, iw = w * 0.6;
  const iy0 = y0 + h * 0.2, ih = h * 0.6;
  for (let y = Math.floor(iy0); y < Math.ceil(iy0 + ih); y++) {
    const cy = Math.min(2, Math.max(0, Math.floor(((y + 0.5 - iy0) / ih) * 3)));
    for (let x = Math.floor(ix0); x < Math.ceil(ix0 + iw); x++) {
      const cx = Math.min(2, Math.max(0, Math.floor(((x + 0.5 - ix0) / iw) * 3)));
      const light = isLight(y * width + x) ? 1 : 0;
      cells[cy * 3 + cx] += light;
      cellN[cy * 3 + cx]++;
    }
  }
  for (let c = 0; c < 9; c++) cells[c] = cellN[c] ? cells[c] / cellN[c] : 0;
  const stroke = (cells[0] + cells[3] + cells[6] + cells[2] + cells[5] + cells[8] + cells[7]) / 7;
  const sides = Math.min(cells[0] + cells[3], cells[2] + cells[5]) / 2;
  const hole = (cells[1] + cells[4]) / 2;
  if (stroke < P.minStroke || sides < P.minStroke * 0.7) return null;
  // the notch: blurs shut on a small sign (under `smallSize`), so there the letter must instead be
  // enclosed: the box's border nearly all the sign's blue
  const small = Math.max(w, h) < P.smallSize;
  if (!small) {
    if (hole > stroke * P.holeRatio) return null;
  } else {
    let edge = 0, edgeBlue = 0, edgeLight = 0;
    const at = (x: number, y: number) => {
      edge++;
      const j = y * width + x;
      if (label[j] === blob) edgeBlue++;
      else if (isLight(j)) edgeLight++;
    };
    // one pixel in from the box: its outermost rows and columns catch only the tips of a rounded
    // or blurred sign
    for (let x = x0 + 1; x < x1; x++) at(x, y0 + 1), at(x, y1 - 1);
    for (let y = y0 + 2; y < y1 - 1; y++) at(x0 + 1, y), at(x1 - 1, y);
    if (edgeBlue < P.smallEdge * edge || edgeLight > 0.1 * edge) return null;
  }
  // best: square, a clear U, a clean hole
  const score = Math.max(0, 1 - Math.abs(Math.log(aspect)) * 1.5) * Math.min(1, stroke / 0.6) * (small ? 0.7 : 1 - hole / stroke);
  if (score < P.minScore) return null;
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, w, h, score };
}
