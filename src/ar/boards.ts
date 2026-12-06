/**
 * Departure boards as HTML over the camera view (not textures in the 3D scene): Safari draws the
 * text, so it is sharp at any size, the "Calling at" marquee is a CSS animation (no work per
 * frame), and the boards can be tapped later.
 *
 * - Floating boards hang over stations you look towards; their screen position follows the
 *   station's 3D anchor every frame (projected through the camera).
 * - Your own station's board (when you're at or under one) is docked at the bottom of the screen,
 *   like a departure screen, and scrolls when a big interchange has many rows.
 *
 * Rows are updated in place (keyed by line and direction), so marquees don't restart every second.
 */
import * as THREE from 'three';
import { joinLines, sharedPlatforms, type ArrivalInfo } from '../core/route.ts';
import { countdown, type Arrival, type ArrivalGroup } from '../core/trains.ts';
import { reaches } from '../core/destination.ts';
import { formatDistance } from '../render/labels.ts';

export interface BoardContent {
  id: string;
  name: string;
  groups: ArrivalGroup[];
  distance?: number;
  nearest?: boolean;
  /** anchor in the content frame; null = docked at the bottom (your own station) */
  pos: THREE.Vector3 | null;
  /** where the user is going: rows with trains that get there directly are marked */
  dest?: { name: string; ids: Set<string> } | null;
}

