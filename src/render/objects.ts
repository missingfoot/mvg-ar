/**
 * three.js objects shared by the desktop and AR views. Everything lives in the local frame
 * (x = east, y = up, z = south) produced by src/core.
 */
import * as THREE from 'three';
import { pointAt, type Network } from '../core/network.ts';
import type { Train } from '../core/trains.ts';
import { TRAIN_DIMENSIONS } from '../app/engine.ts';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { keepScreenSize, lineBadgeTexture, trainLabel } from './labels.ts';

/**
 * Six-car C2 train, one car at a time: each car in its own frame (length along z, centred on the car;
 * y = 0 at mid-height), so every car can sit on the track at its own distance and the train bends
 * round curves like a real one. Car lengths are not in the datasheet: the 115.06 m are split into six
 * equal cars (ASSUMPTION), joined by narrower walk-through gangways. Doors are evenly spaced
 * (ASSUMPTION about positions).
 */
const CAR_LEN = (TRAIN_DIMENSIONS.length - (TRAIN_DIMENSIONS.cars - 1) * TRAIN_DIMENSIONS.gangwayGap) / TRAIN_DIMENSIONS.cars;
/** car i's centre along the train, from the train's centre (+ = towards the front; car cars-1 leads) */
const carZ = (i: number) => -TRAIN_DIMENSIONS.length / 2 + CAR_LEN / 2 + i * (CAR_LEN + TRAIN_DIMENSIONS.gangwayGap);

function carGeometries(i: number) {
  const D = TRAIN_DIMENSIONS;
  const body = new THREE.BoxGeometry(D.width, D.height, CAR_LEN);
  const doors: THREE.BufferGeometry[] = [];
  const doorY = -D.height / 2 + D.floor + D.doorHeight / 2;
  for (let k = 0; k < D.doorsPerSide; k++) {
    const z = -CAR_LEN / 2 + ((k + 0.5) * CAR_LEN) / D.doorsPerSide;
    for (const side of [-1, 1]) doors.push(new THREE.BoxGeometry(0.06, D.doorHeight, D.doorWidth).translate((side * (D.width + 0.04)) / 2, doorY, z));
  }
  // line badge decals, 2 m x 1.25 m, floating 3 cm off the body (never in the same plane: z-fighting)
  const BW = 2;
  const BH = 1.25;
  const OFF = 0.03;
  const badges: THREE.BufferGeometry[] = [];
  // end faces of the train, facing out
  if (i === 0) badges.push(new THREE.PlaneGeometry(BW, BH).rotateY(Math.PI).translate(0, 0.3, -(CAR_LEN / 2 + OFF)));
  if (i === D.cars - 1) badges.push(new THREE.PlaneGeometry(BW, BH).translate(0, 0.3, CAR_LEN / 2 + OFF));
  // sides: between the first and second door
  const sideZ = -CAR_LEN / 2 + CAR_LEN / D.doorsPerSide;
  for (const side of [-1, 1]) {
    badges.push(new THREE.PlaneGeometry(BW, BH).rotateY((side * Math.PI) / 2).translate(side * (D.width / 2 + OFF), 0.3, sideZ));
  }
  // roof, alternating direction per car: from the street you see trains going both ways, so
  // every other roof badge reads upright whichever way the train is heading
  badges.push(
    new THREE.PlaneGeometry(BW, BH)
      .rotateZ(i % 2 ? 0 : Math.PI)
      .rotateX(-Math.PI / 2)
      .translate(0, D.height / 2 + OFF, 0),
  );
  return { body, edges: new THREE.EdgesGeometry(body), doors: mergeGeometries(doors)!, badges: mergeGeometries(badges)! };
}

const Z_AXIS = new THREE.Vector3(0, 0, 1);

function trainGeometries() {
  const D = TRAIN_DIMENSIONS;
  return {
    cars: Array.from({ length: D.cars }, (_, i) => carGeometries(i)),
    // one gangway, centred, unit length along z: stretched to the gap between two cars each frame
    gangway: new THREE.BoxGeometry(D.gangwayWidth, D.height * 0.75, 1).translate(0, -D.height * 0.05, 0),
  };
}

/**
 * Train body colour: signal yellow. No U-Bahn line uses yellow (lines are green, red, orange, teal,
 * brown, dark blue), and it stands out on a camera feed and on the map. The line colour goes on
 * the train ends and the label.
 */
