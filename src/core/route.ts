/**
 * "Where does this train go from here?" in visitor terms. Pure; built from the timetable patterns.
 *
 * Groundwork for the roadmap (FINDINGS "Visitor roadmap"): next stop and centre hint on boards,
 * short-trip warnings, shared-platform warnings, and later destination matching
 * ("does this train stop at X?").
 */
import type { ArrivalGroup, Arrival } from './trains.ts';
import type { SchedulePattern } from './types.ts';

/**
 * Central stations a visitor is likely to know, most recognisable first (assumption: picked by
 * hand; every U-Bahn line passes at least one of them).
 */
export const CENTRE_STATIONS = ['Marienplatz', 'Hauptbahnhof', 'Odeonsplatz', 'Karlsplatz (Stachus)', 'Sendlinger Tor'];

export class RouteIndex {
  /** `${line}|${dir}|${stationId}` -> furthest terminus of trips of that line/direction that run past the station */
  private beyond = new Map<string, { terminus: string; remaining: number }>();

  constructor(patterns: SchedulePattern[]) {
    for (const p of patterns) {
      const last = p.stations.length - 1;
      for (let j = 0; j < last; j++) {
        const key = `${p.line}|${p.dir}|${p.stations[j]}`;
        const cur = this.beyond.get(key);
        if (!cur || last - j > cur.remaining) this.beyond.set(key, { terminus: p.stations[last], remaining: last - j });
      }
    }
  }

  /**
   * For a train ending at `lastStop`: the terminus other trains of the same line and direction
   * continue to, or null if this train runs to the end of the line.
   */
  endsEarly(line: string, dir: 0 | 1, lastStop: string): string | null {
    return this.beyond.get(`${line}|${dir}|${lastStop}`)?.terminus ?? null;
  }
}

export interface ArrivalInfo {
  nextStop: string;
  /** "via Marienplatz", "away from centre", or "" when unknown */
  centre: string;
  /** full end of the line (name) if this train stops short of it */
  shortOf: string | null;
  /** names of the stops after this station, in order (last = where the train ends) */
  calling: string[];
}

export function describeArrival(a: Arrival, routes: RouteIndex, nameOf: (id: string) => string, hereName: string): ArrivalInfo {
  const names = a.ahead.map(nameOf);
  const via = CENTRE_STATIONS.find((c) => names.includes(c) && c !== hereName);
  // "next: Marienplatz · via Marienplatz" says nothing new: the next stop is the centre
  const last = a.ahead[a.ahead.length - 1];
  const full = last ? routes.endsEarly(a.line, a.dir, last) : null;
  return {
    nextStop: names[0] ?? '',
    centre: via ? (via === names[0] ? '' : `via ${via}`) : names.length ? 'away from centre' : '',
    shortOf: full ? nameOf(full) : null,
    calling: names,
  };
}

/**
 * Lines whose trains leave this station towards the same next stop, i.e. use the same platform
 * edge (U1/U2, U3/U6, U4/U5 trunks). Returns one sorted list of lines per shared platform edge.
 */
export function sharedPlatforms(groups: ArrivalGroup[]): string[][] {
  const byNext = new Map<string, Set<string>>();
  for (const g of groups) {
    for (const a of g.arrivals) {
      const next = a.ahead[0];
      if (!next) continue;
      const s = byNext.get(next) ?? new Set<string>();
      s.add(a.line);
      byNext.set(next, s);
    }
  }
  const out = new Map<string, string[]>();
  for (const s of byNext.values()) {
    if (s.size < 2) continue;
    const lines = [...s].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    out.set(lines.join('/'), lines);
  }
  return [...out.values()];
}

/** "U3 and U6", "U1, U2 and U7" */
export function joinLines(lines: string[]): string {
  return lines.length < 2 ? lines.join('') : `${lines.slice(0, -1).join(', ')} and ${lines[lines.length - 1]}`;
}
