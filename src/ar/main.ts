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
import { Engine, loadData, type AppData } from '../app/engine.ts';
import { localProjection, ORIGIN } from '../core/geo.ts';
import { buildInterestIndex, DEFAULT_INTEREST, selectStations } from '../core/interest.ts';
import { nearestTrack } from '../core/network.ts';
import type { Train } from '../core/trains.ts';
import { AR_TUNNEL, buildStations, buildTunnels, TrainLayer } from '../render/objects.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const RANGE_M = 500;
const EYE_HEIGHT = 1.6;
const DEFAULT_HFOV_PORTRAIT = 53;
const STORE = 'mvg-ar-calibration';

const TEST_SPOTS = ['Marienplatz', 'Odeonsplatz', 'Sendlinger Tor', 'Münchner Freiheit'];

interface Calibration {
  heading: number;
  vertical: number;
  fov: number;
}

function loadCal(): Calibration {
  try {
    return { heading: 0, vertical: 0, fov: DEFAULT_HFOV_PORTRAIT, ...JSON.parse(localStorage.getItem(STORE) ?? '{}') };
  } catch {
    return { heading: 0, vertical: 0, fov: DEFAULT_HFOV_PORTRAIT };
  }
}

function spotsFrom(data: AppData) {
  return TEST_SPOTS.map((name) => {
    const s = data.stations.find((x) => x.name === name)!;
    return { name, lat: s.lat, lon: s.lon };
  });
}

async function boot() {
  const dataP = loadData();
  const data = await dataP;
  const spots = spotsFrom(data);
  for (const sel of [$<HTMLSelectElement>('locSelect'), $<HTMLSelectElement>('locSelect2')]) {
    if (sel.id === 'locSelect2') sel.innerHTML = '<option value="gps">Real GPS</option>';
    for (const s of spots) sel.insertAdjacentHTML('beforeend', `<option value="${s.name}">Fake GPS: ${s.name}</option>`);
  }
  const params = new URLSearchParams(location.search);
  if (params.get('fake')) $<HTMLSelectElement>('locSelect').value = params.get('fake')!;

  $('startBtn').addEventListener('click', () => {
    // iOS: requestPermission must be called synchronously inside the tap handler.
    const DOE = window.DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> } | undefined;
    const permission: Promise<string> = DOE?.requestPermission ? DOE.requestPermission().catch((e) => `error: ${e}`) : Promise.resolve('granted');
    start(data, spots, $<HTMLSelectElement>('locSelect').value, permission).catch((e) => {
      $('startErr').textContent = String((e as Error).message ?? e);
      $('start').hidden = false;
    });
  });
  if (params.has('autostart')) $('startBtn').click(); // desktop testing
}

