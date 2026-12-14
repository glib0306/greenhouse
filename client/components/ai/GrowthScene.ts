/**
 * three.js view of a growing batch inside the greenhouse. Plant size, leaf number, flowering, fruit set and ripening
 * follow the growth model (thermal-time progress); the growing system and plant form follow the crop:
 *   tray       rice nursery, vegetable / flower plug seedlings, microgreens on benches
 *   rosette    lettuce in NFT channels
 *   strawberry elevated troughs, trifoliate leaves, berries hanging over the edge
 *   tomato     high-wire on substrate slabs, compound leaves, trusses that flower, set and ripen from the bottom up
 *   vine       cucumber / melon high-wire, palmate leaves, fruit in the leaf axils
 *   bush       pepper on slabs, V-trained stems
 *   flower     rose / chrysanthemum in soil beds
 * It visualises the model; it is not a photo of the batch. Scene units: 1 = 10 cm.
 * Leaves, stems, flowers and fruit are instanced meshes; leaves sway gently; rendering pauses off-screen.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';

export type PlantKind = 'tray' | 'rosette' | 'strawberry' | 'tomato' | 'vine' | 'bush' | 'flower';
/** form: crops.plant_form, system: crops.growing_system (both edited in Crops & Varieties). */
export type PlantSpec = { form: string; system: string; kind: PlantKind; progress: number; compact: boolean; dark: boolean; seed: number };

const FORM_KIND: Record<string, PlantKind> = {
  grass: 'tray', seedling: 'tray', flower_seedling: 'tray', microgreen: 'tray', rosette: 'rosette', strawberry: 'strawberry', tomato: 'tomato',
  cucumber: 'vine', melon: 'vine', pepper: 'bush', rose: 'flower', chrysanthemum: 'flower'
};
const SYSTEM_KIND: Record<string, PlantKind> = { tray_bench: 'tray', nft: 'rosette', trough: 'strawberry', high_wire: 'vine', slab: 'bush', soil_bed: 'flower' };
/** The plant form decides the scene; a generic crop is drawn in its growing system's typical form. */
export function kindOf(form: string, system: string): PlantKind { return FORM_KIND[form] || SYSTEM_KIND[system] || 'flower'; }

// ---------------------------------------------------------------- textures (drawn on canvas, no files)
function canvasTex(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void, repeat?: [number, number]) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h; draw(cv.getContext('2d')!);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]); }
  return t;
}
function noise(c: CanvasRenderingContext2D, w: number, h: number, base: string, dots: [string, number, number][]) {
  c.fillStyle = base; c.fillRect(0, 0, w, h);
  for (const [col, n, r] of dots) { c.fillStyle = col; for (let i = 0; i < n; i++) { c.globalAlpha = 0.25 + Math.random() * 0.5; c.beginPath(); c.arc(Math.random() * w, Math.random() * h, Math.random() * r + 0.4, 0, 7); c.fill(); } }
  c.globalAlpha = 1;
}
/** Pinnate venation: midrib and paired side veins, lighter than the blade. White-ish so the instance colour tints it. */
function pinnateLeafTex() {
  return canvasTex(128, 256, (c) => {
    const g = c.createLinearGradient(0, 0, 128, 0); g.addColorStop(0, '#bcbcbc'); g.addColorStop(0.5, '#e4e4e4'); g.addColorStop(1, '#bcbcbc');
    c.fillStyle = g; c.fillRect(0, 0, 128, 256);
    c.strokeStyle = '#fafafa'; c.lineWidth = 4; c.beginPath(); c.moveTo(64, 256); c.lineTo(64, 4); c.stroke();
    c.lineWidth = 1.6; c.strokeStyle = '#f2f2f2';
    for (let y = 236; y > 20; y -= 26) for (const s of [-1, 1]) { c.beginPath(); c.moveTo(64, y); c.quadraticCurveTo(64 + s * 30, y - 18, 64 + s * 60, y - 46); c.stroke(); }
    c.lineWidth = 0.6; c.strokeStyle = 'rgba(255,255,255,.55)';
    for (let i = 0; i < 160; i++) { const x = Math.random() * 128, y = Math.random() * 256; c.beginPath(); c.moveTo(x, y); c.lineTo(x + (Math.random() - 0.5) * 14, y + (Math.random() - 0.5) * 14); c.stroke(); }
  });
}
/** Palmate venation (cucumber, melon): main veins radiate from the petiole to the lobes. */
function palmateLeafTex() {
  return canvasTex(256, 256, (c) => {
    const g = c.createRadialGradient(128, 230, 10, 128, 140, 170); g.addColorStop(0, '#cfcfcf'); g.addColorStop(1, '#b0b0b0');
    c.fillStyle = g; c.fillRect(0, 0, 256, 256);
    c.strokeStyle = '#d9d9d9'; c.lineWidth = 2.4;
    for (const a of [-2.2, -1.2, 0, 1.2, 2.2]) { c.beginPath(); c.moveTo(128, 236); c.lineTo(128 + Math.sin(a * 0.62) * 150, 236 - Math.cos(a * 0.62) * 220); c.stroke(); }
    c.lineWidth = 0.8; c.strokeStyle = 'rgba(225,225,225,.45)';
    for (let i = 0; i < 260; i++) { const x = Math.random() * 256, y = Math.random() * 256; c.beginPath(); c.moveTo(x, y); c.lineTo(x + (Math.random() - 0.5) * 18, y + (Math.random() - 0.5) * 18); c.stroke(); }
  });
}