export const TRAIN_COLOUR = '#ffd400';

export interface TunnelStyle {
  radius: number;
  opacity: number;
  /** glow: additive blending + emissive look (AR) */
  glow: boolean;
  chunkLength: number;
  sampleStep: number;
  /** thin and fade the tube with horizontal distance from the viewer (AR), metres */
  fade?: { start: number; end: number; minScale: number };
}

export const DESKTOP_TUNNEL: TunnelStyle = { radius: 4, opacity: 0.55, glow: false, chunkLength: 400, sampleStep: 10 };
export const AR_TUNNEL: TunnelStyle = {
  radius: 3.5,
  opacity: 0.45,
  glow: true,
  chunkLength: 150,
  sampleStep: 5,
  fade: { start: 250, end: 1500, minScale: 0.3 },
};

/** shared by all tunnel materials of one buildTunnels call; set `cam` every frame (content frame) */
export interface TunnelFade {
  cam: THREE.Vector3;
  /** shared by every tunnel material: (start, end, minScale, radius); change it to refade live */
  params: THREE.Vector4;
  /** tube thickness multiplier (the map view draws them thicker) */
  widen: { value: number };
  /** chunks further than this are hidden (fully faded) */
  end: number;
}

/**
 * Shader patch: shrink the tube towards its centre line and fade it out between fade.start and
 * fade.end metres (horizontal) from the viewer, so lines run off into the distance instead of
 * stopping. Tube vertices sit at centre + normal * radius, which gives the centre line back.
 */
