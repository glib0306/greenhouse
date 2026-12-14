import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import { useApp } from '../../lib/app';
import { sitePlacement, toSite, Pt } from '../irrigation/layout';

/**
 * Site map with Leaflet: the greenhouses drawn to scale on the site plan (metres, CRS.Simple; offline - no tiles),
 * coloured by the chosen layer. Click a greenhouse for its live summary; double-click selects it in the app.
 */
import { SiteLayer, SiteGh, layerColor } from './colors';
export type { SiteLayer, SiteGh } from './colors';
const esc = (s: any) => String(s === null || s === undefined ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[c]);

export default function SiteMap(p: { site: any; greenhouses: SiteGh[]; layer: SiteLayer; selected: number | null; onSelect: (id: number) => void; height: number }) {
  const { L: tr, lang, theme } = useApp();
  const dark = theme !== 'light';
  const host = useRef<HTMLDivElement>(null); const map = useRef<L.Map | null>(null); const grp = useRef<L.LayerGroup | null>(null); const fitted = useRef(false); const bounds = useRef<L.LatLngBounds | null>(null);
  const cb = useRef(p); cb.current = p;

  useEffect(() => {
    if (!host.current) return;
    const m = L.map(host.current, { crs: L.CRS.Simple, minZoom: -4, maxZoom: 3, zoomSnap: 0.25, attributionControl: false });
    L.control.scale({ imperial: false, maxWidth: 120 }).addTo(m);
    map.current = m; grp.current = L.layerGroup().addTo(m);
    // Re-fit the site when the map changes size (e.g. full screen), so it fills the new space.
    let last = '';
    const ro = new (window as any).ResizeObserver((e: any) => { const r = e[0].contentRect, k = Math.round(r.width) + 'x' + Math.round(r.height); if (k === last) return; last = k; m.invalidateSize(); if (bounds.current) m.fitBounds(bounds.current); }); ro.observe(host.current);
    return () => { ro.disconnect(); m.remove(); map.current = null; fitted.current = false; };
  }, []);

  useEffect(() => {
    const m = map.current, g = grp.current; if (!m || !g) return;
    g.clearLayers();
    const ll = (q: Pt): L.LatLngTuple => [-q[1], q[0]];
    const place = sitePlacement(p.greenhouses as any);
    const pts: Pt[] = []; place.forEach((pl) => { pts.push(toSite(pl, 0, 0), toSite(pl, Number(pl.gh.length_m), Number(pl.gh.width_m))); });
    if (!pts.length) return;
    const x0 = Math.min.apply(null, pts.map((q) => q[0])) - 25, x1 = Math.max.apply(null, pts.map((q) => q[0])) + 25;
    const y0 = Math.min.apply(null, pts.map((q) => q[1])) - 25, y1 = Math.max.apply(null, pts.map((q) => q[1])) + 25;
    const ink = dark ? '#c9d6ea' : '#33415c';
    // site boundary, access road and a 10 m grid
    L.rectangle([ll([x0, y0]), ll([x1, y1])], { color: ink, weight: 1, dashArray: '6 6', fill: true, fillColor: dark ? '#13243d' : '#e7efe3', fillOpacity: 0.5, interactive: false }).addTo(g);
    for (let x = Math.ceil(x0 / 10) * 10; x <= x1; x += 10) L.polyline([ll([x, y0]), ll([x, y1])], { color: ink, opacity: 0.07, weight: 1, interactive: false }).addTo(g);
    for (let y = Math.ceil(y0 / 10) * 10; y <= y1; y += 10) L.polyline([ll([x0, y]), ll([x1, y])], { color: ink, opacity: 0.07, weight: 1, interactive: false }).addTo(g);
    L.polyline([ll([x0, y1 - 8]), ll([x1, y1 - 8])], { color: dark ? '#56657d' : '#b9c2cf', weight: 9, opacity: 0.6, interactive: false }).addTo(g);
    L.marker(ll([x1 - 6, y0 + 6]), { icon: L.divIcon({ className: 'site-north', html: '<span>N</span>', iconSize: [0, 0] }), interactive: false }).addTo(g);
    place.forEach((pl) => {
      const gh = cb.current.greenhouses.filter((x) => x.id === pl.gh.id)[0]; const Lm = Number(gh.length_m), W = Number(gh.width_m);
      const c = layerColor(gh, p.layer); const sel = p.selected === gh.id;
      const poly = L.polygon([toSite(pl, 0, 0), toSite(pl, Lm, 0), toSite(pl, Lm, W), toSite(pl, 0, W)].map(ll), { color: sel ? (dark ? '#ffffff' : '#0b1d36') : c, weight: sel ? 3 : 1.6, fillColor: c, fillOpacity: 0.32, className: gh.critical ? 'site-alarm' : '' }).addTo(g);
      // roof spans for a greenhouse look
      for (let k = 8; k < Lm; k += 8) L.polyline([ll(toSite(pl, k, 0)), ll(toSite(pl, k, W))], { color: c, opacity: 0.35, weight: 1, interactive: false }).addTo(g);
      const t = gh.env.temperature, h = gh.env.humidity;
      const val = p.layer === 'temperature' ? (t ? t.value.toFixed(1) + ' °C' : '—') : p.layer === 'pest' ? (gh.top_risk ? (lang === 'zh' ? gh.top_risk.zh : gh.top_risk.en) + ' ' + gh.top_risk.risk + '%' : '—')
        : p.layer === 'irrigation' ? (gh.irrigating ? tr('Irrigating', '灌溉中') : tr('Idle', '未灌溉')) : (gh.critical ? gh.critical + ' ' + tr('critical', '严重') : gh.alarms ? gh.alarms + ' ' + tr('alarms', '报警') : tr('Normal', '正常'));
      poly.bindTooltip('<b>' + esc(gh.code) + '</b><span>' + esc(val) + '</span>', { permanent: true, direction: 'center', className: 'irr-zone-label' });
      const crops = gh.batches.map((b) => (lang === 'zh' ? b.crop_name_zh : b.crop_name) + (b.zone_code ? ' (' + b.zone_code + ')' : '')).join(', ');
      poly.bindPopup('<div class="site-pop"><b>' + esc(gh.code) + ' · ' + esc(lang === 'zh' && gh.name_zh ? gh.name_zh : gh.name) + '</b>' +
        '<div>' + esc(tr('Temperature', '温度')) + ': ' + (t ? t.value.toFixed(1) + ' °C' : '—') + ' · ' + esc(tr('Humidity', '湿度')) + ': ' + (h ? Math.round(h.value) + ' %' : '—') + (t && t.source === 'simulated' ? ' <i>SIM</i>' : '') + '</div>' +
        '<div>' + esc(tr('Growing', '在培')) + ': ' + esc(crops || tr('none', '无')) + '</div>' +
        '<div>' + esc(tr('Top pest/disease risk', '最高病虫害风险')) + ': ' + (gh.top_risk ? esc(lang === 'zh' ? gh.top_risk.zh : gh.top_risk.en) + ' ' + gh.top_risk.risk + '%' : '—') + '</div>' +
        '<div>' + esc(tr('Alarms', '报警')) + ': ' + gh.alarms + (gh.critical ? ' (' + gh.critical + ' ' + esc(tr('critical', '严重')) + ')' : '') + ' · ' + esc(tr('Devices down', '离线设备')) + ': ' + gh.devices_down + '</div>' +
        '<div>' + esc(tr('Irrigation', '灌溉')) + ': ' + (gh.irrigating ? esc(tr('running', '进行中')) : esc(tr('idle', '空闲'))) + '</div></div>');
      poly.on('click', () => cb.current.onSelect(gh.id));
    });
    bounds.current = L.latLngBounds([ll([x0, y0]), ll([x1, y1])]).pad(0.02);
    if (!fitted.current) { m.fitBounds(bounds.current); fitted.current = true; }
  }, [p.greenhouses, p.layer, p.selected, dark, lang]);

  return <div ref={host} className="irr-map site-map" style={{ height: p.height }} />;
}