/** marquee speed, px per second, and pause on the first stop before it starts moving */
const MARQUEE_PX_S = 45;
const MARQUEE_PAUSE_S = 2;
/** floating boards show at most this many rows (the docked one shows all) */
const FLOATING_ROWS = 5;
/** keep floating boards below the status badges at the top, px */
const TOP_MARGIN = 52;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) => {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const setText = (e: HTMLElement, t: string) => {
  if (e.textContent !== t) e.textContent = t;
};
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "Calling at A, B, C and D", led by the centre hint ("Via Marienplatz · …") */
export function callingText(info: ArrivalInfo): string {
  const c = info.calling;
  if (!c.length) return '';
  const list = c.length === 1 ? c[0] : `${c.slice(0, -1).join(', ')} and ${c[c.length - 1]}`;
  return `${info.centre ? `${cap(info.centre)} · ` : ''}Calling at ${list}`;
}

interface Row {
  root: HTMLElement;
  badge: HTMLElement;
  head: HTMLElement;
  cd: HTMLElement;
  box: HTMLElement;
  track: HTMLElement;
  short: HTMLElement;
  togo: HTMLElement;
  calling: string;
  /** scrolling state, null when the text fits (or isn't measured yet) */
  mq: { start: number; travel: number; total: number; x: number } | null;
}

class Board {
  readonly root = el('div', 'board');
  private nameEl = el('span', 'bn');
  private distEl = el('span', 'bd');
  private rowsEl = el('div', 'rows');
  private notesEl = el('div', 'notes');
  private more = el('div', 'more');
  private rows = new Map<string, Row>();
  pos: THREE.Vector3 | null = null;
  /** set by place(): some of the board is on screen */
  onScreen = false;

  constructor(
    readonly id: string,
    private colourOf: (line: string) => string,
    private describe: (a: Arrival, hereName: string) => ArrivalInfo,
  ) {
    const head = el('div', 'bh');
    head.append(el('span', 'u', 'U'), this.nameEl, this.distEl);
    this.root.append(head, this.rowsEl, this.more, this.notesEl);
  }

  set(c: BoardContent, now: number, maxRows: number) {
    setText(this.nameEl, c.name);
    setText(this.distEl, c.distance === undefined ? '' : formatDistance(c.distance));
    this.distEl.classList.toggle('near', !!c.nearest);
    this.pos = c.pos;
    const dest = c.dest && c.dest.name !== c.name ? c.dest : null;
    // with a destination, trains that go there come first
    const goes = (g: ArrivalGroup) => (dest ? g.arrivals.some((a) => reaches(a, dest.ids)) : false);
    const sorted = dest ? [...c.groups].sort((x, y) => Number(goes(y)) - Number(goes(x))) : c.groups;
    const groups = sorted.slice(0, maxRows);
    const keys = new Set<string>();
    groups.forEach((g, i) => {
      const key = `${g.line}|${g.dir}`;
      keys.add(key);
      let r = this.rows.get(key);
      if (!r) this.rows.set(key, (r = this.makeRow()));
      if (this.rowsEl.children[i] !== r.root) this.rowsEl.insertBefore(r.root, this.rowsEl.children[i] ?? null);
      this.fillRow(r, g, c.name, now, dest);
    });
    for (const [key, r] of this.rows) {
      if (!keys.has(key)) {
        r.root.remove();
        this.rows.delete(key);
      }
    }
    if (!groups.length) setText(this.more, 'No trains in the next 30 min');
    else setText(this.more, c.groups.length > groups.length ? `+ ${c.groups.length - groups.length} more` : '');
    this.more.hidden = !this.more.textContent;
    const notes = sharedPlatforms(c.groups).map((l) => `${joinLines(l)} leave from the same platform: check the line number on the train`);
    if (c.dest && c.dest.name === c.name) notes.unshift(`You're at ${c.name}.`);
    else if (dest && c.groups.length && !c.groups.some(goes)) notes.unshift(`No direct train to ${dest.name} from here in the next 30 min.`);
    const nk = notes.join('|');
    if (this.notesEl.dataset.k !== nk) {
      this.notesEl.dataset.k = nk;
      this.notesEl.replaceChildren(...notes.map((n) => el('div', n.startsWith('No direct') || n.startsWith("You're at") ? 'note dest' : 'note', n)));
    }
  }

  private makeRow(): Row {
    const root = el('div', 'row-dep');
    const badge = el('span', 'lb');
    const main = el('div', 'rm');
    const head = el('div', 'hs');
    const box = el('div', 'calling');
    const track = el('div', 'mq');
    box.append(track);
    main.append(head);
    const right = el('div', 'rr');
    const cd = el('div', 'cd');
    right.append(cd);
    const short = el('div', 'short');
    const togo = el('div', 'togo');
    // the marquee gets its own line across the whole row
    root.append(badge, main, right, box, togo, short);
    return { root, badge, head, cd, box, track, short, togo, calling: '', mq: null };
  }

  private fillRow(r: Row, g: ArrivalGroup, hereName: string, now: number, dest: BoardContent['dest']) {
    const [a, b] = g.arrivals;
    // destination: this train, or (short trips) only the one after it
    const ma = dest && a ? reaches(a, dest.ids) : null;
    const mb = dest && b && !ma ? reaches(b, dest.ids) : null;
    r.root.classList.toggle('go', !!ma);
    r.root.classList.toggle('nogo', !!dest && !ma && !mb);
    const mins = (ms: number) => `${Math.max(1, Math.ceil((ms - now) / 60_000))} min`;
    // your train: just where, how many stops and when you get there; its calling list is noise
    const togo = ma
      ? `${dest!.name} · ${ma.stops} stop${ma.stops > 1 ? 's' : ''} · ETA ${mins(ma.arrMs)}`
      : mb
        ? `Not this one: the train in ${countdown(b!, now)} goes to ${dest!.name}`
        : '';
    setText(r.togo, togo);
    r.togo.classList.toggle('later', !!mb);
    r.togo.hidden = !togo;
    setText(r.badge, g.line);
    r.badge.style.background = this.colourOf(g.line);
    setText(r.head, a ? a.headsign : '');
    const first = a ? countdown(a, now) : '–';
    setText(r.cd, first);
    r.cd.className = `cd${first === 'now' ? ' now' : a?.isLive ? ' live' : ''}`;
    const info = a ? this.describe(a, hereName) : null;
    setText(r.short, info?.shortOf ? `Ends here, not at ${info.shortOf}` : '');
    r.short.hidden = !r.short.textContent;
    r.box.hidden = !!ma;
    const text = info && !ma ? callingText(info) : '';
    if (text !== r.calling) {
      r.calling = text;
      this.setMarquee(r, text);
    }
  }

  /**
   * Two copies side by side, sliding left by one copy: a seamless loop; static if it fits.
   * Moved from JS each frame (tick) rather than with a compositor animation: on the iPhone, Safari
   * put the several-thousand-pixel strip on its own animated layer and, after a while, stopped
   * drawing it (the text froze, then went blank). A plain transform set per frame is just a
   * repaint of the small visible box.
   */
  private setMarquee(r: Row, text: string) {
    r.mq = null;
    r.track.style.transform = '';
    r.track.replaceChildren(el('span', '', text));
    if (!text) return;
    requestAnimationFrame(() => {
      if (r.calling !== text) return;
      if (!r.box.clientWidth) {
        r.calling = ''; // not laid out yet (board hidden): measure again on the next update
        return;
      }
      if (r.track.scrollWidth <= r.box.clientWidth + 1) return;
      r.track.append(el('span', '', text));
      const travel = r.track.scrollWidth / 2; // one copy incl. its trailing gap
      r.mq = { start: performance.now(), travel, total: travel / MARQUEE_PX_S + MARQUEE_PAUSE_S, x: 0 };
    });
  }

  /** every frame while visible: move the marquees */
  tick(now: number) {
    for (const r of this.rows.values()) {
      const m = r.mq;
      if (!m) continue;
      const t = ((now - m.start) / 1000) % m.total;
      const x = t < MARQUEE_PAUSE_S ? 0 : Math.min(m.travel, (t - MARQUEE_PAUSE_S) * MARQUEE_PX_S);
      if (Math.abs(x - m.x) < 0.25) continue;
      m.x = x;
      r.track.style.transform = `translateX(${(-x).toFixed(1)}px)`;
    }
  }
}

export class DomBoards {
  private boards = new Map<string, Board>();
  private shown = new Set<string>();
  private v = new THREE.Vector3();

  constructor(
    private floatRoot: HTMLElement,
    private dock: HTMLElement,
    private colourOf: (line: string) => string,
    private describe: (a: Arrival, hereName: string) => ArrivalInfo,
  ) {}

  /** once a second: the boards to keep ready (drawn but maybe hidden) and their content */
  update(wanted: BoardContent[], now: number) {
    const keep = new Set(wanted.map((w) => w.id));
    for (const [id, b] of this.boards) {
      if (!keep.has(id)) {
        b.root.remove();
        this.boards.delete(id);
      }
    }
    for (const w of wanted) {
      let b = this.boards.get(w.id);
      if (!b) {
        b = new Board(w.id, this.colourOf, this.describe);
        this.boards.set(w.id, b);
      }
      const docked = w.pos === null;
      const parent = docked ? this.dock : this.floatRoot;
      if (b.root.parentElement !== parent) {
        parent.append(b.root);
        b.root.classList.toggle('docked', docked);
        b.root.style.transform = '';
      }
      b.set(w, now, docked ? 99 : FLOATING_ROWS);
      b.root.hidden = !this.shown.has(w.id);
    }
    this.dock.hidden = ![...this.boards.values()].some((b) => b.pos === null && !b.root.hidden);
  }

  /** stations whose floating board is (at least partly) on screen: they need no arrow */
  onScreen(): Set<string> {
    const out = new Set<string>();
    for (const [id, b] of this.boards) if (b.pos && !b.root.hidden && b.onScreen) out.add(id);
    return out;
  }

  /** every frame: which boards are visible */
  show(ids: Set<string>) {
    this.shown = ids;
    for (const [id, b] of this.boards) {
      b.root.hidden = !ids.has(id);
      if (b.root.hidden) b.onScreen = false;
    }
    this.dock.hidden = ![...this.boards.values()].some((b) => b.pos === null && !b.root.hidden);
  }

  /** every frame: move floating boards to their station on screen (bottom centre at the anchor) */
  place(camera: THREE.Camera, content: THREE.Object3D) {
    const W = this.floatRoot.clientWidth;
    const H = this.floatRoot.clientHeight;
    const now = performance.now();
    for (const b of this.boards.values()) {
      if (b.root.hidden) continue;
      b.tick(now);
      if (!b.pos) continue;
      const v = content.localToWorld(this.v.copy(b.pos));
      v.applyMatrix4(camera.matrixWorldInverse);
      if (v.z > -1) {
        b.root.style.visibility = 'hidden'; // behind you
        b.onScreen = false;
        continue;
      }
      v.applyMatrix4(camera.projectionMatrix);
      // bottom centre at the station; it slides off the sides with the station (like a real sign)
      // but is kept below the top badges
      const bh = b.root.offsetHeight;
      const x = ((v.x + 1) / 2) * W;
      const bw = b.root.offsetWidth;
      b.onScreen = x + bw / 2 > 0 && x - bw / 2 < W;
      const y = Math.max(bh + TOP_MARGIN, ((1 - v.y) / 2) * H);
      b.root.style.visibility = '';
      b.root.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
    }
  }
}
