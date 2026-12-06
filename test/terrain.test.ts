import { describe, expect, it } from 'vitest';
import { Terrain, type TerrainMeta } from '../src/core/terrain.ts';

/** two neighbouring 1 km tiles; height = 500 + east offset in km * 10 (a gentle slope) */
function synthetic() {
  const meta: TerrainMeta = { source: 'test', crs: 'EPSG:25832', step: 250, offset: 300, scale: 0.02, tiles: ['691_5334', '692_5334'] };
  const per = 4;
  const data = new Uint16Array(2 * per * per);
  meta.tiles.forEach((k, t) => {
    const e0 = Number(k.split('_')[0]) * 1000;
    for (let j = 0; j < per; j++)
      for (let i = 0; i < per; i++) {
        const e = e0 + (i + 0.5) * 250;
        const h = 500 + ((e - 691000) / 1000) * 10;
        data[t * per * per + j * per + i] = Math.round((h - 300) / 0.02);
      }
  });
  return new Terrain(meta, data);
}

describe('Terrain', () => {
  const t = synthetic();
  it('interpolates within a tile', () => {
    expect(t.atUtm(691500, 5334500)).toBeCloseTo(505, 1);
  });
  it('interpolates across the tile border', () => {
    expect(t.atUtm(692000, 5334500)).toBeCloseTo(510, 1);
  });
  it('falls back to valid neighbours at the data edge, NaN far outside', () => {
    expect(t.atUtm(690990, 5334500)).toBeCloseTo(501.25, 1);
    expect(Number.isNaN(t.atUtm(600000, 5000000))).toBe(true);
  });
});
