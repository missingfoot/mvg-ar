import { describe, expect, it } from 'vitest';
import { berlinTime, gtfsToEpoch, shiftDate } from '../src/core/clock.ts';
import { pointAt } from '../src/core/network.ts';
import {
  activeTrips,
  countdown,
  nextArrivals,
  matchDepartures,
  separateTrains,
  trainPositions,
  travelFraction,
  tripTimes,
  type LiveDeparture,
  type Train,
} from '../src/core/trains.ts';
import { globalIdOf, H, net, schedule } from './fixtures/network.ts';

const DAY = '20261205'; // Saturday, CET (UTC+1)
const at = (sec: number, day = DAY) => gtfsToEpoch(day, sec);

function positions(sched: ReturnType<typeof schedule>, now: number, deps: LiveDeparture[] = []) {
  const trips = activeTrips(sched, now, now);
  const { corrections, unmatched } = matchDepartures(trips, deps, globalIdOf);
  return { trains: trainPositions(trips, corrections, net, now), unmatched, trips };
}

describe('clock', () => {
  it('GTFS 00:00 is Berlin midnight', () => {
    expect(gtfsToEpoch(DAY, 0)).toBe(Date.UTC(2026, 11, 4, 23));
    expect(berlinTime(Date.UTC(2026, 11, 5, 9, 30)).sec).toBe(H(10, 30));
    expect(berlinTime(Date.UTC(2026, 11, 5, 9, 30)).weekday).toBe(5); // Saturday
  });
  it('summer time offset', () => {
    expect(gtfsToEpoch('20260701', H(12))).toBe(Date.UTC(2026, 6, 1, 10));
  });
  it('shiftDate across month/year ends', () => {
    expect(shiftDate('20270101', -1)).toEqual({ ymd: '20261231', weekday: 3 });
  });
});

describe('travelFraction (trapezoid speed profile)', () => {
  it('starts at 0, ends at 1, symmetric, monotonic', () => {
    expect(travelFraction(0, 1000, 90, 1)).toBe(0);
    expect(travelFraction(1, 1000, 90, 1)).toBe(1);
    expect(travelFraction(0.5, 1000, 90, 1)).toBeCloseTo(0.5);
    let prev = 0;
    for (let u = 0; u <= 1.0001; u += 0.01) {
      const f = travelFraction(u, 1000, 90, 1);
      expect(f).toBeGreaterThanOrEqual(prev - 1e-12);
      prev = f;
    }
  });
  it('starts slowly (accelerating) compared to linear', () => {
    expect(travelFraction(0.1, 1000, 90, 1)).toBeLessThan(0.1);
  });
  it('falls back to smoothstep when no trapezoid fits', () => {
    expect(travelFraction(0.25, 5000, 60, 1)).toBeCloseTo(0.15625);
  });
});

describe('schedule simulation', () => {
  const sched = schedule([[0, H(10), 'daily', 'T1']]);

  it('finds the active trip and moves it along the first hop', () => {
    const { trains } = positions(sched, at(H(10) + 45));
    expect(trains).toHaveLength(1);
    const t = trains[0];
    expect(t.state).toBe('running');
    expect(t.distanceAlongTrack).toBeCloseTo(500, 0);
    expect(t.isLive).toBe(false);
    expect(t.delaySeconds).toBe(0);
    expect(t.nextStation).toBe('st/B');
    expect(t.speed).toBeGreaterThan(10);
  });

  it('holds position while dwelling', () => {
    const a = positions(sched, at(H(10) + 95)).trains[0];
    const b = positions(sched, at(H(10) + 115)).trains[0];
    expect(a.state).toBe('dwell');
    expect(a.distanceAlongTrack).toBe(1000);
    expect(b.distanceAlongTrack).toBe(1000);
    expect(a.speed).toBe(0);
  });

  it('dwells at the terminus for terminusHoldSec and then disappears', () => {
    const t = positions(sched, at(H(10) + 330 + 30)).trains[0];
    expect(t.state).toBe('terminus');
    expect(t.distanceAlongTrack).toBe(3000);
    expect(t.nextStation).toBeNull();
    expect(positions(sched, at(H(10) + 330 + 61)).trains).toHaveLength(0);
  });

  it('is not shown before departure', () => {
    expect(positions(sched, at(H(10) - 10)).trains).toHaveLength(0);
  });

  it('runs the westbound pattern with decreasing distance', () => {
    const w = schedule([[1, H(10), 'daily', 'W1']]);
    const t1 = positions(w, at(H(10) + 30)).trains[0];
    const t2 = positions(w, at(H(10) + 60)).trains[0];
    expect(t1.direction).toBe(1);
    expect(t2.distanceAlongTrack).toBeLessThan(t1.distanceAlongTrack);
    expect(t1.distanceAlongTrack).toBeLessThan(3000);
  });
});