async function start(data: AppData, spots: ReturnType<typeof spotsFrom>, loc: string, permission: Promise<string>) {
  $('start').hidden = true;
  const engine = new Engine(data, { trackOffset: 2 });
  const cal = loadCal();

  const app = new LocAR.App({
    cameraOptions: { hFov: cal.fov, near: 0.3, far: 3000 },
    gpsOptions: { gpsMinDistance: 2, gpsMinAccuracy: 60 },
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
  const perm = await permission;
  if (perm !== 'granted') message(`Motion & orientation permission: ${perm}. Heading will not follow the phone.\nReload and allow access, or use drag-to-look.`, 8000);

  // --- scene graph: pivot (at camera, rotated by heading offset) > content (local frame) --------
  const pivot = new THREE.Group();
  const content = new THREE.Group();
  pivot.add(content);
  scene.add(pivot);
  const tunnels = buildTunnels(engine.net, AR_TUNNEL);
  const stations = buildStations(engine.net, { opacity: 0.6 });
  const trains = new TrainLayer(() => engine.net);
  trains.depthLines = true;
  content.add(tunnels.group, stations.group, trains.group);

  const grid = new THREE.GridHelper(200, 20, 0x88aaff, 0x88aaff);
  (grid.material as THREE.Material).transparent = true;
  (grid.material as THREE.Material).opacity = 0.18;
  scene.add(grid);

  // --- GPS / fake GPS ------------------------------------------------------------------------
  let fix: { lat: number; lon: number; acc: number; at: number } | null = null;
  let locked = false;
  let fake = loc !== 'gps' ? spots.find((s) => s.name === loc) ?? null : null;
  locar.on('gpsupdate', (ev: LocAR.GpsReceivedEvent) => {
    const c = ev.position.coords;
    fix = { lat: c.latitude, lon: c.longitude, acc: c.accuracy, at: Date.now() };
    camera.position.y = EYE_HEIGHT;
  });
  locar.on('gpserror', (e: GeolocationPositionError) => message(`GPS error ${e.code}: ${e.message}`, 6000));
  const useLocation = async (name: string) => {
    fake = name === 'gps' ? null : spots.find((s) => s.name === name) ?? null;
    $<HTMLSelectElement>('locSelect2').value = name;
    if (fake) {
      locar.stopGps();
      locar.fakeGps(fake.lon, fake.lat, EYE_HEIGHT, 5);
    } else if (!locked) {
      await locar.startGps();
    }
  };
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
  Object.assign(window, { look, engine, camera }); // console debugging
  setTimeout(() => {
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
  }, 2500);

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
  bindRange('heading', (v) => `${v > 0 ? '+' : ''}${v}°`, () => {});
  bindRange('vertical', (v) => `${v > 0 ? '+' : ''}${v} m`, () => {});
  bindRange('fov', (v) => `${v}°`, applyFov);
  $('resetCal').addEventListener('click', () => {
    Object.assign(cal, { heading: 0, vertical: 0, fov: DEFAULT_HFOV_PORTRAIT });
    localStorage.removeItem(STORE);
    for (const k of ['heading', 'vertical', 'fov'] as const) {
      $<HTMLInputElement>(k).value = String(cal[k]);
      $<HTMLInputElement>(k).dispatchEvent(new Event('input'));
    }
  });
  $('calBtn').addEventListener('click', () => {
    $('cal').hidden = !$('cal').hidden;
    $('calBtn').classList.toggle('on', !$('cal').hidden);
  });
  $('hudBtn').addEventListener('click', () => {
    $('hud').hidden = !$('hud').hidden;
    $('hudBtn').classList.toggle('on', !$('hud').hidden);
  });
  $('lockBtn').addEventListener('click', async () => {
    locked = !locked;
    $('lockBtn').classList.toggle('on', locked);
    $('lockBtn').textContent = locked ? 'Position locked' : 'Lock position';
    if (locked) locar.stopGps();
    else if (!fake) await locar.startGps();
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
      app.deviceOrientationControls?.update();
    }

    // camera position in our local frame
    camLocal.east = camera.position.x - originWorld[0];
    camLocal.north = -(camera.position.z - originWorld[1]);

    // pivot at camera, rotated by the heading calibration; content offset back to the local frame
    pivot.position.set(camera.position.x, 0, camera.position.z);
    pivot.rotation.y = THREE.MathUtils.degToRad(-cal.heading);
    content.position.set(originWorld[0] - camera.position.x, cal.vertical, originWorld[1] - camera.position.z);
    grid.position.set(Math.round(camera.position.x / 10) * 10, 0, Math.round(camera.position.z / 10) * 10);

    // compass heading of the view direction (for HUD and interest cone)
    camera.getWorldDirection(tmp);
    // content is rotated clockwise by cal.heading, so in the content frame we look cal.heading less
    headingDeg = (THREE.MathUtils.radToDeg(Math.atan2(tmp.x, -tmp.z)) - cal.heading + 360) % 360;

    // trains within range
    current = engine.update();
    inRange = 0;
    trains.update(current, (_t, pos) => {
      const d = Math.hypot(pos.x - camLocal.east, -pos.z - camLocal.north);
      const ok = d < RANGE_M;
      if (ok) inRange++;
      return ok;
    });
    for (const c of tunnels.chunks) {
      c.mesh.visible = Math.hypot(c.centre.x - camLocal.east, -c.centre.z - camLocal.north) - c.radius < RANGE_M;
    }
    for (const m of stations.markers) {
      m.mesh.visible = Math.hypot(m.position.x - camLocal.east, -m.position.z - camLocal.north) < RANGE_M + 100;
    }

    const now = performance.now();
    if (now - lastSlow > 1000) {
      lastSlow = now;
      slowUpdate();
    }
    renderer.render(scene, camera);
  });

  function slowUpdate() {
    // live polling selection
    const sel = selectStations(idx, { ...camLocal, headingDeg }, Date.now(), memory, { ...DEFAULT_INTEREST, budget: 5 });
    engine.live.setStations(sel.selection.map((s) => s.globalId));

    const mode = engine.mode;
    $('badge').className = `badge ${mode === 'live' ? 'live' : mode === 'partial' ? 'partial' : 'sim'}`;
    $('badge').textContent = mode === 'live' ? 'live' : mode === 'partial' ? 'live · no realtime' : 'simulated';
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
        `${fake ? `FAKE GPS (${fake.name})` : 'GPS'}${locked ? ' · LOCKED' : ''}`,
        `lat ${lastKnown?.latitude.toFixed(6) ?? '–'}  lon ${lastKnown?.longitude.toFixed(6) ?? '–'}`,
        `accuracy ${fix ? `${Math.round(fix.acc)} m, ${Math.round((Date.now() - fix.at) / 1000)} s ago` : fake ? 'fake' : '–'}`,
        `local E ${camLocal.east.toFixed(0)} m  N ${camLocal.north.toFixed(0)} m from Marienplatz`,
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
