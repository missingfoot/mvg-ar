import { describe, expect, it } from 'vitest';
import { bestExit, exitName } from '../src/core/exits.ts';
import type { EntranceData } from '../src/core/types.ts';

// a station at (0,0); the train comes in from the south (from (0,-1000)), so north is "front"
const at = new Map<string, { east: number; north: number }>();
function ent(id: string, east: number, north: number, extra: Partial<EntranceData> = {}): EntranceData {
  at.set(id, { east, north });
  return { id, kind: 'entrance', stationId: 's', lat: 0, lon: 0, ...extra };
}
const local = (e: EntranceData) => at.get(e.id)!;
const station = { east: 0, north: 0 };
const south = { east: 0, north: -1000 };

describe('best exit', () => {
  const north = ent('n', 5, 80, { name: 'Ausgang Richtung Leopoldstraße' });
  const southEnt = ent('s', -5, -80, { ref: 'A2' });
  const mid = ent('m', 30, 0);
  const lift = ent('l', 0, 200, { kind: 'lift' });

  it('picks the entrance nearest the place, and the front of the train when it is ahead', () => {
    const a = bestExit([north, southEnt, mid, lift], local, { east: 0, north: 300 }, station, south)!;
    expect(a.entrance.id).toBe('n'); // not the lift, though it's nearer
    expect(a.trainEnd).toBe('front');
    expect(a.name).toBe('Leopoldstraße');
    expect(a.toPlace).toBeCloseTo(Math.hypot(5, 220));
  });

  it('back of the train for an exit behind, middle for one beside the platform', () => {
    expect(bestExit([north, southEnt], local, { east: 0, north: -300 }, station, south)).toMatchObject({ trainEnd: 'back', name: 'south exit' });
    expect(bestExit([mid], local, { east: 300, north: 0 }, station, south)).toMatchObject({ trainEnd: 'middle', name: 'east exit' });
  });

  it('flips with the direction the train comes from', () => {
    expect(bestExit([north], local, { east: 0, north: 300 }, station, { east: 0, north: 1000 })!.trainEnd).toBe('back');
  });

  it('no direction: no train end; only a lift: the lift', () => {
    expect(bestExit([north], local, { east: 0, north: 300 }, station, null)!.trainEnd).toBeNull();
    expect(bestExit([lift], local, { east: 0, north: 300 }, station, south)).toMatchObject({ name: 'north lift', stepFree: true });
    expect(bestExit([], local, { east: 0, north: 300 }, station, south)).toBeNull();
  });

  it('step-free: a lift or a wheelchair entrance, else any with stepFree false', () => {
    const wc = ent('w', -40, 10, { wheelchair: true });
    const opts = { stepFree: true };
    expect(bestExit([north, southEnt, lift], local, { east: 0, north: 300 }, station, south, opts)).toMatchObject({ name: 'north lift', stepFree: true });
    expect(bestExit([north, wc], local, { east: 0, north: 300 }, station, south, opts)).toMatchObject({ entrance: { id: 'w' }, stepFree: true });
    expect(bestExit([north, southEnt], local, { east: 0, north: 300 }, station, south, opts)).toMatchObject({ entrance: { id: 'n' }, stepFree: false });
  });

  it('keeps only names that say where the exit leads', () => {
    expect(exitName('U-Bahnhof Giselastraße', 'Giselastraße')).toBeNull();
    expect(exitName('Verbindet Oberfläche mit Zwischengeschoss', 'Arabellapark')).toBeNull();
    expect(exitName('U3,U6,S1,S2', 'Marienplatz')).toBeNull();
    expect(exitName('Ausgang Aufzug Richtung Zinnienstraße', 'Freimann')).toBe('Zinnienstraße');
    expect(exitName('Ausgang Richtung Thalkirchner Straße Nord', 'Brudermühlstraße')).toBe('Thalkirchner Straße Nord');
    expect(exitName('Eingang Lehnbachplatz', 'Karlsplatz (Stachus)')).toBe('Lehnbachplatz');
    expect(exitName('Baierbrunner Straße', 'Obersendling')).toBe('Baierbrunner Straße');
  });
});