describe('live correction', () => {
  const sched = schedule([[0, H(10), 'daily', 'T1']]);
  const dep = (over: Partial<LiveDeparture>): LiveDeparture => ({
    stationGlobalId: 'de:test:1',
    line: 'U9',
    destination: 'Delta',
    plannedMs: at(H(10) + 120),
    realtimeMs: at(H(10) + 300),
    delaySec: 180,
    cancelled: false,
    realtime: true,
    ...over,
  });

  it('trip with no live match stays simulated; the departure is reported unmatched', () => {
    const { trains, unmatched } = positions(sched, at(H(10) + 45), [dep({ line: 'U8' })]);
    expect(trains[0].isLive).toBe(false);
    expect(unmatched).toHaveLength(1);
  });

  it('rejects matches outside the 2-minute tolerance', () => {
    const { unmatched } = positions(sched, at(H(10) + 45), [dep({ plannedMs: at(H(10) + 120 + 121) })]);
    expect(unmatched).toHaveLength(1);
  });

  it('matches destination names loosely ("Delta (U)")', () => {
    const { trains } = positions(sched, at(H(10) + 45), [dep({ destination: 'Delta (U)' })]);
    expect(trains[0].isLive).toBe(true);
  });

  it('applies the delay from the observed stop onward', () => {
    const trips = activeTrips(sched, at(H(10)), at(H(10)));
    const { corrections } = matchDepartures(trips, [dep({})], globalIdOf);
    expect(corrections).toEqual([{ tripKey: `T1@${DAY}`, stopIndex: 1, delaySec: 180, realtime: true, cancelled: false }]);
    const tt = tripTimes(trips[0], corrections);
    expect((tt.dep[0] - trips[0].startMs) / 1000).toBe(0); // before the stop: unchanged
    expect((tt.dep[1] - trips[0].startMs) / 1000).toBe(300);
    expect((tt.arr[3] - trips[0].startMs) / 1000).toBe(510);

    // at +300 s the scheduled train would be on hop 2; the delayed one is just leaving B
    const { trains } = positions(sched, at(H(10) + 299), [dep({})]);
    expect(trains[0].isLive).toBe(true);
    expect(trains[0].delaySeconds).toBe(180);
    expect(trains[0].distanceAlongTrack).toBe(1000);
  });

  it('MVG departures without realtime data do not mark the train live', () => {
    const { trains } = positions(sched, at(H(10) + 45), [dep({ realtime: false, delaySec: 0 })]);
    expect(trains[0].isLive).toBe(false);
  });

  it('cancelled trips are removed', () => {
    const { trains } = positions(sched, at(H(10) + 45), [dep({ cancelled: true })]);
    expect(trains).toHaveLength(0);
  });

  it('a later, smaller delay never makes time run backwards', () => {
    const trips = activeTrips(sched, at(H(10)), at(H(10)));
    const tt = tripTimes(trips[0], [
      { tripKey: trips[0].key, stopIndex: 1, delaySec: 300, realtime: true, cancelled: false },
      { tripKey: trips[0].key, stopIndex: 2, delaySec: 0, realtime: true, cancelled: false },
    ]);
    for (let i = 1; i < 4; i++) {
      expect(tt.arr[i]).toBeGreaterThan(tt.dep[i - 1]);
      expect(tt.dep[i]).toBeGreaterThanOrEqual(tt.arr[i]);
    }
  });
});

describe('overlap', () => {
  it('a delay that would put two trains on top of each other holds the follower back', () => {
    // T2 leaves 60 s after T1; T1 is delayed 60 s at A, so they would coincide.
    const sched = schedule([
      [0, H(10), 'daily', 'T1'],
      [0, H(10, 1), 'daily', 'T2'],
    ]);
    const now = at(H(10, 1) + 45);
    const trips = activeTrips(sched, now, now);
    const t1 = trips.find((t) => t.tripId === 'T1')!;
    const trains = trainPositions(
      trips,
      [{ tripKey: t1.key, stopIndex: 0, delaySec: 60, realtime: true, cancelled: false }],
      net,
      now,
    );
    expect(trains).toHaveLength(2);
    const [a, b] = [...trains].sort((x, y) => y.distanceAlongTrack - x.distanceAlongTrack);
    expect(a.distanceAlongTrack - b.distanceAlongTrack).toBeGreaterThanOrEqual(150 - 1e-9);
    expect(trains.filter((t) => t.held)).toHaveLength(1);
  });

  it('separation works against the direction of travel too', () => {
    const mk = (s: number): Train => ({
      id: String(s), line: 'U9', track: 'U9', direction: 1, distanceAlongTrack: s, delaySeconds: 0, isLive: false,
      headsign: '', state: 'running', prevStation: null, nextStation: null, held: false, speed: 10,
    });
    const out = separateTrains([mk(1000), mk(1050)], 150);
    const leader = out.find((t) => t.id === '1000')!; // dir 1 = decreasing s, so 1000 is ahead
    const follower = out.find((t) => t.id === '1050')!;
    expect(leader.held).toBe(false);
    expect(follower.distanceAlongTrack).toBe(1150);
  });
});

