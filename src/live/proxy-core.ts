/**
 * Live departures proxy logic, shared by the Vite dev middleware and the Netlify function.
 *
 * Upstream: the unofficial endpoint mvg.de itself calls, as reproduced by the `mondbaron/mvg`
 * Python library (Base.FIB = https://www.mvg.de/api/bgw-pt/v3, Endpoint /departures with
 * globalId, limit, offsetInMinutes, transportTypes). Verified 2026-12-05.
 *
 * Politeness: per-station in-memory cache (30 s), in-flight de-duplication, a global upstream
 * budget per minute, and an identifying User-Agent. Their terms tolerate moderate private,
 * non-commercial use only.
 */

export const MVG_DEPARTURES_URL = 'https://www.mvg.de/api/bgw-pt/v3/departures';
export const USER_AGENT = 'mvg-ar-prototype/0.1 (private non-commercial feasibility study)';
export const CACHE_TTL_MS = 30_000;
export const UPSTREAM_BUDGET_PER_MIN = 60;
const GLOBAL_ID_RE = /^de:\d{2,5}:\d+$/;

export interface NormalisedDeparture {
  line: string;
  destination: string;
  plannedMs: number;
  realtimeMs: number;
  delaySec: number;
  cancelled: boolean;
  realtime: boolean;
  platform: number | null;
}

export interface DeparturesResponse {
  station: string;
  fetchedAt: number;
  /** age of the cached upstream response when served, ms */
  ageMs: number;
  departures: NormalisedDeparture[];
}

/** Raw upstream item (only the fields we use). */
interface MvgDeparture {
  plannedDepartureTime: number;
  realtimeDepartureTime: number;
  realtime: boolean;
  delayInMinutes?: number;
  transportType: string;
  label: string;
  destination: string;
  cancelled: boolean;
  platform?: number;
}

export function normalise(raw: unknown): NormalisedDeparture[] {
  if (!Array.isArray(raw)) throw new Error('upstream: expected an array');
  return (raw as MvgDeparture[])
    .filter((d) => d && d.transportType === 'UBAHN' && /^U[1-8]$/.test(d.label))
    .map((d) => ({
      line: d.label,
      destination: d.destination,
      plannedMs: d.plannedDepartureTime,
      realtimeMs: d.realtimeDepartureTime ?? d.plannedDepartureTime,
      // timestamps are minute-resolution; delayInMinutes only exists when realtime is true
      delaySec: Math.round(((d.realtimeDepartureTime ?? d.plannedDepartureTime) - d.plannedDepartureTime) / 1000),
      cancelled: !!d.cancelled,
      realtime: !!d.realtime,
      platform: typeof d.platform === 'number' ? d.platform : null,
    }));
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

type Fetch = typeof fetch;

export class DeparturesProxy {
  private cache = new Map<string, { at: number; data: NormalisedDeparture[] }>();
  private inflight = new Map<string, Promise<{ at: number; data: NormalisedDeparture[] }>>();
  private upstreamTimes: number[] = [];
  upstreamCalls = 0;

  constructor(
    private fetchImpl: Fetch = fetch,
    private now: () => number = Date.now,
  ) {}

  async get(globalId: string | null): Promise<DeparturesResponse> {
    if (!globalId || !GLOBAL_ID_RE.test(globalId)) throw new HttpError(400, 'station must be a global id like de:09162:2');
    const t = this.now();
    const hit = this.cache.get(globalId);
    if (hit && t - hit.at < CACHE_TTL_MS) return this.wrap(globalId, hit);

    let p = this.inflight.get(globalId);
    if (!p) {
      this.upstreamTimes = this.upstreamTimes.filter((x) => t - x < 60_000);
      if (this.upstreamTimes.length >= UPSTREAM_BUDGET_PER_MIN) {
        if (hit) return this.wrap(globalId, hit); // stale is better than nothing
        throw new HttpError(429, 'upstream budget exhausted, try again shortly');
      }
      this.upstreamTimes.push(t);
      p = this.fetchUpstream(globalId).finally(() => this.inflight.delete(globalId));
      this.inflight.set(globalId, p);
    }
    try {
      const entry = await p;
      this.cache.set(globalId, entry);
      return this.wrap(globalId, entry);
    } catch (e) {
      if (hit) return this.wrap(globalId, hit);
      throw e instanceof HttpError ? e : new HttpError(502, `upstream error: ${(e as Error).message}`);
    }
  }

  private async fetchUpstream(globalId: string) {
    this.upstreamCalls++;
    const url = `${MVG_DEPARTURES_URL}?globalId=${encodeURIComponent(globalId)}&limit=30&offsetInMinutes=0&transportTypes=UBAHN`;
    const res = await this.fetchImpl(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new HttpError(502, `upstream HTTP ${res.status}`);
    const data = normalise(await res.json());
    return { at: this.now(), data };
  }

  private wrap(station: string, e: { at: number; data: NormalisedDeparture[] }): DeparturesResponse {
    return { station, fetchedAt: e.at, ageMs: this.now() - e.at, departures: e.data };
  }
}

/** Request -> Response adapter usable by Netlify Functions v2 and other fetch-style runtimes. */
export async function handleRequest(proxy: DeparturesProxy, req: Request): Promise<Response> {
  const station = new URL(req.url).searchParams.get('station');
  try {
    const body = await proxy.get(station);
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=15' },
    });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return new Response(JSON.stringify({ error: (e as Error).message }), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
