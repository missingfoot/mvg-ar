import { describe, expect, it } from 'vitest';
import { rideStatus } from '../src/core/ride.ts';

const t0 = Date.parse('2026-12-07T09:00:00Z');
const m = (min: number) => t0 + min * 60_000;
// a → b → c → d, 2 min apart, 30 s at each stop
const trip = {
  key: 'k',
  line: 'U6',
  headsign: 'D',
  stations: ['a', 'b', 'c', 'd'],
  arr: [m(0), m(2), m(4), m(6)],
  dep: [m(0.5), m(2.5), m(4.5), m(6)],
};
const nameOf = (id: string) => id.toUpperCase();
const at = (min: number, off: string | null = 'c', board: string | null = 'a') => rideStatus(trip, off, board, m(min), nameOf);

describe('ride status', () => {
  it('waiting at the platform until it leaves', () => {
    expect(at(0.2)).toMatchObject({ phase: 'waiting', stops: 2, off: { name: 'C' } });
  });
  it('counts down the stops', () => {
    expect(at(1)).toMatchObject({ phase: 'riding', stops: 2, next: { name: 'B', arrMs: m(2) } });
    // standing at b: still 1 stop to go, and c is the next
    expect(at(2.2)).toMatchObject({ phase: 'next', stops: 1 });
    expect(at(3)).toMatchObject({ phase: 'next', stops: 1, next: null });
  });
  it('at your stop a little before the timetable says, then past once it leaves', () => {
    expect(at(3.8).phase).toBe('at');
    expect(at(4.4).phase).toBe('at');
    expect(at(4.6).phase).toBe('past');
  });
  it('no stop given: to the end of the line, which has no departure', () => {
    expect(at(1, null)).toMatchObject({ phase: 'riding', stops: 3, off: { name: 'D' } });
    expect(at(6.5, null).phase).toBe('at');
    expect(at(7.5, null).phase).toBe('past');
  });
});
