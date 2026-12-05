/**
 * Semi-transparent ground made of OSM raster tiles, placed in the local frame.
 * A coarse base layer covers the whole network; a finer layer follows the camera target.
 * Tile usage follows the OSM tile policy spirit: few tiles, browser cache, attribution shown.
 */
import * as THREE from 'three';
import { geoToWorld, localToGeo } from '../core/geo.ts';

const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const MAX_DETAIL_TILES = 64;

function lon2x(lon: number, z: number) {
  return ((lon + 180) / 360) * 2 ** z;
}
function lat2y(lat: number, z: number) {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z;
}
function x2lon(x: number, z: number) {
  return (x / 2 ** z) * 360 - 180;
}
function y2lat(y: number, z: number) {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** z;
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

export class TileGround {
  readonly group = new THREE.Group();
  private loader = new THREE.TextureLoader();
  private tiles = new Map<string, THREE.Mesh>();
  private detailKeys = new Set<string>();
  opacity: number;

  constructor(opacity = 0.55) {
    this.group.name = 'ground';
    this.opacity = opacity;
    this.loader.setCrossOrigin('anonymous');
  }

  /** Coarse tiles for a lat/lon bounding box. */
  addBase(bbox: { minLat: number; maxLat: number; minLon: number; maxLon: number }, z = 12) {
    for (const [x, y] of this.range(bbox, z)) this.tile(z, x, y, -0.3);
  }

  /** Finer tiles around a local point; zoom chosen from the view radius. */
  updateDetail(east: number, north: number, viewRadius: number) {
    const z = viewRadius > 6000 ? 0 : viewRadius > 3000 ? 14 : viewRadius > 1200 ? 15 : 16;
    const want = new Set<string>();
    if (z) {
      const r = Math.min(viewRadius, 2500);
      const a = localToGeo(east - r, north - r);
      const b = localToGeo(east + r, north + r);
      const keys = this.range({ minLat: a.lat, maxLat: b.lat, minLon: a.lon, maxLon: b.lon }, z);
      for (const [x, y] of keys.slice(0, MAX_DETAIL_TILES)) want.add(this.tile(z, x, y, -0.1 + z * 0.01).name);
    }
    for (const k of this.detailKeys) {
      const m = this.tiles.get(k);
      if (m) m.visible = want.has(k);
    }
    for (const k of want) this.detailKeys.add(k);
  }

  setOpacity(o: number) {
    this.opacity = o;
    for (const m of this.tiles.values()) (m.material as THREE.MeshBasicMaterial).opacity = o;
  }

  private range(b: { minLat: number; maxLat: number; minLon: number; maxLon: number }, z: number): [number, number][] {
    const x0 = Math.floor(lon2x(b.minLon, z));
    const x1 = Math.floor(lon2x(b.maxLon, z));
    const y0 = Math.floor(lat2y(b.maxLat, z));
    const y1 = Math.floor(lat2y(b.minLat, z));
    const out: [number, number][] = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push([x, y]);
    return out;
  }

  private tile(z: number, x: number, y: number, height: number): THREE.Mesh {
    const key = `${z}/${x}/${y}`;
    const existing = this.tiles.get(key);
    if (existing) return existing;
    // corners: NW, NE, SW, SE (Mercator tile is very nearly a rectangle in the local frame)
    const corner = (cx: number, cy: number) => geoToWorld(y2lat(cy, z), x2lon(cx, z), height);
    const nw = corner(x, y);
    const ne = corner(x + 1, y);
    const sw = corner(x, y + 1);
    const se = corner(x + 1, y + 1);
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute([...nw, ...ne, ...sw, ...se], 3));
    geom.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 1, 1, 0, 0, 1, 0], 2));
    geom.setIndex([0, 2, 1, 1, 2, 3]);
    const mat = new THREE.MeshBasicMaterial({ transparent: true, opacity: this.opacity, depthWrite: false, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.name = key;
    mesh.renderOrder = 0;
    this.loader.load(TILE_URL.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y)), (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      mat.map = tex;
      mat.needsUpdate = true;
    });
    this.tiles.set(key, mesh);
    this.group.add(mesh);
    return mesh;
  }
}
