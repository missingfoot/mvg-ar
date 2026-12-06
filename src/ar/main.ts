/**
 * Mobile AR view (primary target: iPhone, Safari, portrait).
 *
 * LocAR.js drives camera feed, GPS and device orientation. We give LocAR our own local projection
 * (src/core/geo.ts) so its world coordinates are our metric frame shifted by the first GPS fix.
 * Scene content lives in `content`, offset so that our local origin (Marienplatz) lands where
 * LocAR puts it; heading calibration rotates content around the camera (LocAR smooths the camera
 * quaternion itself, so we must not modify it).
 */
import * as LocAR from 'locar';
import * as THREE from 'three';
import { Engine, loadData, type AppData, TRAIN_DIMENSIONS } from '../app/engine.ts';
import { geoToLocal, localProjection, localToGeo, ORIGIN } from '../core/geo.ts';
import { buildInterestIndex, DEFAULT_INTEREST, selectStations } from '../core/interest.ts';
import { ELEVATION_DATUM, nearestTrack, pathAlong, pointAt } from '../core/network.ts';
import { formatDistance } from '../render/labels.ts';
import { LAYERS, loadLayers, saveLayers, type LayerKey } from './layers.ts';
import { loadPrefs, PREFS, savePrefs } from './prefs.ts';
import { addRecent, loadRecents, removeRecent, saveRecents, type Recent } from '../core/recents.ts';
import { airportLandmark, centreLandmark, type Landmark } from '../core/landmarks.ts';
import { bestExit, type ExitAdvice } from '../core/exits.ts';
import { addPin, hasPin, loadPins, removePin, savePins, type Pin } from '../core/pins.ts';
import { pickTarget, trainFacts, type TapTarget } from '../core/identify.ts';
import { rideStatus, type RideStatus } from '../core/ride.ts';
import { stationModel } from '../core/stationview.ts';
import { renderStation } from './station.ts';
import { edgeOf, placePointer, pointerStyle, spreadOnEdges, type Viewport } from '../core/pointers.ts';
import { alignToTrack, angleDiff, bearingOf, findPlatform, GpsMonitor, HeadingGuard, type GpsState, type Platform, platformEnteredAt } from '../core/positioning.ts';
import type { Train } from '../core/trains.ts';
import { describeArrival, RouteIndex } from '../core/route.ts';
import { search } from '../core/destination.ts';
import { applyLog, observation, PLATFORM_ABOVE_RAIL, type DepthMethod, type DepthObservation } from '../core/depthlog.ts';
import { AR_TUNNEL, buildStations, buildTunnels, TrainLayer } from '../render/objects.ts';
import { RouteLayer } from '../render/route.ts';
import { StreetLayer } from '../render/streets.ts';
import { EntranceLayer } from '../render/entrances.ts';
import { DomBoards, type BoardContent } from './boards.ts';
import { pickJourney, planJourneys, walkSec, type Journey, type Ride } from '../core/journey.ts';
import { searchPlaces, type Place } from '../core/geocode.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const RANGE_M = 500;
const ENTRANCE_RANGE_M = 300;
/** map view: trains, stations, tunnels and streets drawn this far from you, metres: looking straight
 * down (all of it fits the screen anyway) ... */
const MAP_RANGE_M = 1500;
/** ...up to this far when looking across towards the horizon */
const MAP_RANGE_HORIZON_M = 4000;
/** map view: half of what fits across the screen, metres; the camera distance follows from it */
const MAP_HALF_WIDTH_M = 700;
/** map view: never draw further than this (the streets are built this far out), metres */
const MAP_RANGE_MAX_M = 5000;
/** map view: camera looks down at this angle when it opens; then it follows the phone's tilt */
const MAP_TILT_DEG = 55;
/** ...within these limits (15° = looking across towards the horizon, 88° = straight down) */
const MAP_TILT_MIN_DEG = 15;
const MAP_TILT_MAX_DEG = 88;
/** boards show for stations this close; the same as the arrows, so every arrow leads to a board */
const BOARD_RANGE_M = 1500;
/** journey planning: stations you could walk to as a start, straight-line metres */
const PLAN_WALK_M = 1500;
/** an address this close (straight line): just walk, no U-Bahn */
const WALK_ONLY_M = 700;
/** GPS lost: the nearest underground station within this of the last good fix is where you went down */
const LOST_GPS_STATION_M = 500;
/** your route's tube on the map: wide enough to read at a city-wide zoom */
const ROUTE_MAP_RADIUS_M = 9;
/** this close to an address destination counts as there (GPS is good to ~10-30 m in streets) */
const ARRIVED_M = 60;
/** stations within this angle of the view direction get a countdown board */
const BOARD_CONE_DEG = 50;
const MAX_BOARDS = 2;
/** boards kept drawn for nearby stations, so they appear instantly when you pan */
const BOARD_POOL = 8;
/** off-screen / on-screen station pointers */
const POINTER_RANGE_M = 1500;
/** trains going to your destination are drawn up to this far, metres */
const YOUR_TRAIN_RANGE_M = 1500;
/** a train you just missed stays red this long after leaving your station, ms */
const MISSED_SHOW_MS = 60_000;
/** ...fading out over the last part of it, ms */
const MISSED_FADE_MS = 20_000;
const MAX_POINTERS = 6;
const EYE_HEIGHT = 1.6;
/** platform edge to rail top (Siemens C2 floor height 1.1 m; platforms are level with the floor) */
/** LocAR's accuracy filter, metres */
const GPS_MIN_ACCURACY = 60;
const DEFAULT_HFOV_PORTRAIT = 53;
const STORE = 'mvg-ar-calibration';

const TEST_SPOTS = ['Marienplatz', 'Odeonsplatz', 'Sendlinger Tor', 'Münchner Freiheit'];

interface Calibration {
  heading: number;
  vertical: number;
  fov: number;
  /** run the train model this many seconds ahead (see FINDINGS "Train timing lead") */
  lead: number;
}

/**
 * ASSUMPTION: default lead, seconds. MVG realtime times are whole minutes, and on the first test
 * the real train was a little ahead of the model. Tune with the Lead slider and report back.
 */
const DEFAULT_LEAD_S = 20;

function loadCal(): Calibration {
  try {
    return { heading: 0, vertical: 0, fov: DEFAULT_HFOV_PORTRAIT, lead: DEFAULT_LEAD_S, ...JSON.parse(localStorage.getItem(STORE) ?? '{}') };
  } catch {
    return { heading: 0, vertical: 0, fov: DEFAULT_HFOV_PORTRAIT, lead: DEFAULT_LEAD_S };
  }
}

