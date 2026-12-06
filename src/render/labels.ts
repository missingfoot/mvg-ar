/**
 * Canvas-drawn signs and labels as three.js sprites (always face the camera).
 *
 * - U-Bahn sign: the standard German U-Bahn pictogram, a white "U" on a blue square, as used on
 *   Munich's station entrance poles.
 * - Lift sign: blue square with an up/down lift pictogram.
 * - Train labels and line badges. (Departure boards are HTML: src/ar/boards.ts.)
 *
 * Sprites are kept readable at any distance by `keepScreenSize` (world size grows with distance,
 * with a floor so near objects keep their real size).
 */
import * as THREE from 'three';

/** U-Bahn blue used on Munich U-Bahn signs (approximate sRGB). */
export const UBAHN_BLUE = '#0065ae';
const FONT = '-apple-system, BlinkMacSystemFont, "Helvetica Neue", Helvetica, Arial, sans-serif';

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return { c, ctx: c.getContext('2d')! };
}

function spriteFrom(c: HTMLCanvasElement, opts: { depthTest?: boolean } = {}) {
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: opts.depthTest ?? false, depthWrite: false });
  const s = new THREE.Sprite(mat);
  s.renderOrder = 10;
  return s;
}

function fit(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t}…`;
}

let uTex: THREE.CanvasTexture | null = null;
let liftTex: THREE.CanvasTexture | null = null;

/** The blue "U" sign (shared texture). */
export function uSign(): THREE.Sprite {
  if (!uTex) {
    const { c, ctx } = canvas(128, 128);
    ctx.fillStyle = '#ffffff';
    roundRect(ctx, 2, 2, 124, 124, 16);
    ctx.fill();
    ctx.fillStyle = UBAHN_BLUE;
    roundRect(ctx, 8, 8, 112, 112, 12);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = `bold 92px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('U', 64, 70);
    uTex = new THREE.CanvasTexture(c);
    uTex.colorSpace = THREE.SRGBColorSpace;
  }
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: uTex, transparent: true, depthTest: false, depthWrite: false }));
  s.renderOrder = 10;
  return s;
}

/** Lift sign: blue square, white lift car with up/down arrows (shared texture). */
export function liftSign(): THREE.Sprite {
  if (!liftTex) {
    const { c, ctx } = canvas(128, 128);
    ctx.fillStyle = '#ffffff';
    roundRect(ctx, 2, 2, 124, 124, 16);
    ctx.fill();
    ctx.fillStyle = UBAHN_BLUE;
    roundRect(ctx, 8, 8, 112, 112, 12);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 7;
    roundRect(ctx, 44, 30, 54, 70, 6);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    const tri = (x: number, y: number, up: boolean) => {
      ctx.beginPath();
      ctx.moveTo(x - 11, y + (up ? 9 : -9));
      ctx.lineTo(x + 11, y + (up ? 9 : -9));
      ctx.lineTo(x, y + (up ? -9 : 9));
      ctx.closePath();
      ctx.fill();
    };
    tri(26, 50, true);
    tri(26, 80, false);
    // person in the car
    ctx.beginPath();
    ctx.arc(71, 48, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(64, 58, 14, 30);
    liftTex = new THREE.CanvasTexture(c);
    liftTex.colorSpace = THREE.SRGBColorSpace;
  }
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: liftTex, transparent: true, depthTest: false, depthWrite: false }));
  s.renderOrder = 10;
  return s;
}

/** Small white text plate (entrance name), anchored at its top centre. */
export function textPlate(lines: { text: string; colour?: string; bold?: boolean }[]): { sprite: THREE.Sprite; aspect: number } {
  const W = 384;
  const LH = 44;
  const { c, ctx } = canvas(W, lines.length * LH + 16);
  ctx.fillStyle = 'rgba(255,255,255,0.94)';
  roundRect(ctx, 2, 2, W - 4, c.height - 4, 12);
  ctx.fill();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach((l, i) => {
    ctx.font = `${l.bold ? 'bold ' : ''}32px ${FONT}`;
    ctx.fillStyle = l.colour ?? '#10141c';
    ctx.fillText(fit(ctx, l.text, W - 24), W / 2, 8 + LH * i + LH / 2);
  });
  const sprite = spriteFrom(c);
  sprite.center.set(0.5, 1);
  return { sprite, aspect: c.width / c.height };
}

/** Train label: line badge + destination, with "live" or "scheduled". Anchored bottom centre. */
export function trainLabel(line: string, colour: string, headsign: string, live: boolean): { sprite: THREE.Sprite; aspect: number } {
  const W = 512;
  const H = 72;
  const { c, ctx } = canvas(W, H);
  ctx.fillStyle = 'rgba(16,20,28,0.88)';
  roundRect(ctx, 2, 2, W - 4, H - 4, 14);
  ctx.fill();
  ctx.fillStyle = colour;
  roundRect(ctx, 10, 10, 80, H - 20, 8);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = `bold 34px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(line, 50, H / 2 + 1);
  ctx.textAlign = 'left';
  const tag = live ? 'live' : 'scheduled';
  ctx.font = `bold 22px ${FONT}`;
  const tagW = ctx.measureText(tag).width + 18;
  ctx.font = `bold 32px ${FONT}`;
  ctx.fillText(fit(ctx, `→ ${headsign}`, W - 120 - tagW), 104, H / 2 + 1);
  ctx.fillStyle = live ? '#2ecc71' : '#8a94a8';
  ctx.font = `bold 22px ${FONT}`;
  ctx.textAlign = 'right';
  ctx.fillText(tag, W - 16, H / 2 + 1);
  const sprite = spriteFrom(c);
  sprite.center.set(0.5, 0);
  return { sprite, aspect: W / H };
}

/** "80 m", "450 m", "1.2 km" (rounded to 10 m under 1 km). */
/**
 * Line badge texture ("U3" in white on the line colour, white rim so it also reads on the yellow
 * train body), for decals on the trains. Same look as the badges on the station boards.
 */
export function lineBadgeTexture(line: string, colour: string): THREE.CanvasTexture {
  const W = 256;
  const H = 160;
  const { c, ctx } = canvas(W, H);
  ctx.fillStyle = '#ffffff';
  roundRect(ctx, 2, 2, W - 4, H - 4, 26);
  ctx.fill();
  ctx.fillStyle = colour;
  roundRect(ctx, 12, 12, W - 24, H - 24, 18);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = `bold 96px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(line, W / 2, H / 2 + 4);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export function formatDistance(m: number): string {
  if (m < 1000) return `${Math.max(10, Math.round(m / 10) * 10)} m`;
  return `${(m / 1000).toFixed(1)} km`;
}


/**
 * Scale a sprite so it stays readable: `fraction` of the view height at distance d, but never
 * smaller than `minHeight` metres (so close-up things keep a sensible real size).
 */
export function keepScreenSize(
  sprite: THREE.Sprite,
  aspect: number,
  distance: number,
  vFovDeg: number,
  fraction: number,
  minHeight: number,
) {
  const viewH = 2 * distance * Math.tan(THREE.MathUtils.degToRad(vFovDeg / 2));
  const h = Math.max(minHeight, viewH * fraction);
  sprite.scale.set(h * aspect, h, 1);
}
