import { describe, expect, it } from 'vitest';
import { normalise, reaches, search } from '../src/core/destination.ts';
import type { Arrival } from '../src/core/trains.ts';

const names = ['Münchner Freiheit', 'Marienplatz', 'Fröttmaning', 'Olympiazentrum', 'Theresienstraße', 'Theresienwiese', 'Universität'];

describe('destination search', () => {
  it('ignores umlauts, ß and case', () => {
    expect(normalise('Münchner Freiheit')).toBe(normalise('muenchner freiheit'));
    expect(normalise('Theresienstraße')).toBe('theresienstrasse');
    expect(search('munchner', names)[0].label).toBe('Münchner Freiheit');
    expect(search('Muenchner Fr', names)[0].label).toBe('Münchner Freiheit');
  });

  it('ranks starts-with first and finds landmarks', () => {
    expect(search('ther', names).map((r) => r.label).slice(0, 2)).toEqual(['Theresienstraße', 'Theresienwiese']);
    const arena = search('allianz', names)[0];
    expect(arena).toMatchObject({ label: 'Allianz Arena (football)', station: 'Fröttmaning' });
    expect(search('wiesn', names)[0].station).toBe('Theresienwiese');
  });

  it('warns about the shopping centre that sounds like the Olympic Park', () => {
    const r = search('olymp', [...names, 'Olympia-Einkaufszentrum']).find((x) => x.label === 'Olympia-Einkaufszentrum')!;
    expect(r.detail).toMatch(/not the Olympic Park/);
  });

  it('says the airport is not on the U-Bahn', () => {
    const r = search('airport', names)[0];
    expect(r.station).toBeNull();
    expect(r.detail).toMatch(/S-Bahn/);
  });

  it('counts stops and time to the destination', () => {
    const a = { ahead: ['x', 'y', 'z'], aheadArr: [1000, 2000, 3000] } as unknown as Arrival;
    expect(reaches(a, new Set(['y']))).toEqual({ stops: 2, arrMs: 2000 });
    expect(reaches(a, new Set(['q']))).toBeNull();
  });
});
