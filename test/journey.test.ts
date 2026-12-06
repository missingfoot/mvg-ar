import { describe, expect, it } from 'vitest';
import stations from '../data/build/stations.json';
import schedule from '../data/build/schedule.json';
import { gtfsToEpoch } from '../src/core/clock.ts';
import { pickJourney, planJourneys, type Journey, type PlannerTrip } from '../src/core/journey.ts';
import { activeTrips, tripTimes } from '../src/core/trains.ts';
import type { ScheduleFile, StationData } from '../src/core/types.ts';

const M = 60_000;
const T0 = 1_000_000_000_000;
/** a trip calling at `names` (ids = names), one stop every 2 min, leaving at `startMin` */
const trip = (key: string, line: string, names: string[], startMin: number, hopMin = 2): PlannerTrip => ({
  key,
  line,
  headsign: names[names.length - 1],
  stations: names,
  arr: names.map((_, i) => T0 + (startMin + i * hopMin) * M),
  dep: names.map((_, i) => T0 + (startMin + i * hopMin) * M + 30_000),
});
const at = (name: string, sec = 0) => ({ walk: new Map([[name, sec]]) });
const id = (s: string) => s;

describe('journey planner (synthetic)', () => {
  const trips = [
    trip('a1', 'U1', ['A', 'B', 'C', 'D'], 1),
    trip('b1', 'U2', ['C', 'X', 'Y'], 10),
    trip('b0', 'U2', ['C', 'X', 'Y'], 5), // leaves C before the U1 gets there: can't be caught
    trip('z1', 'U9', ['A', 'Q', 'R', 'S', 'T', 'Y'], 3, 6), // direct, but slow
  ];
  it('finds direct and one-change journeys, rebuilt ride by ride', () => {
    const js = planJourneys(trips, id, at('A'), at('Y'), T0);
    expect(js[0]!.rides.map((r) => r.line)).toEqual(['U9']);
    expect(js[1]!.rides.map((r) => `${r.line} ${r.fromName}->${r.toName}`)).toEqual(['U1 A->C', 'U2 C->Y']);
    expect(js[1]!.rides[1].tripKey).toBe('b1');
    expect(js[1]!.changes).toBe(1);
  });
  it('prefers fewer changes unless much slower', () => {
    const js = planJourneys(trips, id, at('A'), at('Y'), T0);
    // direct arrives 33 min, change arrives 14 min: 19 min later is too slow
    expect(pickJourney(js, T0)!.changes).toBe(1);
    // with a lenient slack the direct one wins
    expect(pickJourney(js, T0, 30)!.changes).toBe(0);
  });
  it('counts walking at both ends and respects the change time', () => {
    const js = planJourneys(trips, id, at('A', 60), at('Y', 120), T0, { changeSec: 600 });
    // the 10-min change doesn't fit (U1 at C 5 min, U2 leaves 10:30), so only the direct one
    expect(js[1] ?? null).toBeNull();
    const j = js[0] as Journey;
    expect(j.walkStartSec).toBe(60);
    expect(j.arriveMs).toBe(T0 + 33 * M + 120_000);
  });
});

describe('journey planner (real timetable)', () => {
  const sched = schedule as unknown as ScheduleFile;
  const st = stations.stations as StationData[];
  const nameById = new Map(st.map((s) => [s.id, s.name]));
  const nameOf = (i: string) => nameById.get(i) ?? i;
  // a Monday morning
  const now = gtfsToEpoch('20261207', 9 * 3600);
  const trips: PlannerTrip[] = activeTrips(sched, now, now + 2 * 3600_000).map((t) => {
    const { arr, dep } = tripTimes(t, []);
    return { key: t.key, line: t.pattern.line, headsign: t.pattern.headsign, stations: t.pattern.stations, arr, dep };
  });
  const plan = (a: string, b: string) => pickJourney(planJourneys(trips, nameOf, at(a), at(b), now), now)!;
  const describeJ = (j: Journey) => j.rides.map((r) => `${r.line} ${r.fromName}->${r.toName}`).join(', ');

  it('goes direct where a line runs', () => {
    const j = plan('Studentenstadt', 'Marienplatz');
    expect(j.changes).toBe(0);
    expect(j.rides[0].line).toBe('U6');
  });
  it('changes once from the U6 north to the U3 (Olympiazentrum)', () => {
    const j = plan('Studentenstadt', 'Olympiazentrum');
    expect(j.changes).toBe(1);
    expect(j.rides.map((r) => r.line)).toEqual(['U6', 'U3']);
    expect(j.arriveMs - now).toBeLessThan(45 * M);
  });
  it('plans across town with one change', () => {
    const j = plan('Kieferngarten', 'Hauptbahnhof');
    expect(j.changes, describeJ(j)).toBe(1);
  });
});

describe('journey planner: no doubling back', () => {
  it('changes where the lines meet, not one stop later and back', () => {
    // U6 south: N -> MF -> G ; U3 north passes G then MF then B. The 3-min change only fits at G.
    const u6 = trip('u6', 'U6', ['N', 'MF', 'G'], 0); // MF at 2, G at 4
    const u3 = trip('u3', 'U3', ['G', 'MF', 'B'], 2.5, 1.5); // G 2.5 (too early), MF 4.0, B 5.5
    const later = trip('u3b', 'U3', ['G', 'MF', 'B'], 7.5, 1.5); // G 7.5, MF 9, B 10.5
    const j = pickJourney(planJourneys([u6, u3, later], id, at('N'), at('B'), T0), T0)!;
    expect(j.rides.map((r) => `${r.line} ${r.fromName}->${r.toName}`)).toEqual(['U6 N->MF', 'U3 MF->B']);
  });
});
