/**
 * three.js scene for the greenhouse digital twin. Plain class (no React) so lifecycles stay explicit.
 * Coordinates: greenhouse metres with x = length, y = width, z = height (as stored on devices);
 * three.js is Y-up, so (x, y, z) maps to (x - L/2, z, y - W/2).
 * Geometry is built from the greenhouse's dimensions and zones; nothing is invented about the crop.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';
import { CSS2DRenderer, CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer';
import type { TwinDevice, TwinZone } from '../Twin3D';

export type Dims = { length: number; width: number; height: number };
export type ZoneOverlay = { code: string; value: number | null; color: string | null; label: string | null };

const TYPE_COLOR = { light: { sensor: '#257de0', meter: '#257de0', actuator: '#008a17', pump: '#00b894', controller: '#6a4ce2', camera: '#f2a600' } as Record<string, string>,
  dark: { sensor: '#338ced', meter: '#338ced', actuator: '#0aac23', pump: '#00a888', controller: '#9887ef', camera: '#d28e05' } as Record<string, string> };
export const STATUS_COLOR: Record<string, string> = { offline: '#7d8aa0', fault: '#dc3c3d', maintenance: '#fbb315' };
export function typeColor(type: string, dark: boolean) { return (dark ? TYPE_COLOR.dark : TYPE_COLOR.light)[type] || (dark ? '#338ced' : '#257de0'); }

export function levelOf(state: string | null | undefined): number {
  const s = String(state || '').toLowerCase();
  if (s === 'on' || s === 'open' || s === 'running') return 1;
  if (s === 'off' || s === 'close' || s === 'closed' || s === '') return 0;
  const n = parseFloat(s); return isFinite(n) ? Math.max(0, Math.min(1, n / 100)) : 0;
}

/** Zone strips along the length, proportional to area (zones without area are service areas and not drawn). */
export function zoneStrips(zones: TwinZone[], length: number) {
  const prod = zones.filter((z) => Number(z.area_m2) > 0);
  const total = prod.reduce((a, z) => a + Number(z.area_m2), 0) || 1;
  let x0 = 0;
  return prod.map((z) => { const len = (Number(z.area_m2) / total) * length; const s = { zone: z, x0: x0, len: len }; x0 += len; return s; });
}

type DevObj = { d: TwinDevice; group: THREE.Group; body: THREE.Mesh[]; proxy: THREE.Mesh; spin?: THREE.Object3D; key: string };

export class GreenhouseScene {
  renderer: THREE.WebGLRenderer; labels: CSS2DRenderer; scene = new THREE.Scene(); camera: THREE.PerspectiveCamera; controls: OrbitControls;
  private root = new THREE.Group(); private structure = new THREE.Group(); private roof = new THREE.Group(); private devGroup = new THREE.Group(); private dynamicFx = new THREE.Group();
  private devs = new Map<number, DevObj>(); private zoneMeshes = new Map<string, { mesh: THREE.Mesh; base: THREE.Color; label: CSS2DObject }>();
  private ring: THREE.Mesh; private raycaster = new THREE.Raycaster(); private dims: Dims = { length: 80, width: 40, height: 6 };
  private dark = false; private dirty = true; private frame = 0; private visible = true; private disposed = false; private io: IntersectionObserver | null = null;
  private roofVents: THREE.Object3D[] = []; private shade: THREE.Mesh | null = null; private clock = new THREE.Clock();

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.appendChild(this.renderer.domElement);
    this.renderer.domElement.style.display = 'block';
    this.labels = new CSS2DRenderer();
    Object.assign(this.labels.domElement.style, { position: 'absolute', left: '0', top: '0', pointerEvents: 'none' });
    host.appendChild(this.labels.domElement);

