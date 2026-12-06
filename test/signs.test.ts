import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'fflate';
import { findSigns } from '../src/core/signs.ts';

/** a synthetic frame: grey, with a blue square sign and a white U drawn in it */
function frame(w: number, h: number, draw: (set: (x: number, y: number, rgb: [number, number, number]) => void) => void) {
  const px = new Uint8Array(w * h * 3).fill(128);
  draw((x, y, [r, g, b]) => px.set([r, g, b], (y * w + x) * 3));
  return px;
}
const BLUE: [number, number, number] = [0, 101, 174]; // MVG sign blue
const WHITE: [number, number, number] = [240, 240, 240];
function sign(set: (x: number, y: number, c: [number, number, number]) => void, x0: number, y0: number, s: number, letter = true) {
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) set(x0 + x, y0 + y, BLUE);
  if (!letter) return;
  // a U: two uprights and a bottom bar
  const t = Math.max(1, Math.round(s / 6));
  for (let y = Math.round(s * 0.2); y < Math.round(s * 0.8); y++) {
    for (let k = 0; k < t; k++) {
      set(x0 + Math.round(s * 0.25) + k, y0 + y, WHITE);
      set(x0 + Math.round(s * 0.75) - k, y0 + y, WHITE);
    }
  }
  for (let x = Math.round(s * 0.25); x <= Math.round(s * 0.75); x++) for (let k = 0; k < t; k++) set(x0 + x, y0 + Math.round(s * 0.8) - k, WHITE);
}

describe('U-Bahn sign detector', () => {
  it('finds a sign, at small sizes too', () => {
    // 8 px is a sign ~70 m away at 320 px wide; under that the U is one pixel thick
    for (const s of [8, 12, 30]) {
      const px = frame(100, 80, (set) => sign(set, 40, 20, s));
      const hits = findSigns(px, 100, 80, 3);
      expect(hits).toHaveLength(1);
      expect(Math.abs(hits[0].x - (40 + (s - 1) / 2))).toBeLessThanOrEqual(1.5); // 1 px ≈ 0.2° at 320 px
    }
  });

  it('ignores solid blue (no letter), long blue strips and blue sky', () => {
    const px = frame(120, 80, (set) => {
      sign(set, 10, 10, 20, false);
      for (let x = 40; x < 110; x++) for (let y = 50; y < 58; y++) set(x, y, BLUE);
      for (let x = 0; x < 120; x++) for (let y = 0; y < 6; y++) set(x, y, [150, 180, 215]); // pale sky
    });
    expect(findSigns(px, 120, 80, 3)).toEqual([]);
  });

  it('finds the real sign in a photo at Alte Heide (overcast, ~40 m away)', () => {
    // your screenshot (2026-12-06), scaled to 320 px wide: the size the app looks at. It also has
    // the app's own drawn U sign on the right (at ~285, 181), which looks like a sign too.
    const px = gunzipSync(readFileSync(new URL('./fixtures/alteheide-320x379.rgb.gz', import.meta.url)));
    const hits = findSigns(px, 320, 379, 3);
    const near = (x: number, y: number) => hits.find((h) => Math.abs(h.x - x) < 8 && Math.abs(h.y - y) < 10);
    expect(near(149, 165)).toBeTruthy(); // the real one
    // nothing else in the street, bikes, post box, trees or sky. The screenshot also has the app's
    // own drawing on the right (the drawn sign, the layer strip at the edge): camera frames don't
    const others = hits.filter((h) => h !== near(149, 165) && h.x < 270);
    expect(others).toEqual([]);
  });
});
