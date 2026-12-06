/** Travel preferences (Settings › Travel). Stored in localStorage; all off to start with. */
export const PREFS = [{ key: 'stepFree', title: 'Step-free', hint: 'Exit advice uses lifts and step-free entrances' }] as const;

export type PrefKey = (typeof PREFS)[number]['key'];
export type Prefs = Record<PrefKey, boolean>;

const STORE = 'mvg-ar.prefs';

export function loadPrefs(storage: Pick<Storage, 'getItem'> = localStorage): Prefs {
  const out = Object.fromEntries(PREFS.map((p) => [p.key, false])) as Prefs;
  try {
    const saved = JSON.parse(storage.getItem(STORE) ?? '{}') as Record<string, unknown>;
    for (const p of PREFS) if (typeof saved[p.key] === 'boolean') out[p.key] = saved[p.key] as boolean;
  } catch {
    /* bad JSON: defaults */
  }
  return out;
}

export function savePrefs(prefs: Prefs, storage: Pick<Storage, 'setItem'> = localStorage) {
  storage.setItem(STORE, JSON.stringify(prefs));
}
