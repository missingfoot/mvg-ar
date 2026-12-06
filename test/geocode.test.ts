import { describe, expect, it } from 'vitest';
import fixture from './fixtures/photon-leopoldstrasse.json';
import { parsePhoton } from '../src/core/geocode.ts';

describe('place search (Photon)', () => {
  it('turns a real answer into labelled places', () => {
    const places = parsePhoton(fixture as unknown as Parameters<typeof parsePhoton>[0]);
    expect(places[0]).toMatchObject({ label: 'Leopoldstraße 50', detail: 'Schwabing, 80802 München' });
    expect(places[0].lat).toBeCloseTo(48.1578, 3);
    // a named place keeps its street in the detail
    expect(places.find((p) => p.label === 'Papa Benz')?.detail).toContain('Leopoldstraße 50');
  });
  it('skips nameless results and duplicates', () => {
    const f = (props: object, c: [number, number]) => ({ properties: props, geometry: { coordinates: c } });
    const places = parsePhoton({
      features: [f({}, [11.5, 48.1]), f({ name: 'Cafe' }, [11.5, 48.1]), f({ name: 'Cafe' }, [11.50001, 48.10001])],
    });
    expect(places.map((p) => p.label)).toEqual(['Cafe']);
  });
});
