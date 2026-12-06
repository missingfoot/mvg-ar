/**
 * Station entrances (U sign on a pole) and lifts, each with a dashed link down to the nearest
 * point of its station's platform, plus floating countdown boards above stations.
 * All in the local content frame (x = east, y = up, z = south; street level y = 0).
 */
import * as THREE from 'three';
import { pointAt, type Network } from '../core/network.ts';
import { geoToLocal } from '../core/geo.ts';
import type { EntranceData } from '../core/types.ts';
import type { Arrival, ArrivalGroup } from '../core/trains.ts';
import { keepScreenSize, liftSign, StationBoard, textPlate, uSign } from './labels.ts';
import type { ArrivalInfo } from '../core/route.ts';

/** board canvas height on screen (fraction of view height) and minimum world height, metres;
 * the canvas is 960 px tall, so this keeps text the same size as the earlier 640 px board at 0.45 / 3.5 */
const BOARD_FRACTION = 0.675;
const BOARD_MIN_H = 5.25;
/** boards taller than this (px) are shrunk, so a big interchange's board stays on screen */
const BOARD_MAX_DRAWN = 600;
const shrink = (b: StationBoard) => Math.min(1, BOARD_MAX_DRAWN / Math.max(1, b.drawnHeight));

const POLE_HEIGHT = 2.6;
/** platform floor above rail (Siemens C2 floor height) */
const PLATFORM_ABOVE_RAIL = 1.1;
/** half platform length used to find the nearest platform point (generic 120 m platform) */
const HALF_PLATFORM = 55;

interface Item {
  e: EntranceData;
  base: THREE.Vector3;
  platform: THREE.Vector3 | null;
  obj: THREE.Group | null;
  sign?: THREE.Sprite;
  plate?: { sprite: THREE.Sprite; aspect: number };
}

export class EntranceLayer {
  readonly group = new THREE.Group();
  private items: Item[] = [];
  private poleGeom = new THREE.CylinderGeometry(0.06, 0.06, POLE_HEIGHT, 8);
  private poleMat = new THREE.MeshStandardMaterial({ color: '#c8ced8', metalness: 0.6, roughness: 0.35 });
  private linkMat = new THREE.LineDashedMaterial({ color: '#ffffff', dashSize: 1.2, gapSize: 0.8, transparent: true, opacity: 0.85, depthTest: false });
  /** show text plates closer than this, metres */
  plateRange = 150;

  constructor(
    private net: Network,
    entrances: EntranceData[],
    groundY: (east: number, north: number) => number = () => 0,
  ) {
    this.group.name = 'entrances';
    for (const e of entrances) {
      const l = geoToLocal(e.lat, e.lon);
      const base = new THREE.Vector3(l.east, groundY(l.east, l.north), -l.north);
      this.items.push({ e, base, platform: this.platformPoint(e.stationId, base), obj: null });
    }
  }

  /** Nearest point on any platform of the station (rail height + floor height), or null. */
  private platformPoint(stationId: string, base: THREE.Vector3): THREE.Vector3 | null {
    let best: { p: THREE.Vector3; d: number } | null = null;
    for (const g of this.net.lines.values()) {
      const ref = g.data.stations.find((r) => r.id === stationId);
      if (!ref) continue;
      for (let s = Math.max(0, ref.s - HALF_PLATFORM); s <= Math.min(g.length, ref.s + HALF_PLATFORM); s += 5) {
        const p = pointAt(this.net, g.id, 0, s, 0);
        const d = Math.hypot(p.x - base.x, p.z - base.z);
        if (!best || d < best.d) best = { p: new THREE.Vector3(p.x, p.y + PLATFORM_ABOVE_RAIL, p.z), d };
      }
    }
    return best?.p ?? null;
  }

