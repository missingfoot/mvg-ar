/**
 * Canvas-drawn signs and labels as three.js sprites (always face the camera).
 *
 * - U-Bahn sign: the standard German U-Bahn pictogram, a white "U" on a blue square, as used on
 *   Munich's station entrance poles.
 * - Lift sign: blue square with an up/down lift pictogram.
 * - Countdown board per station, train labels.
 *
 * Sprites are kept readable at any distance by `keepScreenSize` (world size grows with distance,
 * with a floor so near objects keep their real size).
 */
import * as THREE from 'three';
import { countdown, type Arrival, type ArrivalGroup } from '../core/trains.ts';
import { joinLines, sharedPlatforms, type ArrivalInfo } from '../core/route.ts';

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

/** Floating countdown board for one station; call `draw` once a second. Anchored at the bottom centre of its content. */
export class StationBoard {
  readonly sprite: THREE.Sprite;
  readonly aspect: number;
  private ctx: CanvasRenderingContext2D;
  private tex: THREE.CanvasTexture;
  private last = '';
  /** height of the drawn part of the canvas, px */
  drawnHeight = 0;
  static readonly W = 512;
  static readonly H = 960;

  constructor(
    readonly stationId: string,
    readonly name: string,
    private colourOf: (line: string) => string,
    private describe?: (a: Arrival, hereName: string) => ArrivalInfo,
  ) {
    const { c, ctx } = canvas(StationBoard.W, StationBoard.H);
    this.ctx = ctx;
    this.sprite = spriteFrom(c);
    this.tex = (this.sprite.material as THREE.SpriteMaterial).map as THREE.CanvasTexture;
    this.sprite.center.set(0.5, 0);
    this.aspect = StationBoard.W / StationBoard.H;
  }

