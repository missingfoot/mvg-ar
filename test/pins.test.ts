import { describe, expect, it } from 'vitest';
import { addPin, hasPin, loadPins, MAX_PINS, removePin, savePins } from '../src/core/pins.ts';

const hotel = { label: 'Hotel', lat: 48.14, lon: 11.56 };
const office = { label: 'Office', lat: 48.15, lon: 11.58 };

describe('pins', () => {
  it('adds to the top, replaces by label, caps the list', () => {
    let l = addPin(addPin([], hotel), office);
    expect(l.map((p) => p.label)).toEqual(['Office', 'Hotel']);
    l = addPin(l, { ...hotel, lat: 48.2 });
    expect(l).toHaveLength(2);
    expect(l[0]).toMatchObject({ label: 'Hotel', lat: 48.2 });
    for (let i = 0; i < 20; i++) l = addPin(l, { label: `p${i}`, lat: 48, lon: 11 });
    expect(l).toHaveLength(MAX_PINS);
  });

  it('removes and checks by label', () => {
    const l = [hotel, office];
    expect(hasPin(l, 'Hotel')).toBe(true);
    expect(removePin(l, 'Hotel')).toEqual([office]);
  });

  it('round-trips through storage and ignores junk', () => {
    const m = new Map<string, string>();
    const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    savePins([hotel], s);
    expect(loadPins(s)).toEqual([hotel]);
    m.set('mvg-ar.pins', JSON.stringify([{ label: 'x' }, hotel, 5]));
    expect(loadPins(s)).toEqual([hotel]);
    m.set('mvg-ar.pins', '{bad');
    expect(loadPins(s)).toEqual([]);
  });
});
