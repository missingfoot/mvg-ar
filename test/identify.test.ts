import { describe, expect, it } from 'vitest';
import { pickTarget, trainFacts } from '../src/core/identify.ts';

describe('tap targets', () => {
  const ts = [
    { x: 100, y: 100, item: 'a' },
    { x: 130, y: 100, item: 'b' },
    { x: 300, y: 300, box: { l: 250, t: 280, r: 350, b: 310 }, item: 'label' },
  ];
  it('nearest within the radius', () => {
    expect(pickTarget(110, 100, ts)).toBe('a');
    expect(pickTarget(125, 100, ts)).toBe('b');
    expect(pickTarget(200, 200, ts)).toBeNull();
  });
  it('a bias wins a near tie, but not from outside the radius', () => {
    const b = [{ x: 100, y: 100, item: 'station' }, { x: 110, y: 100, bias: 12, item: 'train' }];
    expect(pickTarget(100, 100, b)).toBe('train');
    expect(pickTarget(60, 100, [{ x: 110, y: 100, bias: 12, item: 'train' }])).toBeNull();
  });
  it('anywhere inside a label box', () => {
    expect(pickTarget(255, 285, ts)).toBe('label');
  });
});

describe('train facts', () => {
  const t0 = Date.parse('2026-12-07T09:00:00Z');
  const m = (min: number) => t0 + min * 60_000;
  const trip = { key: 'k', line: 'U6', headsign: 'C', stations: ['a', 'b', 'c'], arr: [m(0), m(2), m(5)], dep: [m(0.5), m(2.5), m(5)] };
  const nameOf = (id: string) => id.toUpperCase();
  it('heading for the next stop', () => {
    expect(trainFacts(trip, 'b', m(1), nameOf)).toEqual({ next: { name: 'B', arrMs: m(2), here: false }, end: { name: 'C', arrMs: m(5) }, stopsLeft: 2 });
  });
  it('standing at a stop', () => {
    expect(trainFacts(trip, 'b', m(2.2), nameOf).next).toMatchObject({ name: 'B', here: true });
  });
  it('without a next station: from the times', () => {
    expect(trainFacts(trip, null, m(3), nameOf).next?.name).toBe('C');
  });
});