function addFade(mat: THREE.Material, fade: TunnelFade) {
  mat.onBeforeCompile = (shader) => {
    mat.userData.shader = shader; // for console debugging
    shader.uniforms.uFadeCam = { value: fade.cam };
    shader.uniforms.uFade = { value: fade.params };
    shader.uniforms.uWiden = fade.widen;
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', 'uniform vec3 uFadeCam;\nuniform vec4 uFade;\nuniform float uWiden;\nvarying float vFade;\nvoid main() {')
      .replace(
        '#include <begin_vertex>',
        `float fadeT = smoothstep(uFade.x, uFade.y, length(position.xz - uFadeCam.xz));
vec3 transformed = position - normal * uFade.w * (1.0 - uWiden * mix(1.0, uFade.z, fadeT));
vFade = 1.0 - fadeT;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', 'varying float vFade;\nvoid main() {')
      .replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4( diffuse, opacity * vFade * vFade );');
  };
  mat.customProgramCacheKey = () => 'tunnel-fade';
}

export interface TunnelChunk {
  mesh: THREE.Mesh;
  line: string;
  centre: THREE.Vector3;
  /** half-extent for distance culling */
  radius: number;
}

/** Smooth tube per line, split into chunks so far-away parts can be hidden. */
export function buildTunnels(net: Network, style: TunnelStyle): { group: THREE.Group; chunks: TunnelChunk[]; fade: TunnelFade | null } {
  const group = new THREE.Group();
  group.name = 'tunnels';
  const chunks: TunnelChunk[] = [];
  const fade: TunnelFade | null = style.fade
    ? {
        cam: new THREE.Vector3(),
        end: style.fade.end,
        params: new THREE.Vector4(style.fade.start, style.fade.end, style.fade.minScale, style.radius),
        widen: { value: 1 },
      }
    : null;
  for (const g of net.lines.values()) {
    const colour = new THREE.Color(g.colour);
    const mat = style.glow
      ? new THREE.MeshBasicMaterial({
          color: colour,
          transparent: true,
          opacity: style.opacity,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
        })
      : new THREE.MeshStandardMaterial({
          color: colour,
          transparent: true,
          opacity: style.opacity,
          depthWrite: false,
          roughness: 0.6,
          side: THREE.DoubleSide,
        });
    if (fade) addFade(mat, fade);
    for (let s0 = 0; s0 < g.length; s0 += style.chunkLength) {
      // pieces meet end to end: an overlap would be drawn twice and, with additive glow, show as a bright ring
      const s1 = Math.min(g.length, s0 + style.chunkLength);
      const pts: THREE.Vector3[] = [];
      for (let s = s0; s < s1; s += style.sampleStep) {
        const p = pointAt(net, g.id, 0, s, 0);
        pts.push(new THREE.Vector3(p.x, p.y, p.z));
      }
      const pe = pointAt(net, g.id, 0, s1, 0);
      pts.push(new THREE.Vector3(pe.x, pe.y, pe.z));
      if (pts.length < 2) continue;
      const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
      const segs = Math.max(2, Math.round((s1 - s0) / style.sampleStep));
      const geom = new THREE.TubeGeometry(curve, segs, style.radius, 10, false);
      const mesh = new THREE.Mesh(geom, mat);
      mesh.userData = { kind: 'tunnel', line: g.id };
      mesh.renderOrder = 1;
      geom.computeBoundingSphere();
      const bs = geom.boundingSphere!;
      chunks.push({ mesh, line: g.id, centre: bs.center.clone(), radius: bs.radius });
      group.add(mesh);
    }
  }
  return { group, chunks, fade };
}

export interface StationMarker {
  id: string;
  name: string;
  line: string;
  mesh: THREE.Mesh;
  position: THREE.Vector3;
}

/** below this depth a station gets no shaft (surface and shallow stations need no depth cue) */
const SHAFT_MIN_DEPTH_M = 4;

/**
 * Flat platform boxes at depth, one per (line, station), oriented along the track. With `groundY`,
 * underground ones also get a shaft: a dashed line up to street level and a ring on the street,
 * so a tunnel seen from afar reads as "down there" rather than lying on the grass.
 */
export function buildStations(
  net: Network,
  opts: { opacity?: number; groundY?: (east: number, north: number) => number } = {},
): { group: THREE.Group; markers: StationMarker[] } {
  const group = new THREE.Group();
  group.name = 'stations';
  const markers: StationMarker[] = [];
  const geom = new THREE.BoxGeometry(1, 1, 1);
  const ring = new THREE.RingGeometry(5.5, 6.5, 32).rotateX(-Math.PI / 2);
  // a slim pillar along the dashed line: a 1 px line alone is lost against the camera picture
  const pillar = new THREE.CylinderGeometry(0.8, 0.8, 1, 10, 1, true).translate(0, 0.5, 0);
  const shaftMats = new Map<string, { line: THREE.LineDashedMaterial; ring: THREE.MeshBasicMaterial; pillar: THREE.MeshBasicMaterial }>();
  const shaftMat = (colour: string) => {
    let m = shaftMats.get(colour);
    if (!m) {
      const c = new THREE.Color(colour).lerp(new THREE.Color('#ffffff'), 0.35);
      m = {
        line: new THREE.LineDashedMaterial({ color: c, dashSize: 1.5, gapSize: 1, transparent: true, opacity: 0.7 }),
        ring: new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false }),
        pillar: new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false }),
      };
      shaftMats.set(colour, m);
    }
    return m;
  };
  /** one shaft per spot (lines sharing a station node get one) */
  const shafted: THREE.Vector3[] = [];
  for (const g of net.lines.values()) {
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(g.colour).lerp(new THREE.Color('#ffffff'), 0.5),
      transparent: true,
      opacity: opts.opacity ?? 0.8,
    });
    for (const ref of g.data.stations) {
      const p = pointAt(net, g.id, 0, ref.s, 0);
      const mesh = new THREE.Mesh(geom, mat);
      mesh.scale.set(10, 1.2, 120); // ~120 m platform, 10 m wide (generic, not sourced per station)
      mesh.position.set(p.x, p.y - 1.5, p.z);
      mesh.rotation.y = Math.atan2(p.dirX, p.dirZ);
      mesh.userData = { kind: 'station', id: ref.id, name: ref.name, line: g.id };
      group.add(mesh);
      markers.push({ id: ref.id, name: ref.name, line: g.id, mesh, position: mesh.position.clone() });
      const ground = opts.groundY?.(p.x, -p.z);
      if (ground !== undefined && ground - p.y > SHAFT_MIN_DEPTH_M && !shafted.some((v) => Math.hypot(v.x - p.x, v.z - p.z) < 30)) {
        shafted.push(new THREE.Vector3(p.x, 0, p.z));
        const m = shaftMat(g.colour);
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(p.x, p.y - 0.9, p.z), new THREE.Vector3(p.x, ground, p.z)]), m.line);
        line.computeLineDistances();
        line.userData = { kind: 'shaft', id: ref.id };
        const top = new THREE.Mesh(ring, m.ring);
        top.position.set(p.x, ground + 0.15, p.z);
        top.userData = { kind: 'shaft', id: ref.id };
        const col = new THREE.Mesh(pillar, m.pillar);
        col.position.set(p.x, p.y - 0.9, p.z);
        col.scale.y = ground - (p.y - 0.9);
        col.userData = { kind: 'shaft', id: ref.id };
        group.add(line, top, col);
      }
    }
  }
  return { group, markers };
}

/**
 * Pool of train meshes keyed by train id. All trains are solid signal yellow with black edges and
 * line-coloured ends; live trains are opaque, timetable-only ones slightly see-through.
 */
export class TrainLayer {
  readonly group = new THREE.Group();
  private meshes = new Map<string, THREE.Group>();
  private geo = trainGeometries();
  /**
   * 3D arrow in the line colour, a little ahead of the front of the train, pointing the way it's
   * going (+z in the train's frame). Kept clear of the car body: surfaces in the same plane flicker
   * (z-fighting).
   */
  private arrowGeom = (() => {
    const shaft = new THREE.CylinderGeometry(0.4, 0.4, 2, 12).rotateX(Math.PI / 2).translate(0, 0, 1);
    const head = new THREE.ConeGeometry(1.3, 2.6, 16).rotateX(Math.PI / 2).translate(0, 0, 2 + 1.3);
    return mergeGeometries([shaft, head])!.translate(0, 0, CAR_LEN / 2 + 1);
  })();
  private doorMat = new THREE.MeshBasicMaterial({ color: '#2a2f38' });
  private gangwayMat = new THREE.MeshBasicMaterial({ color: '#1a1d22' });
  private bodyLive = new THREE.MeshStandardMaterial({ color: TRAIN_COLOUR, emissive: TRAIN_COLOUR, emissiveIntensity: 0.55, roughness: 0.5 });
  private bodySim = new THREE.MeshStandardMaterial({
    color: TRAIN_COLOUR,
    emissive: TRAIN_COLOUR,
    emissiveIntensity: 0.55,
    roughness: 0.5,
    transparent: true,
    opacity: 0.6,
    depthWrite: false,
  });
  private edgeMat = new THREE.LineBasicMaterial({ color: '#111111' });
  private arrowMats = new Map<string, THREE.Material>();
  private badgeMats = new Map<string, THREE.Material>();
  /** floating "U3 → destination" labels (AR) */
  labels = false;
  /** camera position in this layer's frame and vertical FOV, for label sizing */
  view: { cam: THREE.Vector3; vFov: number; labelRange: number } | null = null;
  /** draw a dashed vertical line from each train up to ground level */
  depthLines = false;
  /** ground height (in the network's height frame) at a local position, for depth lines */
  groundY: (east: number, north: number) => number = () => 0;
  /** scale factor for train size (helps visibility when zoomed out) */
  scale = 1;
  visibleLines = new Set<string>();
  /**
   * Trains to mark: 'yours' (goes to the user's destination, not yet left their station): green
   * glow + label; 'missed' (just left their station): red, fading out with `fade` (1 -> 0).
   */
  highlight: (t: Train) => { kind: 'yours' | 'missed'; fade: number } | null = () => null;
  /** label range for highlighted trains, metres (you want to see yours coming from far away) */
  highlightLabelRange = 1500;
  /**
   * Marked trains' labels drawn by the app (HTML pins on a stick, over everything) instead of as
   * sprites: when on, they're listed in `marked` each update, with their world position.
   */
  domMarks = false;
  marked: { train: Train; world: THREE.Vector3; mark: 'yours' | 'missed'; fade: number; colour: string }[] = [];
  /** glow shell around one car; a little longer, so the shells overlap across the gangways */
  private glowGeom = new THREE.BoxGeometry(TRAIN_DIMENSIONS.width + 1.2, TRAIN_DIMENSIONS.height + 1.2, CAR_LEN + 1.6);
  private missedGlowMat = new THREE.MeshBasicMaterial({
    color: '#e74c3c',
    transparent: true,
    opacity: 0.3,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  private glowMat = new THREE.MeshBasicMaterial({
    color: '#2ecc71',
    transparent: true,
    opacity: 0.3,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  constructor(private net: () => Network) {
    this.group.name = 'trains';
  }

  private badgeMaterial(line: string, colour: string) {
    let m = this.badgeMats.get(line);
    if (!m) {
      m = new THREE.MeshBasicMaterial({ map: lineBadgeTexture(line, colour), transparent: true, polygonOffset: true, polygonOffsetFactor: -2 });
      this.badgeMats.set(line, m);
    }
    return m;
  }

  private arrowMaterial(colour: string) {
    let m = this.arrowMats.get(colour);
    if (!m) {
      m = new THREE.MeshStandardMaterial({ color: colour, emissive: colour, emissiveIntensity: 0.6, roughness: 0.4 });
      this.arrowMats.set(colour, m);
    }
    return m;
  }

  /**
   * Slide instead of jump: when a train's computed position jumps (a new live delay, the timing
   * lead changed), the drawn train glides to it over a few seconds rather than vanishing and
   * reappearing. Off for the debug map's time scrubber, where jumps are wanted.
   */
  smoothing = true;
  /** time constant of the slide, seconds (about 3x this to settle) */
  smoothingTau = 1.2;
  private smooth = new Map<string, { track: string; target: number; offset: number; at: number }>();

  /** drawn position along the track: the computed one plus a correction offset that decays */
  private smoothed(t: Train, now: number): number {
    const target = t.distanceAlongTrack;
    const st = this.smooth.get(t.id);
    if (!this.smoothing || !st || st.track !== t.track || now - st.at > 2000) {
      this.smooth.set(t.id, { track: t.track, target, offset: 0, at: now });
      return target;
    }
    const dt = (now - st.at) / 1000;
    const delta = target - st.target;
    // more than the train could have moved in that time: a correction, not motion
    if (Math.abs(delta) > t.speed * dt * 1.5 + 3) st.offset = st.target + st.offset - target;
    st.offset *= Math.exp(-dt / this.smoothingTau);
    if (Math.abs(st.offset) < 0.05 || Math.abs(st.offset) > 3000) st.offset = 0;
    st.target = target;
    st.at = now;
    return target + st.offset;
  }

  update(trains: Train[], filter?: (t: Train, pos: THREE.Vector3) => boolean) {
    const net = this.net();
    const seen = new Set<string>();
    const now = performance.now();
    this.marked = [];
    for (const t of trains) {
      if (this.visibleLines.size && !this.visibleLines.has(t.line)) continue;
      const s = this.smoothed(t, now);
      const p = pointAt(net, t.track, t.direction, s);
      const pos = new THREE.Vector3(p.x, p.y + TRAIN_DIMENSIONS.height / 2, p.z);
      if (filter && !filter(t, pos)) continue;
      seen.add(t.id);
      let obj = this.meshes.get(t.id);
      const colour = net.lines.get(t.line)?.colour ?? '#ffffff';
      const hl = this.highlight(t);
      const mark = hl?.kind ?? null;
      if (!obj || obj.userData.live !== t.isLive || obj.userData.headsign !== t.headsign || obj.userData.mark !== mark) {
        if (obj) this.disposeLabel(obj);
        if (obj) this.group.remove(obj);
        obj = this.makeTrain(colour, t, mark);
        this.meshes.set(t.id, obj);
        this.group.add(obj);
      }
      obj.userData.train = t;
      obj.position.copy(pos);
      obj.rotation.set(0, 0, 0);
      obj.rotation.y = Math.atan2(p.dirX, p.dirZ);
      obj.rotateX(-Math.atan(p.grade));
      obj.scale.setScalar(this.scale);
      this.bend(obj, t, s);
      const label = obj.getObjectByName('label') as THREE.Sprite | undefined;
      if (label) {
        const d = this.view ? this.group.localToWorld(pos.clone()).distanceTo(this.view.cam) : Infinity;
        label.visible =
          this.labels && !!this.view && !(mark && this.domMarks) && d < (mark ? this.highlightLabelRange : this.view.labelRange);
        // a missed train fades out
        (label.material as THREE.SpriteMaterial).opacity = mark === 'missed' ? hl!.fade : 1;
        if (label.visible) {
          // label lives in the train's rotated frame; undo rotation so it sits straight above
          obj.updateMatrixWorld(true);
          const above = obj.worldToLocal(this.group.localToWorld(pos.clone().add(new THREE.Vector3(0, TRAIN_DIMENSIONS.height / 2 + 1, 0))));
          label.position.copy(above);
          keepScreenSize(label, label.userData.aspect, Math.max(1, d), this.view!.vFov, 0.045, 1.2);
          label.scale.divideScalar(this.scale);
        }
      }
      if (mark && this.domMarks && this.view) {
        const world = this.group.localToWorld(pos.clone());
        if (world.distanceTo(this.view.cam) < this.highlightLabelRange) this.marked.push({ train: t, world, mark, fade: hl!.fade, colour });
      }
      if (mark === 'missed') {
        const glow = obj.getObjectByName('glow') as THREE.Mesh | undefined;
        if (glow) (glow.material as THREE.MeshBasicMaterial).opacity = 0.3 * hl!.fade;
      }
      const line = obj.getObjectByName('depthLine') as THREE.Line | undefined;
      if (line) {
        line.visible = this.depthLines;
        if (this.depthLines) {
          // ground point straight above the train, expressed in the train's rotated local frame
          obj.updateMatrixWorld(true);
          const top = obj.worldToLocal(this.group.localToWorld(new THREE.Vector3(pos.x, this.groundY(pos.x, -pos.z), pos.z)));
          const arr = line.geometry.attributes.position as THREE.BufferAttribute;
          arr.setXYZ(0, 0, 0, 0);
          arr.setXYZ(1, top.x, top.y, top.z);
          arr.needsUpdate = true;
          line.computeLineDistances();
          line.geometry.computeBoundingSphere();
        }
      }
    }
    this.glowMat.opacity = 0.22 + 0.16 * Math.sin(performance.now() / 250);
    for (const [id, st] of this.smooth) if (now - st.at > 5000) this.smooth.delete(id);
    for (const [id, obj] of this.meshes) {
      if (!seen.has(id)) {
        this.disposeLabel(obj);
        this.group.remove(obj);
        this.meshes.delete(id);
      }
    }
  }

  private bendMat = new THREE.Matrix4();
  private bendInv = new THREE.Matrix4();
  private bendQ = new THREE.Quaternion();
  private bendE = new THREE.Euler();
  private bendV = new THREE.Vector3();
  private bendOne = new THREE.Vector3(1, 1, 1);
  private ends: THREE.Vector3[] = [];

  /**
   * Put each car on the track at its own distance, so the train follows curves (and dips) instead
   * of cutting across them as one rigid box. The train's group stays at its centre, as before
   * (labels, taps and ride mode use it); the cars are placed in its frame.
   */
  private bend(obj: THREE.Group, t: Train, s: number) {
    const net = this.net();
    const sign = t.direction === 0 ? 1 : -1;
    obj.updateMatrix();
    this.bendInv.copy(obj.matrix).invert();
    const D = TRAIN_DIMENSIONS;
    let k = 0;
    for (const child of obj.children) {
      if (child.name !== 'car') continue;
      const z = child.userData.z as number;
      const p = pointAt(net, t.track, t.direction, s + sign * z * this.scale);
      // the car's pose in the layer's frame, then in the train group's
      this.bendE.set(-Math.atan(p.grade), Math.atan2(p.dirX, p.dirZ), 0, 'YXZ');
      this.bendQ.setFromEuler(this.bendE);
      this.bendV.set(p.x, p.y + (D.height / 2) * this.scale, p.z);
      this.bendMat.compose(this.bendV, this.bendQ, this.bendOne.setScalar(this.scale));
      this.bendMat.premultiply(this.bendInv);
      this.bendMat.decompose(child.position, child.quaternion, child.scale);
      // where this car's back and front ends are (train group frame), for the gangways
      const half = CAR_LEN / 2;
      (this.ends[k * 2] ??= new THREE.Vector3()).set(0, 0, -half).applyMatrix4(child.matrix.compose(child.position, child.quaternion, child.scale));
      (this.ends[k * 2 + 1] ??= new THREE.Vector3()).set(0, 0, half).applyMatrix4(child.matrix);
      k++;
    }
    // each gangway spans the front of one car to the back of the next
    let j = 0;
    for (const child of obj.children) {
      if (child.name !== 'gangway') continue;
      const a = this.ends[j * 2 + 1];
      const b = this.ends[j * 2 + 2];
      child.position.copy(a).add(b).multiplyScalar(0.5);
      this.bendV.copy(b).sub(a);
      const len = this.bendV.length();
      if (len > 1e-4) child.quaternion.setFromUnitVectors(Z_AXIS, this.bendV.divideScalar(len));
      child.scale.set(1, 1, len + 0.2);
      j++;
    }
  }

  private makeTrain(colour: string, t: Train, mark: 'yours' | 'missed' | null = null): THREE.Group {
    const live = t.isLive;
    const g = new THREE.Group();
    g.userData.live = live;
    g.userData.headsign = t.headsign;
    g.userData.mark = mark;
    g.userData.yours = mark === 'yours';
    // shell around each car: pulsing green for yours, red for missed (one material per train, so a
    // missed train's cars fade together)
    const glowMat = mark === 'yours' ? this.glowMat : mark === 'missed' ? this.missedGlowMat.clone() : null;
    g.userData.kind = 'train';
    const D = TRAIN_DIMENSIONS;
    for (let i = 0; i < D.cars; i++) {
      const geo = this.geo.cars[i];
      const car = new THREE.Group();
      car.name = 'car';
      car.userData.z = carZ(i);
      car.position.z = carZ(i);
      if (glowMat) {
        const glow = new THREE.Mesh(this.glowGeom, glowMat);
        glow.name = 'glow';
        glow.renderOrder = 4;
        car.add(glow);
      }
      const body = new THREE.Mesh(geo.body, live ? this.bodyLive : this.bodySim);
      body.userData.kind = 'train';
      body.renderOrder = 2;
      car.add(body);
      const edges = new THREE.LineSegments(geo.edges, this.edgeMat);
      edges.renderOrder = 3;
      car.add(edges);
      const doors = new THREE.Mesh(geo.doors, this.doorMat);
      doors.renderOrder = 3;
      car.add(doors);
      // line badges on the ends, sides and roof
      const badges = new THREE.Mesh(geo.badges, this.badgeMaterial(t.line, colour));
      badges.userData.kind = 'train';
      badges.renderOrder = 3;
      car.add(badges);
      if (i === D.cars - 1) {
        // direction of travel, in the line colour, just ahead of the front car
        const arrow = new THREE.Mesh(this.arrowGeom, this.arrowMaterial(colour));
        arrow.userData.kind = 'train';
        arrow.renderOrder = 2;
        car.add(arrow);
      }
      g.add(car);
      if (i < D.cars - 1) {
        const gangway = new THREE.Mesh(this.geo.gangway, this.gangwayMat);
        gangway.name = 'gangway';
        gangway.renderOrder = 2;
        gangway.position.z = carZ(i) + CAR_LEN / 2 + D.gangwayGap / 2;
        gangway.scale.z = D.gangwayGap + 0.2;
        g.add(gangway);
      }
    }
    if (this.labels) {
      const l = trainLabel(t.line, colour, t.headsign, live, mark);
      l.sprite.name = 'label';
      l.sprite.userData.aspect = l.aspect;
      l.sprite.visible = false;
      g.add(l.sprite);
    }
    const lg = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    const dl = new THREE.Line(lg, new THREE.LineDashedMaterial({ color: colour, dashSize: 1.5, gapSize: 1, transparent: true, opacity: 0.9 }));
    dl.name = 'depthLine';
    dl.visible = false;
    dl.frustumCulled = false;
    g.add(dl);
    return g;
  }

  private disposeLabel(obj: THREE.Object3D) {
    // a missed train's glow has its own material (it fades per train)
    const glow = obj.getObjectByName('glow') as THREE.Mesh | undefined;
    if (glow && glow.material !== this.glowMat) (glow.material as THREE.Material).dispose();
    const l = obj.getObjectByName('label') as THREE.Sprite | undefined;
    if (!l) return;
    const m = l.material as THREE.SpriteMaterial;
    m.map?.dispose();
    m.dispose();
  }

  /** Find the Train behind a raycast hit object. */
  static trainOf(obj: THREE.Object3D | null): Train | null {
    while (obj) {
      if (obj.userData?.train) return obj.userData.train as Train;
      obj = obj.parent;
    }
    return null;
  }

  get objects(): THREE.Object3D[] {
    return [...this.meshes.values()];
  }
}
