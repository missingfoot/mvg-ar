import { describe, expect, it } from 'vitest';
import { addRecent, loadRecents, removeRecent, saveRecents } from '../src/core/recents.ts';

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

describe('recents', () => {
  it('puts the newest first, drops duplicates and caps the list', () => {
    let l = addRecent([], { name: 'Marienplatz', label: 'Marienplatz' });
    l = addRecent(l, { name: 'Olympiazentrum', label: 'Olympic Park (Olympiazentrum)' });
    l = addRecent(l, { name: 'Marienplatz', label: 'Marienplatz' });
    expect(l.map((r) => r.name)).toEqual(['Marienplatz', 'Olympiazentrum']);
    for (let i = 0; i < 20; i++) l = addRecent(l, { name: `S${i}`, label: `S${i}` }, 5);
    expect(l).toHaveLength(5);
    expect(l[0].name).toBe('S19');
  });
  it('removes by label and survives bad storage', () => {
    const s = mem();
    saveRecents(removeRecent([{ name: 'A', label: 'A' }, { name: 'B', label: 'B' }], 'A'), s);
    expect(loadRecents(s)).toEqual([{ name: 'B', label: 'B' }]);
    s.setItem('mvg-ar.recents', '{oops');
    expect(loadRecents(s)).toEqual([]);
  });
});
