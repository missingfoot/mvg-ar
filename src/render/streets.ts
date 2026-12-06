/**
 * Faint street layer for the map view (OpenStreetMap roads, see scripts/streets.ts).
 *
 * Only streets near you are turned into geometry, and rebuilt once you've moved on; each vertex
 * sits on the ground (terrain) in the content frame. Drawn under everything: no depth test or
 * depth write, rendered just after the grid, so tunnels, trains and markers always draw over it.
 */
import * as THREE from 'three';

/** colours per class (0 major, 1 medium, 2 minor): brighter for bigger roads, all faint */
const COLOURS = ['#7d879c', '#5d667a', '#454d5f'];

export class StreetLayer {
  readonly group = new THREE.Group();
  private centre: { east: number; north: number } | null = null;
  private mats = COLOURS.map(
    (c) => new THREE.LineBasicMaterial({ color: c, transparent: true, opacity: 0.9, depthTest: false, depthWrite: false }),
  );

  constructor(
    private data: Int16Array | null,
    private groundY: (east: number, north: number) => number,
    /** build streets this far around you, metres */
    private radius = 1800,
    /** rebuild after moving this far, metres */
    private rebuildAfter = 600,
  ) {
    this.group.name = 'streets';
  }

  /** call each frame while the map is shown */
  update(east: number, north: number) {
    if (!this.data) return;
    if (this.centre && Math.hypot(east - this.centre.east, north - this.centre.north) < this.rebuildAfter) return;
    this.centre = { east, north };
    this.build(east, north);
  }

  private build(cx: number, cy: number) {
    for (const c of this.group.children) (c as THREE.LineSegments).geometry.dispose();
    this.group.clear();
    const d = this.data!;
    const r = this.radius;
    const pos: number[][] = [[], [], []];
    for (let i = 0; i < d.length; ) {
      const cls = d[i];
      const n = d[i + 1];
      const start = i + 2;
      i = start + n * 2;
      // quick reject on the first vertex (ways are short compared with the radius)
      const fx = d[start];
      const fy = d[start + 1];
      if (Math.abs(fx - cx) > r + 1000 || Math.abs(fy - cy) > r + 1000) continue;
      const out = pos[cls] ?? pos[2];
      let px = fx;
      let py = fy;
      let pin = Math.hypot(px - cx, py - cy) < r;
      let pz = this.groundY(px, py) + 0.3;
      for (let k = 1; k < n; k++) {
        const x = d[start + k * 2];
        const y = d[start + k * 2 + 1];
        const inside = Math.hypot(x - cx, y - cy) < r;
        const z = this.groundY(x, y) + 0.3;
        if (inside || pin) out.push(px, pz, -py, x, z, -y);
        [px, py, pz, pin] = [x, y, z, inside];
      }
    }
    // minor streets first, so major roads draw over them
    for (const cls of [2, 1, 0]) {
      if (!pos[cls].length) continue;
      const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos[cls], 3));
      const l = new THREE.LineSegments(g, this.mats[cls]);
      l.renderOrder = -90 + (2 - cls);
      l.frustumCulled = false;
      this.group.add(l);
    }
  }
}
