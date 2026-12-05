/** Synthetic straight test line "U9": 3 km due east from Marienplatz, 4 stations 1 km apart. */
import { localToGeo } from '../../src/core/geo.ts';
import { buildNetwork } from '../../src/core/network.ts';
import type { LineData, ScheduleFile, SchedulePattern, StationData } from '../../src/core/types.ts';

const ids = ['st/A', 'st/B', 'st/C', 'st/D'];
const names = ['Alpha', 'Bravo', 'Charlie', 'Delta'];

export const stations: StationData[] = ids.map((id, i) => {
  const g = localToGeo(i * 1000, 0);
  return { id, name: names[i], lon: g.lon, lat: g.lat, lines: ['U9'], globalId: `de:test:${i}`, structure: 'T' };
});

export const line: LineData = {
  id: 'U9',
  name: 'Test',
  colour: '#ff00ff',
  colourSource: 'osm',
  osmRelation: 0,
  from: 'Alpha',
  to: 'Delta',
  coords: Array.from({ length: 31 }, (_, i) => {
    const g = localToGeo(i * 100, 0);
    return [g.lon, g.lat] as [number, number];
  }),
  structure: 'T'.repeat(31),
  layer: new Array(31).fill(-1),
  lengthM: 3000,
  stations: ids.map((id, i) => ({ id, name: names[i], s: i * 1000 })),
};

export const depths = Object.fromEntries(
  ids.map((id, i) => [id, { name: names[i], depth_m: 10, source: 'test', confidence: 'placeholder' as const }]),
);

export const net = buildNetwork([line], stations, depths, { trackOffset: 0 });

// 90 s per hop, 30 s dwell
const east: SchedulePattern = {
  line: 'U9',
  dir: 0,
  headsign: 'Delta',
  stations: ids,
  hops: [{ track: 'U9', dir: 0 }, { track: 'U9', dir: 0 }, { track: 'U9', dir: 0 }],
  arr: [0, 90, 210, 330],
  dep: [0, 120, 240, 330],
};
const west: SchedulePattern = {
  ...east,
  dir: 1,
  headsign: 'Alpha',
  stations: [...ids].reverse(),
  hops: east.hops.map(() => ({ track: 'U9', dir: 1 as const })),
};

export const H = (h: number, m = 0, s = 0) => h * 3600 + m * 60 + s;

export function schedule(trips: [pattern: 0 | 1, start: number, service: string, id: string][]): ScheduleFile {
  return {
    feed: { source: 'test', version: '1', start: '20261101', end: '20270131', downloaded: '' },
    services: {
      daily: { days: '1111111', start: '20261101', end: '20270131', added: [], removed: [] },
      fri: { days: '0000100', start: '20261101', end: '20270131', added: [], removed: [] },
    },
    patterns: [east, west],
    trips,
  };
}

export const globalIdOf = (id: string) => stations.find((s) => s.id === id)?.globalId;
