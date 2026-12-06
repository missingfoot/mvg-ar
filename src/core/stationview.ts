/**
 * Station view: down in a station GPS is gone and the camera picture says little, but signs are
 * everywhere. So the app turns into a timetable for the station you're in: your train first, in
 * the words on the signs ("U3 Richtung Moosach"), then every departure. Pure: builds what to show.
 */
import type { Arrival, ArrivalGroup } from './trains.ts';
import { sharedPlatforms, joinLines } from './route.ts';

export interface YourTrain {
  line: string;
  headsign: string;
  depMs: number;
  isLive: boolean;
  delaySec: number;
  /** "Olympiazentrum", "4 stops" */
  offName: string;
  stops: number;
  /** the train after this one also does it (in case you miss it), or null */
  nextDepMs: number | null;
  /** lines leaving from the same platform (check the number on the train), or [] */
  sharesWith: string[];
}

export interface StationRow {
  line: string;
  headsign: string;
  /** next departures (up to 2), epoch ms */
  deps: number[];
  isLive: boolean;
  /** this is your train's row */
  yours: boolean;
}

export interface StationModel {
  name: string;
  yours: YourTrain | null;
  rows: StationRow[];
  /** e.g. "U3 and U6 leave from the same platform: check the line number on the train" */
  notes: string[];
}

/**
 * @param ride the planned ride from this station (trip, where to get off), or null
 */
export function stationModel(
  name: string,
  groups: ArrivalGroup[],
  ride: { tripKey: string; line: string; headsign: string; toName: string; stops: number } | null,
): StationModel {
  let yours: YourTrain | null = null;
  let yourKey = '';
  if (ride) {
    // the planned trip; else (timetable shifted) the next of its line and direction
    const all = groups.flatMap((g) => g.arrivals.map((a) => ({ g, a })));
    const hit = all.find((x) => x.a.tripKey === ride.tripKey) ?? all.find((x) => x.a.line === ride.line && x.a.headsign === ride.headsign);
    if (hit) {
      const { g, a } = hit;
      yourKey = `${g.line}|${g.dir}`;
      const after = g.arrivals.find((b: Arrival) => b.depMs > a.depMs && b.headsign === a.headsign);
      // other lines whose next stop is the same as yours: same track, same platform edge
      const shared = new Set(groups.flatMap((h) => h.arrivals.filter((b) => b.line !== a.line && b.ahead[0] === a.ahead[0]).map((b) => b.line)));
      yours = {
        line: a.line,
        headsign: a.headsign,
        depMs: a.depMs,
        isLive: a.isLive,
        delaySec: a.delaySec,
        offName: ride.toName,
        stops: ride.stops,
        nextDepMs: after?.depMs ?? null,
        sharesWith: [...shared].sort((x, y) => x.localeCompare(y, 'en', { numeric: true })),
      };
    }
  }
  const rows = groups.map((g) => ({
    line: g.line,
    headsign: g.arrivals[0]?.headsign ?? '',
    deps: g.arrivals.slice(0, 2).map((a) => a.depMs),
    isLive: g.arrivals.some((a) => a.isLive),
    yours: `${g.line}|${g.dir}` === yourKey,
  }));
  rows.sort((a, b) => Number(b.yours) - Number(a.yours) || (a.deps[0] ?? Infinity) - (b.deps[0] ?? Infinity));
  const notes = sharedPlatforms(groups).map((l) => `${joinLines(l)} leave from the same platform: check the line number on the train`);
  return { name, yours, rows, notes };
}
