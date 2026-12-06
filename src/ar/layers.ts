/**
 * Layers you can switch on and off in Settings. Stored in localStorage; everything starts on.
 * New layers get added here (and wired up in main.ts).
 */
export const LAYERS = [
  { key: 'centre', title: 'City centre', hint: 'Pin at the main station (Hauptbahnhof)' },
  { key: 'airport', title: 'Airport', hint: 'Pin at Munich Airport' },
  { key: 'pins', title: 'Your pins', hint: 'Places you pinned with 📌 in “Where to?”' },
  { key: 'route', title: 'Your route', hint: 'Your journey drawn along the tunnels' },
  { key: 'arrows', title: 'Station arrows', hint: 'Edge arrows to stations off screen (camera)' },
  { key: 'boards', title: 'Other stations’ boards', hint: 'Floating boards; your own station’s stays (camera)' },
  { key: 'trainLabels', title: 'Train labels', hint: 'Line and destination over trains; your train always keeps its label (camera)' },
  { key: 'entrances', title: 'Entrances', hint: 'Station entrances near you (camera)' },
  { key: 'streets', title: 'Streets', hint: 'Faint street layer (map)' },
  { key: 'mapNames', title: 'Station names', hint: 'Names on the map (map)' },
] as const;

export type LayerKey = (typeof LAYERS)[number]['key'];
export type Layers = Record<LayerKey, boolean>;

const STORE = 'mvg-ar.layers';

export function loadLayers(storage: Pick<Storage, 'getItem'> = localStorage): Layers {
  const out = Object.fromEntries(LAYERS.map((l) => [l.key, true])) as Layers;
  try {
    const saved = JSON.parse(storage.getItem(STORE) ?? '{}') as Record<string, unknown>;
    for (const l of LAYERS) if (typeof saved[l.key] === 'boolean') out[l.key] = saved[l.key] as boolean;
  } catch {
    /* bad JSON: defaults */
  }
  return out;
}

export function saveLayers(layers: Layers, storage: Pick<Storage, 'setItem'> = localStorage) {
  storage.setItem(STORE, JSON.stringify(layers));
}
