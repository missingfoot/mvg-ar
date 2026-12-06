import { describe, expect, it } from 'vitest';
import { stationModel } from '../src/core/stationview.ts';
import type { Arrival, ArrivalGroup } from '../src/core/trains.ts';

const t0 = Date.parse('2026-12-07T09:00:00Z');
const m = (min: number) => t0 + min * 60_000;
const arr = (line: string, dir: 0 | 1, headsign: string, dep: number, key: string, next: string): Arrival => ({
  line, dir, headsign, arrMs: dep - 20_000, depMs: dep, delaySec: 0, isLive: false, tripKey: key, ahead: [next, 'x'], aheadArr: [dep + 90_000, dep + 200_000],
});
// Münchner Freiheit-ish: U3 and U6 share the southbound platform (both go to Giselastraße next)
const groups: ArrivalGroup[] = [
  { line: 'U3', dir: 0, arrivals: [arr('U3', 0, 'Moosach', m(3), 'u3a', 'bonner'), arr('U3', 0, 'Moosach', m(13), 'u3b', 'bonner')] },
  { line: 'U3', dir: 1, arrivals: [arr('U3', 1, 'Fürstenried West', m(1), 'u3c', 'gisela')] },
  { line: 'U6', dir: 0, arrivals: [arr('U6', 0, 'Klinikum Großhadern', m(2), 'u6a', 'gisela')] },
];

describe('station view', () => {
  it('your train first, with the train after it and the lines on your platform', () => {
    const v = stationModel('Münchner Freiheit', groups, { tripKey: 'u3c', line: 'U3', headsign: 'Fürstenried West', toName: 'Universität', stops: 2 });
    expect(v.yours).toMatchObject({ line: 'U3', headsign: 'Fürstenried West', depMs: m(1), offName: 'Universität', stops: 2, nextDepMs: null, sharesWith: ['U6'] });
    expect(v.rows[0]).toMatchObject({ line: 'U3', headsign: 'Fürstenried West', yours: true });
    expect(v.notes[0]).toContain('U3 and U6');
  });
  it('the next of the same line and direction when the planned trip is gone; the one after as backup', () => {
    const v = stationModel('Münchner Freiheit', groups, { tripKey: 'gone', line: 'U3', headsign: 'Moosach', toName: 'Olympiazentrum', stops: 4 });
    expect(v.yours).toMatchObject({ depMs: m(3), nextDepMs: m(13), sharesWith: [] });
  });
  it('no plan: departures soonest first', () => {
    const v = stationModel('Münchner Freiheit', groups, null);
    expect(v.yours).toBeNull();
    expect(v.rows.map((r) => r.headsign)).toEqual(['Fürstenried West', 'Klinikum Großhadern', 'Moosach']);
    expect(v.rows[2].deps).toEqual([m(3), m(13)]);
  });
});
