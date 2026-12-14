import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import { useApp } from '../../lib/app';
import { IrrMapData, MapGh, STATUS_COLOR, isOn, pipeNetwork, reading, sitePlacement, stationBox, toSite, zoneRects, Pt } from './layout';

/**
 * 2D site plan of the irrigation system with Leaflet. Offline: no tile server, the plan is drawn in metres
 * (CRS.Simple) on a 10 m grid. Other greenhouses of the site are outlines; click one to switch to it.
 */
export type Map2DProps = { data: IrrMapData; ghId: number; plans: any[]; selected: string | null; onZone: (code: string) => void; onGreenhouse: (id: number) => void; height: number; statusLabel: (s: string) => string };

const esc = (s: any) => String(s === null || s === undefined ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[c]);

export default function IrrMap2D(p: Map2DProps) {
  const { L: tr, lang, theme } = useApp();
  const dark = theme !== 'light';
  const host = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const fitted = useRef<number | null>(null); const fitB = useRef<L.LatLngBounds | null>(null);
  const cb = useRef(p); cb.current = p;

  useEffect(() => {
    if (!host.current) return;
    const m = L.map(host.current, { crs: L.CRS.Simple, minZoom: -4, maxZoom: 4, zoomSnap: 0.25, zoomDelta: 0.5, attributionControl: false, zoomControl: true });
    map.current = m; layer.current = L.layerGroup().addTo(m);
    let last = '';
    const ro = new (window as any).ResizeObserver((e: any) => { const r = e[0].contentRect, k = Math.round(r.width) + 'x' + Math.round(r.height); if (k === last) return; last = k; m.invalidateSize(); if (fitB.current) m.fitBounds(fitB.current); });
    ro.observe(host.current);
    return () => { ro.disconnect(); m.remove(); map.current = null; layer.current = null; fitted.current = null; };
  }, []);

  useEffect(() => {
    const m = map.current, g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    const ink = dark ? '#c9d6ea' : '#33415c', faint = dark ? 'rgba(148,170,205,.12)' : 'rgba(51,65,92,.08)';
    const place = sitePlacement(p.data.site);
    const ll = (pt: Pt): L.LatLngExpression => [-pt[1], pt[0]];
    const poly = (pl: (typeof place)[0], x0: number, y0: number, x1: number, y1: number) => [toSite(pl, x0, y0), toSite(pl, x1, y0), toSite(pl, x1, y1), toSite(pl, x0, y1)].map(ll);

    // 10 m grid over the site
    const all = place.reduce((acc: Pt[], pl) => acc.concat([toSite(pl, 0, 0), toSite(pl, Number(pl.gh.length_m), Number(pl.gh.width_m))]), []);
    const gx0 = Math.floor((Math.min.apply(null, all.map((a) => a[0])) - 20) / 10) * 10, gx1 = Math.ceil((Math.max.apply(null, all.map((a) => a[0])) + 20) / 10) * 10;
    const gy0 = Math.floor((Math.min.apply(null, all.map((a) => a[1])) - 20) / 10) * 10, gy1 = Math.ceil((Math.max.apply(null, all.map((a) => a[1])) + 20) / 10) * 10;
    for (let x = gx0; x <= gx1; x += 10) L.polyline([ll([x, gy0]), ll([x, gy1])], { color: faint, weight: 1, interactive: false }).addTo(g);
    for (let y = gy0; y <= gy1; y += 10) L.polyline([ll([gx0, y]), ll([gx1, y])], { color: faint, weight: 1, interactive: false }).addTo(g);

    let selBounds: L.LatLngBounds | null = null;
    place.forEach((pl) => {
      const gh: MapGh = pl.gh; const Lm = Number(gh.length_m), W = Number(gh.width_m);
      const name = lang === 'zh' && gh.name_zh ? gh.name_zh : gh.name;
      if (gh.id !== p.ghId) {
        const o = L.polygon(poly(pl, 0, 0, Lm, W), { color: ink, weight: 1.5, opacity: 0.55, fillColor: gh.running ? STATUS_COLOR.running : ink, fillOpacity: gh.running ? 0.18 : 0.05, dashArray: '4 4' }).addTo(g);
        o.bindTooltip('<b>' + esc(gh.code) + '</b> ' + esc(name) + '<span>' + (gh.running ? esc(tr('Irrigating', '灌溉中')) + ' · ' : '') + Math.round(Number(gh.water_l)) + ' L ' + esc(tr('today', '今日')) + '</span>', { permanent: true, direction: 'center', className: 'irr-zone-label irr-gh-label' });
        o.on('click', () => cb.current.onGreenhouse(gh.id));
        return;
      }
      const outline = L.polygon(poly(pl, 0, 0, Lm, W), { color: ink, weight: 2.5, fill: false, interactive: false }).addTo(g);
      selBounds = outline.getBounds();
      const rects = zoneRects(p.data.zones, p.plans, Lm, W);
      rects.forEach((r) => {
        const c = STATUS_COLOR[r.status] || STATUS_COLOR.idle; const sel = p.selected === r.zone.code;
        const z = L.polygon(poly(pl, r.x0, r.y0, r.x1, r.y1), { color: sel ? (dark ? '#ffffff' : '#0b1d36') : c, weight: sel ? 3 : 1.5, fillColor: c, fillOpacity: r.status === 'running' ? 0.38 : 0.2, className: r.status === 'running' ? 'irr-zone-running' : '' }).addTo(g);
        z.bindTooltip('<b>' + esc(r.zone.code) + '</b><span>' + esc(cb.current.statusLabel(r.status)) + (r.zone.water_l ? ' · ' + Math.round(r.zone.water_l) + ' L' : '') + '</span>', { permanent: true, direction: 'center', className: 'irr-zone-label' });
        z.on('click', () => cb.current.onZone(r.zone.code));
      });
      const st = stationBox(p.data.devices);
      if (st) {
        const b = L.polygon(poly(pl, st.x0, st.y0, st.x1, st.y1), { color: ink, weight: 1, dashArray: '3 3', fillColor: ink, fillOpacity: 0.08 }).addTo(g);
        b.bindTooltip(esc(tr('Irrigation station', '灌溉站')), { direction: 'top' });
      }
      pipeNetwork(rects, p.data.devices, W).forEach((pp) => {
        const pts = pp.pts.map((q) => ll(toSite(pl, q[0], q[1])));
        const w = pp.kind === 'lateral' ? 2 : 4;
        L.polyline(pts, { color: pp.active ? '#2f8cf0' : (dark ? '#56657d' : '#9aa6b8'), weight: w, opacity: pp.active ? 0.95 : 0.8, interactive: false }).addTo(g);
        if (pp.active) L.polyline(pts, { color: '#d8ecff', weight: Math.max(1, w - 2), dashArray: '2 10', className: 'irr-flow', interactive: false }).addTo(g);
      });
      p.data.devices.forEach((d) => {
        if (d.pos_x === null || d.pos_y === null) return;
        const at = ll(toSite(pl, Number(d.pos_x), Number(d.pos_y)));
        const offline = d.status !== 'online';
        let color = '#7d8aa0', radius = 5, label = '';
        if (d.subtype === 'valve') { color = isOn(d.state) ? '#16a34a' : '#7d8aa0'; radius = 6; label = isOn(d.state) ? tr('Open', '开启') : tr('Closed', '关闭'); }
        else if (d.subtype === 'irrigation_pump' || d.subtype === 'fertigation_pump') { color = isOn(d.state) ? '#00b894' : '#7d8aa0'; radius = 8; label = isOn(d.state) ? tr('On', '运行') : tr('Off', '停止'); }
        else { const r = reading(d); color = d.subtype === 'soil_moisture' ? '#a16207' : '#2f8cf0'; label = r ? (Math.round(Number(r.value) * 10) / 10) + ' ' + r.unit : '—'; }
        if (offline) color = '#dc3c3d';
        const mk = L.circleMarker(at, { radius: radius, color: dark ? '#0b1d36' : '#ffffff', weight: 2, fillColor: color, fillOpacity: 1 }).addTo(g);
        mk.bindTooltip('<b>' + esc(d.code) + '</b> ' + esc(d.name) + '<br>' + esc(label) + (offline ? ' · ' + esc(d.status) : ''), { direction: 'top' });
        if (d.subtype === 'soil_moisture') { const r = reading(d); if (r) L.marker(at, { icon: L.divIcon({ className: 'irr-val', html: '<span>' + Math.round(Number(r.value)) + '%</span>', iconSize: [0, 0] }), interactive: false }).addTo(g); }
      });
    });
    if (selBounds) fitB.current = (selBounds as L.LatLngBounds).pad(0.08);
    if (selBounds && fitted.current !== p.ghId) { m.fitBounds(fitB.current!); fitted.current = p.ghId; }
  }, [p.data, p.ghId, p.plans, p.selected, dark, lang]);

  return <div ref={host} className="irr-map" style={{ height: p.height }} />;
}
