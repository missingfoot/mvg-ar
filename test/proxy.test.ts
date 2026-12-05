import { describe, expect, it, vi } from 'vitest';
import fixture from './fixtures/mvg-departures-hauptbahnhof.json';
import { CACHE_TTL_MS, DeparturesProxy, handleRequest, normalise } from '../src/live/proxy-core.ts';

function fakeFetch(body: unknown = fixture, status = 200) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
}

describe('normalise (real sample from 2026-12-05)', () => {
  const out = normalise(fixture);
  it('keeps U-Bahn departures with the trimmed shape', () => {
    expect(out.length).toBe(fixture.length);
    const u2 = out.find((d) => d.line === 'U2' && d.realtime)!;
    expect(u2).toEqual({
      line: 'U2',
      destination: 'Messestadt Ost',
      plannedMs: 1796463720000,
      realtimeMs: 1796463780000,
      delaySec: 60,
      cancelled: false,
      realtime: true,
      platform: 2,
    });
  });
  it('drops non-U-Bahn items and rejects non-arrays', () => {
    expect(normalise([{ ...fixture[0], transportType: 'BUS', label: '58' }])).toEqual([]);
    expect(() => normalise({ error: 1 })).toThrow();
  });
});

describe('DeparturesProxy', () => {
  it('caches each station for 30 s and never fans out concurrent requests', async () => {
    let now = 1_000_000;
    const f = fakeFetch();
    const p = new DeparturesProxy(f as unknown as typeof fetch, () => now);
    await Promise.all([p.get('de:09162:6'), p.get('de:09162:6'), p.get('de:09162:6')]);
    expect(f).toHaveBeenCalledTimes(1);
    now += CACHE_TTL_MS - 1;
    const r = await p.get('de:09162:6');
    expect(f).toHaveBeenCalledTimes(1);
    expect(r.ageMs).toBe(CACHE_TTL_MS - 1);
    now += 2;
    await p.get('de:09162:6');
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('validates the station id', async () => {
    const p = new DeparturesProxy(fakeFetch() as unknown as typeof fetch);
    await expect(p.get('x; drop')).rejects.toMatchObject({ status: 400 });
    await expect(p.get(null)).rejects.toMatchObject({ status: 400 });
  });

  it('serves stale data when upstream fails, 502 when there is none', async () => {
    let now = 0;
    let fail = false;
    const f = vi.fn(async () => {
      if (fail) throw new Error('boom');
      return new Response(JSON.stringify(fixture));
    });
    const p = new DeparturesProxy(f as unknown as typeof fetch, () => now);
    await p.get('de:09162:6');
    fail = true;
    now += 60_000;
    const r = await p.get('de:09162:6');
    expect(r.ageMs).toBe(60_000);
    await expect(p.get('de:09162:2')).rejects.toMatchObject({ status: 502 });
  });

  it('caps upstream calls per minute', async () => {
    const f = fakeFetch([]);
    const p = new DeparturesProxy(f as unknown as typeof fetch, () => 0);
    const ids = Array.from({ length: 61 }, (_, i) => `de:09162:${i + 1}`);
    const results = await Promise.allSettled(ids.map((id) => p.get(id)));
    expect(f).toHaveBeenCalledTimes(60);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
  });

  it('handleRequest returns JSON with status codes', async () => {
    const p = new DeparturesProxy(fakeFetch() as unknown as typeof fetch);
    const ok = await handleRequest(p, new Request('http://x/api/departures?station=de:09162:6'));
    expect(ok.status).toBe(200);
    expect((await ok.json()).departures.length).toBeGreaterThan(0);
    const bad = await handleRequest(p, new Request('http://x/api/departures?station=nope'));
    expect(bad.status).toBe(400);
  });
});
