import { describe, expect, it } from 'vitest';
import lines from '../data/build/lines.json';
import stations from '../data/build/stations.json';
import depths from '../data/manual/station-depths.json';
import { buildNetwork, nearestOnPath, pathAlong, stationPoint } from '../src/core/network.ts';
import type { LineData, StationData, StationDepths } from '../src/core/types.ts';

const net = buildNetwork(lines.lines as LineData[], stations.stations as StationData[], depths as StationDepths);
const u6 = net.lines.get('U6')!.data.stations;
const id = (name: string) => u6.find((s) => s.name === name)!.id;

describe('track path between stations', () => {
  it('follows the U6 from Münchner Freiheit to Universität, in order, end to end', () => {
    const ids = ['Münchner Freiheit', 'Giselastraße', 'Universität'].map(id);
    const path = pathAlong(net, ids, 'U6');
    const a = stationPoint(net, 'U6', ids[0])!;
    const c = stationPoint(net, 'U6', ids[2])!;
    // starts and ends at the stations (give or take the track's side offset)
    expect(Math.hypot(path[0].x - a.x, path[0].z - a.z)).toBeLessThan(5);
    expect(Math.hypot(path.at(-1)!.x - c.x, path.at(-1)!.z - c.z)).toBeLessThan(5);
    // about 10 m apart, no jumps, heading south (the U6 runs north-south here)
    for (let i = 1; i < path.length; i++) expect(Math.hypot(path[i].x - path[i - 1].x, path[i].z - path[i - 1].z)).toBeLessThan(15);
    const mid = path[Math.floor(path.length / 2)];
    expect(-mid.dirZ).toBeLessThan(-0.8); // north component of travel: southwards
    // the reverse trip heads north
    expect(-pathAlong(net, [...ids].reverse(), 'U6')[5].dirZ).toBeGreaterThan(0.8);
  });

  it('finds the nearest point', () => {
    const path = pathAlong(net, [id('Münchner Freiheit'), id('Giselastraße')], 'U6');
    const p = path[20];
    expect(nearestOnPath(path, p.x + 3, -p.z)).toMatchObject({ i: 20 });
  });
});
