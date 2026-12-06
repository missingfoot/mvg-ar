import { describe, expect, it } from 'vitest';
import { describeArrival, joinLines, RouteIndex, sharedPlatforms } from '../src/core/route.ts';
import type { Arrival, ArrivalGroup } from '../src/core/trains.ts';
import type { SchedulePattern } from '../src/core/types.ts';

const pat = (line: string, dir: 0 | 1, stations: string[]): SchedulePattern => ({
  line,
  dir,
  headsign: stations[stations.length - 1],
  stations,
  hops: [],
  arr: [],
  dep: [],
});
const arr = (line: string, dir: 0 | 1, ahead: string[]): Arrival => ({
  line,
  dir,
  headsign: ahead[ahead.length - 1],
  arrMs: 0,
  depMs: 0,
  delaySec: 0,
  isLive: false,
  tripKey: line + ahead.join(),
  ahead,
  aheadArr: ahead.map((_, i) => (i + 1) * 120_000),
});
const names: Record<string, string> = { a: 'Garching', b: 'Fröttmaning', c: 'Studentenstadt', m: 'Marienplatz', s: 'Sendlinger Tor', k: 'Klinikum' };
const nameOf = (id: string) => names[id] ?? id;

describe('route ahead', () => {
  // U6 southbound: Garching - Fröttmaning - Studentenstadt - Marienplatz - Sendlinger Tor - Klinikum;
  // some trips only run Klinikum -> Fröttmaning (northbound short trips)
  const routes = new RouteIndex([
    pat('U6', 0, ['a', 'b', 'c', 'm', 's', 'k']),
    pat('U6', 1, ['k', 's', 'm', 'c', 'b', 'a']),
    pat('U6', 1, ['k', 's', 'm', 'c', 'b']),
  ]);

  it('flags trips that end before the end of the line', () => {
    expect(routes.endsEarly('U6', 1, 'b')).toBe('a');
    expect(routes.endsEarly('U6', 1, 'a')).toBeNull();
    expect(routes.endsEarly('U6', 0, 'k')).toBeNull();
  });

  it('describes next stop, centre and short trips', () => {
    expect(describeArrival(arr('U6', 1, ['m', 'c', 'b']), routes, nameOf, 'Sendlinger Tor')).toEqual({
      nextStop: 'Marienplatz',
      centre: '',
      shortOf: 'Garching',
      calling: ['Marienplatz', 'Studentenstadt', 'Fröttmaning'],
    });
    expect(describeArrival(arr('U6', 1, ['b', 'a']), routes, nameOf, 'Studentenstadt')).toEqual({
      nextStop: 'Fröttmaning',
      centre: 'away from centre',
      shortOf: null,
      calling: ['Fröttmaning', 'Garching'],
    });
    // at Marienplatz itself, Marienplatz isn't "via"; and a central next stop needs no hint
    expect(describeArrival(arr('U6', 0, ['c', 'm', 'k']), routes, nameOf, 'Garching').centre).toBe('via Marienplatz');
    expect(describeArrival(arr('U6', 0, ['s', 'k']), routes, nameOf, 'Marienplatz').centre).toBe('');
  });

  it('finds lines sharing a platform edge', () => {
    const g = (line: string, dir: 0 | 1, ahead: string[]): ArrivalGroup => ({ line, dir, arrivals: [arr(line, dir, ahead)] });
    const groups = [g('U3', 0, ['x', 'y']), g('U6', 0, ['x', 'z']), g('U3', 1, ['w']), g('U6', 1, ['w']), g('U2', 0, ['q'])];
    expect(sharedPlatforms(groups)).toEqual([['U3', 'U6']]);
    expect(joinLines(['U1', 'U2', 'U7'])).toBe('U1, U2 and U7');
  });
});

import { trainCallsAt } from '../src/core/trains.ts';
describe('train calls at destination', () => {
  const p = pat('U6', 0, ['a', 'b', 'c', 'm']);
  it('checks the stops from the next station on', () => {
    expect(trainCallsAt(p, 'b', new Set(['m']))).toBe(true);
    expect(trainCallsAt(p, 'c', new Set(['a']))).toBe(false); // already passed
    expect(trainCallsAt(p, 'm', new Set(['m']))).toBe(true); // arriving / dwelling there
    expect(trainCallsAt(p, null, new Set(['m']))).toBe(false);
  });
});