    this.camera = new THREE.PerspectiveCamera(40, 1, 0.5, 2000);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true; this.controls.dampingFactor = 0.12;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.04; this.controls.minDistance = 8; this.controls.maxDistance = 400;
    this.controls.addEventListener('change', () => { this.dirty = true; });

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x445544, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4); sun.position.set(-60, 120, 40); this.scene.add(sun);
    this.root.add(this.structure, this.devGroup, this.dynamicFx); this.structure.add(this.roof); this.scene.add(this.root);

    this.ring = new THREE.Mesh(new THREE.TorusGeometry(1.1, 0.12, 8, 32), new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true }));
    this.ring.rotation.x = Math.PI / 2; this.ring.renderOrder = 10; this.ring.visible = false; this.scene.add(this.ring);

    if (typeof IntersectionObserver !== 'undefined') {
      this.io = new IntersectionObserver((e) => { this.visible = e[0].isIntersecting; if (this.visible) this.dirty = true; });
      this.io.observe(host);
    }
    const loop = () => {
      if (this.disposed) return;
      this.frame = requestAnimationFrame(loop);
      if (!this.visible || document.hidden) return;
      const dt = Math.min(0.1, this.clock.getDelta());
      const moved = this.controls.update();
      let spinning = false;
      this.devs.forEach((o) => { if (o.spin && o.spin.userData.speed) { o.spin.rotation.z += o.spin.userData.speed * dt; spinning = true; } });
      if (moved || spinning || this.dirty) { this.renderer.render(this.scene, this.camera); this.labels.render(this.scene, this.camera); this.dirty = false; }
    };
    loop();
  }

  resize(w: number, h: number) {
    this.renderer.setSize(w, h); this.labels.setSize(w, h);
    this.camera.aspect = w / Math.max(1, h); this.camera.updateProjectionMatrix(); this.dirty = true;
  }

  private toWorld(x: number, y: number, z: number) { return new THREE.Vector3(x - this.dims.length / 2, z, y - this.dims.width / 2); }

  view(kind: 'iso' | 'top' | 'side') {
    const { length: Lm, width: W } = this.dims; const span = Math.max(Lm, W);
    if (kind === 'top') this.camera.position.set(0.01, span * 1.25, 0.01);
    else if (kind === 'side') this.camera.position.set(0, this.dims.height * 1.2, W / 2 + span * 0.95);
    else this.camera.position.set(-Lm * 0.72, span * 0.62, W * 1.75);
    this.controls.target.set(0, this.dims.height * 0.3, 0); this.controls.update(); this.dirty = true;
  }

  setRoofVisible(v: boolean) { this.roof.visible = v; if (this.shade) this.shade.visible = v; this.dirty = true; }

  private clear(g: THREE.Object3D) {
    for (let i = g.children.length - 1; i >= 0; i--) {
      const c = g.children[i];
      if (c === this.roof) continue;
      g.remove(c);
      c.traverse((o: any) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m: THREE.Material) => m.dispose());
        if (o.isCSS2DObject && o.element && o.element.parentNode) o.element.parentNode.removeChild(o.element);
      });
    }
  }

  /** Static geometry: ground, zone floors with crop rows, frame, glass walls and Venlo-style roof spans. */
  setStructure(dims: Dims, zones: TwinZone[], dark: boolean, firstTime: boolean) {
    this.dims = { length: Number(dims.length) || 80, width: Number(dims.width) || 40, height: Number(dims.height) || 6 };
    this.dark = dark;
    this.clear(this.roof); this.clear(this.structure); this.zoneMeshes.clear(); this.roofVents = []; this.shade = null; this.clear(this.dynamicFx);
    const { length: Lm, width: W, height: H } = this.dims;

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(Lm + 60, W + 60), new THREE.MeshStandardMaterial({ color: dark ? 0x17221c : 0xe4ebe2, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2; ground.position.y = -0.02; this.structure.add(ground);
    const footprint = new THREE.Mesh(new THREE.PlaneGeometry(Lm, W), new THREE.MeshStandardMaterial({ color: dark ? 0x222c28 : 0xd5dbd6, roughness: 1 }));
    footprint.rotation.x = -Math.PI / 2; footprint.position.y = -0.01; this.structure.add(footprint);

    const zoneBase = dark ? ['#1f4a2c', '#1d4a43', '#22405e', '#3a3560'] : ['#cfe6cf', '#c6e5dc', '#cddff3', '#dcd6f3'];
    const plantGeo = new THREE.CylinderGeometry(0.18, 0.28, 0.9, 6); plantGeo.translate(0, 0.45, 0);
    const plantMat = new THREE.MeshStandardMaterial({ color: dark ? 0x2f8f45 : 0x3e9b4f, roughness: 0.9 });
    zoneStrips(zones, Lm).forEach((s, i) => {
      const base = new THREE.Color(zoneBase[i % zoneBase.length]);
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(s.len - 0.4, W - 0.4), new THREE.MeshStandardMaterial({ color: base.clone(), roughness: 1 }));
      mesh.rotation.x = -Math.PI / 2; mesh.position.copy(this.toWorld(s.x0 + s.len / 2, W / 2, 0.005)); this.structure.add(mesh);
      const el = document.createElement('div'); el.className = 'twin-zone-label'; el.textContent = s.zone.code;
      const label = new CSS2DObject(el); label.position.copy(this.toWorld(s.x0 + s.len / 2, W / 2, 1.4)); this.structure.add(label);
      this.zoneMeshes.set(s.zone.code, { mesh: mesh, base: base, label: label });
      // Crop rows (drawn for growing zones only; uniform height - this is layout, not a plant measurement)
      if (s.zone.zone_type === 'production' || s.zone.zone_type === 'nursery') {
        const rows: THREE.Vector3[] = [];
        const step = s.zone.zone_type === 'nursery' ? 1.0 : 1.6;
        for (let y = 1.6; y < W - 1.2; y += step) for (let x = s.x0 + 1.2; x < s.x0 + s.len - 1; x += 1.2) rows.push(this.toWorld(x, y, 0));
        const inst = new THREE.InstancedMesh(plantGeo.clone(), plantMat.clone(), rows.length);
        const m = new THREE.Matrix4(); const sc = s.zone.zone_type === 'nursery' ? 0.5 : 1;
        rows.forEach((p, k) => { m.makeScale(sc, sc, sc); m.setPosition(p); inst.setMatrixAt(k, m); });
        this.structure.add(inst);
      }
    });
    plantGeo.dispose(); plantMat.dispose();

    // Frame: posts every ~5 m on the walls, eaves, gutters and ridges
    const edge = new THREE.LineBasicMaterial({ color: dark ? 0x9fb8d8 : 0x50698c, transparent: true, opacity: 0.75 });
    const spans = Math.max(1, Math.round(W / 8)); const sw = W / spans; const ridge = H + Math.min(1.6, sw * 0.18);
    const pts: number[] = [];
    const seg = (a: THREE.Vector3, b: THREE.Vector3) => { pts.push(a.x, a.y, a.z, b.x, b.y, b.z); };
    const bays = Math.max(1, Math.round(Lm / 5));
    for (let i = 0; i <= bays; i++) {
      const x = (i / bays) * Lm;
      for (let s = 0; s <= spans; s++) seg(this.toWorld(x, s * sw, 0), this.toWorld(x, s * sw, H));
      for (let s = 0; s < spans; s++) { seg(this.toWorld(x, s * sw, H), this.toWorld(x, s * sw + sw / 2, ridge)); seg(this.toWorld(x, s * sw + sw / 2, ridge), this.toWorld(x, (s + 1) * sw, H)); }
    }
    for (let s = 0; s <= spans; s++) seg(this.toWorld(0, s * sw, H), this.toWorld(Lm, s * sw, H));
    for (let s = 0; s < spans; s++) seg(this.toWorld(0, s * sw + sw / 2, ridge), this.toWorld(Lm, s * sw + sw / 2, ridge));
    [0, W].forEach((y) => seg(this.toWorld(0, y, 0), this.toWorld(Lm, y, 0)));
    [0, Lm].forEach((x) => seg(this.toWorld(x, 0, 0), this.toWorld(x, W, 0)));
    const lineGeo = new THREE.BufferGeometry(); lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.structure.add(new THREE.LineSegments(lineGeo, edge));

    // Glass
    const glass = new THREE.MeshStandardMaterial({ color: dark ? 0x9cc4ff : 0x7fb0e6, transparent: true, opacity: dark ? 0.07 : 0.1, side: THREE.DoubleSide, depthWrite: false, roughness: 0.1 });
    const wall = (w: number, h: number, pos: THREE.Vector3, rotY: number) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), glass); m.position.copy(pos); m.rotation.y = rotY; this.structure.add(m); };
    wall(Lm, H, this.toWorld(Lm / 2, 0, H / 2), 0); wall(Lm, H, this.toWorld(Lm / 2, W, H / 2), 0);
    wall(W, H, this.toWorld(0, W / 2, H / 2), Math.PI / 2); wall(W, H, this.toWorld(Lm, W / 2, H / 2), Math.PI / 2);
    const pitch = Math.atan2(ridge - H, sw / 2); const slope = Math.hypot(sw / 2, ridge - H);
    for (let s = 0; s < spans; s++) {
      [-1, 1].forEach((side) => {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(Lm, slope), glass);
        m.position.copy(this.toWorld(Lm / 2, s * sw + sw / 2 + side * sw / 4, (H + ridge) / 2));
        m.rotation.x = -Math.PI / 2 + side * pitch; // each half rises towards the ridge
        this.roof.add(m);
      });
      // Ridge vent on the +y roof half, hinged at the ridge; the hinge angle follows the roof_vent actuator level
      const vent = new THREE.Group(); vent.position.copy(this.toWorld(Lm / 2, s * sw + sw / 2, ridge)); vent.rotation.x = pitch;
      const hinge = new THREE.Group();
      const flap = new THREE.Mesh(new THREE.PlaneGeometry(Lm * 0.8, slope * 0.45), new THREE.MeshStandardMaterial({ color: dark ? 0xbfd8ff : 0x8fb8e8, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false }));
      flap.position.set(0, 0.02, slope * 0.225); flap.rotation.x = -Math.PI / 2;
      hinge.add(flap); vent.add(hinge); this.roof.add(vent); this.roofVents.push(hinge);
    }
    // Shade screen (drawn when a shade_curtain actuator exists; extent follows its level)
    this.shade = new THREE.Mesh(new THREE.PlaneGeometry(Lm, W), new THREE.MeshStandardMaterial({ color: dark ? 0x8a8f99 : 0x6f7682, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }));
    this.shade.rotation.x = -Math.PI / 2; this.shade.position.copy(this.toWorld(Lm / 2, W / 2, H - 0.25)); this.shade.visible = this.roof.visible; this.dynamicFx.add(this.shade);

    // Rebuild device meshes in the new colour scheme
    const old = Array.from(this.devs.values()).map((o) => o.d);
    this.clear(this.devGroup); this.devs.clear();
    if (old.length) this.setDevices(old, null);
    if (firstTime) this.view('iso');
    this.dirty = true;
  }

  private makeDevice(d: TwinDevice): DevObj {
    const g = new THREE.Group(); const body: THREE.Mesh[] = []; let spin: THREE.Object3D | undefined;
    const mat = () => new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5, metalness: 0.1 });
    const add = (geo: THREE.BufferGeometry, pos?: [number, number, number]) => { const m = new THREE.Mesh(geo, mat()); if (pos) m.position.set(pos[0], pos[1], pos[2]); g.add(m); body.push(m); return m; };
    const st = d.subtype;
    if (st === 'ventilation_fan' || st === 'circulation_fan') {
      const r = st === 'ventilation_fan' ? 0.9 : 0.6;
      add(new THREE.TorusGeometry(r, 0.08, 8, 24));
      spin = new THREE.Group();
      for (let i = 0; i < 3; i++) { const b = add(new THREE.BoxGeometry(r * 0.85, 0.22, 0.04)); g.remove(b); b.position.x = r * 0.42; const arm = new THREE.Group(); arm.rotation.z = (i * Math.PI * 2) / 3; arm.add(b); spin.add(arm); }
      g.add(spin);
      g.rotation.y = Math.PI / 2; // blows along the length of the house (end-wall exhaust fans and overhead circulation fans)
    } else if (st === 'grow_light') add(new THREE.BoxGeometry(2.4, 0.12, 0.5));
    else if (st === 'heater') add(new THREE.BoxGeometry(1.2, 0.8, 0.6));
    else if (st === 'cooling_pad') { const m = add(new THREE.BoxGeometry(0.2, 2, 8)); m.position.y = 0; }
    else if (st === 'roof_vent' || st === 'side_window' || st === 'shade_curtain') add(new THREE.BoxGeometry(0.9, 0.18, 0.9));
    else if (d.device_type === 'pump') add(new THREE.CylinderGeometry(0.35, 0.35, 0.7, 16));
    else if (st === 'valve') add(new THREE.CylinderGeometry(0.18, 0.18, 0.4, 12));
    else if (d.device_type === 'controller') add(new THREE.BoxGeometry(0.7, 0.9, 0.3));
    else if (d.device_type === 'camera') { const c = add(new THREE.ConeGeometry(0.3, 0.6, 12)); c.rotation.x = Math.PI; }
    else if (d.device_type === 'actuator') add(new THREE.BoxGeometry(0.7, 0.6, 0.7));
    else add(new THREE.SphereGeometry(0.32, 16, 12));
    // Larger invisible hit target, so small markers are easy to hover and click
    const proxy = new THREE.Mesh(new THREE.SphereGeometry(1.1, 8, 6), new THREE.MeshBasicMaterial({ visible: false }));
    proxy.userData.deviceId = d.id; g.add(proxy);
    const z = Number(d.pos_z || 0);
    if (z > 0.6) { // stem to the floor helps judge position in 3D
      const lg = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, -z, 0)]);
      const ln = new THREE.Line(lg, new THREE.LineBasicMaterial({ color: this.dark ? 0x7f93ad : 0x8796aa, transparent: true, opacity: 0.45 }));
      ln.raycast = () => {}; g.add(ln);
    }
    g.position.copy(this.toWorld(Number(d.pos_x), Number(d.pos_y), z));
    this.devGroup.add(g);
    return { d: d, group: g, body: body, proxy: proxy, spin: spin, key: '' };
  }

  private paint(o: DevObj) {
    const d = o.d; const lvl = d.status === 'online' ? levelOf(d.state) : 0;
    const col = new THREE.Color(STATUS_COLOR[d.status] || typeColor(d.device_type, this.dark));
    const glow = lvl > 0 ? (d.subtype === 'heater' ? 0xff6a1a : d.subtype === 'grow_light' ? 0xffd25a : d.subtype === 'cooling_pad' ? 0x4fb3ff : null) : null;
    o.body.forEach((m) => { const mt = m.material as THREE.MeshStandardMaterial; mt.color.copy(glow && d.subtype === 'grow_light' ? new THREE.Color(0xfff2c0) : col); mt.emissive.set(glow || 0x000000); mt.emissiveIntensity = glow ? 0.9 * Math.max(0.4, lvl) : 0; });
    if (o.spin) o.spin.userData.speed = lvl > 0 ? 9 * lvl : 0;
    if (d.subtype === 'roof_vent') this.roofVents.forEach((h) => { h.rotation.x = -lvl * 0.6; }); // up to ~34° open
    if (d.subtype === 'shade_curtain' && this.shade) { (this.shade.material as THREE.MeshStandardMaterial).opacity = 0.42 * lvl; this.shade.scale.set(1, Math.max(0.001, lvl), 1); this.shade.position.copy(this.toWorld(this.dims.length / 2, this.dims.width * lvl / 2, this.dims.height - 0.25)); }
  }

  /** Adds, updates and removes device objects in place (no scene rebuild on every refresh). */
  setDevices(list: TwinDevice[], highlight: number | null) {
    const seen = new Set<number>();
    list.forEach((d) => {
      if (d.pos_x === null || d.pos_y === null || d.pos_x === undefined || d.pos_y === undefined) return;
      seen.add(d.id);
      const geoKey = [d.subtype, d.device_type, d.pos_x, d.pos_y, d.pos_z].join('|');
      let o = this.devs.get(d.id);
      if (o && o.key !== geoKey) { this.devGroup.remove(o.group); this.disposeObj(o.group); o = undefined; }
      if (!o) { o = this.makeDevice(d); o.key = geoKey; this.devs.set(d.id, o); }
      o.d = d; this.paint(o);
    });
    this.devs.forEach((o, id) => { if (!seen.has(id)) { this.devGroup.remove(o.group); this.disposeObj(o.group); this.devs.delete(id); } });
    const h = highlight !== null ? this.devs.get(highlight) : undefined;
    this.ring.visible = !!h;
    if (h) { this.ring.position.copy(h.group.position); (this.ring.material as THREE.MeshBasicMaterial).color.set(this.dark ? 0xffffff : 0x14233a); }
    this.dirty = true;
  }

  /** Zone floor colours and value labels; null colour = back to the neutral zone colour. */
  setZoneOverlay(items: ZoneOverlay[] | null) {
    this.zoneMeshes.forEach((z, code) => {
      const it = items && items.find((i) => i.code === code);
      const mt = z.mesh.material as THREE.MeshStandardMaterial;
      if (items && it && it.color) mt.color.set(it.color);
      else if (items) mt.color.set(this.dark ? 0x3a3f44 : 0xd9dcdf); // overlay on, no data in this zone
      else mt.color.copy(z.base);
      z.label.element.innerHTML = '';
      const b = document.createElement('b'); b.textContent = code; z.label.element.appendChild(b);
      if (items) { const s = document.createElement('span'); s.textContent = it && it.label ? it.label : '—'; z.label.element.appendChild(s); }
    });
    this.dirty = true;
  }

  /** Client (page) coordinates of each placed device, for tests and keyboard access. */
  screenPositions(): { id: number; x: number; y: number }[] {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.scene.updateMatrixWorld();
    return Array.from(this.devs.values()).map((o) => {
      const v = new THREE.Vector3(); o.group.getWorldPosition(v); v.project(this.camera);
      return { id: o.d.id, x: r.left + (v.x + 1) / 2 * r.width, y: r.top + (1 - v.y) / 2 * r.height };
    });
  }

  pick(clientX: number, clientY: number): number | null {
    const r = this.renderer.domElement.getBoundingClientRect();
    const v = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(v, this.camera);
    const hits = this.raycaster.intersectObjects(Array.from(this.devs.values()).map((o) => o.proxy), false);
    return hits.length ? (hits[0].object.userData.deviceId as number) : null;
  }

  private disposeObj(g: THREE.Object3D) { g.traverse((o: any) => { if (o.geometry) o.geometry.dispose(); if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m: THREE.Material) => m.dispose()); }); }

  dispose() {
    this.disposed = true; cancelAnimationFrame(this.frame); if (this.io) this.io.disconnect();
    this.controls.dispose();
    this.disposeObj(this.scene);
    this.renderer.dispose();
    [this.renderer.domElement, this.labels.domElement].forEach((el) => { if (el.parentNode) el.parentNode.removeChild(el); });
  }
}
