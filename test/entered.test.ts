import { describe, expect, it } from 'vitest';
import lines from '../data/build/lines.json';
import stations from '../data/build/stations.json';
import entrances from '../data/build/entrances.json';
import depths from '../data/manual/station-depths.json';
import { buildNetwork } from '../src/core/network.ts';
import { platformEnteredAt } from '../src/core/positioning.ts';
import type { EntranceData, LineData, StationData, StationDepths } from '../src/core/types.ts';
import { geoToLocal, localToGeo } from '../src/core/geo.ts';

const net = buildNetwork(lines.lines as LineData[], stations.stations as StationData[], depths as StationDepths);
const ents = entrances.entrances as EntranceData[];
const at = (lat: number, lon: number) => platformEnteredAt(net, ents, lat, lon)?.name ?? null;
/** a point `east`/`north` metres from a lat/lon */
const off = (lat: number, lon: number, east: number, north: number) => {
  const l = geoToLocal(lat, lon);
  const g = localToGeo(l.east + east, l.north + north);
  return [g.lat, g.lon] as const;
};

describe('going down into a station', () => {
  // Giselastraße entrance B (OSM node/609941348)
  const B = [48.1575109, 11.5843863] as const;
  it('at an entrance (with GPS error): that station', () => {
    expect(at(...B)).toBe('Giselastraße');
    expect(at(...off(...B, 12, 8))).toBe('Giselastraße');
  });
  it('right above the platform: that station', () => {
    const st = (stations.stations as StationData[]).find((s) => s.name === 'Giselastraße')!;
    expect(at(st.lat, st.lon)).toBe('Giselastraße');
    // the U6/U3 run north-south under Leopoldstraße here: 50 m along the platform yes, 40 m to the
    // side no
    expect(at(...off(st.lat, st.lon, 0, 50))).toBe('Giselastraße');
    expect(at(...off(st.lat, st.lon, 40, 0))).toBeNull();
  });
  it('100 m away in the street: no (the old rule said 150 m)', () => {
    expect(at(...off(...B, 100, 0))).toBeNull();
    expect(at(...off(...B, 0, 100))).toBeNull();
  });
});