// ---------------------------------------------------------------- geometries (unit size; leaf base at origin, tip at +Y, face +Z)
function normUV(g: THREE.BufferGeometry) {
  g.computeBoundingBox(); const b = g.boundingBox!; const p = g.attributes.position as THREE.BufferAttribute; const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) { uv[i * 2] = (p.getX(i) - b.min.x) / Math.max(1e-6, b.max.x - b.min.x); uv[i * 2 + 1] = (p.getY(i) - b.min.y) / Math.max(1e-6, b.max.y - b.min.y); }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); return g;
}
/** Bend a flat leaf: curl back along its length, cup across, optional ruffled edge. */
function shapeLeaf(g: THREE.BufferGeometry, curl: number, cup: number, ruffle = 0) {
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i); p.setZ(i, curl * y * y + cup * x * x + (ruffle ? ruffle * Math.abs(x) * 2 * Math.sin(y * 31 + x * 23) : 0)); }
  g.computeVertexNormals(); return g;
}
function ovate(width: number, curl = 0.3, cup = 0.6, ruffle = 0) {
  const s = new THREE.Shape(); s.moveTo(0, 0);
  s.bezierCurveTo(width * 0.9, 0.12, width * 0.75, 0.75, 0, 1); s.bezierCurveTo(-width * 0.75, 0.75, -width * 0.9, 0.12, 0, 0);
  return shapeLeaf(normUV(new THREE.ShapeGeometry(s, ruffle ? 14 : 8)), curl, cup, ruffle);
}
/** Cucumber / melon leaf: five shallow lobes with a heart-shaped base. */
function palmate() {
  const s = new THREE.Shape(); const c = new THREE.Vector2(0, 0.42);
  const tips = [[-2.25, 0.4], [-1.25, 0.5], [0, 0.58], [1.25, 0.5], [2.25, 0.4]];
  const P = (a: number, r: number) => new THREE.Vector2(c.x + Math.sin(a * 0.62) * r, c.y + Math.cos(a * 0.62) * r);
  s.moveTo(0, 0.06); let prev = P(-2.9, 0.34);
  s.quadraticCurveTo(-0.12, 0.0, prev.x, prev.y);
  for (let i = 0; i < tips.length; i++) {
    const t = P(tips[i][0], tips[i][1]); const sinus = i < tips.length - 1 ? P((tips[i][0] + tips[i + 1][0]) / 2, 0.36) : P(2.9, 0.34);
    s.quadraticCurveTo(P(tips[i][0] - 0.35, tips[i][1] * 0.95).x, P(tips[i][0] - 0.35, tips[i][1] * 0.95).y, t.x, t.y);
    s.quadraticCurveTo(P(tips[i][0] + 0.35, tips[i][1] * 0.95).x, P(tips[i][0] + 0.35, tips[i][1] * 0.95).y, sinus.x, sinus.y);
    prev = sinus;
  }
  s.quadraticCurveTo(0.12, 0.0, 0, 0.06);
  return shapeLeaf(normUV(new THREE.ShapeGeometry(s, 6)), 0.18, 0.25, 0.012);
}
function merge(list: THREE.BufferGeometry[]) {
  const pos: number[] = [], nor: number[] = [], uv: number[] = [];
  for (const g0 of list) {
    const g = g0.index ? g0.toNonIndexed() : g0;
    pos.push(...Array.from((g.attributes.position as THREE.BufferAttribute).array as Float32Array));
    nor.push(...Array.from((g.attributes.normal as THREE.BufferAttribute).array as Float32Array));
    uv.push(...Array.from((g.attributes.uv as THREE.BufferAttribute).array as Float32Array));
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); out.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return out;
}
const M4 = (x: number, y: number, z: number, rz: number, rx: number, s: number) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, 0, rz)), new THREE.Vector3(s, s, s));
/** Tomato / rose leaf: pinnate compound leaf, leaflets in pairs along a rachis plus a terminal leaflet. */
function compound(pairs: number) {
  const parts: THREE.BufferGeometry[] = [];
  const rachis = new THREE.PlaneGeometry(0.025, 1, 1, 4); rachis.translate(0, 0.5, 0); normUV(rachis); parts.push(rachis);
  const tip = ovate(0.55, 0.2, 0.4); tip.applyMatrix4(M4(0, 0.66, 0, 0, 0, 0.4)); parts.push(tip);
  for (let k = 0; k < pairs; k++) {
    const y = 0.16 + 0.6 * k / Math.max(1, pairs); const sz = 0.3 + 0.1 * k / pairs;
    for (const sd of [-1, 1]) { const l = ovate(0.5, 0.25, 0.5); l.applyMatrix4(M4(0, y, 0, -sd * 1.05, 0.1, sz)); parts.push(l); }
  }
  return merge(parts);
}
/** Strawberry leaf: three toothed leaflets. */
function trifoliate() {
  const parts: THREE.BufferGeometry[] = [];
  for (const a of [-0.95, 0, 0.95]) { const l = ovate(0.75, 0.15, 0.4, 0.01); l.applyMatrix4(M4(0, 0, 0, a, 0, a ? 0.46 : 0.52)); parts.push(l); }
  return merge(parts);
}
/** Flat flower facing +Z (rotated to face up or out per instance). */
function flower(petals: number, petalLen: number, petalW: number) {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < petals; i++) { const p = ovate(petalW, 0.1, 0.3); p.applyMatrix4(M4(0, 0, 0.02 * (i % 2), (i / petals) * Math.PI * 2, 0.25, petalLen)); parts.push(p); }
  return merge(parts);
}

// ---------------------------------------------------------------- instancing
type Inst = { pos: THREE.Vector3; yaw: number; tilt: number; roll: number; sx: number; sy: number; sz: number; sway: number; phase: number; color: THREE.Color };
type PartSet = { geo: THREE.BufferGeometry; mat: THREE.Material; items: Inst[]; mesh: THREE.InstancedMesh | null; sways: boolean };
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const mix = (a: number, b: number, t: number) => new THREE.Color(a).lerp(new THREE.Color(b), clamp01(t));

export class GrowthScene {
  renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene(); private camera: THREE.PerspectiveCamera; private controls: OrbitControls; private root = new THREE.Group();
  private sun: THREE.DirectionalLight; private sets: Record<string, PartSet> = {}; private shared: { dispose(): void }[] = [];
  private frame = 0; private acc = 0; private dirty = true; private visible = true; private disposed = false; private clock = new THREE.Clock(); private io: IntersectionObserver | null = null;
  private framing = { key: '', span: 10, focus: 5, height: 10 };

