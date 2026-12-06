/**
 * Ground height lookup in the app: a coarse (25 m) copy of the DGM5 tiles near the network,
 * produced by scripts/terrain.ts. Heights are metres above sea level (DHHN2016).
 */
import { toUtm32 } from './utm.ts';

export const TERRAIN_STEP = 25;
export const TERRAIN_OFFSET = 300;
export const TERRAIN_SCALE = 0.02; // 2 cm steps, range 300 .. 1610 m

export interface TerrainMeta {
  source: string;
  crs: string;
  step: number;
  offset: number;
  scale: number;
  /** "{eastKm}_{northKm}" in data order */
  tiles: string[];
}

export class Terrain {
  private index = new Map<string, number>();
  private per: number;

  constructor(
    readonly meta: TerrainMeta,
    private data: Uint16Array,
  ) {
    meta.tiles.forEach((k, i) => this.index.set(k, i));
    this.per = 1000 / meta.step;
  }

  private cell(ci: number, cj: number): number {
    const per = this.per;
    const t = this.index.get(`${Math.floor(ci / per)}_${Math.floor(cj / per)}`);
    if (t === undefined) return NaN;
    const v = this.data[t * per * per + (((cj % per) + per) % per) * per + (((ci % per) + per) % per)];
    return v === 0 ? NaN : this.meta.offset + v * this.meta.scale;
  }

  /** Ground height at a UTM32 position, bilinear between cell centres; NaN outside the data. */
  atUtm(e: number, n: number): number {
    const s = this.meta.step;
    const fx = e / s - 0.5;
    const fy = n / s - 0.5;
    const i = Math.floor(fx);
    const j = Math.floor(fy);
    const tx = fx - i;
    const ty = fy - j;
    const h = [this.cell(i, j), this.cell(i + 1, j), this.cell(i, j + 1), this.cell(i + 1, j + 1)];
    const v = (1 - tx) * (1 - ty) * h[0] + tx * (1 - ty) * h[1] + (1 - tx) * ty * h[2] + tx * ty * h[3];
    if (!Number.isNaN(v)) return v;
    const ok = h.filter((x) => !Number.isNaN(x));
    return ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : NaN;
  }

  at(lat: number, lon: number): number {
    const u = toUtm32(lat, lon);
    return this.atUtm(u.e, u.n);
  }
}
