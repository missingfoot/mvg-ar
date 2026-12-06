/** Desktop debug view: whole network at depth, trains, live/simulated status, time scrubber. */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { Engine, loadData } from '../app/engine.ts';
import { berlinTime } from '../core/clock.ts';
import { ORIGIN } from '../core/geo.ts';
import { buildInterestIndex, DEFAULT_INTEREST, selectStations, type Cell } from '../core/interest.ts';
import type { Train } from '../core/trains.ts';
import { buildStations, buildTunnels, DESKTOP_TUNNEL, TrainLayer } from '../render/objects.ts';
import { TileGround } from '../render/tiles.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

async function main() {
  const data = await loadData();
  const engine = new Engine(data);
  

  // --- three.js setup -------------------------------------------------------------------
  const host = $('view');
  const renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  host.appendChild(renderer.domElement);
  const labelRenderer = new CSS2DRenderer();
  labelRenderer.domElement.style.position = 'absolute';
  labelRenderer.domElement.style.top = '0';
  labelRenderer.domElement.style.pointerEvents = 'none';
  host.appendChild(labelRenderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#0b0e14');
  scene.add(new THREE.AmbientLight(0xffffff, 1.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.5);
  sun.position.set(2000, 5000, 3000);
  scene.add(sun);

  const camera = new THREE.PerspectiveCamera(50, 1, 1, 200_000);
  camera.position.set(-900, 1400, 2200);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0, 0);
  controls.maxPolarAngle = Math.PI * 0.95;
  controls.update();
  Object.assign(window, { engine, camera, controls }); // for console debugging

  // world: everything in the local frame; y scaled for depth exaggeration
  const world = new THREE.Group();
  scene.add(world);
  const underground = new THREE.Group();
  world.add(underground);

  const ground = new TileGround(0.4);
  const lons = data.stations.map((s) => s.lon);
  const lats = data.stations.map((s) => s.lat);
  ground.addBase({ minLat: Math.min(...lats), maxLat: Math.max(...lats), minLon: Math.min(...lons), maxLon: Math.max(...lons) }, 12);
  world.add(ground.group);

  let tunnels = buildTunnels(engine.net, DESKTOP_TUNNEL);
  let stations = buildStations(engine.net);
  underground.add(tunnels.group, stations.group);
  const trains = new TrainLayer(() => engine.net);
  trains.smoothing = false; // the time scrubber jumps on purpose
  underground.add(trains.group);

  // station labels: one per station, at the first line's platform
  const labels = new Map<string, CSS2DObject>();
  const labelGroup = new THREE.Group();
  underground.add(labelGroup);
  const buildLabels = () => {
    labelGroup.clear();
    labels.clear();
    for (const m of stations.markers) {
      if (labels.has(m.id)) continue;
      const el = document.createElement('div');
      el.className = 'label';
      el.textContent = m.name;
      const o = new CSS2DObject(el);
      o.position.copy(m.position).add(new THREE.Vector3(0, 4, 0));
      labels.set(m.id, o);
      labelGroup.add(o);
    }
  };
  buildLabels();

  // interest grid overlay
  const cellGroup = new THREE.Group();
  world.add(cellGroup);
  const cellGeom = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const cellMat = { radius: new THREE.MeshBasicMaterial({ color: '#2f6fde', transparent: true, opacity: 0.1, depthWrite: false }), cone: new THREE.MeshBasicMaterial({ color: '#d69e2e', transparent: true, opacity: 0.1, depthWrite: false }) };
  const polledMarkers = new THREE.Group();
  world.add(polledMarkers);
  const drawCells = (cells: Cell[], cs: number) => {
    cellGroup.clear();
    for (const c of cells) {
      const m = new THREE.Mesh(cellGeom, cellMat[c.reason]);
      m.scale.set(cs * 0.96, 1, cs * 0.96);
      m.position.set((c.i + 0.5) * cs, 0.5, -(c.j + 0.5) * cs);
      cellGroup.add(m);
    }
  };

  // --- UI ----------------------------------------------------------------------------------
  const visible = new Set(data.lines.map((l) => l.id));
  const toggles = $('lineToggles');
  for (const l of data.lines) {
    const lab = document.createElement('label');
    lab.style.background = l.colour;
    lab.innerHTML = `<input type="checkbox" checked />${l.id}`;
    const cb = lab.querySelector('input')!;
    cb.addEventListener('change', () => {
      if (cb.checked) visible.add(l.id);
      else visible.delete(l.id);
      lab.classList.toggle('off', !cb.checked);
      applyVisibility();
    });
    toggles.appendChild(lab);
  }
  const applyVisibility = () => {
    for (const c of tunnels.chunks) c.mesh.visible = visible.has(c.line);
    for (const m of stations.markers) m.mesh.visible = visible.has(m.line);
    trains.visibleLines = new Set(visible);
    for (const [id, o] of labels) {
      const st = engine.net.stations.get(id);
      o.visible = $<HTMLInputElement>('labels').checked && !!st?.lines.some((l) => visible.has(l));
    }
  };
  applyVisibility();

  // time controls
  const rateButtons = [...document.querySelectorAll<HTMLButtonElement>('#rates [data-rate]')];
  const setRateUI = (r: number) => rateButtons.forEach((b) => b.classList.toggle('on', Number(b.dataset.rate) === r));
  rateButtons.forEach((b) =>
    b.addEventListener('click', () => {
      engine.clock.setRate(Number(b.dataset.rate));
      setRateUI(engine.clock.rate);
    }),
  );
  $('now').addEventListener('click', () => {
    engine.clock.reset();
    $<HTMLInputElement>('scrub').value = '0';
    $('scrubLabel').textContent = '±0 min';
    setRateUI(1);
  });
  $<HTMLInputElement>('scrub').addEventListener('input', (e) => {
    const min = Number((e.target as HTMLInputElement).value);
    engine.clock.set(Date.now() + min * 60_000, engine.clock.rate);
    $('scrubLabel').textContent = `${min >= 0 ? '+' : ''}${min} min`;
  });

  // view controls
  const exag = $<HTMLInputElement>('exag');
  const applyExag = () => {
    underground.scale.y = Number(exag.value);
    $('exagLabel').textContent = `${exag.value}×`;
  };
  exag.addEventListener('input', applyExag);
  applyExag();
  $<HTMLInputElement>('dip').addEventListener('change', (e) => {
    const dip = Number((e.target as HTMLInputElement).value);
    $('dipLabel').textContent = `${dip} m`;
    engine.setNetworkOptions({ dip });
    underground.remove(tunnels.group, stations.group);
    tunnels = buildTunnels(engine.net, DESKTOP_TUNNEL);
    stations = buildStations(engine.net);
    underground.add(tunnels.group, stations.group);
    buildLabels();
    applyVisibility();
  });
  $<HTMLInputElement>('ground').addEventListener('input', (e) => ground.setOpacity(Number((e.target as HTMLInputElement).value)));
  $<HTMLInputElement>('tscale').addEventListener('input', (e) => {
    trainScale = Number((e.target as HTMLInputElement).value);
    $('tscaleLabel').textContent = trainScale ? `${trainScale}×` : 'auto';
  });
  $<HTMLInputElement>('labels').addEventListener('change', applyVisibility);
  $<HTMLInputElement>('depthLines').addEventListener('change', (e) => (trains.depthLines = (e.target as HTMLInputElement).checked));

  let trainScale = 0; // 0 = auto

  // live polling
  const interestIdx = buildInterestIndex(data.stations, data.lines);
  const interestMemory = new Map<string, number>();
  const pollMode = $<HTMLSelectElement>('pollMode');
  const updatePolling = () => {
    const mode = pollMode.value;
    engine.liveEnabled = mode !== 'off';
    if (mode === 'off') {
      engine.live.stop();
      engine.live.setStations([]);
      cellGroup.clear();
      polledMarkers.clear();
      return;
    }
    engine.live.start();
    if (mode === 'network') {
      engine.live.setStations(data.pollStations.map((s) => s.globalId));
      cellGroup.clear();
    } else {
      const t = controls.target;
      const dist = camera.position.distanceTo(t);
      const az = controls.getAzimuthalAngle(); // 0 = camera south of target looking north
      const heading = ((-az * 180) / Math.PI + 360) % 360;
      const o = { ...DEFAULT_INTEREST, radius: Math.min(Math.max(dist * 0.25, 400), 2000) };
      const { selection, cells } = selectStations(interestIdx, { east: t.x, north: -t.z, headingDeg: heading }, Date.now(), interestMemory, o);
      engine.live.setStations(selection.map((s) => s.globalId));
      if ($<HTMLInputElement>('showCells').checked) drawCells(cells, o.cellSize);
      else cellGroup.clear();
    }
    // mark polled stations
    polledMarkers.clear();
    const polled = new Set(engine.live.stations);
    for (const s of data.stations) {
      if (!s.globalId || !polled.has(s.globalId)) continue;
      const st = engine.live.states.get(s.globalId);
      const ok = st?.lastOk && !st.lastError;
      const ring = new THREE.Mesh(new THREE.RingGeometry(40, 55, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: ok ? '#48bb78' : '#d69e2e', side: THREE.DoubleSide }));
      const m = stations.markers.find((x) => x.id === s.id);
      if (m) ring.position.set(m.position.x, 1, m.position.z);
      polledMarkers.add(ring);
    }
  };
  pollMode.addEventListener('change', updatePolling);
  $<HTMLInputElement>('showCells').addEventListener('change', updatePolling);
  setInterval(updatePolling, 2000);
  updatePolling();

  // selection & picking
  let selected: string | null = null;
  const raycaster = new THREE.Raycaster();
  renderer.domElement.addEventListener('click', (ev) => {
    const r = renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects([...trains.objects, ...stations.markers.map((m) => m.mesh).filter((m) => m.visible)], true);
    const t = hits.map((h) => TrainLayer.trainOf(h.object)).find(Boolean);
    if (t) {
      selected = t.id;
      return;
    }
    const st = hits.find((h) => h.object.userData.kind === 'station');
    if (st) {
      selected = null;
      showSelection(`Station ${st.object.userData.name}\n${JSON.stringify({ id: st.object.userData.id, line: st.object.userData.line, depth: engine.net.depths[st.object.userData.id], globalId: engine.net.stations.get(st.object.userData.id)?.globalId }, null, 1)}`);
    }
  });
  const showSelection = (text: string | null) => {
    $('selection').hidden = !text;
    $('selInfo').textContent = text ?? '';
  };
  const describe = (t: Train) =>
    JSON.stringify(
      {
        id: t.id,
        line: t.line,
        track: t.track,
        headsign: t.headsign,
        direction: t.direction,
        state: t.state,
        distanceAlongTrack: Math.round(t.distanceAlongTrack),
        speedKmh: Math.round(t.speed * 3.6),
        delaySeconds: t.delaySeconds,
        isLive: t.isLive,
        held: t.held,
        prev: engine.stationName(t.prevStation),
        next: engine.stationName(t.nextStation),
      },
      null,
      1,
    );

  // train table (throttled)
  const tbody = document.querySelector('#trains tbody')!;
  tbody.addEventListener('click', (e) => {
    const tr = (e.target as HTMLElement).closest('tr');
    if (tr?.dataset.id) {
      selected = tr.dataset.id;
      const obj = trains.objects.find((o) => (o.userData.train as Train)?.id === selected);
      if (obj) {
        const p = underground.localToWorld(obj.position.clone());
        controls.target.copy(p.setY(0));
        controls.update();
      }
    }
  });
  const colour = new Map(data.lines.map((l) => [l.id, l.colour]));
  const renderTable = (list: Train[]) => {
    const rows = list
      .filter((t) => visible.has(t.line))
      .sort((a, b) => a.line.localeCompare(b.line) || a.headsign.localeCompare(b.headsign))
      .map(
        (t) =>
          `<tr data-id="${t.id}" class="${t.id === selected ? 'sel' : ''}"><td><span class="pill" style="background:${colour.get(t.line)}">${t.line}</span>${t.track !== t.line ? `<small class="muted"> on ${t.track}</small>` : ''}</td><td>${t.headsign}</td><td>${t.state === 'terminus' ? '(terminus)' : engine.stationName(t.nextStation)}</td><td>${t.delaySeconds ? `${t.delaySeconds > 0 ? '+' : ''}${Math.round(t.delaySeconds / 60)}′` : ''}</td><td>${t.isLive ? '<span class="live-dot" title="live">●</span>' : '<span class="sim-dot" title="simulated">○</span>'}</td></tr>`,
      );
    tbody.innerHTML = rows.join('');
    $('trainCount').textContent = `${rows.length} (${list.filter((t) => t.isLive).length} live)`;
  };

  // --- loop ----------------------------------------------------------------------------------
  const resize = () => {
    const w = host.clientWidth;
    const h = host.clientHeight;
    renderer.setSize(w, h);
    labelRenderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  addEventListener('resize', resize);
  resize();

  let lastUi = 0;
  let current: Train[] = [];
  const loop = () => {
    requestAnimationFrame(loop);
    current = engine.update();
    const camDist = camera.position.distanceTo(controls.target);
    trains.scale = trainScale || Math.min(12, Math.max(1, camDist / 700));
    trains.update(current);
    controls.update();
    const dist = camera.position.distanceTo(controls.target);
    ground.updateDetail(controls.target.x, -controls.target.z, dist * 0.6);
    labelGroup.visible = dist < 9000;

    const now = performance.now();
    if (now - lastUi > 500) {
      lastUi = now;
      const lt = berlinTime(engine.clock.now());
      const hh = (x: number) => String(Math.floor(x)).padStart(2, '0');
      $('clock').textContent = `${lt.ymd.slice(6)}.${lt.ymd.slice(4, 6)}. ${hh(lt.sec / 3600)}:${hh((lt.sec % 3600) / 60)}:${hh(lt.sec % 60)}`;
      $('clockNote').textContent = engine.clock.isRealtime() ? 'real time (Berlin)' : `simulated · ${engine.clock.rate}×`;
      const mode = engine.mode;
      const badge = $('badge');
      badge.className = `badge ${mode === 'live' ? 'live' : mode === 'partial' ? 'partial' : 'sim'}`;
      badge.textContent = mode === 'live' ? 'live' : mode === 'partial' ? 'live (no realtime yet)' : 'simulated';
      const s = engine.stats;
      $('liveStats').textContent = `feed ${s.liveStatus} · polling ${s.polled} stations · ${s.requests} requests · matched ${s.corrections} departures (${s.realtimeCorrections} realtime) · unmatched ${s.unmatched}`;
      renderTable(current);
      const sel = current.find((t) => t.id === selected);
      if (sel) showSelection(describe(sel));
    }
    renderer.render(scene, camera);
    labelRenderer.render(scene, camera);
  };
  loop();
  console.info(`origin ${ORIGIN.lat},${ORIGIN.lon}; ${data.lines.length} lines, ${data.stations.length} stations, ${data.schedule.trips.length} trips`);
}

main().catch((e) => {
  document.body.innerHTML = `<pre style="color:#f88;padding:20px">${(e as Error).stack ?? e}</pre>`;
});