  constructor(host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'low-power' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping; this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true; this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.style.display = 'block';
    host.appendChild(this.renderer.domElement);
    this.camera = new THREE.PerspectiveCamera(36, 1, 0.3, 1500);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true; this.controls.dampingFactor = 0.1; this.controls.maxPolarAngle = Math.PI / 2 - 0.03; this.controls.minDistance = 2; this.controls.maxDistance = 400;
    this.controls.addEventListener('change', () => { this.dirty = true; });
    // Diffuse daylight through greenhouse glass: strong sky fill plus a softer sun.
    this.scene.add(new THREE.HemisphereLight(0xeaf4ff, 0x4a4234, 1.05));
    this.sun = new THREE.DirectionalLight(0xfff1dc, 2.1); this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048); this.sun.shadow.bias = -0.0004; this.sun.shadow.normalBias = 0.02; this.sun.shadow.radius = 3;
    this.scene.add(this.sun); this.scene.add(this.sun.target);
    this.scene.add(this.root);
    if (typeof IntersectionObserver !== 'undefined') { this.io = new IntersectionObserver((e) => { this.visible = e[0].isIntersecting; if (this.visible) this.dirty = true; }); this.io.observe(host); }
    const loop = () => {
      if (this.disposed) return;
      this.frame = requestAnimationFrame(loop);
      const dt = Math.min(0.1, this.clock.getDelta());
      if (!this.visible || document.hidden) return;
      const moved = this.controls.update(); this.acc += dt;
      if (this.acc >= 1 / 24) { this.sway(this.clock.elapsedTime); this.acc = 0; this.dirty = true; }
      if (moved || this.dirty) { this.renderer.render(this.scene, this.camera); this.dirty = false; }
    };
    loop();
  }

  resize(w: number, h: number) { this.renderer.setSize(w, h); this.camera.aspect = w / Math.max(1, h); this.camera.updateProjectionMatrix(); this.dirty = true; }
  /** Frame the bed at its mature size, so the camera does not jump while the plants grow. */
  view() {
    const { span, focus, height } = this.framing; const d = Math.max(span * 0.85, height * 1.8);
    this.camera.position.set(d * 0.4, focus + d * 0.4, d * 0.95); this.controls.target.set(0, focus, 0); this.controls.update(); this.dirty = true;
  }

  private clear() {
    for (let i = this.root.children.length - 1; i >= 0; i--) {
      const c = this.root.children[i]; this.root.remove(c);
      c.traverse((o: any) => { if (o.geometry && !o.userData.shared) o.geometry.dispose(); if (o.material && !o.userData.shared) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m: THREE.Material) => m.dispose()); });
    }
    Object.keys(this.sets).forEach((k) => { this.sets[k].items = []; this.sets[k].mesh = null; });
  }

  /** Shared geometries/materials, built on first use. */
  private set(key: string, make: () => { geo: THREE.BufferGeometry; mat: THREE.Material }, sways = true) {
    if (!this.sets[key]) { const m = make(); this.sets[key] = { geo: m.geo, mat: m.mat, items: [], mesh: null, sways }; this.shared.push(m.geo, m.mat); }
    return this.sets[key];
  }
  private tex: Record<string, THREE.Texture> = {};
  private t(key: string, make: () => THREE.Texture) { if (!this.tex[key]) { this.tex[key] = make(); this.shared.push(this.tex[key]); } return this.tex[key]; }

  build(p: PlantSpec) {
    this.clear();
    let s = p.seed || 1; const rand = () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
    const pr = Math.max(0.01, Math.min(1.25, p.progress)); const P = Math.min(1, pr);
    const R = this.root;
    const leafTex = this.t('leaf', pinnateLeafTex), palmTex = this.t('palm', palmateLeafTex);
    const leafMat = (rough = 0.62) => new THREE.MeshStandardMaterial({ map: leafTex, side: THREE.DoubleSide, roughness: rough, metalness: 0 });
    const plain = (rough = 0.5, side: THREE.Side = THREE.FrontSide) => new THREE.MeshStandardMaterial({ roughness: rough, metalness: 0, side });
    const S = {
      ovate: () => this.set('ovate', () => ({ geo: ovate(0.62), mat: leafMat() })),
      glossy: () => this.set('glossy', () => ({ geo: ovate(0.55, 0.25, 0.5), mat: leafMat(0.38) })),
      cot: () => this.set('cot', () => ({ geo: ovate(0.75, 0.1, 0.3), mat: leafMat(0.55) })),
      blade: () => this.set('blade', () => ({ geo: ovate(0.07, 0.55, 0), mat: leafMat(0.6) })),
      ruffle: () => this.set('ruffle', () => ({ geo: ovate(0.95, 0.4, 0.5, 0.035), mat: leafMat(0.7) })),
      palm: () => this.set('palm', () => ({ geo: palmate(), mat: new THREE.MeshStandardMaterial({ map: palmTex, side: THREE.DoubleSide, roughness: 0.75 }) })),
      comp: () => this.set('comp', () => ({ geo: compound(3), mat: leafMat(0.65) })),
      trif: () => this.set('trif', () => ({ geo: trifoliate(), mat: leafMat(0.55) })),
      flower5: () => this.set('flower5', () => ({ geo: flower(5, 1, 0.75), mat: plain(0.6, THREE.DoubleSide) }), false),
      chrys: () => this.set('chrys', () => ({ geo: flower(26, 1, 0.22), mat: plain(0.7, THREE.DoubleSide) }), false),
      ball: () => this.set('ball', () => ({ geo: new THREE.SphereGeometry(1, 18, 14), mat: plain(0.28) }), false),
      capsule: () => this.set('capsule', () => ({ geo: new THREE.CapsuleGeometry(0.5, 1, 6, 14), mat: plain(0.45) }), false),
      stem: () => this.set('stem', () => ({ geo: new THREE.CylinderGeometry(1, 1, 1, 7, 1, true), mat: plain(0.7) }), false),
      block: () => this.set('block', () => ({ geo: new THREE.BoxGeometry(1, 1, 1), mat: plain(0.95) }), false)
    };
    const add = (set: PartSet, pos: THREE.Vector3, yaw: number, tilt: number, len: number, wid: number, color: THREE.Color, sway = 1, roll = 0, depth?: number) =>
      set.items.push({ pos, yaw, tilt, roll, sx: wid * len, sy: len, sz: depth === undefined ? len : depth, sway, phase: rand() * 6.28, color });
    const fruit = (set: PartSet, pos: THREE.Vector3, tilt: number, sx: number, sy: number, sz: number, color: THREE.Color) => set.items.push({ pos, yaw: rand() * 6.28, tilt, roll: 0, sx, sy, sz, sway: 0, phase: 0, color });
    const up = new THREE.Vector3(0, 1, 0);
    const stem = (a: THREE.Vector3, b: THREE.Vector3, r: number, color: THREE.Color) => {
      const d = b.clone().sub(a); const len = d.length(); if (len < 1e-3) return;
      const q = new THREE.Quaternion().setFromUnitVectors(up, d.normalize()); const e = new THREE.Euler().setFromQuaternion(q, 'YXZ');
      S.stem().items.push({ pos: a.clone().add(b).multiplyScalar(0.5), yaw: e.y, tilt: -e.x, roll: e.z, sx: r, sy: len, sz: r, sway: 0, phase: 0, color });
    };
    const green = (h: number, sat: number, l: number) => new THREE.Color().setHSL(h + (rand() - 0.5) * 0.025, sat + (rand() - 0.5) * 0.08, l + (rand() - 0.5) * 0.05);
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material, cast = true) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y, z); m.castShadow = cast; m.receiveShadow = true; R.add(m); return m;
    };
    const cyl = (r: number, len: number, x: number, y: number, z: number, mat: THREE.Material) => {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 14), mat); m.rotation.z = Math.PI / 2; m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; R.add(m); return m;
    };
    const soilMat = () => new THREE.MeshStandardMaterial({ map: this.t('soil', () => canvasTex(256, 256, (c) => noise(c, 256, 256, '#4a3424', [['#2d1f15', 900, 2.2], ['#6b4d35', 700, 1.6], ['#7b6a55', 90, 1.2]]), [6, 6])), roughness: 1 });
    const concrete = () => new THREE.MeshStandardMaterial({ map: this.t('conc', () => canvasTex(256, 256, (c) => noise(c, 256, 256, '#6d7074', [['#5c5f63', 700, 1.6], ['#808387', 600, 1.4]]), [10, 10])), roughness: 0.95 });
    const white = () => new THREE.MeshStandardMaterial({ map: this.t('mulch', () => canvasTex(256, 256, (c) => { noise(c, 256, 256, '#e9ecea', [['#d4d8d6', 300, 3], ['#f7f8f7', 300, 3]]); c.strokeStyle = 'rgba(160,165,160,.35)'; for (let i = 0; i < 30; i++) { c.beginPath(); c.moveTo(Math.random() * 256, Math.random() * 256); c.lineTo(Math.random() * 256, Math.random() * 256); c.stroke(); } }, [4, 4])), roughness: 0.85 });
    const metal = () => new THREE.MeshStandardMaterial({ color: 0xb9c0c6, roughness: 0.45, metalness: 0.6 });

    const kind = p.kind, form = p.form;
    let spanX = 20, spanZ = 12, top = 10, focus = 5, plantH = 10; // mature extents for framing
    const twine = new THREE.Color(0xd9cfa8);

    if (kind === 'tray') {
      // Benches with plug trays (54 x 28 cm). Rice: broadcast-sown nursery trays; seedlings: 128-cell plugs; microgreens: dense.
      const tx = p.compact ? 3 : 4, tz = 2, TW = 5.4, TD = 2.8, gap = 0.25, benchY = 7.5;
      const bw = tx * (TW + gap) + 0.8, bd = tz * (TD + gap) + 0.8;
      box(bw, 0.15, bd, 0, benchY - 0.08, 0, metal());
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(0.25, benchY, 0.25, sx * (bw / 2 - 0.4), benchY / 2 - 0.15, sz * (bd / 2 - 0.4), metal());
      const trayMat = new THREE.MeshStandardMaterial({ map: this.t('tray', () => canvasTex(256, 128, (c) => { c.fillStyle = '#1c1d1f'; c.fillRect(0, 0, 256, 128); c.strokeStyle = '#2c2e31'; c.lineWidth = 3; for (let i = 0; i <= 16; i++) { c.beginPath(); c.moveTo(i * 16, 0); c.lineTo(i * 16, 128); c.stroke(); } for (let j = 0; j <= 8; j++) { c.beginPath(); c.moveTo(0, j * 16); c.lineTo(256, j * 16); c.stroke(); } })), roughness: 0.8 });
      const rice = form === 'grass', micro = form === 'microgreen', flowerSeed = form === 'flower_seedling';
      const sm = new THREE.MeshStandardMaterial({ map: this.t('soil1', () => canvasTex(128, 128, (c) => noise(c, 128, 128, '#3e2c1f', [['#26190f', 300, 1.6], ['#5e4430', 260, 1.2]]))), roughness: 1 });
      for (let i = 0; i < tx; i++) for (let j = 0; j < tz; j++) {
        const cx = (i - (tx - 1) / 2) * (TW + gap), cz = (j - (tz - 1) / 2) * (TD + gap);
        box(TW, 0.5, TD, cx, benchY + 0.25, cz, trayMat);
        box(TW - 0.12, 0.04, TD - 0.12, cx, benchY + 0.48, cz, rice || micro ? sm : trayMat, false);
        const y0 = benchY + 0.5;
        if (rice) {
          const n = p.compact ? 110 : 140;
          for (let k = 0; k < n; k++) {
            const pos = new THREE.Vector3(cx + (rand() - 0.5) * (TW - 0.3), y0, cz + (rand() - 0.5) * (TD - 0.3)); const H = (0.12 + 1.55 * Math.pow(P, 0.9)) * (0.8 + rand() * 0.35);
            const leaves = 1 + Math.min(3, Math.floor(P * 4)); const yaw0 = rand() * 6.28;
            for (let l = 0; l < leaves; l++) add(S.blade(), pos, yaw0 + l * 2.6, 0.08 + 0.22 * l / leaves + rand() * 0.12, H * (0.6 + 0.4 * (l + 1) / leaves), 1, green(0.25, 0.55, 0.36 + 0.05 * (leaves - l) / leaves), 0.7);
          }
        } else {
          const cols = micro ? 22 : 16, rows = micro ? 11 : 8;
          for (let a = 0; a < cols; a++) for (let b = 0; b < rows; b++) {
            if (!micro && rand() < 0.04) continue; // a few empty cells, as in a real tray
            const pos = new THREE.Vector3(cx + ((a + 0.5) / cols - 0.5) * (TW - 0.2) + (micro ? (rand() - 0.5) * 0.15 : 0), y0, cz + ((b + 0.5) / rows - 0.5) * (TD - 0.2) + (micro ? (rand() - 0.5) * 0.15 : 0));
            const vig = 0.8 + rand() * 0.35; const hyp = (micro ? 0.25 + 0.9 * P : 0.15 + 0.35 * Math.min(1, P * 3)) * vig; const yaw0 = rand() * 6.28;
            if (P < 0.06 && rand() > P * 16) continue; // still emerging
            const top3 = pos.clone().setY(y0 + hyp); stem(pos, top3, micro ? 0.03 : 0.045, micro ? new THREE.Color(0xd9e6b8) : new THREE.Color(0x7aa04a));
            const cotLen = (micro ? 0.32 : 0.28) * Math.min(1, 0.4 + P * 2) * vig;
            add(S.cot(), top3, yaw0, 1.2, cotLen, 0.8, green(0.24, 0.5, 0.42), 0.6); add(S.cot(), top3, yaw0 + Math.PI, 1.2, cotLen, 0.8, green(0.24, 0.5, 0.42), 0.6);
            if (!micro) {
              const tl = Math.floor(P * 5); const H = 0.4 + 1.0 * P * vig;
              for (let l = 0; l < tl; l++) { const hy = y0 + hyp + (H - hyp) * (l + 1) / Math.max(1, tl); stem(top3, pos.clone().setY(hy), 0.04, new THREE.Color(0x6f9a43)); add(flowerSeed ? S.ovate() : S.glossy(), pos.clone().setY(hy), yaw0 + 1.57 + l * 2.4, 0.9, (0.35 + 0.55 * P) * (0.6 + 0.4 * (tl - l) / tl) * vig, flowerSeed ? 0.9 : 1, green(flowerSeed ? 0.3 : 0.27, 0.5, 0.32), 1); }
            }
          }
        }
      }
      spanX = bw; spanZ = bd; top = benchY + 3; focus = benchY + 0.6; plantH = 4;
    } else if (kind === 'rosette') {
      // NFT channels on stands, lettuce every 20 cm.
      const ch = p.compact ? 4 : 6, per = p.compact ? 9 : 12, gapZ = 2.3, gapX = 2.1, H0 = 7;
      const len = per * gapX + 1.5;
      for (let c = 0; c < ch; c++) {
        const z = (c - (ch - 1) / 2) * gapZ;
        box(len, 0.55, 1.0, 0, H0, z, white());
        for (const sx of [-1, 1]) box(0.2, H0, 0.2, sx * (len / 2 - 0.6), H0 / 2, z, metal());
        for (let i = 0; i < per; i++) {
          const pos = new THREE.Vector3((i - (per - 1) / 2) * gapX + (rand() - 0.5) * 0.1, H0 + 0.3, z); const vig = 0.85 + rand() * 0.3;
          const n = 4 + Math.floor(P * 16); const yaw0 = rand() * 6.28;
          for (let k = 0; k < n; k++) { const age = (n - k) / n; add(S.ruffle(), pos, yaw0 + k * 2.39996, 0.35 + 1.05 * age, (0.3 + 1.15 * P) * (0.5 + 0.5 * age) * vig, 0.95, green(0.22 + 0.04 * (1 - age), 0.55, 0.36 + 0.16 * (1 - age)), 0.8); }
        }
      }
      spanX = len; spanZ = ch * gapZ; top = H0 + 3; focus = H0 + 0.5; plantH = 5;
    } else if (kind === 'strawberry') {
      // Elevated troughs (substrate gutters), two staggered rows of plants, fruit trusses hanging over the edge.
      const tr = p.compact ? 2 : 3, per = p.compact ? 8 : 11, gapZ = 7, gapX = 2.4, H0 = 9;
      const len = per * gapX + 2;
      for (let t = 0; t < tr; t++) {
        const z = (t - (tr - 1) / 2) * gapZ;
        box(len, 1.2, 2.2, 0, H0 - 0.6, z, new THREE.MeshStandardMaterial({ color: 0x2a2c2e, roughness: 0.6 }));
        box(len - 0.1, 0.06, 2.0, 0, H0 + 0.02, z, soilMat(), false);
        for (let k = -1; k <= 1; k += 2) box(0.2, H0 - 1.2, 0.2, k * (len / 2 - 0.8), (H0 - 1.2) / 2, z, metal());
        for (let i = 0; i < per * 2; i++) {
          const side = i % 2 ? 1 : -1; const crown = new THREE.Vector3((Math.floor(i / 2) - (per - 1) / 2) * gapX + (i % 2) * gapX / 2, H0 + 0.1, z + side * 0.5); const vig = 0.85 + rand() * 0.3;
          const n = 3 + Math.floor(P * 8); const yaw0 = rand() * 6.28;
          for (let k = 0; k < n; k++) {
            const a = yaw0 + k * 2.39996; const pl = (0.7 + 1.4 * P) * vig * (0.6 + 0.4 * (n - k) / n); const out = 0.35 + 0.35 * (n - k) / n;
            const end = crown.clone().add(new THREE.Vector3(Math.sin(a) * pl * out, pl, Math.cos(a) * pl * out));
            stem(crown, end, 0.035, new THREE.Color(0x6e8f3c)); add(S.trif(), end, a, 1.25 + 0.25 * (n - k) / n, (0.45 + 0.75 * P) * vig, 1, green(0.29, 0.5, 0.28), 1);
          }
          if (P > 0.3) {
            const trusses = 1 + Math.floor((P - 0.3) * 4);
            for (let f = 0; f < trusses * 2; f++) {
              const age = clamp01((P - 0.3) * 2.2 - f * 0.15); const a = side > 0 ? 0 : Math.PI; const spread = (rand() - 0.5) * 1.8;
              const tipPos = crown.clone().add(new THREE.Vector3(spread, -0.3 - age * (0.6 + rand() * 0.8), side * (1.3 + rand() * 0.6)));
              stem(crown, tipPos, 0.025, new THREE.Color(0x7a9a44));
              if (age < 0.25) add(S.flower5(), tipPos, a, 1.2, 0.22, 1, new THREE.Color(0xf6f4ea), 0, 0, 0.22);
              else { const r = 0.08 + 0.13 * clamp01((age - 0.25) * 2); add(S.ball(), tipPos.clone().add(new THREE.Vector3(0, -r * 1.2, 0)), 0, 0, r * 1.25, 0.72, mix(0x9ac255, 0xe9e6cf, (age - 0.45) * 5).lerp(new THREE.Color(0xc8102e), clamp01((age - 0.6) * 3)), 0, 0, r * 0.9); }
            }
          }
        }
      }
      spanX = len; spanZ = tr * gapZ; top = H0 + 4; focus = H0 + 0.5; plantH = 7;
    } else if (kind === 'tomato' || kind === 'vine' || kind === 'bush') {
      // High-wire / substrate system: white ground sheet, rockwool slabs, heating pipe rail, strings to the crop wire.
      const tomato = kind === 'tomato', melon = form === 'melon', bush = kind === 'bush';
      const beds = p.compact ? 1 : 2, per = p.compact ? 6 : 8, gapX = bush ? 3.5 : 5, bedGap = 16, wireY = bush ? 0 : 26;
      const len = per * gapX + 2;
      const floor = new THREE.Mesh(new THREE.PlaneGeometry(len + 6, beds * bedGap + 6), white()); floor.rotation.x = -Math.PI / 2; floor.position.y = 0.01; floor.receiveShadow = true; R.add(floor);
      const pipeMat = new THREE.MeshStandardMaterial({ color: 0xf2f3f3, roughness: 0.3, metalness: 0.3 });
      const strings: number[] = [];
      for (let b = 0; b < beds; b++) {
        const z0 = (b - (beds - 1) / 2) * bedGap;
        for (const sz of [-1, 1]) cyl(0.26, len + 4, 0, 0.45, z0 + sz * 5.8, pipeMat); // pipe rail in the paths
        for (const rz of [-2.6, 2.6]) {
          const z = z0 + rz;
          box(len, 0.75, 1.6, 0, 0.375, z, white());
          for (let i = 0; i < per; i++) {
            const x = (i - (per - 1) / 2) * gapX + (rand() - 0.5) * 0.2; const vig = 0.88 + rand() * 0.24; const lean = rz > 0 ? 1 : -1;
            const base = new THREE.Vector3(x, 0.75, z);
            S.block().items.push({ pos: base.clone().add(new THREE.Vector3(0, 0.45, 0)), yaw: 0, tilt: 0, roll: 0, sx: 1, sy: 0.9, sz: 1, sway: 0, phase: 0, color: new THREE.Color(0xdedfd8) });
            const y0 = 1.2;
            const H = bush ? (0.5 + 11 * Math.pow(P, 1.25) + 2 * (pr - P)) * vig : (0.6 + 23 * Math.pow(P, 1.45) + 4 * (pr - P)) * vig;
            if (!bush) strings.push(x, y0, z, x + lean * 0.3, wireY, z + lean * 0.4);
            const stemCol = mix(0x5f8f2f, 0x6f6a3a, 0.3);
            // Main stem as a slightly wavy polyline up the string (or V-shaped branches for pepper).
            const axes: { pts: THREE.Vector3[] }[] = [];
            const seg = Math.max(2, Math.ceil(H / 2.2));
            const mk = (dx: number, dz: number, h0: number, h1: number, from: THREE.Vector3) => { const pts = [from]; for (let k = 1; k <= seg; k++) { const t = k / seg; pts.push(new THREE.Vector3(x + dx * t + Math.sin(t * 9 + i) * 0.12, y0 + h0 + (h1 - h0) * t, z + dz * t + Math.cos(t * 7 + i) * 0.12)); } return pts; };
            if (bush && H > 3) { const fork = new THREE.Vector3(x, y0 + H * 0.28, z); axes.push({ pts: [new THREE.Vector3(x, y0, z), fork] }); axes.push({ pts: mk(-1.2, -0.6, H * 0.28, H, fork) }); axes.push({ pts: mk(1.2, 0.6, H * 0.28, H, fork) }); }
            else axes.push({ pts: mk(wireY ? lean * 0.3 * H / wireY : 0, wireY ? lean * 0.4 * H / wireY : 0, 0, H, new THREE.Vector3(x, y0, z)) });
            axes.forEach((ax) => { for (let k = 1; k < ax.pts.length; k++) stem(ax.pts[k - 1], ax.pts[k], (bush ? 0.09 : 0.12) * (0.6 + 0.4 * Math.min(1, P * 2)) * (1 - 0.35 * k / ax.pts.length), stemCol); });
            if (P < 0.12) { const t = new THREE.Vector3(x, y0 + Math.min(H, 0.6), z); for (const a of [0, Math.PI]) add(S.cot(), t, a + rand() * 0.3, 1.25, 0.45, 0.75, green(0.25, 0.5, 0.4), 0.6); }
            // Nodes along each axis: leaves, then flowers and fruit in the axils / on trusses, oldest at the bottom.
            const internode = tomato ? 1.35 : bush ? 1.0 : 1.5; const keep = bush ? 99 : 15; // growers strip the old leaves below ~1.5 m of foliage
            axes.forEach((ax, ai) => {
              if (bush && ai === 0 && axes.length > 1) return;
              const a0 = ax.pts[0], a1 = ax.pts[ax.pts.length - 1]; const L0 = a0.distanceTo(a1); const nodes = Math.max(1, Math.min(40, Math.floor(L0 / internode) || 1));
              for (let k = 0; k < nodes; k++) {
                const t = (k + 1) / (nodes + 0.3); const at = a0.clone().lerp(a1, t); const fromTop = nodes - k; const hAbs = at.y - y0;
                const yaw = (k % 2 ? 1 : -1) * 1.57 + (rand() - 0.5) * 0.7 + (bush ? k * 2.4 : 0); // leaves turned into the paths
                if (H - hAbs < keep) {
                  const grow = clamp01(fromTop / 4 + 0.15); const tilt = 0.55 + Math.min(1.1, fromTop * 0.12) + rand() * 0.15;
                  const leafLen = tomato ? 4.2 : melon ? 2.8 : bush ? 1.9 : 3.2;
                  const lc = green(bush ? 0.3 : 0.27, bush ? 0.55 : 0.5, (bush ? 0.24 : 0.3) + 0.08 * clamp01(1 - fromTop / 5));
                  const L = leafLen * grow * vig * (0.55 + 0.45 * Math.min(1, P * 2.5));
                  if (tomato) add(S.comp(), at, yaw, tilt, L, 0.9, lc, 1);
                  else if (bush) add(S.glossy(), at, yaw, Math.min(1.35, tilt + 0.25), L, 1, lc, 1);
                  else { const pe = at.clone().add(new THREE.Vector3(Math.sin(yaw) * L * 0.35, L * 0.12, Math.cos(yaw) * L * 0.35)); stem(at, pe, 0.04, stemCol); add(S.palm(), pe, yaw, tilt + 0.15, L, 1, lc, 1); }
                }
                // Reproductive organs
                if (tomato && k >= 6 && (k - 6) % 3 === 0) {
                  const tyaw = yaw + Math.PI; const dir = new THREE.Vector3(Math.sin(tyaw), 0, Math.cos(tyaw));
                  const side = new THREE.Vector3(-dir.z, 0, dir.x);
                  const ripe = clamp01(P * 1.25 - 0.25 - (k - 6) * 0.045);
                  for (let f = 0; f < 5; f++) {
                    const fp = at.clone().add(dir.clone().multiplyScalar(0.45 + f * 0.2)).add(side.clone().multiplyScalar((f % 2 ? 1 : -1) * 0.22)).add(new THREE.Vector3(0, -0.5 - f * 0.1, 0));
                    if (fromTop < 3) continue;
                    if (fromTop < 6) add(S.flower5(), fp, tyaw, 0.6, 0.2, 1, new THREE.Color(0xf3d21c), 0, 0, 0.2);
                    else { const age = (fromTop - 6) / 8; const r = 0.12 + 0.24 * clamp01(age * 1.4); const rp = clamp01(ripe - f * 0.06); add(S.ball(), fp.clone().add(new THREE.Vector3(0, -r * 0.6, 0)), 0, 0, r, 1, mix(0x5f9a32, 0xe8962a, (rp - 0.45) * 3.5).lerp(new THREE.Color(0xc4261a), clamp01((rp - 0.72) * 4)), 0, 0, r * 0.88); }
                  }
                  if (fromTop >= 6) stem(at, at.clone().add(dir.clone().multiplyScalar(1.2)).add(new THREE.Vector3(0, -0.8, 0)), 0.035, stemCol);
                } else if (!tomato && !bush && k >= (melon ? 9 : 4) && (!melon || k <= 11)) {
                  const dir = new THREE.Vector3(Math.sin(yaw + 0.6), 0, Math.cos(yaw + 0.6)); const fp = at.clone().add(dir.multiplyScalar(0.45));
                  if (fromTop >= 2 && fromTop < 4) add(S.flower5(), fp, yaw, 0.9, 0.28, 1, new THREE.Color(0xf5d000), 0, 0, 0.28);
                  else if (fromTop >= 4 && (melon ? k === 10 : fromTop < 13 && k % 2 === 0)) {
                    const age = melon ? clamp01((P - 0.4) / 0.55) : clamp01((fromTop - 4) / 6);
                    if (melon) { const r = 0.25 + 0.6 * age; add(S.ball(), fp.clone().add(new THREE.Vector3(0, -r - 0.2, 0)), 0, 0, r, 1, mix(0x4f7a30, 0xcdbf86, (age - 0.7) * 3.3), 0, 0, r); stem(fp, fp.clone().add(new THREE.Vector3(0, -0.25, 0)), 0.04, stemCol); }
                    else { const fl = 0.6 + 2.4 * age; const d = 0.38 * (0.55 + 0.45 * age); fruit(S.capsule(), fp.clone().add(new THREE.Vector3(0, -fl / 2, 0)), 0.08, d, fl / 2, d, mix(0x3d7526, 0x2a541b, age)); }
                  }
                } else if (bush && k >= 2 && k % 2 === 0) {
                  const dir = new THREE.Vector3(Math.sin(yaw + 1), 0, Math.cos(yaw + 1)); const fp = at.clone().add(dir.multiplyScalar(0.3));
                  if (fromTop >= 2 && fromTop < 4) add(S.flower5(), fp, yaw, 2.6, 0.16, 1, new THREE.Color(0xf4f2e6), 0, 0, 0.16);
                  else if (fromTop >= 4) { const age = clamp01((fromTop - 4) / 7); const fl = 0.35 + 0.65 * age; fruit(S.capsule(), fp.clone().add(new THREE.Vector3(0, -fl * 0.55, 0)), 0.15, fl * 0.68, fl / 2, fl * 0.62, mix(0x2f6a22, 0xc7261b, (age - 0.75) * 4)); }
                }
              }
            });
          }
        }
      }
      if (strings.length) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(strings, 3)); R.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: twine }))); }
      if (!bush) for (let b = 0; b < beds; b++) for (const rz of [-2.6, 2.6]) { const z = (b - (beds - 1) / 2) * bedGap + rz; const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([-len / 2 - 2, wireY, z, len / 2 + 2, wireY, z], 3)); R.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0x9aa3ab }))); }
      spanX = len; spanZ = beds * bedGap; top = bush ? 13 : wireY + 1; focus = bush ? 5 : 11; plantH = bush ? 12 : 24;
    } else {
      // Cut flowers in raised soil beds: rose (compound leaves, red buds) or chrysanthemum (dense, flower heads).
      const rose = form === 'rose', generic = form !== 'chrysanthemum' && !rose; const cols = p.compact ? 9 : 12, rows = p.compact ? 4 : 6, gap = rose ? 2.2 : 1.6;
      const bw = cols * gap + 1, bd = rows * gap + 1;
      box(bw, 1.2, bd, 0, 0.6, 0, new THREE.MeshStandardMaterial({ color: 0x6a5a48, roughness: 0.9 }));
      box(bw - 0.3, 0.05, bd - 0.3, 0, 1.22, 0, soilMat(), false);
      for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
        const x = (i - (cols - 1) / 2) * gap + (rand() - 0.5) * 0.3, z = (j - (rows - 1) / 2) * gap + (rand() - 0.5) * 0.3; const vig = 0.85 + rand() * 0.3;
        const H = (0.6 + (rose ? 8 : 7.5) * Math.pow(P, 1.1)) * vig; const base = new THREE.Vector3(x, 1.25, z); const topP = new THREE.Vector3(x + (rand() - 0.5) * 0.4, 1.25 + H, z + (rand() - 0.5) * 0.4);
        stem(base, topP, rose ? 0.07 : 0.06, new THREE.Color(rose ? 0x4f6f2c : 0x5d7f33));
        const n = Math.max(2, Math.floor(H / (rose ? 1.1 : 0.7))); const yaw0 = rand() * 6.28;
        for (let k = 0; k < n; k++) { const at = base.clone().lerp(topP, (k + 0.6) / (n + 0.6)); add(rose ? S.comp() : S.ovate(), at, yaw0 + k * 2.39996, 0.9 + 0.3 * (n - k) / n, (rose ? 1.3 : 0.9) * vig * (0.5 + 0.5 * Math.min(1, P * 2)), rose ? 0.9 : 0.8, green(0.3, 0.45, rose ? 0.22 : 0.28), 1); }
        if (rose && P > 0.55) { const b = clamp01((P - 0.55) / 0.45); const r = 0.12 + 0.2 * b; add(S.ball(), topP.clone().add(new THREE.Vector3(0, r, 0)), 0, 0, r * (1 + 0.25 * clamp01((pr - 0.95) * 4)), 1, mix(0x5d7f33, 0xa3101e, b * 1.6), 0.2, 0, r * 1.5); }
        if (!rose && !generic && P > 0.7) { const b = clamp01((P - 0.7) / 0.3); add(S.chrys(), topP.clone().add(new THREE.Vector3(0, 0.05, 0)), rand() * 6, Math.PI / 2, 0.15 + 0.45 * b, 1, mix(0x8aa63c, 0xf2c318, b * 1.5), 0.3, 0, 0.15 + 0.45 * b); add(S.ball(), topP.clone().add(new THREE.Vector3(0, 0.07, 0)), 0, 0, 0.12 * b + 0.05, 1, new THREE.Color(0xb88a12), 0, 0, 0.06); }
      }
      spanX = bw; spanZ = bd; top = 10; focus = 4; plantH = 9;
    }

    // Greenhouse context: concrete floor, columns and gutters of the glasshouse around the crop.
    const floorW = spanX + 60, floorD = spanZ + 60;
    const fl = new THREE.Mesh(new THREE.PlaneGeometry(floorW, floorD), concrete()); fl.rotation.x = -Math.PI / 2; fl.receiveShadow = true; R.add(fl);
    const colH = Math.max(top + 14, 38); const colMat = metal();
    for (const sx of [-1, 1]) for (let zc = -1; zc <= 1; zc++) box(0.7, colH, 0.7, sx * (spanX / 2 + 7), colH / 2, zc * (spanZ / 2 + 10), colMat);
    for (const sx of [-1, 1]) box(0.9, 0.9, spanZ + 20, sx * (spanX / 2 + 7), colH, 0, colMat);
    for (let zc = -1; zc <= 1; zc++) box(spanX + 14, 0.5, 0.5, 0, colH - 0.2, zc * (spanZ / 2 + 10), colMat);

    // Instanced meshes
    Object.keys(this.sets).forEach((k) => {
      const st = this.sets[k]; if (!st.items.length) return;
      const m = new THREE.InstancedMesh(st.geo, st.mat, st.items.length); m.userData.shared = true; m.castShadow = true; m.receiveShadow = k !== 'stem';
      st.items.forEach((it, i) => m.setColorAt(i, it.color)); st.mesh = m; R.add(m);
    });
    this.sway(0, true);

    // Light and fog sized to the scene; frame the camera once per batch/kind.
    const S0 = Math.max(spanX, spanZ, top * 1.4);
    this.sun.position.set(-S0 * 0.5, S0 * 1.3, S0 * 0.7); this.sun.target.position.set(0, top * 0.3, 0);
    const sc = this.sun.shadow.camera; sc.left = -S0 * 0.75; sc.right = S0 * 0.75; sc.top = S0 * 0.75; sc.bottom = -S0 * 0.75; sc.near = 1; sc.far = S0 * 4; sc.updateProjectionMatrix();
    const bg = new THREE.Color(p.dark ? 0x0e1b2c : 0xdfe7ee); this.scene.background = bg; this.scene.fog = new THREE.Fog(bg, S0 * 2.2, S0 * 6);
    const key = kind + '|' + form + '|' + p.compact + '|' + p.seed;
    if (this.framing.key !== key) { this.framing = { key, span: Math.max(spanX, spanZ * 0.9), focus, height: plantH }; this.view(); }
    this.dirty = true;
  }

  private sway(t: number, all = false) {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), sc = new THREE.Vector3();
    Object.keys(this.sets).forEach((k) => {
      const st = this.sets[k]; const mesh = st.mesh; if (!mesh || (!st.sways && !all)) return;
      st.items.forEach((l, i) => { const w = l.sway ? 0.045 * l.sway * Math.sin(t * 1.2 + l.phase) : 0; e.set(-(l.tilt + w), l.yaw, l.roll, 'YXZ'); q.setFromEuler(e); sc.set(l.sx, l.sy, l.sz); m.compose(l.pos, q, sc); mesh.setMatrixAt(i, m); });
      mesh.instanceMatrix.needsUpdate = true;
    });
  }

  dispose() {
    this.disposed = true; cancelAnimationFrame(this.frame); if (this.io) this.io.disconnect();
    this.clear(); this.shared.forEach((x) => x.dispose()); this.controls.dispose(); this.renderer.dispose();
    const el = this.renderer.domElement; if (el.parentNode) el.parentNode.removeChild(el);
  }
}
