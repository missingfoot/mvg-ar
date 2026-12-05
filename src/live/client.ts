/**
 * Browser client for /api/departures. Polls a changing set of stations (from the area-of-interest
 * selector, or the static network list) and exposes the latest departures as LiveDeparture[].
 *
 * Requests are staggered so no burst hits the proxy; each station is polled at most every
 * `intervalMs`. If every request fails for a while, status becomes 'down' and the app keeps
 * running on the schedule.
 */
import type { LiveDeparture } from '../core/trains.ts';
import type { DeparturesResponse } from './proxy-core.ts';

export type LiveStatus = 'idle' | 'ok' | 'degraded' | 'down';

export interface StationPollState {
  globalId: string;
  lastOk: number | null;
  lastError: string | null;
  count: number;
  realtimeCount: number;
}

export class LiveFeed {
  private wanted: string[] = [];
  private data = new Map<string, { at: number; deps: LiveDeparture[] }>();
  readonly states = new Map<string, StationPollState>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastAttempt = new Map<string, number>();
  private busy = false;
  status: LiveStatus = 'idle';
  requests = 0;
  /** called whenever new data arrives */
  onUpdate: (() => void) | null = null;

  constructor(
    private endpoint = '/api/departures',
    public intervalMs = 30_000,
    /** drop observations older than this */
    private maxAgeMs = 180_000,
  ) {}

  setStations(globalIds: string[]) {
    this.wanted = [...new Set(globalIds)];
  }

  get stations() {
    return this.wanted;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), 1000);
    void this.tick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One request per tick at most: the most overdue wanted station. */
  private async tick() {
    if (this.busy || this.wanted.length === 0) return;
    const now = Date.now();
    let pick: string | null = null;
    let oldest = Infinity;
    for (const g of this.wanted) {
      const t = this.lastAttempt.get(g) ?? 0;
      if (now - t >= this.intervalMs && t < oldest) {
        oldest = t;
        pick = g;
      }
    }
    if (!pick) return;
    this.busy = true;
    this.lastAttempt.set(pick, now);
    const st = this.states.get(pick) ?? { globalId: pick, lastOk: null, lastError: null, count: 0, realtimeCount: 0 };
    this.states.set(pick, st);
    try {
      this.requests++;
      const res = await fetch(`${this.endpoint}?station=${encodeURIComponent(pick)}`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as DeparturesResponse;
      const deps: LiveDeparture[] = body.departures.map((d) => ({ ...d, stationGlobalId: body.station }));
      this.data.set(pick, { at: body.fetchedAt, deps });
      st.lastOk = Date.now();
      st.lastError = null;
      st.count = deps.length;
      st.realtimeCount = deps.filter((d) => d.realtime).length;
      this.onUpdate?.();
    } catch (e) {
      st.lastError = (e as Error).message;
    } finally {
      this.busy = false;
      this.updateStatus();
    }
  }

  private updateStatus() {
    const now = Date.now();
    const sts = this.wanted.map((g) => this.states.get(g)).filter((s): s is StationPollState => !!s);
    if (sts.length === 0) return void (this.status = 'idle');
    const fresh = sts.filter((s) => s.lastOk && now - s.lastOk < this.maxAgeMs && !s.lastError).length;
    this.status = fresh === 0 ? 'down' : fresh < sts.length ? 'degraded' : 'ok';
  }

  /** All recent departures from currently or recently wanted stations. */
  departures(): LiveDeparture[] {
    const now = Date.now();
    const out: LiveDeparture[] = [];
    for (const [g, e] of this.data) {
      if (now - e.at > this.maxAgeMs) {
        this.data.delete(g);
        continue;
      }
      out.push(...e.deps);
    }
    return out;
  }
}
