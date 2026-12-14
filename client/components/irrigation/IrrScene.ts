/**
 * three.js scene of one greenhouse's irrigation system: zone beds coloured by today's irrigation status,
 * the pipe network with water moving through open lines, drip emitters over running zones, tanks filled to
 * their measured level, pumps and valves. Plain class (no React); rebuilt when the data changes, camera kept.
 * Greenhouse metres (x length, y width, z height) map to three.js as (x - L/2, z, y - W/2).
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';
import { CSS2DRenderer, CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer';
import { IrrMapData, STATUS_COLOR, isOn, pipeNetwork, reading, stationBox, zoneRects, Pt } from './layout';

const TANKS: Record<string, { color: number; en: string; zh: string }> = {
  water_level: { color: 0x2f8cf0, en: 'Water', zh: '水' }, nutrient_level_a: { color: 0xe0a100, en: 'Nutrient A', zh: '营养液A' }, nutrient_level_b: { color: 0x8b7cf6, en: 'Nutrient B', zh: '营养液B' }
};
const esc = (s: any) => String(s === null || s === undefined ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[c]);
type Flow = { a: THREE.Vector3; b: THREE.Vector3; len: number; phase: number };

export class IrrigationScene {
  renderer: THREE.WebGLRenderer;
  private labels: CSS2DRenderer; private scene = new THREE.Scene(); private camera: THREE.PerspectiveCamera; private controls: OrbitControls;
  private root = new THREE.Group(); private beds: THREE.Mesh[] = [];
  private flows: Flow[] = []; private flowMesh: THREE.InstancedMesh | null = null;
  private drops: { pts: THREE.Points; speed: Float32Array }[] = [];
  private frame = 0; private acc = 0; private dirty = true; private disposed = false; private clock = new THREE.Clock(); private placed = false; private visible = true;
  private io: IntersectionObserver | null = null; private raycaster = new THREE.Raycaster(); private dims = { L: 80, W: 40, H: 6 };
  onSelect: (code: string) => void = () => {};

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.style.display = 'block';
    host.appendChild(this.renderer.domElement);
    this.labels = new CSS2DRenderer();
    Object.assign(this.labels.domElement.style, { position: 'absolute', left: '0', top: '0', pointerEvents: 'none' });
    host.appendChild(this.labels.domElement);
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.5, 2000);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true; this.controls.dampingFactor = 0.12;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.04; this.controls.minDistance = 6; this.controls.maxDistance = 400;
    this.controls.addEventListener('change', () => { this.dirty = true; });
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x445544, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.3); sun.position.set(-60, 120, 40); this.scene.add(sun);
    this.scene.add(this.root);
    this.renderer.domElement.addEventListener('pointerdown', this.down);
    this.renderer.domElement.addEventListener('pointerup', this.up);
    this.renderer.domElement.addEventListener('pointermove', this.move);
    if (typeof IntersectionObserver !== 'undefined') { this.io = new IntersectionObserver((e) => { this.visible = e[0].isIntersecting; }); this.io.observe(host); }
    const loop = () => {
      if (this.disposed) return;
      this.frame = requestAnimationFrame(loop);
      const dt = Math.min(0.1, this.clock.getDelta());
      if (!this.visible || document.hidden) return;
      const moved = this.controls.update();
      // Water animation at ~30 fps; a still scene is drawn only when it changes (cheap on software WebGL).
      const animated = !!this.flowMesh || this.drops.length > 0;
      this.acc += dt;
      if (animated && this.acc >= 1 / 30) { this.animate(this.acc); this.acc = 0; this.dirty = true; }
      if (moved || this.dirty) { this.renderer.render(this.scene, this.camera); this.labels.render(this.scene, this.camera); this.dirty = false; }
    };
    loop();
  }

  resize(w: number, h: number) { this.renderer.setSize(w, h); this.labels.setSize(w, h); this.camera.aspect = w / Math.max(1, h); this.camera.updateProjectionMatrix(); this.dirty = true; }

  private w(x: number, y: number, z: number) { return new THREE.Vector3(x - this.dims.L / 2, z, y - this.dims.W / 2); }

  view(kind: 'iso' | 'top') {
    const { L, W } = this.dims; const span = Math.max(L, W);
    if (kind === 'top') this.camera.position.set(0.01, span * 1.2, 0.01);
    else this.camera.position.set(-L * 0.55, span * 0.55, W * 1.45);
    this.controls.target.set(0, 0, 0); this.controls.update(); this.dirty = true;
  }

  private clear() {
    for (let i = this.root.children.length - 1; i >= 0; i--) {
      const c = this.root.children[i]; this.root.remove(c);
      c.traverse((o: any) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m: THREE.Material) => m.dispose());
        if (o.isCSS2DObject && o.element && o.element.parentNode) o.element.parentNode.removeChild(o.element);
      });
    }
    this.beds = []; this.flows = []; this.flowMesh = null; this.drops = [];
  }

  private label(html: string, at: THREE.Vector3) {
    const el = document.createElement('div'); el.className = 'twin-zone-label'; el.innerHTML = html;
    const o = new CSS2DObject(el); o.position.copy(at); this.root.add(o); return o;
  }

  private pipe(a: Pt, b: Pt, h: number, r: number, color: number) {
    const A = this.w(a[0], a[1], h), B = this.w(b[0], b[1], h); const len = A.distanceTo(B);
    if (len < 0.01) return null;
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 8), new THREE.MeshStandardMaterial({ color: color, roughness: 0.5 }));
    m.position.copy(A).add(B).multiplyScalar(0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.clone().sub(A).normalize());
    this.root.add(m); return { a: A, b: B, len: len };
  }

  build(d: IrrMapData, ghId: number, plans: any[], selected: string | null, dark: boolean, t: (en: string, zh: string) => string, statusLabel: (s: string) => string) {
    const gh = d.site.filter((g) => g.id === ghId)[0]; if (!gh) return;
    this.dims = { L: Number(gh.length_m), W: Number(gh.width_m), H: Number(gh.height_m) || 6 };
    const { L, W, H } = this.dims;
    this.clear();
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(L + 30, W + 30), new THREE.MeshStandardMaterial({ color: dark ? 0x13243d : 0xe7ece4, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2; ground.position.y = -0.01; this.root.add(ground);
    const frame = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(L, H, W)), new THREE.LineBasicMaterial({ color: dark ? 0x6b7f9e : 0x8a97aa, transparent: true, opacity: 0.6 }));
    frame.position.y = H / 2; this.root.add(frame);

    const rects = zoneRects(d.zones, plans, L, W);
    const plant = new THREE.ConeGeometry(0.22, 0.45, 6); const plantMat = new THREE.MeshStandardMaterial({ color: dark ? 0x2e9e4f : 0x3c9a4e, roughness: 0.8 });
    const pipes = pipeNetwork(rects, d.devices, W);
    rects.forEach((r) => {
      const c = new THREE.Color(STATUS_COLOR[r.status] || STATUS_COLOR.idle); const sel = selected === r.zone.code;
      const bed = new THREE.Mesh(new THREE.BoxGeometry(r.x1 - r.x0 - 0.6, 0.12, W - 1.2), new THREE.MeshStandardMaterial({ color: c, transparent: true, opacity: sel ? 0.85 : r.status === 'running' ? 0.7 : 0.45, emissive: sel ? c : new THREE.Color(0), emissiveIntensity: sel ? 0.35 : 0 }));
      bed.position.copy(this.w((r.x0 + r.x1) / 2, W / 2, 0.06)); bed.userData.zone = r.zone.code; this.root.add(bed); this.beds.push(bed);
      if (sel) { const e = new THREE.LineSegments(new THREE.EdgesGeometry(bed.geometry), new THREE.LineBasicMaterial({ color: dark ? 0xffffff : 0x0b1d36 })); e.position.copy(bed.position); this.root.add(e); }
      // Plants along the drip laterals of this zone (layout only, not a crop measurement)
      const lats = pipes.filter((p) => p.zone === r.zone.code && p.pts[0][0] === p.pts[1][0] && Math.abs(p.pts[1][1] - p.pts[0][1]) > 5);
      const spots: THREE.Vector3[] = [];
      lats.forEach((p) => { for (let y = p.pts[0][1] + 1; y < p.pts[1][1]; y += 1.5) { spots.push(this.w(p.pts[0][0] - 0.5, y, 0.35)); spots.push(this.w(p.pts[0][0] + 0.5, y, 0.35)); } });
      if (spots.length) {
        const im = new THREE.InstancedMesh(plant, plantMat, spots.length); const m = new THREE.Matrix4();
        spots.forEach((s, i) => { m.makeTranslation(s.x, s.y, s.z); im.setMatrixAt(i, m); }); this.root.add(im);
      }
      this.label('<b>' + esc(r.zone.code) + '</b><span>' + statusLabel(r.status) + (r.zone.water_l ? ' · ' + Math.round(r.zone.water_l) + ' L' : '') + '</span>', this.w((r.x0 + r.x1) / 2, W / 2, 2.2));
      if (r.status === 'running') this.addDrops(r.x0, r.x1, lats.map((p) => p.pts[0][0]), W);
    });
    const st = stationBox(d.devices);
    if (st) {
      const pad = new THREE.Mesh(new THREE.BoxGeometry(st.x1 - st.x0, 0.1, st.y1 - st.y0), new THREE.MeshStandardMaterial({ color: dark ? 0x2a3b57 : 0xc9d1dc }));
      pad.position.copy(this.w((st.x0 + st.x1) / 2, (st.y0 + st.y1) / 2, 0.05)); this.root.add(pad);
    }
    pipes.forEach((p) => {
      const h = p.kind === 'lateral' ? 0.22 : 0.4, r = p.kind === 'lateral' ? 0.06 : 0.16;
      for (let i = 0; i < p.pts.length - 1; i++) {
        const s = this.pipe(p.pts[i], p.pts[i + 1], h, r, p.active ? 0x2f8cf0 : (dark ? 0x56657d : 0x9aa6b8));
        if (s && p.active) this.flows.push({ a: s.a, b: s.b, len: s.len, phase: 0 });
      }
    });
    const n = this.flows.reduce((a, f) => a + Math.max(1, Math.ceil(f.len / 2.5)), 0);
    if (n) { this.flowMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.13, 8, 6), new THREE.MeshBasicMaterial({ color: 0xd8ecff }), n); this.root.add(this.flowMesh); }

    d.devices.forEach((dv) => {
      if (dv.pos_x === null || dv.pos_y === null) return;
      const x = Number(dv.pos_x), y = Number(dv.pos_y); const off = dv.status !== 'online';
      const tank = TANKS[dv.subtype];
      if (tank) {
        const rd = reading(dv); const lvl = rd ? Math.max(0, Math.min(1, Number(rd.value) / 100)) : 0; const hT = 2.6;
        const shell = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.85, hT, 24, 1, true), new THREE.MeshStandardMaterial({ color: dark ? 0x9fb3cf : 0x7d8aa0, transparent: true, opacity: 0.25, side: THREE.DoubleSide }));
        shell.position.copy(this.w(x, y, hT / 2)); this.root.add(shell);
        if (lvl > 0) { const fill = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.8, hT * lvl, 24), new THREE.MeshStandardMaterial({ color: tank.color, transparent: true, opacity: 0.85 })); fill.position.copy(this.w(x, y, (hT * lvl) / 2)); this.root.add(fill); }
        this.label('<b>' + t(tank.en, tank.zh) + '</b><span>' + (rd ? Math.round(Number(rd.value)) + ' %' : '—') + '</span>', this.w(x, y, hT + 0.9));
      } else if (dv.subtype === 'irrigation_pump' || dv.subtype === 'fertigation_pump') {
        const on = isOn(dv.state);
        const m = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.9, 0.9), new THREE.MeshStandardMaterial({ color: off ? 0xdc3c3d : on ? 0x00b894 : 0x7d8aa0, emissive: on ? 0x00b894 : 0, emissiveIntensity: on ? 0.3 : 0 }));
        m.position.copy(this.w(x, y, 0.45)); this.root.add(m);
      } else if (dv.subtype === 'valve') {
        const m = new THREE.Mesh(new THREE.SphereGeometry(0.42, 16, 12), new THREE.MeshStandardMaterial({ color: off ? 0xdc3c3d : isOn(dv.state) ? 0x16a34a : 0x7d8aa0 }));
        m.position.copy(this.w(x, y, 0.42)); this.root.add(m);
      } else if (dv.subtype === 'soil_moisture') {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 1.2, 6), new THREE.MeshStandardMaterial({ color: 0xa16207 }));
        pole.position.copy(this.w(x, y, 0.6)); this.root.add(pole);
        const rd = reading(dv); if (rd) this.label('<span>' + t('Soil', '土壤') + ' ' + Math.round(Number(rd.value)) + ' %</span>', this.w(x, y, 1.6));
      }
    });
    if (!this.placed) { this.view('iso'); this.placed = true; }
    this.dirty = true;
  }

  /** Drip/spray particles over the laterals of a running zone. */
  private addDrops(x0: number, x1: number, lats: number[], W: number) {
    const xs = lats.length ? lats : [(x0 + x1) / 2]; const n = Math.min(900, xs.length * 60);
    const pos = new Float32Array(n * 3), speed = new Float32Array(n);
    for (let i = 0; i < n; i++) { const p = this.w(xs[i % xs.length] + (Math.random() - 0.5) * 0.8, 2 + Math.random() * (W - 4), 0.2 + Math.random() * 1.0); pos[i * 3] = p.x; pos[i * 3 + 1] = p.y; pos[i * 3 + 2] = p.z; speed[i] = 0.8 + Math.random() * 0.8; }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const pts = new THREE.Points(g, new THREE.PointsMaterial({ color: 0x7cc4ff, size: 0.18, transparent: true, opacity: 0.85 }));
    this.root.add(pts); this.drops.push({ pts: pts, speed: speed });
  }

  private animate(dt: number) {
    if (this.flowMesh) {
      const m = new THREE.Matrix4(); let k = 0; const v = new THREE.Vector3();
      this.flows.forEach((f) => {
        f.phase = (f.phase + dt * 4) % 2.5; const cnt = Math.max(1, Math.ceil(f.len / 2.5));
        for (let i = 0; i < cnt; i++) { const s = Math.min(1, (i * 2.5 + f.phase) / f.len); v.copy(f.a).lerp(f.b, s); m.makeTranslation(v.x, v.y, v.z); this.flowMesh!.setMatrixAt(k++, m); }
      });
      this.flowMesh.instanceMatrix.needsUpdate = true;
    }
    this.drops.forEach((dr) => {
      const a = dr.pts.geometry.getAttribute('position') as THREE.BufferAttribute; const arr = a.array as Float32Array;
      for (let i = 0; i < dr.speed.length; i++) { arr[i * 3 + 1] -= dr.speed[i] * dt; if (arr[i * 3 + 1] < 0.15) arr[i * 3 + 1] = 1.2; }
      a.needsUpdate = true;
    });
  }

  private downAt: { x: number; y: number } | null = null;
  private down = (e: PointerEvent) => { this.downAt = { x: e.clientX, y: e.clientY }; };
  private hit(e: PointerEvent) {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.raycaster.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.camera);
    const h = this.raycaster.intersectObjects(this.beds, false)[0]; return h ? String(h.object.userData.zone) : null;
  }
  private up = (e: PointerEvent) => {
    if (!this.downAt || Math.abs(e.clientX - this.downAt.x) + Math.abs(e.clientY - this.downAt.y) > 5) { this.downAt = null; return; }
    this.downAt = null; const z = this.hit(e); if (z) this.onSelect(z);
  };
  private move = (e: PointerEvent) => { if (e.buttons) return; this.renderer.domElement.style.cursor = this.hit(e) ? 'pointer' : 'grab'; };

  dispose() {
    this.disposed = true; cancelAnimationFrame(this.frame); if (this.io) this.io.disconnect();
    const el = this.renderer.domElement;
    el.removeEventListener('pointerdown', this.down); el.removeEventListener('pointerup', this.up); el.removeEventListener('pointermove', this.move);
    this.clear(); this.controls.dispose(); this.renderer.dispose();
    if (el.parentNode) el.parentNode.removeChild(el);
    if (this.labels.domElement.parentNode) this.labels.domElement.parentNode.removeChild(this.labels.domElement);
  }
}
