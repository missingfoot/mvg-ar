/**
 * "Where are you going?": station search that forgives umlauts and typing, a few landmarks a
 * visitor knows, and "does this train take me there?" for departure boards. Pure.
 */
import type { Arrival } from './trains.ts';

/**
 * Landmarks -> nearest U-Bahn station (hand-picked, well-known pairings; see FINDINGS
 * "Destination"). `note` replaces the station for places the U-Bahn doesn't serve.
 */
export const LANDMARKS: { name: string; aliases: string[]; station?: string; note?: string }[] = [
  { name: 'Allianz Arena (football)', aliases: ['stadium', 'fc bayern', 'stadion'], station: 'Fröttmaning' },
  { name: 'Olympic Park', aliases: ['olympiapark', 'olympia'], station: 'Olympiazentrum' },
  { name: 'BMW Welt / BMW Museum', aliases: ['bmw'], station: 'Olympiazentrum' },
  { name: 'Oktoberfest (Theresienwiese)', aliases: ['wiesn', 'oktoberfest'], station: 'Theresienwiese' },
  { name: 'Hofbräuhaus', aliases: ['hofbraeuhaus', 'hofbrauhaus'], station: 'Marienplatz' },
  { name: 'Viktualienmarkt', aliases: ['market'], station: 'Marienplatz' },
  { name: 'Old town / New Town Hall', aliases: ['town hall', 'rathaus', 'altstadt', 'glockenspiel'], station: 'Marienplatz' },
  { name: 'English Garden', aliases: ['englischer garten', 'eisbach'], station: 'Universität' },
  { name: 'Residenz', aliases: ['palace', 'hofgarten'], station: 'Odeonsplatz' },
  { name: 'Pinakotheken (art museums)', aliases: ['pinakothek', 'museum'], station: 'Theresienstraße' },
  { name: 'Main train station', aliases: ['hbf', 'central station', 'train station'], station: 'Hauptbahnhof' },
  { name: 'Airport', aliases: ['flughafen', 'muc'], note: 'The airport is not on the U-Bahn: take the S-Bahn S1 or S8.' },
];

/** stations whose names mislead visitors (hand-written) */
export const STATION_NOTES: Record<string, string> = {
  'Olympia-Einkaufszentrum': 'U-Bahn station at a shopping centre, not the Olympic Park (that is Olympiazentrum)',
};

/** lower case, no accents, ß -> ss, and ae/oe/ue -> a/o/u, so "Muenchner", "munchner" and "Münchner" match */
export function normalise(s: string): string {
  return s
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ae/g, 'a')
    .replace(/oe/g, 'o')
    .replace(/ue/g, 'u')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export interface SearchResult {
  /** what to show */
  label: string;
  /** station name to travel to (null for a note-only landmark like the airport) */
  station: string | null;
  /** small grey text: "U-Bahn station", "near Fröttmaning", or a note */
  detail: string;
}

/** Stations and landmarks matching a query, best first: starts-with, then word start, then anywhere. */
export function search(query: string, stationNames: string[], limit = 8): SearchResult[] {
  const q = normalise(query);
  if (!q) return [];
  const score = (text: string) => {
    const t = normalise(text);
    if (t.startsWith(q)) return 0;
    if (t.includes(` ${q}`)) return 1;
    if (t.includes(q)) return 2;
    return -1;
  };
  const out: (SearchResult & { s: number })[] = [];
  for (const n of stationNames) {
    const s = score(n);
    if (s >= 0) out.push({ label: n, station: n, detail: STATION_NOTES[n] ?? 'U-Bahn station', s });
  }
  for (const l of LANDMARKS) {
    const s = Math.min(...[l.name, ...l.aliases].map(score).map((v) => (v < 0 ? 99 : v)));
    if (s < 99) out.push({ label: l.name, station: l.station ?? null, detail: l.note ?? `U-Bahn: ${l.station}`, s: s + 0.5 });
  }
  return out
    .sort((a, b) => a.s - b.s || a.label.localeCompare(b.label))
    .slice(0, limit)
    .map(({ s: _s, ...r }) => r);
}

export interface DestinationMatch {
  /** stops until the destination, counting it (1 = the next stop) */
  stops: number;
  /** delay-adjusted arrival there, epoch ms */
  arrMs: number;
}

/** Does this train call at the destination (any of its station ids) after here? */
export function reaches(a: Arrival, destIds: Set<string>): DestinationMatch | null {
  const i = a.ahead.findIndex((id) => destIds.has(id));
  return i < 0 ? null : { stops: i + 1, arrMs: a.aheadArr[i] };
}
