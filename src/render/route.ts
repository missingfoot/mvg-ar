/**
 * Your planned route, drawn along the tracks: a bright tube in each ride's line colour, inside the
 * tunnels at train height, seen through the ground and buildings (an x-ray of where you'll go). Content frame
 * (x = east, y = up, z = south).
 */
import * as THREE from 'three';
import type { TrackPoint } from '../core/network.ts';

/** tube centre above the rail: about the middle of a train */
const ABOVE_RAIL_M = 1.8;

export class RouteLayer {
  readonly group = new THREE.Group();
  private key = '';
  private legs: { colour: string; path: TrackPoint[] }[] = [];
  /** tube radius, metres: thin in the camera (it runs inside the tunnel), wide on the map */
  private radius = 1.1;

  constructor() {
    this.group.name = 'route';
  }

  /** replaces the route; `key` says whether anything changed (rebuilding a tube costs a little) */
  set(key: string, legs: { colour: string; path: TrackPoint[] }[]) {
    if (key === this.key) return;
    this.key = key;
    this.legs = legs;
    this.build();
  }

  setRadius(r: number) {
    if (r === this.radius) return;
    this.radius = r;
    this.build();
  }

  private build() {
    this.clear();
    for (const leg of this.legs) {
      if (leg.path.length < 2) continue;
      const curve = new THREE.CatmullRomCurve3(leg.path.map((p) => new THREE.Vector3(p.x, p.y + ABOVE_RAIL_M, p.z)));
      const geom = new THREE.TubeGeometry(curve, Math.min(2000, leg.path.length * 2), this.radius, 8, false);
      const mat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(leg.colour).lerp(new THREE.Color('#ffffff'), 0.3),
        depthTest: false,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(geom, mat);
      // drawn first and without depth: trains (and the see-through tunnels) then draw over it,
      // so it reads as a bright core inside your tunnels
      mesh.renderOrder = -1;
      this.group.add(mesh);
    }
  }

  clear() {
    for (const m of this.group.children as THREE.Mesh[]) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.group.clear();
  }

  /** forget the key, so the next `set` rebuilds (after the network changes) */
  invalidate() {
    this.key = '';
  }
}
