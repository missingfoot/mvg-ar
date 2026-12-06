import { describe, expect, it } from 'vitest';
import { placePointer, pointerStyle, spreadOnEdges, type Viewport } from '../src/core/pointers.ts';

const vp: Viewport = { width: 400, height: 800, top: 50, bottom: 100, left: 10, right: 10 };
const FOV = 60;

describe('placePointer', () => {
  it('straight ahead is on screen at the centre', () => {
    const p = placePointer(0, 0, -100, FOV, vp);
    expect(p.onScreen).toBe(true);
    expect(p.x).toBeCloseTo(200);
    expect(p.y).toBeCloseTo(400);
  });
  it('far to the right goes to the right edge, pointing right', () => {
    const p = placePointer(100, 0, -10, FOV, vp);
    expect(p.onScreen).toBe(false);
    expect(p.x).toBeCloseTo(390);
    expect(p.y).toBeCloseTo(375) // middle of the free area (50..700);
    if (!p.onScreen) expect(p.angle).toBeCloseTo(0);
  });
  it('above the view goes to the top margin, pointing up', () => {
    const p = placePointer(0, 100, -10, FOV, vp);
    expect(p.onScreen).toBe(false);
    expect(p.y).toBeCloseTo(50);
    if (!p.onScreen) expect(p.angle).toBeCloseTo(-Math.PI / 2);
  });
  it('behind you points sideways (the way to turn), not up or down', () => {
    const left = placePointer(-5, 3, 100, FOV, vp);
    expect(left.onScreen).toBe(false);
    expect(left.x).toBeCloseTo(10);
    const straight = placePointer(0, 0, 100, FOV, vp);
    expect(straight.x).toBeCloseTo(390);
  });
  it('respects the bottom margin', () => {
    const p = placePointer(0, -100, -10, FOV, vp);
    expect(p.y).toBeCloseTo(700);
  });
});

describe('placePointer with a tall bottom sheet', () => {
  it('keeps pointers for stations behind you on screen when the sheet covers more than half', () => {
    const tall: Viewport = { width: 390, height: 844, top: 90, bottom: 470, left: 12, right: 12 };
    for (const [x, y] of [[1, -0.2], [-1, -0.2], [1, 0.2], [-1, 0.2]]) {
      const p = placePointer(x * 100, y * 100, 50, FOV, tall);
      expect(p.onScreen).toBe(false);
      expect(p.x).toBeGreaterThanOrEqual(tall.left - 0.01);
      expect(p.x).toBeLessThanOrEqual(tall.width - tall.right + 0.01);
      expect(p.y).toBeGreaterThanOrEqual(tall.top - 0.01);
      expect(p.y).toBeLessThanOrEqual(tall.height - tall.bottom + 0.01);
    }
  });
});

describe('pointerStyle', () => {
  it('nearest is green, others fade with distance', () => {
    expect(pointerStyle(0, 900, 1000)).toEqual({ colour: '#2ecc71', opacity: 1 });
    expect(pointerStyle(1, 0, 1000).opacity).toBe(0.85);
    expect(pointerStyle(2, 1000, 1000).opacity).toBe(0.35);
    expect(pointerStyle(3, 5000, 1000).opacity).toBe(0.35);
  });
});

describe('spreadOnEdges', () => {
  it('separates pointers stacked on the same side edge and keeps their order', () => {
    const items = [
      { id: 'a', x: 390, y: 400 },
      { id: 'b', x: 390, y: 402 },
      { id: 'c', x: 390, y: 399 },
    ];
    spreadOnEdges(items, vp, 46);
    const ys = items.sort((p, q) => p.y - q.y).map((p) => p.id);
    expect(ys).toEqual(['c', 'a', 'b']);
    const s = items.map((p) => p.y);
    expect(s[1] - s[0]).toBeGreaterThanOrEqual(46);
    expect(s[2] - s[1]).toBeGreaterThanOrEqual(46);
  });
  it('pushes back from the bottom limit', () => {
    const items = [
      { x: 10, y: 690 },
      { x: 10, y: 695 },
    ];
    spreadOnEdges(items, vp, 46);
    expect(Math.max(...items.map((p) => p.y))).toBeLessThanOrEqual(700 - 23);
    expect(Math.abs(items[0].y - items[1].y)).toBeGreaterThanOrEqual(46);
  });
  it('leaves pointers on different edges alone', () => {
    const items = [
      { x: 10, y: 400 },
      { x: 390, y: 400 },
    ];
    spreadOnEdges(items, vp);
    expect(items.map((p) => p.y)).toEqual([400, 400]);
  });
});