  private build(it: Item, stationName: string, lines: string[]) {
    const g = new THREE.Group();
    g.position.copy(it.base);
    const pole = new THREE.Mesh(this.poleGeom, this.poleMat);
    pole.position.y = POLE_HEIGHT / 2;
    g.add(pole);
    it.sign = it.e.kind === 'lift' ? liftSign() : uSign();
    g.add(it.sign);
    const what = it.e.kind === 'lift' ? 'Lift' : it.e.ref ? `Exit ${it.e.ref}` : 'Entrance';
    const extra = it.e.kind === 'entrance' && it.e.wheelchair ? ' · step-free' : '';
    it.plate = textPlate([
      { text: stationName, bold: true },
      { text: `${what}${extra}`, colour: '#0065ae' },
      ...(lines.length ? [{ text: lines.join(' · '), colour: '#555c68' }] : []),
    ]);
    g.add(it.plate.sprite);
    if (it.platform) {
      // dashed link from the foot of the pole down to the platform
      const geom = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), it.platform.clone().sub(it.base)]);
      const link = new THREE.Line(geom, this.linkMat);
      link.computeLineDistances();
      link.renderOrder = 5;
      g.add(link);
      // small marker where it arrives on the platform
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 8), new THREE.MeshBasicMaterial({ color: '#ffffff', depthTest: false, transparent: true, opacity: 0.9 }));
      dot.position.copy(it.platform).sub(it.base);
      dot.renderOrder = 5;
      g.add(dot);
    }
    it.obj = g;
    this.group.add(g);
  }

  /**
   * Show entrances within `range` of the camera (content-frame position `cam`), building them
   * lazily, and keep signs readable.
   */
  update(cam: THREE.Vector3, range: number, vFov: number, stationInfo: (id: string) => { name: string; lines: string[] }) {
    for (const it of this.items) {
      const d = Math.hypot(it.base.x - cam.x, it.base.z - cam.z);
      const show = d < range;
      if (!show) {
        if (it.obj) it.obj.visible = false;
        continue;
      }
      if (!it.obj) {
        const info = stationInfo(it.e.stationId);
        this.build(it, info.name, info.lines);
      }
      it.obj!.visible = true;
      const d3 = Math.max(1, it.base.distanceTo(cam));
      // sign: real size ~0.8 m up close, at least ~3.5 % of the view height far away
      keepScreenSize(it.sign!, 1, d3, vFov, 0.035, 0.8);
      const hs = it.sign!.scale.y;
      it.sign!.position.y = POLE_HEIGHT + hs / 2;
      const plate = it.plate!;
      plate.sprite.visible = d < this.plateRange;
      if (plate.sprite.visible) {
        keepScreenSize(plate.sprite, plate.aspect, d3, vFov, 0.06, 0.5);
        plate.sprite.center.set(0.5, 0);
        plate.sprite.position.y = POLE_HEIGHT + hs + 0.15 * hs;
      }
    }
  }
}

/** Countdown boards above stations; the caller picks which stations get one. */
export class BoardLayer {
  readonly group = new THREE.Group();
  private boards = new Map<string, StationBoard>();

  constructor(
    private colourOf: (line: string) => string,
    private describe?: (a: Arrival, hereName: string) => ArrivalInfo,
  ) {
    this.group.name = 'boards';
  }

  /**
   * Show boards for `wanted` stations at the given positions (content frame), redrawn with the given
   * arrivals; others are removed.
   */
  update(
    wanted: { id: string; name: string; pos: THREE.Vector3; groups: ArrivalGroup[]; distance?: number; nearest?: boolean }[],
    cam: THREE.Vector3,
    vFov: number,
    now: number,
  ) {
    const keep = new Set(wanted.map((w) => w.id));
    for (const [id, b] of this.boards) {
      if (!keep.has(id)) {
        this.group.remove(b.sprite);
        b.dispose();
        this.boards.delete(id);
      }
    }
    for (const w of wanted) {
      let b = this.boards.get(w.id);
      if (!b) {
        b = new StationBoard(w.id, w.name, this.colourOf, this.describe);
        this.boards.set(w.id, b);
        this.group.add(b.sprite);
      }
      b.draw(w.groups, now, w.distance, w.nearest);
      b.sprite.position.copy(w.pos);
      keepScreenSize(b.sprite, b.aspect, Math.max(1, w.pos.distanceTo(cam)), vFov, BOARD_FRACTION * shrink(b), BOARD_MIN_H * shrink(b));
    }
  }

  /** show only these boards (by id); the rest stay drawn but hidden */
  show(ids: Set<string>) {
    for (const [id, b] of this.boards) b.sprite.visible = ids.has(id);
  }

  place(id: string, pos: THREE.Vector3) {
    this.boards.get(id)?.sprite.position.copy(pos);
  }

  /** keep sizes right every frame (positions/text change once a second) */
  rescale(cam: THREE.Vector3, vFov: number) {
    for (const b of this.boards.values()) if (b.sprite.visible) keepScreenSize(b.sprite, b.aspect, Math.max(1, b.sprite.position.distanceTo(cam)), vFov, BOARD_FRACTION * shrink(b), BOARD_MIN_H * shrink(b));
  }
}
