/**
 * Recent destinations: picked once, one tap away next time. Newest first, no duplicates, capped.
 * Pure (storage is passed in).
 */
export interface Recent {
  /** station to travel to */
  name: string;
  /** what was picked: the station, a landmark ("Olympic Park (Olympiazentrum)") or an address */
  label: string;
  /** for addresses: where the place itself is (later: walking from the station) */
  lat?: number;
  lon?: number;
}

export const MAX_RECENTS = 8;
const STORE = 'mvg-ar.recents';

/** `r` goes to the top; an earlier entry with the same label is dropped */
export function addRecent(list: Recent[], r: Recent, max = MAX_RECENTS): Recent[] {
  return [r, ...list.filter((x) => x.label !== r.label)].slice(0, max);
}

export function removeRecent(list: Recent[], label: string): Recent[] {
  return list.filter((x) => x.label !== label);
}

export function loadRecents(storage: Pick<Storage, 'getItem'> = localStorage): Recent[] {
  try {
    const v = JSON.parse(storage.getItem(STORE) ?? '[]') as unknown;
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is Recent => !!x && typeof x.name === 'string' && typeof x.label === 'string').slice(0, MAX_RECENTS);
  } catch {
    return [];
  }
}

export function saveRecents(list: Recent[], storage: Pick<Storage, 'setItem'> = localStorage) {
  storage.setItem(STORE, JSON.stringify(list));
}