  draw(groups: ArrivalGroup[], now: number, distanceM?: number, nearest = false) {
    const rows = groups.slice(0, 8).map((g) => {
      const [a, b] = g.arrivals;
      const info = a && this.describe ? this.describe(a, this.name) : null;
      return {
        line: g.line,
        headsign: a?.headsign ?? '',
        first: a ? countdown(a, now) : '–',
        second: b ? countdown(b, now) : '',
        live: !!a?.isLive,
        sub: info ? [info.nextStop && `next: ${info.nextStop}`, info.centre].filter(Boolean).join(' · ') : '',
        short: info?.shortOf ? `ends here, not at ${info.shortOf}` : '',
      };
    });
    const shared = sharedPlatforms(groups);
    const dist = distanceM === undefined ? '' : formatDistance(distanceM);
    const key = `${this.name}|${dist}|${nearest}|${JSON.stringify(rows)}|${JSON.stringify(shared)}`;
    if (key === this.last) return;
    this.last = key;

    const { ctx } = this;
    const W = StationBoard.W;
    const HEAD = 64;
    const ROW = 72; // two lines; a short-trip warning adds a third
    const EXTRA = 26;
    const NOTE = 62;
    // the then-time sits next to the next-stop line if both fit, else on a third line with the
    // short-trip warning
    const tailOf = (r: (typeof rows)[number]) => [r.live && 'live', r.second && `then ${r.second}`].filter(Boolean).join(' · ');
    ctx.font = `20px ${FONT}`;
    const tailDown = rows.map((r) => {
      const t = tailOf(r);
      return !!t && !!r.sub && ctx.measureText(r.sub).width + ctx.measureText(t).width + 14 > W - 110;
    });
    const rowY: number[] = [];
    let yy = HEAD;
    rows.forEach((r, i) => {
      rowY.push(yy);
      yy += ROW + (r.short || tailDown[i] ? EXTRA : 0);
    });
    const FOOT = (rows.length ? 0 : 50) + shared.length * NOTE;
    const h = Math.min(StationBoard.H, yy + FOOT + 12);
    this.drawnHeight = h;
    const y0 = 0; // drawn from the top; the sprite is anchored at the bottom of the drawn part
    this.sprite.center.set(0.5, 1 - h / StationBoard.H);
    ctx.clearRect(0, 0, W, StationBoard.H);
    ctx.fillStyle = 'rgba(16,20,28,0.9)';
    roundRect(ctx, 2, y0 + 2, W - 4, h - 4, 18);
    ctx.fill();
    // header: U sign + station name
    ctx.fillStyle = UBAHN_BLUE;
    roundRect(ctx, 14, y0 + 12, 40, 40, 7);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = `bold 32px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('U', 34, y0 + 34);
    ctx.textAlign = 'left';
    ctx.font = `bold 28px ${FONT}`;
    const distW = dist ? ctx.measureText(dist).width + 24 : 0;
    ctx.font = `bold 32px ${FONT}`;
    ctx.fillText(fit(ctx, this.name, W - 90 - distW), 66, y0 + 33);
    if (dist) {
      ctx.textAlign = 'right';
      ctx.font = `bold 28px ${FONT}`;
      ctx.fillStyle = nearest ? '#2ecc71' : '#9aa4b8';
      ctx.fillText(dist, W - 20, y0 + 34);
      ctx.textAlign = 'left';
    }
    // rows: destination + countdown / next stop + direction hint, then-time / short-trip warning.
    // Times are scheduled unless marked live (the corner badge says which mode the app is in).
    rows.forEach((r, i) => {
      const y = y0 + rowY[i];
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fillRect(12, y, W - 24, 1);
      ctx.fillStyle = this.colourOf(r.line);
      roundRect(ctx, 14, y + 12, 64, 42, 7);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = `bold 28px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText(r.line, 46, y + 34);
      // countdown, right-aligned
      ctx.textAlign = 'right';
      ctx.font = `bold 36px ${FONT}`;
      ctx.fillStyle = r.first === 'now' ? '#ffd500' : r.live ? '#2ecc71' : '#ffffff';
      ctx.fillText(r.first, W - 20, y + 28);
      const firstW = ctx.measureText(r.first).width;
      const tail = tailOf(r);
      ctx.font = `20px ${FONT}`;
      ctx.fillStyle = r.live ? '#2ecc71' : '#8a94a8';
      ctx.fillText(tail, W - 20, y + (tailDown[i] ? 84 : 58));
      const tailW = tail ? ctx.measureText(tail).width + 14 : 0;
      // destination
      ctx.textAlign = 'left';
      ctx.font = `28px ${FONT}`;
      ctx.fillStyle = '#ffffff';
      ctx.fillText(fit(ctx, `→ ${r.headsign}`, W - 110 - firstW - 16), 90, y + 28);
      ctx.font = `20px ${FONT}`;
      ctx.fillStyle = '#c8d0e0';
      if (r.sub) ctx.fillText(fit(ctx, r.sub, W - 110 - (tailDown[i] ? 0 : tailW)), 90, y + 58);
      if (r.short) {
        ctx.fillStyle = '#f0b429';
        ctx.fillText(fit(ctx, r.short, W - 110 - (tailDown[i] ? tailW : 0)), 90, y + 84);
      }
    });
    if (!rows.length) {
      ctx.font = `26px ${FONT}`;
      ctx.fillStyle = '#9aa4b8';
      ctx.fillText('No trains in the next 30 min', 20, y0 + HEAD + 24);
    }
    // lines sharing a platform edge: the next train on your side may be the other line
    shared.forEach((lines, i) => {
      const y = y0 + yy + i * NOTE;
      ctx.fillStyle = 'rgba(240,180,41,0.16)';
      roundRect(ctx, 12, y + 6, W - 24, NOTE - 8, 10);
      ctx.fill();
      ctx.fillStyle = '#f0b429';
      ctx.font = `bold 20px ${FONT}`;
      ctx.fillText(fit(ctx, `${joinLines(lines)} leave from the same platform:`, W - 48), 24, y + 24);
      ctx.font = `20px ${FONT}`;
      ctx.fillText(fit(ctx, 'check the line number on the train', W - 48), 24, y + 48);
    });
    this.tex.needsUpdate = true;
  }

  dispose() {
    this.tex.dispose();
    (this.sprite.material as THREE.SpriteMaterial).dispose();
  }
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
