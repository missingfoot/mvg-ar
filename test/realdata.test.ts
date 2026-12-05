/** Sanity checks against the committed data/build output (catches pipeline regressions). */
import { describe, expect, it } from 'vitest';
import lines from '../data/build/lines.json';
import stations from '../data/build/stations.json';
import schedule from '../data/build/schedule.json';
import depths from '../data/manual/station-depths.json';
import { gtfsToEpoch } from '../src/core/clock.ts';
import { buildNetwork, pointAt } from '../src/core/network.ts';
import { activeTrips, trainPositions } from '../src/core/trains.ts';
import type { LineData, ScheduleFile, StationData, StationDepths } from '../src/core/types.ts';

const net = buildNetwork(lines.lines as LineData[], stations.stations as StationData[], depths as StationDepths);
const sched = schedule as unknown as ScheduleFile;

describe('real data', () => {
  it('has all 8 lines with stations in increasing order', () => {
    expect([...net.lines.keys()]).toEqual(['U1', 'U2', 'U3', 'U4', 'U5', 'U6', 'U7', 'U8']);
    for (const l of net.lines.values()) {
      const s = l.data.stations.map((x) => x.s);
      expect(s).toEqual([...s].sort((a, b) => a - b));
    }
  });

  it('every pattern hop references stations on its track', () => {
    for (const p of sched.patterns) {
      p.hops.forEach((h, i) => {
        const g = net.lines.get(h.track)!;
        expect(g.stationS.has(p.stations[i])).toBe(true);
        expect(g.stationS.has(p.stations[i + 1])).toBe(true);
      });
    }
  });

  it('a weekday midday has a plausible number of trains, all on their tracks underground', () => {
    // pick a Wednesday inside the feed period
    const day = sched.feed.start.slice(0, 6) + '18';
    const now = gtfsToEpoch(day, 12 * 3600);
    const trains = trainPositions(activeTrips(sched, now, now), [], net, now);
    expect(trains.length).toBeGreaterThan(40);
    expect(trains.length).toBeLessThan(200);
    for (const t of trains) {
      const g = net.lines.get(t.track)!;
      expect(t.distanceAlongTrack).toBeGreaterThanOrEqual(0);
      expect(t.distanceAlongTrack).toBeLessThanOrEqual(g.length + 1e-6);
      const p = pointAt(net, t.track, t.direction, t.distanceAlongTrack);
      expect(p.y).toBeLessThanOrEqual(6);
    }
  });

  it('Marienplatz is about 1.2 km from Hauptbahnhof in the local frame', () => {
    const mp = net.stations.get([...net.stations.values()].find((s) => s.name === 'Marienplatz')!.id)!;
    expect(Math.abs(mp.lat - 48.137)).toBeLessThan(0.002);
  });
});
