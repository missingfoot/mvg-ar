/**
 * Your own pins (roadmap 10): places you want to find again from anywhere, like your hotel. Shown
 * like the city-centre pin, and one tap away as a destination. Pure (storage is passed in).
 */
export interface Pin {
  /** "Hotel", "Leopoldstraße 50" */
  label: string;
  lat: number;
  lon: number;
}

export const MAX_PINS = 10;
const STORE = 'mvg-ar.pins';

/** add or move to the top; an earlier pin with the same label is replaced */
export function addPin(list: Pin[], p: Pin, max = MAX_PINS): Pin[] {
  return [p, ...list.filter((x) => x.label !== p.label)].slice(0, max);
}

export function removePin(list: Pin[], label: string): Pin[] {
  return list.filter((x) => x.label !== label);
}

export function hasPin(list: Pin[], label: string): boolean {
  return list.some((x) => x.label === label);
}

export function loadPins(storage: Pick<Storage, 'getItem'> = localStorage): Pin[] {
  try {
    const v = JSON.parse(storage.getItem(STORE) ?? '[]') as unknown;
    if (!Array.isArray(v)) return [];
    return v
      .filter((x): x is Pin => !!x && typeof x.label === 'string' && Number.isFinite(x.lat) && Number.isFinite(x.lon))
      .slice(0, MAX_PINS);
  } catch {
    return [];
  }
}

export function savePins(list: Pin[], storage: Pick<Storage, 'setItem'> = localStorage) {
  storage.setItem(STORE, JSON.stringify(list));
}