describe('midnight rollover', () => {
  // Friday service; trips start 23:58 and 24:10 (= 00:10 Saturday) in GTFS time
  const sched = schedule([
    [0, H(23, 58), 'fri', 'LATE'],
    [0, H(24, 10), 'fri', 'AFTER'],
  ]);
  const FRI = '20261204';

  it("finds yesterday's trip still running after midnight", () => {
    const now = at(H(0, 1), DAY); // Saturday 00:01
    const { trains } = positions(sched, now);
    expect(trains.map((t) => t.id)).toEqual([`LATE@${FRI}`]);
    expect(trains[0].distanceAlongTrack).toBeGreaterThan(1000);
  });

  it('starts a >24:00 trip of the previous service day', () => {
    const { trains } = positions(sched, at(H(0, 10) + 45, DAY));
    expect(trains.some((t) => t.id === `AFTER@${FRI}`)).toBe(true);
  });

  it('does not run Friday trips on Saturday night', () => {
    expect(positions(sched, at(H(23, 59), DAY)).trains).toHaveLength(0);
  });
});

describe('pointAt', () => {
  it('returns depth and heading; direction flips heading', () => {
    const p0 = pointAt(net, 'U9', 0, 1500);
    const p1 = pointAt(net, 'U9', 1, 1500);
    expect(p0.x).toBeCloseTo(1500, 0);
    expect(p0.y).toBeCloseTo(-10);
    expect(p0.dirX).toBeCloseTo(1);
    expect(p1.dirX).toBeCloseTo(-1);
  });
  it('offsets each direction to its right-hand track', () => {
    const n = { ...net, options: { ...net.options, trackOffset: 2 } };
    expect(pointAt(n, 'U9', 0, 1500).z).toBeCloseTo(2); // eastbound, right = south = +z
    expect(pointAt(n, 'U9', 1, 1500).z).toBeCloseTo(-2);
  });
});

describe('station countdowns', () => {
  const sched = schedule([
    [0, H(10), 'daily', 'E1'],
    [0, H(10, 10), 'daily', 'E2'],
    [0, H(10, 20), 'daily', 'E3'],
    [1, H(10, 5), 'daily', 'W1'],
  ]);
  const now = at(H(10));
  const trips = activeTrips(sched, now - 60_000, now + 40 * 60_000);

  it('groups the next two trains per line and direction', () => {
    const g = nextArrivals(trips, [], 'st/B', now);
    expect(g.map((x) => `${x.line}/${x.dir}`)).toEqual(['U9/0', 'U9/1']);
    expect(g[0].arrivals.map((a) => (a.arrMs - now) / 1000)).toEqual([90, 690]);
    expect(g[0].arrivals[0].headsign).toBe('Delta');
    expect(g[1].arrivals.map((a) => (a.arrMs - now) / 1000)).toEqual([510]); // 10:05 + 210 s
  });

  it('skips trips that end at the station and respects the horizon', () => {
    const atD = nextArrivals(trips, [], 'st/D', now);
    expect(atD.map((x) => x.dir)).toEqual([1]); // eastbound trains terminate at Delta
    expect(nextArrivals(trips, [], 'st/B', now, 5 * 60_000)[0].arrivals).toHaveLength(1);
  });

  it('keeps a train that is standing in the station, then drops it after departure', () => {
    const inStation = nextArrivals(trips, [], 'st/B', at(H(10) + 100))[0].arrivals[0];
    expect(inStation.tripKey).toContain('E1');
    expect(countdown(inStation, at(H(10) + 100))).toBe('now');
    expect(nextArrivals(trips, [], 'st/B', at(H(10) + 121))[0].arrivals[0].tripKey).toContain('E2');
  });

  it('applies live delays and marks the arrival live', () => {
    const live: LiveDeparture = {
      stationGlobalId: 'de:test:0',
      line: 'U9',
      destination: 'Delta',
      plannedMs: at(H(10)),
      realtimeMs: at(H(10) + 120),
      delaySec: 120,
      cancelled: false,
      realtime: true,
    };
    const { corrections } = matchDepartures(trips, [live], globalIdOf);
    const a = nextArrivals(trips, corrections, 'st/B', now)[0].arrivals[0];
    expect((a.arrMs - now) / 1000).toBe(210);
    expect(a.isLive).toBe(true);
  });

  it('formats countdowns', () => {
    const c = (sec: number) => countdown({ arrMs: now + sec * 1000, depMs: now + sec * 1000 + 30_000 }, now);
    expect(c(0)).toBe('now');
    expect(c(20)).toBe('1 min');
    expect(c(75)).toBe('2 min');
    expect(c(599)).toBe('10 min');
    expect(c(900)).toBe('15 min');
  });
});
