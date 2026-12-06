/**
 * Off-screen indicators: where to put an edge triangle that tells you which way to turn to see a
 * station, and how to colour it. Pure maths, no DOM.
 */

export interface Viewport {
  width: number;
  height: number;
  /** keep-out margins in px (status pills on top, button bar at the bottom) */
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export type Placement =
  | { onScreen: true; x: number; y: number }
  /** angle: direction the triangle points, radians, 0 = right, positive = clockwise (screen y down) */
  | { onScreen: false; x: number; y: number; angle: number };

/**
 * @param cx, cy, cz  target in camera space (three.js: x right, y up, camera looks down -z)
 * @param vFovDeg     vertical field of view
 */
export function placePointer(cx: number, cy: number, cz: number, vFovDeg: number, vp: Viewport): Placement {
  const tanV = Math.tan(((vFovDeg / 2) * Math.PI) / 180);
  const aspect = vp.width / vp.height;
  if (cz < 0) {
    const ndcX = cx / (-cz * tanV * aspect);
    const ndcY = cy / (-cz * tanV);
    const x = ((ndcX + 1) / 2) * vp.width;
    const y = ((1 - ndcY) / 2) * vp.height;
    if (x >= vp.left && x <= vp.width - vp.right && y >= vp.top && y <= vp.height - vp.bottom) return { onScreen: true, x, y };
  }
  // direction on screen from the centre (screen y grows downwards). Behind you: the sideways
  // component still says which way to turn; straight behind defaults to turning right.
  let dx = cx;
  let dy = -cy;
  if (cz >= 0) {
    // behind: push to the side edges so it reads as "turn", not "look up/down"
    if (Math.abs(dx) < 1e-6) dx = 1;
    dy *= 0.3;
    dx = Math.sign(dx) * Math.max(Math.abs(dx), Math.abs(dy) * 2, 1e-6) * 1e6;
  }
  // from the centre of the free area: with a tall docked board the screen centre is inside the
  // keep-out zone and the edge maths would flip sign (pointers flew off screen)
  const ox = (vp.left + vp.width - vp.right) / 2;
  const oy = (vp.top + vp.height - vp.bottom) / 2;
  const tx = dx > 0 ? (vp.width - vp.right - ox) / dx : dx < 0 ? (vp.left - ox) / dx : Infinity;
  const ty = dy > 0 ? (vp.height - vp.bottom - oy) / dy : dy < 0 ? (vp.top - oy) / dy : Infinity;
  const t = Math.min(tx, ty);
  return { onScreen: false, x: ox + dx * t, y: oy + dy * t, angle: Math.atan2(dy, dx) };
}

export interface PointerStyle {
  colour: string;
  opacity: number;
}

/** Nearest station green; the rest white, fading with distance. */
export function pointerStyle(rank: number, distance: number, maxDistance: number): PointerStyle {
  if (rank === 0) return { colour: '#2ecc71', opacity: 1 };
  const f = Math.min(1, Math.max(0, distance / maxDistance));
  return { colour: '#ffffff', opacity: Math.round((0.85 - 0.5 * f) * 100) / 100 };
}

export type Edge = 'left' | 'right' | 'top' | 'bottom';

/** Which keep-out edge an off-screen pointer sits on. */
export function edgeOf(x: number, y: number, vp: Viewport): Edge {
  const d = { left: x - vp.left, right: vp.width - vp.right - x, top: y - vp.top, bottom: vp.height - vp.bottom - y };
  return (Object.keys(d) as Edge[]).reduce((a, b) => (d[a] <= d[b] ? a : b));
}

/**
 * Spread pointers that share an edge so their labels don't overlap: at least `gapV` px apart along
 * the left/right edges and `gapH` px along the top/bottom. Keeps their order and stays inside the
 * keep-out box. Mutates and returns `items`.
 */
export function spreadOnEdges<T extends { x: number; y: number }>(items: T[], vp: Viewport, gapV = 46, gapH = 120): T[] {
  const groups = new Map<Edge, T[]>();
  for (const it of items) {
    const e = edgeOf(it.x, it.y, vp);
    const g = groups.get(e);
    if (g) g.push(it);
    else groups.set(e, [it]);
  }
  for (const [edge, g] of groups) {
    const vertical = edge === 'left' || edge === 'right';
    const key = vertical ? 'y' : 'x';
    const gap = vertical ? gapV : gapH;
    const lo = vertical ? vp.top + gap / 2 : vp.left + gap / 2;
    const hi = vertical ? vp.height - vp.bottom - gap / 2 : vp.width - vp.right - gap / 2;
    g.sort((a, b) => a[key] - b[key]);
    const pos = g.map((it) => Math.min(hi, Math.max(lo, it[key])));
    for (let i = 1; i < pos.length; i++) pos[i] = Math.max(pos[i], pos[i - 1] + gap);
    if (pos.length && pos[pos.length - 1] > hi) {
      pos[pos.length - 1] = hi;
      for (let i = pos.length - 2; i >= 0; i--) pos[i] = Math.min(pos[i], pos[i + 1] - gap);
    }
    g.forEach((it, i) => ((it as { x: number; y: number })[key] = pos[i]));
  }
  return items;
}