const DEPTH_LOG = 'mvg-ar.depthLog';
const TICKET_HINT = 'mvg-ar.ticketHintSeen';
const DEST = 'mvg-ar.destination';
function loadDepthLog(): DepthObservation[] {
  try {
    const v = JSON.parse(localStorage.getItem(DEPTH_LOG) ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
function saveDepthLog(log: DepthObservation[]) {
  localStorage.setItem(DEPTH_LOG, JSON.stringify(log));
}
/** share sheet on the phone (AirDrop, Mail, Files...), download elsewhere */
async function exportDepthLog(log: DepthObservation[]) {
  const json = JSON.stringify({ note: 'mvg-ar depth log: save as data/manual/depth-log.json and run npm run data', observations: log }, null, 1);
  const file = new File([json], 'depth-log.json', { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'mvg-ar depth log' });
      return;
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = 'depth-log.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function spotsFrom(data: AppData) {
  return TEST_SPOTS.map((name) => {
    const s = data.stations.find((x) => x.name === name)!;
    return { name, lat: s.lat, lon: s.lon };
  });
}

type DOEStatic = { requestPermission?: () => Promise<string> } | undefined;

/**
 * Start. The app needs camera, location and motion (compass) together, so they're asked together,
 * from one Start tap: iOS only asks for motion from a tap. If motion is already allowed (iOS answers
 * without a tap then, e.g. after a reload), there's no start screen at all. Camera and location are
 * remembered by Safari, not by the page (see FINDINGS.md: "Start screen").
 */
async function boot() {
  const data = await loadData();
  const spots = spotsFrom(data);
  const sel = $<HTMLSelectElement>('locSelect2');
  sel.innerHTML = '<option value="gps">Real GPS</option>';
  for (const s of spots) sel.insertAdjacentHTML('beforeend', `<option value="${s.name}">Fake GPS: ${s.name}</option>`);
  const params = new URLSearchParams(location.search);
  // ?fake=Marienplatz for testing; otherwise real GPS
  const loc = params.get('fake') ?? 'gps';
  const go = (permission: Promise<string>) => {
    $('startErr').textContent = '';
    start(data, spots, loc, permission).catch((e) => {
      $('start').hidden = false;
      $('startMsg').textContent = 'Couldn’t start.';
      $('startErr').textContent = String((e as Error).message ?? e);
      $('startBtn').hidden = false;
    });
  };
  const DOE = window.DeviceOrientationEvent as unknown as DOEStatic;
  const ask = DOE?.requestPermission?.bind(DOE);
  $('startBtn').addEventListener('click', () => {
    // iOS: requestPermission must be called synchronously inside the tap handler
    go(ask ? ask().catch((e) => `error: ${e}`) : Promise.resolve('granted'));
  });
  if (!ask) return go(Promise.resolve('granted'));
  // already allowed? then go straight in; otherwise wait for the Start tap
  const already = await ask().catch(() => 'needs tap');
  if (already === 'granted') return go(Promise.resolve('granted'));
  $('startMsg').textContent = 'See Munich’s U-Bahn tunnels and trains through the ground, live.';
  $('startBtn').hidden = $('startHint').hidden = false;
}

async function start(data: AppData, spots: ReturnType<typeof spotsFrom>, loc: string, permission: Promise<string>) {
  $('start').hidden = true;
  // absolute heights: the tunnels keep the real terrain shape (DGM5), and the scene is shifted so
  // the ground where you stand is at your feet
  // depths measured on this phone (depth log) replace the estimates straight away
  const baseDepths = data.depths;
  let depthLog = loadDepthLog();
  data.depths = applyLog(baseDepths, depthLog);
  const engine = new Engine(data, { trackOffset: 2, heightMode: 'absolute' });
  const cal = loadCal();

  const app = new LocAR.App({
    cameraOptions: { hFov: cal.fov, near: 0.3, far: 3000 },
    gpsOptions: { gpsMinDistance: 2, gpsMinAccuracy: GPS_MIN_ACCURACY },
    deviceOrientationOptions: { enabled: true, enablePermissionDialog: false, smoothingFactor: 0.25 },
    projection: localProjection,
  });
  const { camera, scene, renderer } = app;
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  scene.add(new THREE.AmbientLight(0xffffff, 1.5));
  const dl = new THREE.DirectionalLight(0xffffff, 1);
  dl.position.set(1, 3, 2);
  scene.add(dl);

  const locar = await app.start().catch((e: { code?: string; message?: string }) => {
    throw new Error(`${e.code ?? 'error'}: ${e.message ?? e}\nCamera access is required (HTTPS, and allow camera in Safari settings).`);
  });
  void permission.then((perm) => {
    if (perm !== 'granted') message(`Motion & orientation permission: ${perm}. Heading will not follow the phone.\nReload and allow access, or use drag-to-look.`, 8000);
  });

  // --- scene graph: pivot (at camera, rotated by heading offset) > content (local frame) --------
  const pivot = new THREE.Group();
  const content = new THREE.Group();
  pivot.add(content);
  scene.add(pivot);
  let tunnels = buildTunnels(engine.net, AR_TUNNEL);
  let stations = buildStations(engine.net, { opacity: 0.6, groundY: (e, n) => engine.groundY(e, n) });
  const trains = new TrainLayer(() => engine.net);
  trains.groundY = (east, north) => engine.groundY(east, north);
  trains.depthLines = true;
  trains.labels = true;
  trains.domMarks = true; // your / missed train: a pin on a stick (updateTrainPins)
  const camWorld = new THREE.Vector3();
  trains.view = { cam: camWorld, vFov: camera.fov, labelRange: 400 };
  let entrances = new EntranceLayer(engine.net, data.entrances, (east, north) => engine.groundY(east, north));
  const colourOf = (line: string) => engine.net.lines.get(line)?.colour ?? '#888888';
  const stationById = new Map(data.stations.map((st) => [st.id, st]));
  // next stop, "via Marienplatz", short trips: what a visitor needs to pick the right train
  const routes = new RouteIndex(data.schedule.patterns);
  const nameOf = (id: string) => stationById.get(id)?.name ?? '';
  const boards = new DomBoards($('boards'), $('dock'), colourOf, (a, here) => describeArrival(a, routes, nameOf, here));
  /** Departures button: boards and station arrows on/off */
  /** departure boards and station arrows: always on (the old Departures toggle is gone) */
  const boardsOn = true;
  /** layers switched on and off in Settings */
  const layers = loadLayers();
  /** map view: overview camera instead of the camera feed */
  let mapOn = false;
  const stationInfo = (id: string) => {
    const st = stationById.get(id);
    return { name: st?.name ?? '', lines: st?.lines ?? [] };
  };
  // Station complexes: OSM often maps each platform level as its own station node (Odeonsplatz
  // U3/U6 and U4/U5); one countdown board per station name covers all of them.
  interface Complex {
    name: string;
    ids: string[];
    /** each member node's position */
    parts: { east: number; north: number }[];
    east: number;
    north: number;
  }
  const complexes: Complex[] = [];
  const complexOf = new Map<string, Complex>();
  for (const st of data.stations) {
    const l = geoToLocal(st.lat, st.lon);
    let c = complexes.find((x) => x.name === st.name && Math.hypot(x.east - l.east, x.north - l.north) < 400);
    if (!c) complexes.push((c = { name: st.name, ids: [], parts: [], east: 0, north: 0 }));
    c.ids.push(st.id);
    c.parts.push({ east: l.east, north: l.north });
    c.east += (l.east - c.east) / c.ids.length; // running centroid
    c.north += (l.north - c.north) / c.ids.length;
    complexOf.set(st.id, c);
  }
  /** horizontal distance from you to the nearest part of a station */
  const distTo = (c: Complex) => Math.min(...c.parts.map((p) => Math.hypot(p.east - camLocal.east, p.north - camLocal.north)));
  /** station you're at (board in front of you), and stations that currently have a board */
  let hereComplex: Complex | null = null;
  const boardNames = new Set<string>();
  /** nearest station (other than the one you're at): green arrow, green distance on its board */
  let nearestName: string | null = null;
  const route = new RouteLayer();
  content.add(tunnels.group, stations.group, trains.group, entrances.group, route.group);

  // --- map view: a tilted overview, north up, with your position and view cone ------------------
  // A second camera in the pivot frame (centred on you, axes = local east/up/south), so it follows
  // you; it looks down at about 55°.
  const mapCam = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 5, 10000);
  pivot.add(mapCam);
  const youMat = new THREE.MeshBasicMaterial({ color: '#2f8cff', transparent: true, opacity: 0.35, depthTest: false, side: THREE.DoubleSide });
  const coneGeom = new THREE.CircleGeometry(160, 24, Math.PI / 2 - THREE.MathUtils.degToRad(30), THREE.MathUtils.degToRad(60));
  coneGeom.rotateX(-Math.PI / 2); // flat on the ground, the fan pointing north (-z)
  const you = new THREE.Group();
  const cone = new THREE.Mesh(coneGeom, youMat);
  cone.renderOrder = 10;
  // you: a small glowing blue ball (like the "you are here" dot of a sat-nav, but round), standing
  // on the ground at the tip of the view cone
  const YOU_R = 9;
  const ball = new THREE.Mesh(
    new THREE.SphereGeometry(YOU_R, 24, 16),
    new THREE.MeshPhongMaterial({ color: '#2f8cff', emissive: '#0b3d91', specular: '#ffffff', shininess: 60, depthTest: false }),
  );
  ball.position.y = YOU_R;
  ball.renderOrder = 12;
  const glowTex = (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d')!;
    const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    r.addColorStop(0, 'rgba(80,160,255,0.9)');
    r.addColorStop(0.35, 'rgba(47,140,255,0.45)');
    r.addColorStop(1, 'rgba(47,140,255,0)');
    g.fillStyle = r;
    g.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  })();
  const glow = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: glowTex, transparent: true, depthTest: false, depthWrite: false }),
  );
  glow.position.y = YOU_R;
  glow.renderOrder = 11;
  you.add(cone, glow, ball);
  you.visible = false;
  pivot.add(you);
  // faint streets (OSM), under everything else
  // built once out to the horizon range (cheap to draw, avoids rebuilding while you tilt)
  const streets = new StreetLayer(data.streets, (east, north) => engine.groundY(east, north), MAP_RANGE_MAX_M + 300, 800);
  streets.group.visible = false;
  content.add(streets.group);
  // the very bottom layer: drawn first and never hides anything (tunnels below the ground included)
  const mapLabelEls = new Map<string, HTMLElement>();
  const mapWorld = new THREE.Vector3();
  /** heading the map is turned to (follows the phone, smoothed), degrees */
  let mapHeading = 0;
  /** angle the map camera looks down at (follows the phone's tilt, smoothed), degrees */
  let mapTilt = MAP_TILT_DEG;
  /** how far the map draws, metres: further when looking towards the horizon */
  let mapRange = MAP_RANGE_M;
  /** pinch zoom: 1 = default; < 1 closer in, > 1 further out */
  let mapZoom = 1;
  const MAP_ZOOM_MIN = 0.2;
  const MAP_ZOOM_MAX = 3;
  {
    // two fingers anywhere on the map: pinch to zoom (a mouse wheel does the same on a computer)
    let pinch: { d: number; zoom: number } | null = null;
    const span = (e: TouchEvent) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
    const onMap = (e: Event) => mapOn && !(e.target as HTMLElement).closest?.('#sheet, #settings, #tickets, #where, #stack');
    const zoomTo = (z: number) => (mapZoom = THREE.MathUtils.clamp(z, MAP_ZOOM_MIN, MAP_ZOOM_MAX));
    addEventListener('touchstart', (e) => {
      if (e.touches.length === 2 && onMap(e)) pinch = { d: span(e), zoom: mapZoom };
    }, { passive: true });
    addEventListener('touchmove', (e) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault(); // no page zoom or scroll
      zoomTo((pinch.zoom * pinch.d) / Math.max(1, span(e)));
    }, { passive: false });
    addEventListener('touchend', (e) => {
      if (e.touches.length < 2) pinch = null;
    });
    // Safari's own pinch gesture: don't let it zoom the page
    addEventListener('gesturestart', (e) => mapOn && e.preventDefault());
    addEventListener('wheel', (e) => {
      if (!onMap(e)) return;
      e.preventDefault();
      zoomTo(mapZoom * Math.exp(e.deltaY * 0.002));
    }, { passive: false });
  }
  /** distance haze in the map, so the far edge melts into the background */
  const mapFog = new THREE.Fog('#141821', 1000, 3000);
  const tmpDir = new THREE.Vector3();
  /** each frame in map mode, before trains are placed: the overview camera follows you */
  function placeMapCam() {
    pivot.updateMatrixWorld(true);
    mapCam.aspect = innerWidth / innerHeight;
    // far enough that MAP_HALF_WIDTH_M fits either side on a narrow portrait screen
    let dist = MAP_HALF_WIDTH_M / (Math.tan(THREE.MathUtils.degToRad(mapCam.fov / 2)) * mapCam.aspect);
    // tilt follows the phone, like looking at a map on a table: phone pointed at the ground = straight
    // down, raised towards the horizon = looking across. Clamped so it never goes flat or flips.
    camera.getWorldDirection(tmpDir);
    const phoneDown = -THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(tmpDir.y, -1, 1)));
    const want = THREE.MathUtils.clamp(phoneDown, MAP_TILT_MIN_DEG, MAP_TILT_MAX_DEG);
    mapTilt += (want - mapTilt) * 0.2;
    const tilt = THREE.MathUtils.degToRad(mapTilt);
    // nearer when looking across, so the low view isn't a thin strip far away; and draw further
    const down = (mapTilt - MAP_TILT_MIN_DEG) / (MAP_TILT_MAX_DEG - MAP_TILT_MIN_DEG); // 0 horizon .. 1 down
    dist *= (0.4 + 0.6 * down) * mapZoom;
    // Like a sat-nav, you sit below the middle of the screen, lower the more you look towards the
    // horizon, so the ground ahead gets the room (straight down: nearly centred). The camera keeps
    // its height and pitch and moves forward; the horizon stays put, so no empty sky. Exact: the
    // direction to you is lowerBy half-screens below the view's centre.
    const lowerBy = 0.1 + 0.5 * (1 - down);
    const height = dist * Math.sin(tilt);
    const below = Math.atan(lowerBy * Math.tan(THREE.MathUtils.degToRad(mapCam.fov / 2)));
    const behind = height / Math.tan(Math.min(tilt + below, THREE.MathUtils.degToRad(89))); // camera behind you
    const ahead = height / Math.tan(tilt) - behind; // what it looks at, ahead of you
    // zoomed out or looking further ahead: draw further, so the edge of the view isn't empty
    const range = MAP_RANGE_HORIZON_M + (MAP_RANGE_M - MAP_RANGE_HORIZON_M) * down;
    mapRange = Math.min(MAP_RANGE_MAX_M, range * Math.max(1, mapZoom) + ahead);
    const f = tunnels.fade;
    if (f) {
      f.params.x = mapRange * 0.75;
      f.params.y = f.end = mapRange * 1.2;
    }
    // haze measured from the camera: clear around you, gone by the edge of the range
    mapFog.near = dist + mapRange * 0.45;
    mapFog.far = dist + mapRange * 1.1;
    // heading-up, like a car sat-nav: the camera stays behind you, so the world turns around you.
    // A little extra smoothing on top of the sensor's, so the map doesn't shiver.
    const diff = ((headingDeg - mapHeading + 540) % 360) - 180;
    mapHeading = (mapHeading + diff * 0.2 + 360) % 360;
    const h = THREE.MathUtils.degToRad(mapHeading);
    const fwd = { x: Math.sin(h), z: -Math.cos(h) }; // your heading, in the pivot frame
    mapCam.position.set(-fwd.x * behind, height, -fwd.z * behind);
    mapCam.far = dist + mapRange * 1.5;
    // the "you" marker keeps about the same size on screen
    you.scale.setScalar(Math.hypot(behind, height) / 1000);
    mapCam.lookAt(new THREE.Vector3(fwd.x * ahead, 0, fwd.z * ahead).applyMatrix4(pivot.matrixWorld));
    mapCam.updateProjectionMatrix();
    mapCam.updateMatrixWorld();
    mapCam.getWorldPosition(mapWorld);
    trains.view!.vFov = mapCam.fov;
  }
  function setMap(on: boolean) {
    mapOn = on;
    $('mapBtn').classList.toggle('on', on);
    $('mapBtn').textContent = on ? 'Camera' : 'Map';
    document.body.classList.toggle('mapmode', on);
    scene.background = on ? new THREE.Color('#141821') : null;
    scene.fog = on ? mapFog : null;
    you.visible = on;
    $('mapNorth').hidden = !on;
    $('mapCredit').hidden = !on;
    if (on) mapHeading = headingDeg; // start facing where you look
    applyLayers();
    trains.view!.cam = on ? mapWorld : camWorld; // labels are sized for the camera that draws them
    // tunnels: fade out at the map's edge instead of a few hundred metres away, and drawn thicker
    const f = tunnels.fade;
    if (f) {
      const base = AR_TUNNEL.fade!;
      // (in the map, start/end follow the view range every frame: see placeMapCam)
      f.params.x = base.start;
      f.params.y = f.end = base.end;
      f.params.z = on ? 0.8 : base.minScale;
      f.widen.value = on ? 2.5 : 1;
    }
    // your station's docked board would cover half the map
    $('dockWrap').hidden = on;
    // (in the map, trains are already limited to the map's range; the camera itself can be far away)
    trains.highlightLabelRange = on ? Infinity : 1500;
  }
  /** what Settings' switches change outside the per-frame code */
  function applyLayers() {
    streets.group.visible = mapOn && layers.streets;
    route.group.visible = layers.route;
    route.setRadius(mapOn ? ROUTE_MAP_RADIUS_M : 1.1);
    $('mapLabels').hidden = !mapOn || !layers.mapNames;
    // in the map only your (or missed) trains keep a label; same in the camera with labels off
    trains.view!.labelRange = mapOn || !layers.trainLabels ? 0 : 400;
  }
  function updateMap() {
    streets.update(camLocal.east, camLocal.north);
    // you: at your height (street, or the platform underground); the cone turns with the phone
    you.position.set(0, camera.position.y - EYE_HEIGHT + 0.5, 0);
    // the glow breathes gently, so you spot yourself at a glance
    glow.scale.setScalar(YOU_R * (5.5 + 0.8 * Math.sin(performance.now() / 450)));
    cone.rotation.y = -THREE.MathUtils.degToRad(headingDeg);
    // compass: N points to north on the turned map
    $('mapCredit').style.bottom = `${$('sheet').getBoundingClientRect().height + 4}px`;
    $('mapNorth').style.transform = `rotate(${(-mapHeading).toFixed(1)}deg)`;
    // station names
    const v = new THREE.Vector3();
    const keep = new Set<string>();
    // keep names clear of the badges and destination chip at the top
    const topLimit = $('stack').getBoundingClientRect().bottom + 24;
    const cands: { c: Complex; dc: number; x: number; y: number }[] = [];
    for (const c of complexes) {
      const dc = distTo(c);
      if (dc > mapRange) continue;
      v.set(c.east, engine.groundY(c.east, c.north) + 2, -c.north);
      content.localToWorld(v);
      v.project(mapCam);
      if (v.z > 1 || Math.abs(v.x) > 1.2 || Math.abs(v.y) > 1.2) continue;
      const y = ((1 - v.y) / 2) * innerHeight;
      if (y < topLimit) continue;
      cands.push({ c, dc, x: ((v.x + 1) / 2) * innerWidth, y });
    }
    // names that would overlap: the destination wins, then the nearer station (zoomed out, many
    // stations crowd together)
    const isDest = (c: Complex) => !!dest && dest.name === c.name;
    // where your journey starts and changes
    const onRoute = new Set(plan?.rides.map((r) => r.fromName) ?? []);
    const rank = (c: Complex) => (isDest(c) ? 2 : onRoute.has(c.name) ? 1 : 0);
    cands.sort((a, b) => rank(b.c) - rank(a.c) || a.dc - b.dc);
    const placed: { l: number; r: number; t: number; b: number }[] = [];
    for (const { c, dc, x: sx, y } of cands) {
      let el = mapLabelEls.get(c.name);
      if (!el) {
        el = document.createElement('div');
        el.className = 'ml';
        el.textContent = c.name;
        $('mapLabels').append(el);
        mapLabelEls.set(c.name, el);
      }
      // centred over the station, but kept on screen (measured while shown: hidden it's 0 wide)
      el.hidden = false;
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const x = Math.min(innerWidth - 4 - w / 2, Math.max(4 + w / 2, sx));
      const box = { l: x - w / 2 - 2, r: x + w / 2 + 2, t: y - 1.2 * h - 2, b: y - 0.2 * h + 2 };
      if (placed.some((p) => box.l < p.r && box.r > p.l && box.t < p.b && box.b > p.t)) continue;
      placed.push(box);
      keep.add(c.name);
      el.classList.toggle('dest', isDest(c));
      el.classList.toggle('via', !isDest(c) && onRoute.has(c.name));
      el.style.opacity = dc > 2000 ? '0.6' : ''; // far away: dimmer, so near names stand out
      el.style.transform = `translate(${x.toFixed(0)}px, ${y.toFixed(0)}px) translate(-50%, -120%)`;
    }
    for (const [name, el] of mapLabelEls) el.hidden = !keep.has(name);
  }

  // --- your train / missed -------------------------------------------------------------------
  // Boarding station: the one you're at, else the nearest. A train to your destination that hasn't
  // left it yet is "your train" (green); once it has left, "missed" (red) for MISSED_SHOW_MS,
  // fading over the last MISSED_FADE_MS, then it's an ordinary train again.
  let boarding: { ids: Set<string>; at: number } | null = null;
  const boardingIds = () => {
    const now = performance.now();
    if (!boarding || now - boarding.at > 1000) {
      let best: Complex | null = hereComplex;
      if (!best) {
        let bd = Infinity;
        for (const c of complexes) {
          const d = distTo(c);
          if (d < bd) [bd, best] = [d, c];
        }
      }
      boarding = { ids: new Set(best?.ids ?? []), at: now };
    }
    return boarding.ids;
  };
  trains.highlight = (t) => {
    // on the train: that's the one
    if (ride) return t.id === ride.tripKey ? { kind: 'yours', fade: 1 } : null;
    if (!dest) return null;
    // with a journey plan: the train for its first ride (from its station, to where you change)
    const r0 = plan?.rides[0];
    const m = engine.trainMark(t, r0 ? idsOf(r0.fromName) : boardingIds(), r0 ? idsOf(r0.toName) : dest.ids, MISSED_SHOW_MS);
    if (!m) return null;
    if (m.kind === 'yours') return { kind: 'yours', fade: 1 };
    return { kind: 'missed', fade: Math.min(1, (MISSED_SHOW_MS - m.sinceMs) / MISSED_FADE_MS) };
  };

  // --- GPS / fake GPS / underground ---------------------------------------------------------
  // We run our own watchPosition and forward accepted fixes to LocAR via fakeGps(), so we decide
  // which fixes move the camera. Underground, iOS degrades to Wi-Fi/cell fixes (50-1000 m) or
  // stops; we then freeze the position (or snap to the station platform) and freeze the compass.
  type Mode = 'gps' | 'frozen' | 'platform';
  let posMode: Mode = 'gps';
  let platform: Platform | null = null;
  let manualPlatform = false;
  let frozenAlpha: number | null = null; // LocAR alphaOffset (rad) held while the compass is untrusted
  let gpsState: GpsState = 'good';
  const monitor = new GpsMonitor();
  const guard = new HeadingGuard();
  let fix: { lat: number; lon: number; acc: number; at: number } | null = null;
  let locked = false;
  let fake = loc !== 'gps' ? spots.find((s) => s.name === loc) ?? null : null;
  let watchId: number | null = null;

  const onFix = (p: GeolocationPosition) => {
    const c = p.coords;
    fix = { lat: c.latitude, lon: c.longitude, acc: c.accuracy, at: Date.now() };
    monitor.add({ lat: c.latitude, lon: c.longitude, acc: c.accuracy, t: fix.at });
    if (fake || locked || posMode !== 'gps') return;
    if (monitor.state(fix.at) === 'lost') return;
    locar.fakeGps(c.longitude, c.latitude, null, c.accuracy); // LocAR still applies its accuracy filter
  };
  const startWatch = () => {
    if (watchId !== null || !navigator.geolocation) return;
    watchId = navigator.geolocation.watchPosition(onFix, (e) => {
      // 2 (unavailable) and 3 (timeout) are normal underground; GpsMonitor turns them into 'lost'
      if (e.code === e.PERMISSION_DENIED) message('Location permission denied: allow location for this site in Safari settings.', 8000);
    }, {
      enableHighAccuracy: true,
      maximumAge: 0,
    });
  };
  const stopWatch = () => {
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
  };
  const placeAt = (east: number, north: number) => {
    const g = localToGeo(east, north);
    locar.fakeGps(g.lon, g.lat, null, 0);
  };
  const useLocation = async (name: string) => {
    fake = name === 'gps' ? null : spots.find((s) => s.name === name) ?? null;
    $<HTMLSelectElement>('locSelect2').value = name;
    if (fake) {
      exitSpecialMode();
      stopWatch();
      locar.fakeGps(fake.lon, fake.lat, EYE_HEIGHT, 5);
    } else if (!locked) {
      startWatch();
    }
  };

  /** Hold the compass at its last trusted value; heading then follows the gyroscope only. */
  const freezeHeading = (asOf: number) => {
    if (frozenAlpha !== null) return;
    frozenAlpha = guard.trusted(asOf) ?? app.deviceOrientationControls?.alphaOffset ?? null;
  };
  const enterPlatform = (p: Platform, manual: boolean) => {
    posMode = 'platform';
    platform = p;
    manualPlatform = manual;
    placeAt(p.east, p.north);
    freezeHeading(monitor.lastGood?.t ?? Date.now());
    showBanner();
  };
  const enterFrozen = () => {
    posMode = 'frozen';
    freezeHeading(monitor.lastGood?.t ?? Date.now());
    showBanner();
  };
  function exitSpecialMode() {
    posMode = 'gps';
    platform = null;
    manualPlatform = false;
    frozenAlpha = null;
    showBanner();
    const g = monitor.lastGood;
    if (g && !fake && !locked) locar.fakeGps(g.lon, g.lat, null, g.acc);
  }
  const snapToPlatform = () => {
    const ref = monitor.lastGood ?? monitor.latest;
    const here = ref ?? localToGeo(camLocal.east, camLocal.north);
    const p = findPlatform(engine.net, here.lat, here.lon, 400);
    if (!p) {
      message('No underground station within 400 m.', 3000);
      return;
    }
    enterPlatform(p, true);
  };
  const rideFwd = new THREE.Vector3();
  const alignNow = () => {
    let bearing: number;
    // on the train: the way it's going right now (the boarding platform's may be round a curve)
    if (rideBearing !== null) bearing = rideBearing;
    else if (platform) bearing = platform.bearing;
    else {
      const near = nearestTrack(engine.net, camLocal.east, camLocal.north);
      if (!near || near.horizontal > 60) {
        message('Stand within 60 m of a U-Bahn line (or on a platform) to line up.', 3000);
        return;
      }
      const tp = pointAt(engine.net, near.line, 0, near.s, 0);
      bearing = bearingOf(tp.dirX, tp.dirZ);
    }
    camera.getWorldDirection(tmp);
    const raw = (THREE.MathUtils.radToDeg(Math.atan2(tmp.x, -tmp.z)) + 360) % 360;
    setHeadingCal(Math.round(alignToTrack(raw, bearing) * 2) / 2);
    message('Lined up: the tunnel now runs the way you are pointing.', 2500);
  };
  /** where a station's depth comes from, in a few words */
  function depthKind(stationId: string) {
    if (depthLog.some((o) => o.stationId === stationId)) return 'your measurement';
    const d = engine.data.depths[stationId];
    if (d && !d.source.startsWith('AUTO')) return d.confidence === 'sourced' ? 'measured' : 'hand estimate';
    return d?.confidence === 'sourced' ? 'published depth' : 'estimated depth, ±5 m';
  }
  function showBanner() {
    const b = $('banner');
    // (on the train, the ride strip says where you are)
    if (posMode === 'gps' || fake || locked || ride || stationShown) {
      b.hidden = true;
      return;
    }
    b.hidden = false;
    $('bannerText').textContent =
      posMode === 'platform'
        ? `You're on the ${platform!.line} platform at ${platform!.name}, about ${platform!.depth.toFixed(0)} m underground (${depthKind(platform!.stationId)}). If the picture looks turned, point the phone along the tracks and tap "Line up".`
        : "No GPS down here, so your position is paused where you last had a signal. On a platform? Tap \"I'm on a platform\".";
    $('bannerAlign').hidden = posMode !== 'platform';
    $('bannerStation').hidden = !(posMode === 'platform' && stationDismissed);
    $('bannerSnap').hidden = posMode !== 'frozen';
  }

  // --- depth log: measure a station's depth on the spot -------------------------------------
  /** the platform the measurement is for: your platform in platform mode, else the nearest within 300 m */
  const depthTarget = () => {
    if (posMode === 'platform' && platform) return platform;
    const g = localToGeo(camLocal.east, camLocal.north);
    return findPlatform(engine.net, g.lat, g.lon, 300);
  };
  function showDepthInfo() {
    const p = depthTarget();
    const d = p ? engine.data.depths[p.stationId] : undefined;
    const mine = p ? depthLog.filter((o) => o.stationId === p.stationId).length : 0;
    $('depthInfo').textContent = p
      ? `${p.name} (${p.line}): rail ${p.depth.toFixed(1)} m below street, ${mine ? `your measurement${mine > 1 ? `s (${mine})` : ''}` : d?.confidence === 'sourced' ? 'published figure' : 'estimate'}. Enter street → platform floor:`
      : 'Depth log: go to (or above) an underground station to measure it.';
    $<HTMLButtonElement>('depthSave').disabled = !p;
    $('depthExport').textContent = `Export log (${depthLog.length})`;
  }
  function rebuildDepths() {
    engine.data.depths = applyLog(baseDepths, depthLog);
    engine.setNetworkOptions({});
    content.remove(tunnels.group, stations.group, entrances.group);
    tunnels = buildTunnels(engine.net, AR_TUNNEL);
    stations = buildStations(engine.net, { opacity: 0.6, groundY: (e, n) => engine.groundY(e, n) });
    entrances = new EntranceLayer(engine.net, data.entrances, (east, north) => engine.groundY(east, north));
    content.add(tunnels.group, stations.group, entrances.group);
    route.invalidate();
    planFor = ''; // redraw the route on the new track profile
    if (mapOn) setMap(true); // new tunnels need the map's fade settings
    if (platform) {
      const g = localToGeo(platform.east, platform.north);
      platform = findPlatform(engine.net, g.lat, g.lon, 400) ?? platform;
    }
    showBanner();
    showDepthInfo();
  }
  $('depthSave').addEventListener('click', () => {
    const p = depthTarget();
    const v = Number($<HTMLInputElement>('depthIn').value.replace(',', '.'));
    const method = $<HTMLSelectElement>('depthMethod').value as DepthMethod;
    if (!p || !Number.isFinite(v) || v <= 0) return message('Enter a number first.', 2000);
    const o = observation(p.stationId, p.name, method, v);
    if (o.platformDepth > 60) return message('That is deeper than any Munich station (max ~40 m).', 3000);
    depthLog = [...depthLog, o];
    saveDepthLog(depthLog);
    $<HTMLInputElement>('depthIn').value = '';
    rebuildDepths();
    message(`Saved: ${p.name} platform ${o.platformDepth} m below street.`, 2500);
  });
  $('depthUndo').addEventListener('click', () => {
    if (!depthLog.length) return;
    const last = depthLog[depthLog.length - 1];
    depthLog = depthLog.slice(0, -1);
    saveDepthLog(depthLog);
    rebuildDepths();
    message(`Removed ${last.name} (${last.platformDepth} m).`, 2500);
  });
  $('depthExport').addEventListener('click', () => exportDepthLog(depthLog));

  await useLocation(fake ? fake.name : 'gps');
  if (!fake) message('Waiting for GPS…', 4000);

  // --- desktop fallback: drag to look if no orientation events arrive -------------------------
  let orientationEvents = 0;
  const countOrientation = (e: DeviceOrientationEvent) => {
    if (e.alpha !== null || e.beta !== null) orientationEvents++; // desktop browsers fire empty events
  };
  addEventListener('deviceorientation', countOrientation);
  addEventListener('deviceorientationabsolute', countOrientation as EventListener);
  const look = { yaw: 0, pitch: -0.6, dragging: false, x: 0, y: 0 };
  Object.assign(window, { look, engine, camera, scene }); // console debugging
  // (counted from when motion access is granted: on iPhone that can wait for the Start tap)
  const desktopCheck = (ms: number) => setTimeout(() => {
    if (orientationEvents > 0) return;
    document.body.classList.add('desktop');
    app.deviceOrientationControls?.disconnect();
    message('No orientation sensor: drag to look around.', 3000);
    const el = renderer.domElement;
    el.addEventListener('pointerdown', (e) => Object.assign(look, { dragging: true, x: e.clientX, y: e.clientY }));
    addEventListener('pointerup', () => (look.dragging = false));
    addEventListener('pointermove', (e) => {
      if (!look.dragging) return;
      look.yaw += (e.clientX - look.x) * 0.004;
      look.pitch = Math.max(-1.5, Math.min(1.5, look.pitch + (e.clientY - look.y) * 0.004));
      look.x = e.clientX;
      look.y = e.clientY;
    });
  }, ms);
  void permission.then(() => desktopCheck(2500));

  // --- UI: calibration, HUD, lock ------------------------------------------------------------
  $('sheet').hidden = false;
  const bindRange = (id: keyof Calibration, fmt: (v: number) => string, apply: () => void) => {
    const input = $<HTMLInputElement>(id);
    input.value = String(cal[id]);
    $(`${id}Out`).textContent = fmt(cal[id]);
    input.addEventListener('input', () => {
      cal[id] = Number(input.value);
      $(`${id}Out`).textContent = fmt(cal[id]);
      localStorage.setItem(STORE, JSON.stringify(cal));
      apply();
    });
  };
  const applyFov = () => {
    app.origHfov = cal.fov;
    app.syncFovWithWebcam();
    camera.updateProjectionMatrix();
  };
  const setHeadingCal = (v: number) => {
    cal.heading = v;
    $<HTMLInputElement>('heading').value = String(v);
    $<HTMLInputElement>('heading').dispatchEvent(new Event('input'));
  };
  $('alignBtn').addEventListener('click', alignNow);
  $('bannerAlign').addEventListener('click', alignNow);
  $('snapBtn').addEventListener('click', snapToPlatform);
  $('bannerSnap').addEventListener('click', snapToPlatform);
  $('bannerExit').addEventListener('click', () => {
    exitSpecialMode();
    if (monitor.state(Date.now()) !== 'good') {
      message('GPS is still weak here; the position may jump.', 3000);
    }
  });
  bindRange('heading', (v) => `${v > 0 ? '+' : ''}${v}°`, () => {});
  bindRange('vertical', (v) => `${v > 0 ? '+' : ''}${v} m`, () => {});
  bindRange('fov', (v) => `${v}°`, applyFov);
  const applyLead = () => (engine.leadMs = cal.lead * 1000);
  bindRange('lead', (v) => `${v > 0 ? '+' : ''}${v} s`, applyLead);
  applyLead();
  $('resetCal').addEventListener('click', () => {
    Object.assign(cal, { heading: 0, vertical: 0, fov: DEFAULT_HFOV_PORTRAIT, lead: DEFAULT_LEAD_S });
    localStorage.removeItem(STORE);
    for (const k of ['heading', 'vertical', 'fov', 'lead'] as const) {
      $<HTMLInputElement>(k).value = String(cal[k]);
      $<HTMLInputElement>(k).dispatchEvent(new Event('input'));
    }
  });
  // calibration sliders sit in the bottom sheet, so you can line things up while looking
  const showCal = (on: boolean) => {
    $('cal').hidden = !on;
    $('calBtn').classList.toggle('on', on);
    if (on) {
      showSettings(false);
      showDepthInfo();
    }
  };
  $('calBtn').addEventListener('click', () => showCal($('cal').hidden === true));
  $('calDone').addEventListener('click', () => showCal(false));
  $('mapBtn').addEventListener('click', () => setMap(!mapOn));
  // --- destination: "Where to?" -----------------------------------------------------------
  const stationNames = [...new Set(data.stations.map((st) => st.name))].sort((a, b) => a.localeCompare(b, 'de'));
  /**
   * Where you're going. `name` is the station the trip ends at; for an address (`place`) that's
   * the nearby station the journey plan picks, so it can change as you move.
   */
  let dest: { name: string; label: string; ids: Set<string>; place?: { lat: number; lon: number; east: number; north: number } } | null = null;
  /** journey to it (see updatePlan) */
  let plan: Journey | null = null;
  let planFor = '';
  let planAt = 0;
  /** destinations picked before, newest first: one tap away when the search box is empty */
  let recents: Recent[] = loadRecents().filter((r) => stationNames.includes(r.name));
  /** your own pins (hotel...): shown like the city-centre pin, listed first in "Where to?" */
  let pins: Pin[] = loadPins();
  const setPins = (next: Pin[]) => {
    pins = next;
    savePins(pins);
    refreshPinMarks();
  };
  /** a 📌 button that pins or unpins a place */
  function pinButton(pin: Pin, onChange?: () => void) {
    const x = document.createElement('button');
    x.className = 'wrDel wrPin';
    const show = () => {
      const on = hasPin(pins, pin.label);
      x.classList.toggle('on', on);
      x.setAttribute('aria-label', `${on ? 'Unpin' : 'Pin'} ${pin.label}`);
    };
    x.textContent = '📌';
    show();
    x.addEventListener('click', () => {
      setPins(hasPin(pins, pin.label) ? removePin(pins, pin.label) : addPin(pins, pin));
      show();
      onChange?.();
    });
    return x;
  }
  const setDest = (name: string | null, label?: string, refresh = true, place?: { lat: number; lon: number }) => {
    dest = name ? { name, label: label ?? name, ids: new Set(data.stations.filter((st) => st.name === name).map((st) => st.id)) } : null;
    if (dest && place) dest.place = { ...place, ...geoToLocal(place.lat, place.lon) };
    if (dest) {
      const saved: Recent = { name: dest.name, label: dest.label, ...(place ? { lat: place.lat, lon: place.lon } : {}) };
      localStorage.setItem(DEST, JSON.stringify(saved));
      recents = addRecent(recents, saved);
      saveRecents(recents);
    } else localStorage.removeItem(DEST);
    $('destChip').hidden = !dest;
    $('destText').textContent = dest ? `To ${dest.label}` : '';
    $('whereBtn').classList.toggle('on', !!dest);
    planFor = '';
    if (refresh) {
      updatePlan();
      if (boardsOn) updateBoards();
    }
  };
  try {
    const saved = JSON.parse(localStorage.getItem(DEST) ?? 'null') as Recent | null;
    // (boards fill in on their first update)
    if (saved && stationNames.includes(saved.name)) setDest(saved.name, saved.label, false, placeOf(saved));
  } catch {
    localStorage.removeItem(DEST);
  }
  function placeOf(r: Recent) {
    return typeof r.lat === 'number' && typeof r.lon === 'number' ? { lat: r.lat, lon: r.lon } : undefined;
  }
  /** nearest station to a point and how far, straight line */
  function nearestStationTo(east: number, north: number) {
    let best: { c: Complex; d: number } | null = null;
    for (const c of complexes) {
      const d = Math.min(...c.parts.map((p) => Math.hypot(p.east - east, p.north - north)));
      if (!best || d < best.d) best = { c, d };
    }
    return best!;
  }
  const showWhere = (on: boolean) => {
    $('where').hidden = !on;
    if (on) {
      $<HTMLInputElement>('whereIn').value = '';
      renderResults('');
      setTimeout(() => $('whereIn').focus(), 50);
    }
  };
  function renderResults(q: string) {
    const box = $('whereResults');
    if (!q.trim()) return renderRecents(box);
    const results = q.trim() ? search(q, stationNames) : [];
    box.replaceChildren(
      ...results.map((r) => {
        const b = document.createElement('button');
        b.className = r.station ? 'wr' : 'wr note';
        b.innerHTML = '<span></span><small></small>';
        b.firstElementChild!.textContent = r.label;
        b.lastElementChild!.textContent = r.detail;
        if (r.station) {
          b.addEventListener('click', () => {
            setDest(r.station, r.station === r.label ? r.label : `${r.label} (${r.station})`);
            showWhere(false);
          });
        }
        return b;
      }),
    );
    const addr = document.createElement('div');
    addr.className = 'wrAddr';
    box.append(addr);
    searchAddresses(q, addr, results.length);
  }
  // addresses and places (Photon, OSM data): a moment after typing stops, newest query only
  let addrTimer = 0;
  let addrAbort: AbortController | null = null;
  function searchAddresses(q: string, box: HTMLElement, localCount: number) {
    clearTimeout(addrTimer);
    addrAbort?.abort();
    if (q.trim().length < 3) {
      if (!localCount) box.textContent = 'No U-Bahn station or place found.';
      return;
    }
    box.innerHTML = '<div class="wrHead">Addresses and places</div><div class="wrWait">Searching…</div>';
    addrTimer = window.setTimeout(() => {
      const ac = (addrAbort = new AbortController());
      searchPlaces(q, ac.signal)
        .then((places) => {
          if (ac.signal.aborted) return;
          box.replaceChildren();
          if (!places.length) {
            box.innerHTML = localCount ? '' : '<div class="wrWait">No U-Bahn station, place or address found.</div>';
            return;
          }
          const head = document.createElement('div');
          head.className = 'wrHead';
          head.textContent = 'Addresses and places';
          box.append(head, ...places.map(placeButton));
          const src = document.createElement('div');
          src.className = 'wrSrc';
          src.textContent = 'Search by Photon (komoot) · © OpenStreetMap contributors';
          box.append(src);
        })
        .catch((e) => {
          if (!ac.signal.aborted) box.innerHTML = `<div class="wrWait">Address search isn’t available right now.</div>`;
          console.warn(e);
        });
    }, 350);
  }
  function placeButton(pl: Place) {
    const l = geoToLocal(pl.lat, pl.lon);
    const near = nearestStationTo(l.east, l.north);
    const b = document.createElement('button');
    b.className = 'wr';
    b.innerHTML = '<span></span><small></small>';
    b.firstElementChild!.textContent = pl.label;
    b.lastElementChild!.textContent = `${pl.detail ? `${pl.detail} · ` : ''}U-Bahn ${near.c.name}, ${formatDistance(near.d)}`;
    b.addEventListener('click', () => goToPlace(pl));
    const row = document.createElement('div');
    row.className = 'wrRow';
    row.append(b, pinButton({ label: pl.label, lat: pl.lat, lon: pl.lon }));
    return row;
  }
  /** an address, place or pin as the destination: ends at the station the plan picks near it */
  function goToPlace(pl: { label: string; lat: number; lon: number }) {
    const l = geoToLocal(pl.lat, pl.lon);
    setDest(nearestStationTo(l.east, l.north).c.name, pl.label, true, { lat: pl.lat, lon: pl.lon });
    showWhere(false);
  }
  function renderRecents(box: HTMLElement) {
    const again = () => renderRecents(box);
    const heading = (t: string) => {
      const h = document.createElement('div');
      h.className = 'wrHead';
      h.textContent = t;
      return h;
    };
    // your pins first (tap to go, ✕ to remove), then "pin where I am" (say, at your hotel)
    const pinRows = pins.map((pn) => {
      const l = geoToLocal(pn.lat, pn.lon);
      const near = nearestStationTo(l.east, l.north);
      const row = document.createElement('div');
      row.className = 'wrRow';
      const b = document.createElement('button');
      b.className = 'wr';
      b.innerHTML = '<span></span><small></small>';
      b.firstElementChild!.textContent = `📌 ${pn.label}`;
      b.lastElementChild!.textContent = `Your pin · ${formatDistance(Math.hypot(l.east - camLocal.east, l.north - camLocal.north))} away · U-Bahn ${near.c.name}`;
      b.addEventListener('click', () => goToPlace(pn));
      const x = document.createElement('button');
      x.className = 'wrDel';
      x.setAttribute('aria-label', `Remove pin ${pn.label}`);
      x.textContent = '✕';
      x.addEventListener('click', () => {
        setPins(removePin(pins, pn.label));
        again();
      });
      row.append(b, x);
      return row;
    });
    const here = document.createElement('button');
    here.className = 'wr wrHere';
    here.innerHTML = '<span>📌 Pin where I am</span><small>Your hotel, say: find your way back from anywhere</small>';
    here.addEventListener('click', () => {
      const name = prompt('Name this pin', pins.some((p) => p.label === 'Hotel') ? '' : 'Hotel')?.trim();
      if (!name) return;
      const g = localToGeo(camLocal.east, camLocal.north);
      setPins(addPin(pins, { label: name, lat: g.lat, lon: g.lon }));
      again();
    });
    box.replaceChildren(...(pins.length ? [heading('Your pins'), ...pinRows] : []), here);
    if (!recents.length) return;
    box.append(
      heading('Recent'),
      ...recents.map((r) => {
        const row = document.createElement('div');
        row.className = 'wrRow';
        const b = document.createElement('button');
        b.className = 'wr';
        b.innerHTML = '<span></span><small></small>';
        b.firstElementChild!.textContent = r.label;
        b.lastElementChild!.textContent = placeOf(r) ? 'Address or place' : r.label === r.name ? 'U-Bahn station' : `U-Bahn: ${r.name}`;
        b.addEventListener('click', () => {
          setDest(r.name, r.label, true, placeOf(r));
          showWhere(false);
        });
        const x = document.createElement('button');
        x.className = 'wrDel';
        x.setAttribute('aria-label', `Remove ${r.label}`);
        x.textContent = '✕';
        x.addEventListener('click', () => {
          recents = removeRecent(recents, r.label);
          saveRecents(recents);
          again();
        });
        const pl = placeOf(r);
        if (pl) row.append(b, pinButton({ label: r.label, ...pl }, again), x);
        else row.append(b, x);
        return row;
      }),
    );
  }
  $('whereIn').addEventListener('input', () => renderResults($<HTMLInputElement>('whereIn').value));
  $('whereBtn').addEventListener('click', () => showWhere($('where').hidden === true));
  $('whereClose').addEventListener('click', () => showWhere(false));
  $('where').addEventListener('click', (e) => {
    if (e.target === $('where')) showWhere(false);
  });
  $('destText').addEventListener('click', () => showWhere(true));
  $('destClear').addEventListener('click', () => setDest(null));

  // --- journey plan (7b): to the destination, with changes if needed ---------------------------
  // Replanned every 20 s from where you are: at a station, from there; otherwise from any station
  // within a walk (fewest changes wins, so a slightly further station with a direct train can
  // beat the nearest one). Boards and "your train" then follow the ride from each station.
  const idsCache = new Map<string, Set<string>>();
  function idsOf(name: string) {
    let ids = idsCache.get(name);
    if (!ids) idsCache.set(name, (ids = new Set(data.stations.filter((st) => st.name === name).map((st) => st.id))));
    return ids;
  }
  function updatePlan() {
    const now = engine.clock.now() + engine.leadMs;
    if (!dest) {
      plan = null;
      planFor = '';
      route.set('', []);
      return renderPlan();
    }
    // (re-drawn every second: "leave in 3 min" counts down)
    if (planFor === dest.label && Math.abs(now - planAt) < 20_000) return renderPlan();
    // on the train the plan stays as it was (your position doesn't move underground)
    if (ride && plan) return renderPlan();
    planFor = dest.label;
    planAt = now;
    const place = dest.place;
    // an address: stations within a walk of it, with that walk counted; else the station itself
    const end = new Map<string, number>();
    if (place) {
      if (Math.hypot(place.east - camLocal.east, place.north - camLocal.north) < WALK_ONLY_M) {
        plan = null;
        route.set('', []);
        return renderPlan();
      }
      for (const c of complexes) {
        const d = Math.min(...c.parts.map((p) => Math.hypot(p.east - place.east, p.north - place.north)));
        if (d < PLAN_WALK_M) end.set(c.name, Math.min(end.get(c.name) ?? Infinity, walkSec(d)));
      }
      if (!end.size) end.set(dest.name, walkSec(nearestStationTo(place.east, place.north).d));
    } else end.set(dest.name, 0);
    const walk = new Map<string, number>();
    if (hereComplex) walk.set(hereComplex.name, 0);
    else {
      for (const c of complexes) {
        const d = distTo(c);
        if (d < PLAN_WALK_M) walk.set(c.name, Math.min(walk.get(c.name) ?? Infinity, walkSec(d)));
      }
      if (!walk.size && nearestName) walk.set(nearestName, walkSec(distTo(complexes.find((c) => c.name === nearestName)!)));
    }
    const trips = engine.plannerTrips();
    plan = !place && walk.has(dest.name) ? null : pickJourney(planJourneys(trips, nameOf, { walk }, { walk: end }, now), now);
    drawRoute(trips);
    // an address: the trip ends at the station the plan picked
    const last = plan?.rides[plan.rides.length - 1];
    if (place && last && last.toName !== dest.name) {
      dest.name = last.toName;
      dest.ids = idsOf(last.toName);
    }
    exitAdv = place && last ? exitFor(last, place) : null;
    renderPlan();
  }
  /** the plan's rides along the tracks (G1); cleared without a plan */
  function drawRoute(trips: { key: string; stations: string[] }[]) {
    if (!plan) return route.set('', []);
    const legs = plan.rides.map((r) => {
      const t = trips.find((x) => x.key === r.tripKey);
      const a = t ? t.stations.indexOf(r.from) : -1;
      const b = t ? t.stations.indexOf(r.to, a + 1) : -1;
      return { colour: colourOf(r.line), path: a >= 0 && b > a ? pathAlong(engine.net, t!.stations.slice(a, b + 1), r.line) : [] };
    });
    route.set(plan.rides.map((r) => `${r.line}:${r.from}>${r.to}`).join('|'), legs);
  }
  // best exit (7d): the entrance nearest the place, and which end of the train to ride in
  let exitAdv: ExitAdvice | null = null;
  const prefs = loadPrefs();
  function exitFor(r: { to: string; toName: string; prevTo: string }, place: { east: number; north: number }) {
    const ids = idsOf(r.toName);
    const at = stationById.get(r.to);
    const prev = stationById.get(r.prevTo);
    if (!at) return null;
    return bestExit(
      data.entrances.filter((e) => ids.has(e.stationId)),
      (e) => geoToLocal(e.lat, e.lon),
      place,
      geoToLocal(at.lat, at.lon),
      prev ? geoToLocal(prev.lat, prev.lon) : null,
      { stationName: r.toName, stepFree: prefs.stepFree },
    );
  }
  const clock = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
  /** redrawn every second: only touch the DOM on a change (so a tap on "Done" isn't lost) */
  function setPlanEl(el: HTMLElement, parts: (string | HTMLElement)[]) {
    const sig = parts.map((p) => (typeof p === 'string' ? p : `${p.className}:${p.textContent}`)).join('');
    if (el.dataset.sig !== sig) el.replaceChildren(...parts);
    el.dataset.sig = sig;
  }
  function renderPlan() {
    const el = $('destPlan');
    el.hidden = !dest;
    if (!dest) return;
    if (!plan) {
      const p = dest.place;
      const walkHere = p ? Math.hypot(p.east - camLocal.east, p.north - camLocal.north) : Infinity;
      // arrived: at the address, or at the station (for a station destination); one tap to clear
      const arrived = p ? walkHere < ARRIVED_M : hereComplex?.name === dest.name && !ride;
      if (arrived) {
        const done = document.createElement('button');
        done.className = 'pdone';
        done.textContent = 'Done';
        done.addEventListener('click', () => setDest(null));
        return setPlanEl(el, [`You’ve arrived at ${dest.label}. `, done]);
      }
      return setPlanEl(el, [
        walkHere < WALK_ONLY_M
          ? `It’s a ${Math.max(1, Math.round(walkSec(walkHere) / 60))} min walk from here.`
          : 'No U-Bahn route in the next 2 hours.',
      ]);
    }
    // 🚶 5 min · [U6] Münchner Freiheit › [U3] Olympiazentrum · 09:28
    const parts: (string | HTMLElement)[] = [];
    const walkMin = Math.round(plan.walkStartSec / 60);
    if (walkMin >= 2) {
      // when to set off: the walk plus the train's departure (glance, don't do the sum)
      const leaveIn = Math.round((plan.leaveMs - (engine.clock.now() + engine.leadMs)) / 60_000);
      const leave = document.createElement('b');
      leave.className = leaveIn <= 1 ? 'pl now' : 'pl';
      leave.textContent = leaveIn <= 0 ? 'Leave now' : `Leave in ${leaveIn} min`;
      parts.push(leave, ` · 🚶 ${walkMin} min to ${plan.rides[0].fromName} · `);
    }
    plan.rides.forEach((r, i) => {
      const badge = document.createElement('span');
      badge.className = 'pb';
      badge.textContent = r.line;
      badge.style.background = colourOf(r.line);
      parts.push(...(i ? [' › '] : []), badge, ` ${r.toName}`);
    });
    const walkEnd = Math.round(plan.walkEndSec / 60);
    if (exitAdv) {
      const end = exitAdv.trainEnd && exitAdv.trainEnd !== 'middle' ? `, ${exitAdv.trainEnd} of train` : '';
      const what = /(exit|lift)$/.test(exitAdv.name) ? exitAdv.name : `exit ${exitAdv.name}`;
      const noStepFree = prefs.stepFree && !exitAdv.stepFree ? ' (no step-free exit mapped)' : '';
      parts.push(` · ${what}${end}${noStepFree}`);
    }
    if (walkEnd >= 2) parts.push(` · 🚶 ${walkEnd} min`);
    const t = document.createElement('span');
    t.className = 'pt';
    t.textContent = ` · ${clock(plan.arriveMs)}`;
    parts.push(t);
    setPlanEl(el, parts);
  }
  /** what a station's board should mark: the ride the plan takes from there, else the destination */
  function boardTarget(c: Complex): BoardContent['dest'] {
    if (!dest) return null;
    const i = plan ? plan.rides.findIndex((r) => r.fromName === c.name) : -1;
    if (!plan) return dest;
    if (i < 0) return { ...dest, startAt: plan.rides[0].fromName };
    const r = plan.rides[i];
    const next = plan.rides[i + 1];
    return { name: r.toName, ids: idsOf(r.toName), then: next ? `change to ${next.line}` : undefined };
  }

  // --- on the train (7c): "get off in 3 stops" -----------------------------------------------
  // Underground nothing tells us where the train is, so this follows its timetable (with live
  // delays). It starts when you say "I'm on this train" (tap the train), or by itself when you
  // were waiting on the platform (platform mode) and the train the plan picked leaves: assumed,
  // with "Not on it" to undo. When it leaves your stop, you're put on that platform.
  let ride: { tripKey: string; offId: string | null; boardId: string | null; assumed: boolean } | null = null;
  let ridePhase: RideStatus['phase'] | null = null;
  /** on the train, underground: your eye moves with it (local metres; y in the network's frame) */
  let rideEye: { east: number; north: number; y: number } | null = null;
  /** compass bearing the train is travelling, degrees (G2): "Line up" on the train uses it */
  let rideBearing: number | null = null;
  /** trains you said you're not on: never assumed again */
  const notOn = new Set<string>();
  /** the planned first ride while you wait for it (the plan moves on to the next train once it leaves) */
  let waitingFor: Ride | null = null;
  function startRide(tripKey: string, assumed: boolean) {
    const trip = engine.tripInfo(tripKey);
    if (!trip) return;
    const now = engine.clock.now() + engine.leadMs;
    // where to get off: the plan's stop for this train, else your destination if it goes there
    const r = plan?.rides.find((x) => x.tripKey === tripKey);
    const ahead = trip.stations.slice(Math.max(0, trip.dep.findIndex((d) => d > now)));
    const offId = r?.to ?? (dest ? ahead.find((id) => dest!.ids.has(id)) : undefined) ?? null;
    ride = { tripKey, offId, boardId: r?.from ?? null, assumed };
    renderRide();
    showBanner();
  }
  /** `offId`: the stop the ride ended at, to put you on its platform (underground) */
  function endRide(offId: string | null) {
    ride = null;
    ridePhase = null;
    rideEye = null;
    planFor = '';
    renderRide();
    showBanner();
    if (posMode === 'gps') return;
    // not on it after all (or stopped following): back to the platform you were on
    if (!offId) {
      if (platform) placeAt(platform.east, platform.north);
      return;
    }
    const st = stationById.get(offId);
    const p = st && findPlatform(engine.net, st.lat, st.lon, 80);
    if (p) {
      enterPlatform(p, false);
      message(`You’re at ${p.name}.`, 3000);
    }
  }
  function autoRide(now: number) {
    if (ride) return;
    const w = waitingFor;
    if (w && now >= w.depMs) {
      waitingFor = null;
      if (now < w.depMs + 120_000 && posMode === 'platform' && hereComplex?.name === w.fromName && !notOn.has(w.tripKey)) {
        return startRide(w.tripKey, true);
      }
    }
    const r0 = plan?.rides[0];
    if (r0 && r0.depMs > now && hereComplex?.name === r0.fromName) waitingFor = r0;
  }
  const lineUp = document.createElement('button');
  lineUp.textContent = 'Line up';
  lineUp.setAttribute('aria-label', 'Point the phone along the train, then tap to line the picture up');
  lineUp.addEventListener('click', () => alignNow());
  function renderRide() {
    const el = $('ride');
    el.hidden = !ride;
    if (!ride) return;
    const trip = engine.tripInfo(ride.tripKey);
    const now = engine.clock.now() + engine.leadMs;
    const st = trip ? rideStatus(trip, ride.offId, ride.boardId, now, nameOf) : null;
    if (!trip || !st || st.phase === 'past') return endRide(st?.off.id ?? null);
    ridePhase = st.phase;
    const toEnd = !ride.offId;
    const i = plan ? plan.rides.findIndex((r) => r.tripKey === ride!.tripKey) : -1;
    const then = i >= 0 ? plan!.rides[i + 1] : undefined;
    const lastLeg = i >= 0 && !then;
    // head: [U6] → Klinikum Großhadern            [Not on it] / [✕]
    const head = document.createElement('div');
    head.className = 'rh';
    const b = document.createElement('span');
    b.className = 'pb';
    b.textContent = trip.line;
    b.style.background = colourOf(trip.line);
    const hs = document.createElement('span');
    hs.textContent = `→ ${trip.headsign}${ride.assumed ? ' · you’re on it?' : ''}`;
    const x = document.createElement('button');
    x.textContent = ride.assumed ? 'Not on it' : '✕';
    x.setAttribute('aria-label', ride.assumed ? 'I’m not on this train' : 'Stop following this train');
    const key = ride.tripKey;
    x.addEventListener('click', () => {
      notOn.add(key);
      endRide(null);
    });
    head.append(b, hs);
    // underground on the move: the compass is no use in a train, so offer to line the picture up
    // with the track (point the phone along the carriage and tap)
    const underway = posMode !== 'gps' && st.phase !== 'waiting';
    if (underway) head.append(lineUp);
    head.append(x);
    const main = document.createElement('div');
    main.className = 'rm';
    const sub = document.createElement('div');
    sub.className = 'rs';
    const stops = (n: number) => `${n} stop${n === 1 ? '' : 's'}`;
    const exitTip = lastLeg && exitAdv ? `${exitAdv.trainEnd && exitAdv.trainEnd !== 'middle' ? `ride at the ${exitAdv.trainEnd}, ` : ''}${exitAdv.name}` : '';
    const thenTip = then ? `then ${then.line} → ${then.headsign}, leaves ${clock(then.depMs)}` : '';
    const inMin = (ms: number) => (ms - now < 45_000 ? 'now' : `in ${Math.round((ms - now) / 60_000)} min`);
    if (st.phase === 'at') {
      main.textContent = toEnd ? `End of the line: ${st.off.name}` : `Get off here: ${st.off.name}`;
      sub.textContent = [exitTip, thenTip].filter(Boolean).join(' · ');
    } else if (st.phase === 'next') {
      main.textContent = toEnd ? `Next stop: ${st.off.name} (end)` : `Next stop: ${st.off.name}, get off`;
      sub.textContent = [`arrives ${inMin(st.off.arrMs)}`, exitTip, thenTip].filter(Boolean).join(' · ');
    } else {
      main.textContent = `${toEnd ? 'Ends at' : 'Get off at'} ${st.off.name} · ${stops(st.stops)} · ${clock(st.off.arrMs)}`;
      const nx = st.phase === 'waiting' ? 'leaves soon' : st.next ? `next: ${st.next.name} ${inMin(st.next.arrMs)}` : '';
      sub.textContent = [nx, exitTip].filter(Boolean).join(' · ');
    }
    el.className = st.phase === 'at' ? 'now' : st.phase === 'next' ? 'soon' : '';
    sub.hidden = !sub.textContent;
    // rebuilt every second: only touch the DOM on a change, so a tap on the button isn't lost
    const sig = `${el.className}|${hs.textContent}|${x.textContent}|${underway}|${main.textContent}|${sub.textContent}`;
    if (el.dataset.sig !== sig) el.replaceChildren(head, main, sub);
    el.dataset.sig = sig;
  }

  // --- station view: a flat timetable down in the station ------------------------------------
  // Losing GPS near an underground station (platform mode) means you've gone down into it. There
  // the camera picture helps little and the signs do the guiding, so the app becomes the
  // station's timetable: your train in the signs' words, then everything else. It goes when GPS
  // comes back or the train moves off (the ride strip takes over); "Camera view" puts the AR back
  // for this station, "Timetable" on the banner brings it back.
  let stationShown = false;
  /** station (name) you switched back to the camera at */
  let stationDismissed: string | null = null;
  function setStationShown(on: boolean) {
    if (on === stationShown) return;
    stationShown = on;
    $('station').hidden = !on;
    $('dockWrap').hidden = on;
    for (const id of ['boards', 'pointers', 'landmarks', 'mapLabels']) $(id).style.visibility = on ? 'hidden' : '';
    showBanner();
  }
  function updateStation() {
    if (posMode === 'gps') stationDismissed = null;
    // on the train (until it has left your stop and you're on that platform): the ride strip
    const moving = !!ride && ridePhase !== 'waiting';
    const c = posMode === 'platform' && platform && !moving ? complexOf.get(platform.stationId) ?? null : null;
    setStationShown(!!c && stationDismissed !== c.name);
    if (!stationShown || !c) return;
    const now = engine.clock.now() + engine.leadMs;
    const groups = c.ids.flatMap((id) => engine.arrivals(id));
    const i = plan ? plan.rides.findIndex((r) => r.fromName === c.name) : -1;
    const r = i >= 0 ? plan!.rides[i] : null;
    const next = i >= 0 ? plan!.rides[i + 1] : undefined;
    const tips: string[] = [];
    if (r && !next && exitAdv) {
      const end = exitAdv.trainEnd && exitAdv.trainEnd !== 'middle' ? `Ride at the ${exitAdv.trainEnd} of the train, ` : '';
      tips.push(`${end}${end ? 'for' : 'Way out:'} the ${exitAdv.name}${/(exit|lift)$/.test(exitAdv.name) ? '' : ' exit'}`);
    }
    if (next) tips.push(`Then change to ${next.line} Richtung ${next.headsign} (${clock(next.depMs)})`);
    // arrived: at the destination station itself
    let arrived: string | undefined;
    if (dest && dest.name === c.name && !r) {
      const way = exitAdv ? ` Way out: the ${exitAdv.name}${/(exit|lift)$/.test(exitAdv.name) ? '' : ' exit'}.` : '';
      arrived = `You’ve arrived at ${c.name}. Follow the “Ausgang” (exit) signs.${way}`;
    }
    const model = stationModel(c.name, groups, r ? { tripKey: r.tripKey, line: r.line, headsign: r.headsign, toName: r.toName, stops: r.stops } : null);
    const root = $('station');
    root.style.paddingTop = `${$('stack').getBoundingClientRect().bottom + 8}px`;
    root.style.paddingBottom = `${$('sheet').getBoundingClientRect().height + 12}px`;
    renderStation(root, model, { tips, arrived }, now, colourOf);
  }
  $('stCam').addEventListener('click', () => {
    stationDismissed = (platform && complexOf.get(platform.stationId)?.name) ?? null;
    updateStation();
  });
  $('bannerStation').addEventListener('click', () => {
    stationDismissed = null;
    updateStation();
  });

  // tickets: a plain help panel (not AR) pointing to the MVGO app
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /Android/.test(ua);
  $('mvgoIos').hidden = android;
  $('mvgoAndroid').hidden = ios;
  const showTickets = (on: boolean) => {
    $('tickets').hidden = !on;
    $('ticketsBtn').classList.toggle('on', on);
  };
  $('ticketsBtn').addEventListener('click', () => showTickets($('tickets').hidden === true));
  $('ticketsClose').addEventListener('click', () => showTickets(false));
  $('tickets').addEventListener('click', (e) => {
    if (e.target === $('tickets')) showTickets(false); // tap outside the card
  });

  // --- Settings: layer switches on top, developer tools (HUD, GPS lock, calibration) below ---------
  const showSettings = (on: boolean) => {
    $('settings').hidden = !on;
    $('setBtn').classList.toggle('on', on);
  };
  $('setBtn').addEventListener('click', () => showSettings($('settings').hidden === true));
  $('settingsClose').addEventListener('click', () => showSettings(false));
  $('settings').addEventListener('click', (e) => {
    if (e.target === $('settings')) showSettings(false); // tap outside the card
  });
  for (const pr of PREFS) {
    const row = document.createElement('label');
    row.className = 'layer';
    row.innerHTML = '<div class="lt"><b></b><small></small></div><span class="switch"><input type="checkbox" /><span></span></span>';
    row.querySelector('b')!.textContent = pr.title;
    row.querySelector('small')!.textContent = pr.hint;
    const input = row.querySelector('input')!;
    input.checked = prefs[pr.key];
    input.addEventListener('change', () => {
      prefs[pr.key] = input.checked;
      savePrefs(prefs);
      planFor = ''; // re-plan (and pick the exit again)
    });
    $('prefList').append(row);
  }
  for (const l of LAYERS) {
    const row = document.createElement('label');
    row.className = 'layer';
    row.innerHTML = '<div class="lt"><b></b><small></small></div><span class="switch"><input type="checkbox" /><span></span></span>';
    row.querySelector('b')!.textContent = l.title;
    row.querySelector('small')!.textContent = l.hint;
    const input = row.querySelector('input')!;
    input.checked = layers[l.key];
    input.dataset.layer = l.key;
    input.addEventListener('change', () => {
      layers[l.key] = input.checked;
      saveLayers(layers);
      applyLayers();
      if (boardsOn) pickBoards();
    });
    $('layerList').append(row);
  }
  applyLayers();
  $('hudBtn').addEventListener('click', () => {
    $('hud').hidden = !$('hud').hidden;
    $('hudBtn').classList.toggle('on', !$('hud').hidden);
  });
  $('lockBtn').addEventListener('click', () => {
    locked = !locked;
    $('lockBtn').classList.toggle('on', locked);
    $('lockBtn').textContent = locked ? 'Locked' : 'Lock';
    if (locked) stopWatch();
    else if (!fake) startWatch();
    showBanner();
  });
  $<HTMLSelectElement>('locSelect2').value = fake ? fake.name : 'gps';
  $<HTMLSelectElement>('locSelect2').addEventListener('change', (e) => void useLocation((e.target as HTMLSelectElement).value));

  // --- live polling: area of interest around the user, cone in viewing direction ---------------
  const idx = buildInterestIndex(data.stations, data.lines);
  const memory = new Map<string, number>();
  engine.live.start();

  // --- per-frame -----------------------------------------------------------------------------
  let originWorld: [number, number] | null = null;
  const camLocal = { east: 0, north: 0 };
  const tmp = new THREE.Vector3();
  const camContent = new THREE.Vector3();
  const groundAt = { east: Infinity, north: Infinity, y: 0 };
  let current: Train[] = [];
  let inRange = 0;
  let lastSlow = 0;
  let headingDeg = 0;

  renderer.setAnimationLoop(() => {
    if (!originWorld) {
      try {
        originWorld = locar.lonLatToWorldCoords(ORIGIN.lon, ORIGIN.lat);
      } catch {
        renderer.render(scene, camera); // no fix yet
        return;
      }
    }
    // orientation
    if (document.body.classList.contains('desktop')) {
      camera.rotation.set(look.pitch, -look.yaw, 0, 'YXZ');
    } else {
      const doc = app.deviceOrientationControls;
      if (doc) {
        // iOS: LocAR recomputes alphaOffset from webkitCompassHeading on every event. Re-assert the
        // held value right before update() so the camera uses gyro-relative alpha + frozen offset.
        if (frozenAlpha !== null) doc.alphaOffset = frozenAlpha;
        else if (gpsState === 'good' && !fake && doc.deviceOrientation) guard.record(Date.now(), doc.alphaOffset);
        doc.update();
      }
    }

    // camera position in our local frame
    camLocal.east = camera.position.x - originWorld[0];
    camLocal.north = -(camera.position.z - originWorld[1]);

    // ground under you (terrain model), looked up again after moving a couple of metres
    if (Math.hypot(camLocal.east - groundAt.east, camLocal.north - groundAt.north) > 2) {
      groundAt.east = camLocal.east;
      groundAt.north = camLocal.north;
      groundAt.y = engine.groundY(camLocal.east, camLocal.north);
    }
    // eye height: street level, or standing on the platform (content is shifted down by the ground
    // height, so a content-frame height h appears at h - ground)
    camera.position.y = rideEye
      ? rideEye.y - groundAt.y
      : posMode === 'platform' && platform
        ? platform.trackY + PLATFORM_ABOVE_RAIL + EYE_HEIGHT - groundAt.y
        : EYE_HEIGHT;

    // pivot at camera, rotated by the heading calibration; content offset back to the local frame
    pivot.position.set(camera.position.x, 0, camera.position.z);
    pivot.rotation.y = THREE.MathUtils.degToRad(-cal.heading);
    content.position.set(originWorld[0] - camera.position.x, cal.vertical - groundAt.y, originWorld[1] - camera.position.z);

    // compass heading of the view direction (for HUD and interest cone)
    camera.getWorldDirection(tmp);
    // content is rotated clockwise by cal.heading, so in the content frame we look cal.heading less
    headingDeg = (THREE.MathUtils.radToDeg(Math.atan2(tmp.x, -tmp.z)) - cal.heading + 360) % 360;

    // camera in world and content frames (for label sizing)
    camera.getWorldPosition(camWorld);
    trains.view!.vFov = camera.fov;
    content.updateMatrixWorld(true);
    content.worldToLocal(camContent.copy(camWorld));
    entrances.group.visible = layers.entrances;
    entrances.update(camContent, ENTRANCE_RANGE_M, camera.fov, stationInfo);
    if (boardsOn) {
      pickBoards();
      camera.updateMatrixWorld();
      boards.place(camera, content);
    }

    if (mapOn) {
      placeMapCam();
      // route width follows the zoom, in doubling steps (a rebuild per pinch frame would stutter)
      route.setRadius(ROUTE_MAP_RADIUS_M * 2 ** Math.max(0, Math.round(Math.log2(mapZoom))));
    }
    // trains within range
    current = engine.update();
    inRange = 0;
    trains.update(current, (t, pos) => {
      const d = Math.hypot(pos.x - camLocal.east, -pos.z - camLocal.north);
      if (d < RANGE_M) inRange++;
      // your trains (to the destination) stay visible further out, so you can watch them coming
      const ok = d < (mapOn ? mapRange : RANGE_M) || (d < YOUR_TRAIN_RANGE_M && !!trains.highlight(t));
      return ok;
    });
    // on the train, underground (nothing else says where you are): you move with it, standing on
    // its floor. Its timetable position, so it can be a little off.
    rideEye = null;
    rideBearing = null;
    if (ride && ridePhase !== 'waiting' && posMode !== 'gps') {
      const obj = trains.group.children.find((o) => (o.userData.train as Train | undefined)?.id === ride!.tripKey);
      if (obj) {
        const rail = obj.position.y - TRAIN_DIMENSIONS.height / 2;
        rideEye = { east: obj.position.x, north: -obj.position.z, y: rail + PLATFORM_ABOVE_RAIL + EYE_HEIGHT };
        // the train's nose (+z in its own frame) is the way it's going
        const fwd = rideFwd.set(0, 0, 1).applyQuaternion(obj.quaternion);
        rideBearing = bearingOf(fwd.x, fwd.z);
        if (Math.hypot(rideEye.east - camLocal.east, rideEye.north - camLocal.north) > 1) placeAt(rideEye.east, rideEye.north);
      }
    }
    // you're inside it: in the camera, its walls would fill the screen (the map still shows it)
    const inside = rideEye && !mapOn ? ride!.tripKey : null;
    for (const o of trains.group.children) {
      const id = (o.userData.train as Train | undefined)?.id;
      if (id) o.visible = id !== inside;
    }
    // tunnels thin out and fade with distance (shader), hidden only once fully faded
    tunnels.fade?.cam.copy(camContent);
    for (const c of tunnels.chunks) {
      c.mesh.visible = Math.hypot(c.centre.x - camLocal.east, -c.centre.z - camLocal.north) - c.radius < (tunnels.fade?.end ?? RANGE_M);
    }
    for (const m of stations.markers) {
      m.mesh.visible = Math.hypot(m.position.x - camLocal.east, -m.position.z - camLocal.north) < (mapOn ? mapRange : RANGE_M) + 100;
    }

    updatePointers();
    updateTrainPins();
    if (mapOn) updateMap();

    const now = performance.now();
    if (now - lastSlow > 1000) {
      lastSlow = now;
      slowUpdate();
    }
    // (station view covers the screen: no need to draw the 3D scene under it)
    if (!stationShown) renderer.render(scene, mapOn ? mapCam : camera);
  });

  function slowUpdate() {
    if (cardFor) renderCard();
    // GPS state machine (real GPS only)
    const t = Date.now();
    gpsState = monitor.state(t);
    if (!fake && !locked) {
      if (gpsState === 'lost' && posMode === 'gps' && monitor.lastGood) {
        const g = monitor.lastGood;
        // Lost GPS = gone underground (above-ground stations keep GPS). Which station: the one
        // whose entrance or platform you were at, else the nearest underground one; with none
        // within reach (you're in a building somewhere), just hold the position.
        const p = platformEnteredAt(engine.net, data.entrances, g.lat, g.lon) ?? findPlatform(engine.net, g.lat, g.lon, LOST_GPS_STATION_M);
        if (p) enterPlatform(p, false);
        else enterFrozen();
      } else if (gpsState === 'good' && posMode !== 'gps' && !manualPlatform) {
        exitSpecialMode();
        message('GPS back: following your position again.', 2500);
      }
    }

    // live polling selection
    const sel = selectStations(idx, { ...camLocal, headingDeg }, Date.now(), memory, { ...DEFAULT_INTEREST, budget: 5 });
    engine.live.setStations(sel.selection.map((s) => s.globalId));

    autoRide(engine.clock.now() + engine.leadMs);
    updatePlan();
    renderRide();
    if (boardsOn) updateBoards();
    updateStation();

    const dataMode = engine.mode;
    $('badge').className = `badge ${dataMode === 'live' ? 'live' : dataMode === 'partial' ? 'partial' : 'sim'}`;
    $('badge').textContent = dataMode === 'live' ? 'live' : 'scheduled times';
    const liveIn = current.filter((t) => t.isLive).length;
    $('inrange').textContent = `${inRange} train${inRange === 1 ? '' : 's'} in ${RANGE_M} m`;

    if (!$('hud').hidden) {
      const near = nearestTrack(engine.net, camLocal.east, camLocal.north);
      const euler = new THREE.Euler().setFromQuaternion(camera.quaternion, 'YXZ');
      const lastKnown = locar.getLastKnownLocation();
      const s = engine.stats;
      const closest = current
        .map((t) => ({ t, d: localDistanceTo(t) }))
        .filter((x) => x.d < RANGE_M)
        .sort((a, b) => a.d - b.d)[0];
      $('hud').textContent = [
        `${fake ? `FAKE GPS (${fake.name})` : `GPS ${gpsState}`}${locked ? ' · LOCKED' : ''} · mode ${posMode}${platform ? ` (${platform.name})` : ''}${frozenAlpha !== null ? ' · compass held' : ''}`,
        `lat ${lastKnown?.latitude.toFixed(6) ?? '–'}  lon ${lastKnown?.longitude.toFixed(6) ?? '–'}`,
        `accuracy ${fix ? `${Math.round(fix.acc)} m, ${Math.round((Date.now() - fix.at) / 1000)} s ago` : fake ? 'fake' : '–'}`,
        `local E ${camLocal.east.toFixed(0)} m  N ${camLocal.north.toFixed(0)} m from Marienplatz`,
        `ground ${(groundAt.y + ELEVATION_DATUM).toFixed(1)} m above sea level (DGM5)`,
        `heading ${headingDeg.toFixed(0)}° (cal ${cal.heading >= 0 ? '+' : ''}${cal.heading}°)  pitch ${THREE.MathUtils.radToDeg(euler.x).toFixed(0)}°`,
        `compass ${app.deviceOrientationControls?.deviceOrientation ? `${app.deviceOrientationControls.getCorrectedHeading().toFixed(0)}°` : 'none'}  events ${orientationEvents}`,
        near ? `nearest tunnel ${near.line}: ${near.horizontal.toFixed(0)} m away, ${near.depth.toFixed(1)} m deep` : '',
        `trains in range ${inRange} (${liveIn} live overall)`,
        closest ? `closest ${closest.t.line} → ${closest.t.headsign} ${closest.d.toFixed(0)} m${closest.t.isLive ? ' LIVE' : ''}` : '',
        `fov ${camera.fov.toFixed(1)}° v · vertical ${cal.vertical} m`,
        `live ${s.liveStatus}: ${s.polled} stations, ${s.requests} req, ${s.corrections} matched (${s.realtimeCorrections} rt)`,
        `polling: ${sel.selection.map((x) => x.name).join(', ')}`,
      ]
        .filter(Boolean)
        .join('\n');
    }
  }

  // --- station pointers: small edge arrows towards nearby stations that are off screen -----------
  // Nearest station green, others white fading with distance. Each carries the station's name and
  // distance, so you know what's there without turning round.
  const ptrRoot = $('pointers');
  const ptrEls: HTMLElement[] = [];
  const ptrTmp = new THREE.Vector3();
  let nearby: { c: Complex; d: number }[] = [];
  let lastNearby = 0;
  // Landmarks (city centre = Hauptbahnhof, airport): a pin with a line down to the spot when it's on
  // screen, an amber edge arrow when it isn't. Shown at any distance, in the camera and the map.
  const hbf = complexes.find((c) => c.name === 'Hauptbahnhof');
  const landmarks: Landmark[] = [airportLandmark(), ...(hbf ? [centreLandmark(hbf.east, hbf.north)] : [])];
  const lmRoot = $('landmarks');
  const lmEls = new Map<string, HTMLElement>();
  function lmEl(l: Landmark) {
    let el = lmEls.get(l.key);
    if (!el) {
      el = document.createElement('div');
      el.className = 'lm';
      el.innerHTML = '<div class="lmL"><b></b><small></small></div><div class="lmLine"></div><div class="lmDot"></div>';
      el.hidden = true;
      lmRoot.append(el);
      lmEls.set(l.key, el);
    }
    const b = el.querySelector('b')!;
    if (b.textContent !== l.title) b.textContent = l.title;
    el.style.setProperty('--lm', l.colour ?? '');
    return el;
  }
  // your pins: violet, at any distance (the hotel 5 km away is the point)
  let pinMarks: Landmark[] = [];
  function refreshPinMarks() {
    for (const [k, el] of lmEls) if (k.startsWith('pin:') && !hasPin(pins, k.slice(4))) (el.remove(), lmEls.delete(k));
    pinMarks = pins.map((p) => ({ key: `pin:${p.label}`, layer: 'pins', title: `📌 ${p.label}`, sub: 'Your pin', ...geoToLocal(p.lat, p.lon), colour: '#b388ff' }));
  }
  refreshPinMarks();
  // your exit at the destination: a green pin once you're close (from the platform, say)
  const EXIT_PIN_M = 1500;
  const exitLandmark = (): Landmark | null =>
    exitAdv && dest ? { key: 'exit', title: 'Your exit', sub: exitAdv.name, east: exitAdv.at.east, north: exitAdv.at.north, colour: '#3ddc84', maxM: EXIT_PIN_M } : null;
  // Your train (and a missed one): a label on a stick down to the train, drawn over station names
  // and everything else, so you can see where it is even when the 3D train is small or hidden.
  const tpEls = new Map<string, HTMLElement>();
  const tpTmp = new THREE.Vector3();
  function updateTrainPins() {
    const cam = mapOn ? mapCam : camera;
    const top = $('stack').getBoundingClientRect().bottom + 8;
    const bottom = innerHeight - $('sheet').getBoundingClientRect().height;
    const keep = new Set<string>();
    for (const m of trains.marked) {
      tpTmp.copy(m.world).project(cam);
      if (tpTmp.z > 1 || tpTmp.z < -1) continue;
      const x = ((tpTmp.x + 1) / 2) * innerWidth;
      const y = ((1 - tpTmp.y) / 2) * innerHeight;
      if (x < 0 || x > innerWidth || y < top + 30 || y > bottom) continue;
      const t = m.train;
      keep.add(t.id);
      let el = tpEls.get(t.id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'tp';
        el.innerHTML = '<div class="tpL"><span class="tpB"></span><span class="tpH"></span><span class="tpT"></span></div><div class="tpLine"></div><div class="tpDot"></div>';
        lmRoot.append(el);
        tpEls.set(t.id, el);
      }
      el.classList.toggle('missed', m.mark === 'missed');
      const badge = el.querySelector<HTMLElement>('.tpB')!;
      badge.textContent = t.line;
      badge.style.background = m.colour;
      el.querySelector('.tpH')!.textContent = t.headsign;
      el.querySelector('.tpT')!.textContent = m.mark === 'yours' ? 'your train' : 'missed';
      el.style.opacity = m.mark === 'missed' ? m.fade.toFixed(2) : '';
      // stick: long enough to lift the label clear of the station names, never into the badges
      const line = Math.max(10, Math.min(mapOn ? 64 : 80, y - top - 30));
      (el.children[1] as HTMLElement).style.height = `${line}px`;
      const w = el.offsetWidth;
      const cx = Math.min(innerWidth - 4 - w / 2, Math.max(4 + w / 2, x));
      el.style.transform = `translate(${cx.toFixed(0)}px, ${y.toFixed(0)}px) translate(-50%, -100%)`;
      (el.children[1] as HTMLElement).style.transform = (el.children[2] as HTMLElement).style.transform = `translateX(${(x - cx).toFixed(0)}px)`;
    }
    for (const [id, el] of tpEls) {
      if (keep.has(id)) continue;
      el.remove();
      tpEls.delete(id);
    }
  }
  // --- tap to identify (item 11): tap a train or station in the camera or on the map ----------
  // Nearest one on screen to the finger (trains first: they're the smaller target), then a short
  // card: a train's next stop and where it ends; a station's lines and next departures.
  const TAP_STATION_M = 1500;
  type Tapped = { kind: 'train'; train: Train } | { kind: 'station'; c: Complex };
  const tapTmp = new THREE.Vector3();
  function tapTargets(): TapTarget<Tapped>[] {
    const cam = mapOn ? mapCam : camera;
    cam.updateMatrixWorld();
    const out: TapTarget<Tapped>[] = [];
    const toScreen = (v: THREE.Vector3) => {
      v.project(cam);
      if (v.z > 1 || v.z < -1) return null;
      return { x: ((v.x + 1) / 2) * innerWidth, y: ((1 - v.y) / 2) * innerHeight };
    };
    for (const obj of trains.group.children) {
      const t = obj.userData.train as Train | undefined;
      if (!t || !obj.visible) continue;
      const s = toScreen(obj.getWorldPosition(tapTmp));
      // a little nearer than it is, so a train beats the station it's standing in
      if (s) out.push({ ...s, bias: 12, item: { kind: 'train', train: t } });
    }
    for (const c of complexes) {
      // in the camera, far stations bunch up on the horizon: a tap there shouldn't pick one
      if (!mapOn && distTo(c) > TAP_STATION_M) continue;
      tapTmp.set(c.east, engine.groundY(c.east, c.north) + (mapOn ? 0 : 3), -c.north);
      const s = toScreen(content.localToWorld(tapTmp));
      if (s) out.push({ ...s, item: { kind: 'station', c } });
      const label = mapLabelEls.get(c.name);
      if (mapOn && label && !label.hidden) {
        const r = label.getBoundingClientRect();
        out.push({ x: r.x + r.width / 2, y: r.y + r.height / 2, box: { l: r.left, t: r.top, r: r.right, b: r.bottom }, item: { kind: 'station', c } });
      }
    }
    return out;
  }
  const card = $('idCard');
  let cardFor: Tapped | null = null;
  const hideCard = () => {
    card.hidden = true;
    cardFor = null;
  };
  const badge = (line: string) => {
    const b = document.createElement('span');
    b.className = 'pb';
    b.textContent = line;
    b.style.background = colourOf(line);
    return b;
  };
  const row = (...kids: (string | HTMLElement)[]) => {
    const r = document.createElement('div');
    r.className = 'icr';
    for (const k of kids) {
      const s = document.createElement('span');
      s.append(k);
      r.append(s);
    }
    return r;
  };
  const inMin = (ms: number, now: number) => (ms - now < 45_000 ? 'now' : `${Math.round((ms - now) / 60_000)} min`);
  function renderCard() {
    if (!cardFor) return;
    const now = engine.clock.now() + engine.leadMs;
    const head = document.createElement('div');
    head.className = 'ich';
    const title = document.createElement('b');
    const close = document.createElement('button');
    close.textContent = '✕';
    close.setAttribute('aria-label', 'Close');
    close.addEventListener('click', hideCard);
    const parts: HTMLElement[] = [head];
    if (cardFor.kind === 'train') {
      const t = cardFor.train;
      title.textContent = `→ ${t.headsign}`;
      head.append(badge(t.line), title, close);
      const trip = engine.tripInfo(t.id);
      const sub = document.createElement('div');
      sub.className = 'ics';
      sub.textContent = `${t.isLive ? 'Live position' : 'Scheduled position'}${t.delaySeconds >= 60 ? ` · ${Math.round(t.delaySeconds / 60)} min late` : ''}`;
      parts.push(sub);
      if (trip) {
        const f = trainFacts(trip, t.nextStation, now, nameOf);
        if (f.next && f.next.name !== f.end.name) parts.push(row(f.next.here ? 'At' : 'Next', f.next.name, f.next.here ? 'now' : inMin(f.next.arrMs, now)));
        parts.push(row('Ends at', f.end.name, clock(f.end.arrMs)));
        if (f.stopsLeft > 2) parts.push(row('', `${f.stopsLeft - 1} more stops`, ''));
        if (dest && trip.stations.slice(trip.stations.indexOf(t.nextStation ?? '')).some((id) => dest!.ids.has(id))) {
          const n = document.createElement('div');
          n.className = 'icNote';
          n.textContent = `Goes to ${dest.name}`;
          parts.push(n);
        }
      } else if (t.state === 'terminus') parts.push(row('', 'Ends here', ''));
      if (trip) {
        const on = ride?.tripKey === t.id;
        const go = document.createElement('button');
        go.className = 'icGo';
        go.textContent = on ? 'I’m not on this train' : 'I’m on this train';
        go.addEventListener('click', () => {
          if (on) endRide(null);
          else startRide(t.id, false);
          hideCard();
        });
        parts.push(go);
      }
    } else {
      const c = cardFor.c;
      title.textContent = c.name;
      const lines = [...new Set(c.ids.flatMap((id) => stationById.get(id)?.lines ?? []))].sort();
      head.append(title, ...lines.map(badge), close);
      const d = distTo(c);
      const sub = document.createElement('div');
      sub.className = 'ics';
      sub.textContent = c === hereComplex ? 'You’re here' : `${formatDistance(d)} away · about ${Math.max(1, Math.round(walkSec(d) / 60))} min walk`;
      parts.push(sub);
      const next = c.ids
        .flatMap((id) => engine.arrivals(id))
        .map((g) => g.arrivals[0])
        .filter(Boolean)
        .sort((a, b) => a.depMs - b.depMs)
        .slice(0, 4);
      for (const a of next) parts.push(row(badge(a.line), a.headsign, inMin(a.depMs, now)));
      if (!next.length) parts.push(row('', 'No trains in the next 30 min', ''));
      if (c !== hereComplex && dest?.name !== c.name) {
        const go = document.createElement('button');
        go.className = 'icGo';
        go.textContent = `Go to ${c.name}`;
        go.addEventListener('click', () => {
          setDest(c.name, c.name);
          hideCard();
        });
        parts.push(go);
      }
    }
    // refreshed every second while open: only touch the DOM when something changed (a rebuild
    // between finger down and up would swallow a tap on "Go to")
    const sig = parts.map((p) => p.textContent).join('|');
    if (card.hidden || card.dataset.sig !== sig) card.replaceChildren(...parts);
    card.dataset.sig = sig;
    card.style.bottom = `${$('sheet').getBoundingClientRect().height + 10}px`;
    card.hidden = false;
  }
  {
    // a tap: short, and the finger hardly moved (a drag looks around, two fingers zoom)
    let down: { x: number; y: number; t: number; n: number } | null = null;
    const ignore = (e: Event) => !!(e.target as HTMLElement).closest?.('button, input, select, a, .board, #sheet, #idCard, #where, #settings, #tickets, #stack, #start, #cal');
    addEventListener('pointerdown', (e) => {
      down = ignore(e) ? null : { x: e.clientX, y: e.clientY, t: performance.now(), n: (down?.n ?? 0) + 1 };
    });
    addEventListener('touchstart', (e) => {
      if (e.touches.length > 1) down = null;
    }, { passive: true });
    addEventListener('pointerup', (e) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 12 || performance.now() - down.t > 500) return;
      const hit = pickTarget(e.clientX, e.clientY, tapTargets(), 40);
      down = null;
      if (!hit) return hideCard();
      cardFor = hit;
      renderCard();
    });
  }

  /** don't pin the spot you're standing on */
  const LANDMARK_MIN_M = 150;
  function updatePointers() {
    const t = performance.now();
    const cam = mapOn ? mapCam : camera;
    if (t - lastNearby > 500) {
      lastNearby = t;
      nearby = complexes
        .filter((c) => c !== hereComplex)
        .map((c) => ({ c, d: distTo(c) }))
        .filter((x) => x.d < POINTER_RANGE_M)
        .sort((a, b) => a.d - b.d)
        .slice(0, MAX_POINTERS);
      nearestName = nearby[0]?.c.name ?? null;
    }
    const sheetH = $('sheet').getBoundingClientRect().height;
    // below the badges and the destination chip, above the bottom sheet
    const top = Math.min(innerHeight / 2, Math.max(60, $('stack').getBoundingClientRect().bottom + 12));
    const vp: Viewport = { width: innerWidth, height: innerHeight, top, bottom: sheetH + 10, left: 12, right: 12 };
    cam.updateMatrixWorld();
    const withBoard = boards.onScreen();
    const off: { x: number; y: number; angle: number; colour: string; opacity: number; scale: number; label: string }[] = [];
    const ex = exitLandmark();
    for (const el of lmEls.values()) el.hidden = true;
    for (const l of [...landmarks, ...pinMarks, ...(ex ? [ex] : [])]) {
      const el = lmEl(l);
      const d = Math.hypot(l.east - camLocal.east, l.north - camLocal.north);
      // (the exit pin is still useful right next to it: which side of the street)
      if ((d < LANDMARK_MIN_M && !l.maxM) || d > (l.maxM ?? Infinity) || !(layers[(l.layer ?? l.key) as LayerKey] ?? true)) continue;
      ptrTmp.set(l.east, engine.groundY(l.east, l.north), -l.north);
      content.localToWorld(ptrTmp);
      cam.worldToLocal(ptrTmp);
      const pl = placePointer(ptrTmp.x, ptrTmp.y, ptrTmp.z, cam.fov, vp);
      const label = `${l.title} · ${formatDistance(d)}`;
      if (!pl.onScreen) {
        off.push({ x: pl.x, y: pl.y, angle: pl.angle, scale: 1.2, label, colour: l.colour ?? '#f5b041', opacity: 1 });
        continue;
      }
      el.hidden = false;
      const small = el.querySelector('small')!;
      const sub = `${l.sub} · ${formatDistance(d)}`;
      if (small.textContent !== sub) small.textContent = sub;
      // line down to the spot: long in the camera (it stands up out of the skyline), shorter on the
      // map; never reaching up into the badges
      const want = mapOn ? 46 : 90;
      const line = Math.max(10, Math.min(want, pl.y - vp.top - 40));
      (el.children[1] as HTMLElement).style.height = `${line}px`;
      const w = el.offsetWidth;
      const x = Math.min(innerWidth - 4 - w / 2, Math.max(4 + w / 2, pl.x));
      el.style.transform = `translate(${x.toFixed(0)}px, ${pl.y.toFixed(0)}px) translate(-50%, -100%)`;
      (el.children[1] as HTMLElement).style.transform = (el.children[2] as HTMLElement).style.transform = `translateX(${(pl.x - x).toFixed(0)}px)`;
    }
    (mapOn || !layers.arrows ? [] : nearby).forEach(({ c, d }, rank) => {
      ptrTmp.set(c.east, engine.groundY(c.east, c.north) + 3, -c.north);
      content.localToWorld(ptrTmp);
      camera.worldToLocal(ptrTmp);
      const pl = placePointer(ptrTmp.x, ptrTmp.y, ptrTmp.z, camera.fov, vp);
      if (pl.onScreen || withBoard.has(c.name)) return;
      const label = `${c.name} · ${formatDistance(d)}`;
      off.push({ x: pl.x, y: pl.y, angle: pl.angle, scale: rank === 0 ? 1.35 : 1, label, ...pointerStyle(rank, d, POINTER_RANGE_M) });
    });
    spreadOnEdges(off, vp, 34, 150);
    while (ptrEls.length < off.length) {
      const el = document.createElement('div');
      el.className = 'ptr';
      el.append(document.createElement('div'), document.createElement('div'));
      (el.children[0] as HTMLElement).className = 'tri';
      (el.children[1] as HTMLElement).className = 'pl';
      ptrRoot.appendChild(el);
      ptrEls.push(el);
    }
    ptrEls.forEach((el, i) => {
      const o = off[i];
      el.hidden = !o;
      if (!o) return;
      const tri = el.children[0] as HTMLElement;
      const pl = el.children[1] as HTMLElement;
      el.style.color = o.colour;
      el.style.opacity = String(o.opacity);
      el.style.transform = `translate(${o.x.toFixed(1)}px, ${o.y.toFixed(1)}px)`;
      tri.style.transform = `rotate(${o.angle.toFixed(3)}rad) scale(${o.scale})`;
      if (pl.textContent !== o.label) pl.textContent = o.label;
      // the name sits on the screen side of the arrow
      const edge = edgeOf(o.x, o.y, vp);
      if (pl.dataset.edge !== edge) pl.dataset.edge = edge;
      pl.style.left = pl.style.top = pl.style.bottom = '';
    });
    // names along the top/bottom edge: one row each (arrows there sit close together), kept on screen
    for (const edge of ['top', 'bottom'] as const) {
      const on = off.map((o, i) => ({ o, el: ptrEls[i] })).filter(({ o }) => edgeOf(o.x, o.y, vp) === edge);
      on.sort((a, b) => a.o.x - b.o.x);
      on.forEach(({ o, el }, row) => {
        const pl = el.children[1] as HTMLElement;
        const w = pl.offsetWidth;
        const left = Math.min(innerWidth - 6 - w, Math.max(6, o.x - w / 2)) - o.x;
        pl.style.left = `${left.toFixed(0)}px`;
        pl.style[edge] = `${14 + row * 22}px`;
      });
    }
  }

  /**
   * Departure boards (HTML, see boards.ts). Once a second every station within BOARD_RANGE_M gets
   * its board filled in (up to BOARD_POOL); which are shown is decided every frame from where
   * you're looking (pickBoards), so a board is there the moment you pan to it.
   */
  const boardPool: { c: Complex; d: number }[] = [];
  function updateBoards() {
    const wanted: BoardContent[] = [];
    const now = engine.clock.now() + engine.leadMs; // same "now" the arrivals were computed with
    const arrivalsAt = (c: Complex) =>
      c.ids.flatMap((id) => engine.arrivals(id)).sort((a, b) => a.line.localeCompare(b.line, 'en', { numeric: true }) || a.dir - b.dir);
    // on the move (on the train): no station is "yours" until you get there
    const moving = !!ride && (ridePhase === 'riding' || ridePhase === 'next');
    let here: Complex | null = !moving && posMode === 'platform' && platform ? complexOf.get(platform.stationId) ?? null : null;
    if (!here && !moving) {
      // standing at (or on top of) a station
      let best = 60;
      for (const c of complexes) {
        const d = distTo(c);
        if (d < best) [best, here] = [d, c];
      }
    }
    hereComplex = here;
    // first time at a station: one nudge towards the ticket help (no gates, easy to get wrong)
    if (here && !localStorage.getItem(TICKET_HINT)) {
      localStorage.setItem(TICKET_HINT, '1');
      message('First U-Bahn trip? There are no ticket gates, but you need a ticket before the platform. Tap "Tickets" below.', 7000);
    }
    // your own station: docked at the bottom of the screen, like a departure screen
    if (here) wanted.push({ id: here.name, name: here.name, pos: null, groups: arrivalsAt(here), dest: boardTarget(here) });
    boardPool.length = 0;
    if (!here) {
      const near = complexes
        .map((c) => ({ c, d: Math.hypot(c.east - camLocal.east, c.north - camLocal.north) }))
        .filter((x) => x.d <= BOARD_RANGE_M)
        .sort((a, b) => a.d - b.d)
        .slice(0, BOARD_POOL);
      for (const { c, d } of near) {
        boardPool.push({ c, d });
        wanted.push({
          id: c.name,
          name: c.name,
          // a few degrees above the horizon, so it's in view when looking towards the station
          pos: new THREE.Vector3(c.east, engine.groundY(c.east, c.north) + Math.min(40, 3 + d * 0.1), -c.north),
          groups: arrivalsAt(c),
          distance: distTo(c),
          nearest: c.name === nearestName,
          dest: boardTarget(c),
        });
      }
    }
    boards.update(wanted, now);
    pickBoards();
  }
  /** every frame: which boards to show for the current view direction */
  function pickBoards() {
    boardNames.clear();
    if (mapOn) {
      // the map shows where stations are; only your own station's board stays (docked)
      if (hereComplex) boardNames.add(hereComplex.name);
      boards.show(boardNames);
      return;
    }
    if (hereComplex) {
      // your own station's board is docked at the bottom
      boardNames.add(hereComplex.name);
      boards.show(boardNames);
      return;
    }
    if (!layers.boards) {
      boards.show(boardNames);
      return;
    }
    // stations within the visible width plus half a board, so a board is already placed just off
    // screen and slides in as you turn, instead of popping in
    const hFov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect));
    const boardFrac = Math.min(1, 270 / innerWidth);
    const cone = Math.min(BOARD_CONE_DEG, (hFov / 2) * (1 + boardFrac) + 6);
    const cands: { name: string; angle: number; d: number }[] = [];
    for (const { c, d } of boardPool) {
      const bearing = (THREE.MathUtils.radToDeg(Math.atan2(c.east - camLocal.east, c.north - camLocal.north)) + 360) % 360;
      const angle = angleDiff(bearing, headingDeg);
      if (Math.abs(angle) <= cone) cands.push({ name: c.name, angle, d });
    }
    cands.sort((a, b) => Math.abs(a.angle) - Math.abs(b.angle) || a.d - b.d);
    // up to MAX_BOARDS; overlapping ones stack (nearest on top, see DomBoards.layer)
    const picked = cands.slice(0, MAX_BOARDS);
    for (const p of picked) boardNames.add(p.name);
    boards.show(boardNames);
  }

  function localDistanceTo(t: Train) {
    const o = trains.objects.find((x) => (x.userData.train as Train | undefined)?.id === t.id);
    return o ? Math.hypot(o.position.x - camLocal.east, -o.position.z - camLocal.north) : Infinity;
  }

  addEventListener('resize', () => applyFov());
}

let msgTimer: ReturnType<typeof setTimeout> | null = null;
function message(text: string, ms: number) {
  const el = $('msg');
  el.textContent = text;
  el.hidden = false;
  if (msgTimer) clearTimeout(msgTimer);
  msgTimer = setTimeout(() => (el.hidden = true), ms);
}

boot().catch((e) => {
  $('startErr').textContent = String((e as Error).stack ?? e);
});
