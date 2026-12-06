import { describe, expect, it } from 'vitest';
import { LAYERS, loadLayers, saveLayers } from '../src/ar/layers.ts';

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

describe('layers', () => {
  it('starts with everything on', () => {
    const l = loadLayers(mem());
    expect(LAYERS.every((x) => l[x.key])).toBe(true);
  });
  it('round-trips through storage and ignores junk', () => {
    const s = mem();
    const l = loadLayers(s);
    l.airport = false;
    saveLayers(l, s);
    expect(loadLayers(s).airport).toBe(false);
    expect(loadLayers(s).centre).toBe(true);
    s.setItem('mvg-ar.layers', '{bad');
    expect(loadLayers(s).airport).toBe(true);
  });
});

import { loadPrefs, savePrefs } from '../src/ar/prefs.ts';
describe('travel prefs', () => {
  it('start off, round-trip, ignore junk', () => {
    const s = mem();
    expect(loadPrefs(s).stepFree).toBe(false);
    savePrefs({ stepFree: true }, s);
    expect(loadPrefs(s).stepFree).toBe(true);
    s.setItem('mvg-ar.prefs', '{bad');
    expect(loadPrefs(s).stepFree).toBe(false);
  });
});
