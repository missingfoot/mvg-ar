/**
 * Station view (DOM): the flat timetable shown down in a station (see core/stationview.ts).
 * Rebuilt at most once a second, and only when something on it changed.
 */
import type { StationModel } from '../core/stationview.ts';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
/** "now", "3 min" */
const mins = (ms: number, now: number) => (ms - now < 45_000 ? 'now' : `${Math.round((ms - now) / 60_000)} min`);

export interface StationExtras {
  /** lines under your train: "Ride at the back", "Then U3 Richtung Moosach, 09:18" */
  tips: string[];
  /** a banner above everything: "You've arrived: take the north-east exit" */
  arrived?: string;
}

export function renderStation(root: HTMLElement, v: StationModel, x: StationExtras, now: number, colourOf: (line: string) => string) {
  const badge = (line: string) => {
    const b = el('span', 'lb', line);
    b.style.background = colourOf(line);
    return b;
  };
  const body = el('div', 'stBody');
  const head = el('div', 'stHead');
  head.append(el('span', 'u', 'U'), el('b', '', v.name));
  body.append(head, el('p', 'stSub', 'No GPS down here, so this is your station’s timetable. The signs show the way.'));
  if (x.arrived) body.append(el('div', 'stArrived', x.arrived));
  const y = v.yours;
  if (y) {
    const card = el('div', 'stYours');
    const top = el('div', 'syTop');
    const when = el('span', `syWhen${y.depMs - now < 45_000 ? ' now' : ''}`, mins(y.depMs, now));
    top.append(badge(y.line), el('b', '', `Richtung ${y.headsign}`), when);
    card.append(el('div', 'syLabel', 'Your train'), top);
    const follow = el('div', 'syFollow');
    follow.append('Follow the signs: ', el('b', '', `${y.line} Richtung ${y.headsign}`));
    card.append(follow, el('div', 'syLine', `Get off at ${y.offName} · ${y.stops} stop${y.stops === 1 ? '' : 's'}`));
    for (const t of x.tips) card.append(el('div', 'syLine', t));
    if (y.sharesWith.length) card.append(el('div', 'syWarn', `${y.sharesWith.join(' and ')} trains stop at this platform too: check it says ${y.line} on the train`));
    if (y.nextDepMs) card.append(el('div', 'syNext', `Miss it? The next one is in ${mins(y.nextDepMs, now)}.`));
    body.append(card);
  }
  body.append(el('h3', 'stH', y ? 'Other departures' : 'Departures'));
  const list = el('div', 'stRows');
  for (const r of v.rows) {
    if (r.yours) continue;
    const row = el('div', 'stRow');
    row.append(badge(r.line), el('span', 'srH', `Richtung ${r.headsign}`), el('span', 'srT', r.deps.map((d) => mins(d, now)).join(' · ')));
    list.append(row);
  }
  if (!list.children.length) list.append(el('div', 'stEmpty', 'No other trains in the next 30 min'));
  body.append(list);
  for (const n of v.notes) body.append(el('div', 'stNote', n));
  const sig = body.textContent ?? '';
  if (root.dataset.sig === sig) return;
  root.dataset.sig = sig;
  // keep the camera-view button (wired once by the caller)
  const keep = root.querySelector('#stCam');
  root.replaceChildren(body);
  if (keep) head.append(keep);
}
