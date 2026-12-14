import React, { useEffect, useRef, useState } from 'react';
import { useApp } from '../../lib/app';
import { num } from '../../lib/format';
import { METRIC } from '../common';
import { subtypeLabel } from '../DeviceControl';
import { FNode, Graph, Issue, DryRun, SIZE, COLOR, STATE_COLOR, inPort, outPort, canConnect, effective } from './model';

export type Sel = { kind: 'node' | 'edge'; id: string } | null;
type Drag =
  | { kind: 'pan'; sx: number; sy: number; tx: number; ty: number; moved: boolean }
  | { kind: 'node'; id: string; sx: number; sy: number; ox: number; oy: number; moved: boolean }
  | { kind: 'wire'; from: string; x: number; y: number };

export function metricName(m: string, lang: string) { const d = METRIC[m]; return d ? (lang === 'zh' ? d.zh : d.en) : m; }
export function metricUnit(m: string) { const d = METRIC[m]; return d ? d.unit : ''; }
export function commandText(cmd: string, value: any, L: (a: string, b: string) => string) {
  if (cmd === 'set') return L('set', '设定') + ' ' + (value === null || value === undefined || value === '' ? '?' : value) + ' %';
  const t: Record<string, [string, string]> = { on: ['ON', '开启'], off: ['OFF', '关闭'], open: ['OPEN', '打开'], close: ['CLOSE', '关闭'] };
  return t[cmd] ? L(t[cmd][0], t[cmd][1]) : String(cmd || '?');
}
const trunc = (s: string, n: number) => (s && s.length > n ? s.slice(0, n - 1) + '…' : s || '');

/**
 * Node-graph canvas in plain SVG. Drag nodes to arrange (10 px snap), drag from a node's right port to another
 * node's left port to connect (Sensor → Condition → Actuator), drag the background to pan, wheel to zoom,
 * Delete removes the selection.
 */
export default function FlowCanvas(p: {
  graph: Graph; sel: Sel; editable: boolean; height: number; env: Record<string, any>; target: Record<string, number> | null;
  issues: Issue[]; dry: DryRun | null; fitKey: number;
  onSelect: (s: Sel) => void; onMove: (id: string, x: number, y: number) => void; onConnect: (from: string, to: string) => void; onDelete: () => void;
}) {
  const { L, lang, theme } = useApp();
  const dark = theme !== 'light';
  const host = useRef<HTMLDivElement>(null);
  const [vw, setVw] = useState({ tx: 20, ty: 20, k: 1 });
  const [w, setW] = useState(900);
  const [wire, setWire] = useState<{ from: string; x: number; y: number } | null>(null);
  const drag = useRef<Drag | null>(null);
  const by: Record<string, FNode> = {}; p.graph.nodes.forEach((n) => { by[n.id] = n; });

  useEffect(() => {
    const el = host.current; if (!el) return;
    const f = () => setW(el.clientWidth || 900); f();
    const RO = (window as any).ResizeObserver; if (!RO) return;
    const ro = new RO(f); ro.observe(el); return () => ro.disconnect();
  }, []);
  // fit the graph into view on load / on request
  useEffect(() => {
    if (!p.graph.nodes.length) return;
    const xs = p.graph.nodes.map((n) => n.x), ys = p.graph.nodes.map((n) => n.y);
    const x0 = Math.min.apply(null, xs) - 20, y0 = Math.min.apply(null, ys) - 20;
    const x1 = Math.max.apply(null, p.graph.nodes.map((n) => n.x + SIZE[n.type].w)) + 20, y1 = Math.max.apply(null, p.graph.nodes.map((n) => n.y + SIZE[n.type].h)) + 20;
    const k = Math.max(0.3, Math.min(1.2, Math.min(w / (x1 - x0), p.height / (y1 - y0))));
    setVw({ k, tx: (w - (x1 - x0) * k) / 2 - x0 * k, ty: Math.max(10 - y0 * k, (p.height - (y1 - y0) * k) / 2 - y0 * k) });
  }, [p.fitKey, w]);
  useEffect(() => {
    const el = host.current; if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect(); const px = e.clientX - r.left, py = e.clientY - r.top;
      setVw((v) => { const k = Math.max(0.25, Math.min(2.5, v.k * Math.pow(0.9985, e.deltaY))); return { k, tx: px - ((px - v.tx) / v.k) * k, ty: py - ((py - v.ty) / v.k) * k }; });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const world = (cx: number, cy: number): [number, number] => { const r = host.current!.getBoundingClientRect(); return [(cx - r.left - vw.tx) / vw.k, (cy - r.top - vw.ty) / vw.k]; };
  const capture = (e: React.PointerEvent) => { try { if (host.current) host.current.setPointerCapture(e.pointerId); } catch (err) { /* optional */ } };
  const hitNode = (x: number, y: number) => p.graph.nodes.filter((n) => x >= n.x - 14 && x <= n.x + SIZE[n.type].w && y >= n.y && y <= n.y + SIZE[n.type].h).pop() || null;

  const downBg = (e: React.PointerEvent) => { if (e.button !== 0) return; capture(e); drag.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, tx: vw.tx, ty: vw.ty, moved: false }; };
  const downNode = (e: React.PointerEvent, n: FNode) => { if (e.button !== 0) return; e.stopPropagation(); capture(e); p.onSelect({ kind: 'node', id: n.id }); drag.current = { kind: 'node', id: n.id, sx: e.clientX, sy: e.clientY, ox: n.x, oy: n.y, moved: false }; host.current && host.current.focus(); };
  const downPort = (e: React.PointerEvent, n: FNode) => {
    if (e.button !== 0 || !p.editable) return; e.stopPropagation(); capture(e);
    const wpt = world(e.clientX, e.clientY); drag.current = { kind: 'wire', from: n.id, x: wpt[0], y: wpt[1] }; setWire({ from: n.id, x: wpt[0], y: wpt[1] });
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current; if (!d) return;
    if (d.kind === 'pan') { const dx = e.clientX - d.sx, dy = e.clientY - d.sy; if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true; setVw((v) => ({ k: v.k, tx: d.tx + dx, ty: d.ty + dy })); }
    else if (d.kind === 'node') {
      const dx = (e.clientX - d.sx) / vw.k, dy = (e.clientY - d.sy) / vw.k; if (Math.abs(dx) + Math.abs(dy) > 2) d.moved = true;
      if (d.moved) p.onMove(d.id, Math.round((d.ox + dx) / 10) * 10, Math.round((d.oy + dy) / 10) * 10);
    } else { const wpt = world(e.clientX, e.clientY); setWire({ from: d.from, x: wpt[0], y: wpt[1] }); }
  };
  const up = (e: React.PointerEvent) => {
    const d = drag.current; drag.current = null;
    if (!d) return;
    if (d.kind === 'pan' && !d.moved) p.onSelect(null);
    if (d.kind === 'wire') {
      setWire(null);
      const wpt = world(e.clientX, e.clientY); const t = hitNode(wpt[0], wpt[1]); const a = by[d.from];
      if (t && a && t.id !== a.id && canConnect(a, t)) p.onConnect(a.id, t.id);
    }
  };
  const key = (e: React.KeyboardEvent) => { if ((e.key === 'Delete' || e.key === 'Backspace') && p.sel && p.editable) { e.preventDefault(); p.onDelete(); } };

  const ink = dark ? '#c9d6ea' : '#33415c'; const card = dark ? '#16253b' : '#ffffff'; const sub = dark ? '#9fb0c8' : '#5b6b82';
  const worst: Record<string, string> = {};
  const RANK: Record<string, number> = { info: 1, warning: 2, error: 3 };
  p.issues.forEach((i) => { if (i.node && (RANK[i.level] || 0) > (RANK[worst[i.node]] || 0)) worst[i.node] = i.level; });
  const dryRule: Record<string, any> = {}; const dryGroup: Record<string, any> = {};
  if (p.dry) { p.dry.rules.forEach((r) => { dryRule[r.node] = r; }); p.dry.groups.forEach((g) => { dryGroup[g.subtype] = g; }); }
  const condActive = (id: string) => dryRule[id] && dryRule[id].state === 'active';

  const curve = (a: [number, number], b: [number, number]) => { const dx = Math.max(40, Math.abs(b[0] - a[0]) / 2); return 'M' + a[0] + ',' + a[1] + ' C' + (a[0] + dx) + ',' + a[1] + ' ' + (b[0] - dx) + ',' + b[1] + ' ' + b[0] + ',' + b[1]; };
  const grid = 20 * vw.k;

  return (
    <div ref={host} tabIndex={0} onKeyDown={key} onPointerMove={move} onPointerUp={up}
      style={{ position: 'relative', height: p.height, overflow: 'hidden', borderRadius: 10, outline: 'none', touchAction: 'none', userSelect: 'none',
        background: (dark ? '#0f1d31' : '#f4f7fb') + ' radial-gradient(' + (dark ? 'rgba(201,214,234,.14)' : 'rgba(51,65,92,.14)') + ' 1px, transparent 1px)', backgroundSize: grid + 'px ' + grid + 'px', backgroundPosition: vw.tx + 'px ' + vw.ty + 'px' }}>
      <svg width="100%" height={p.height} style={{ display: 'block' }} onPointerDown={downBg}>
        <g transform={'translate(' + vw.tx + ' ' + vw.ty + ') scale(' + vw.k + ')'}>
          {p.graph.edges.map((e) => {
            const a = by[e.from], b = by[e.to]; if (!a || !b) return null;
            const id = e.from + '>' + e.to; const sel = p.sel && p.sel.kind === 'edge' && p.sel.id === id;
            const hot = p.dry && (a.type === 'sensor' ? condActive(b.id) : condActive(a.id));
            const d = curve(outPort(a), inPort(b));
            return <g key={id} onPointerDown={(ev) => { ev.stopPropagation(); p.onSelect({ kind: 'edge', id }); host.current && host.current.focus(); }} style={{ cursor: 'pointer' }}>
              <path d={d} stroke="transparent" strokeWidth={14} fill="none" />
              <path d={d} stroke={sel ? 'var(--primary)' : hot ? STATE_COLOR.active : ink} strokeOpacity={sel || hot ? 1 : 0.55} strokeWidth={sel ? 3 : hot ? 2.6 : 1.8} fill="none" strokeDasharray={hot ? '7 5' : undefined}>
                {hot && <animate attributeName="stroke-dashoffset" from="24" to="0" dur="0.8s" repeatCount="indefinite" />}
              </path>
            </g>;
          })}
          {wire && by[wire.from] && <path d={curve(outPort(by[wire.from]), [wire.x, wire.y])} stroke="var(--primary)" strokeWidth={2} strokeDasharray="5 4" fill="none" />}
          {p.graph.nodes.map((n) => {
            const s = SIZE[n.type]; const sel = p.sel && p.sel.kind === 'node' && p.sel.id === n.id; const d = n.data || {};
            const iss = worst[n.id]; const disabled = n.type === 'condition' && !Number(d.enabled === undefined ? 1 : d.enabled);
            let l1 = '', l2 = '', l3 = ''; let chip: { text: string; color: string } | null = null;
            if (n.type === 'sensor') {
              l1 = metricName(d.metric, lang);
              const m = p.env[d.metric];
              l2 = m ? num(m.value, METRIC[d.metric] ? METRIC[d.metric].digits : 1) + ' ' + (m.unit || metricUnit(d.metric)) + (m.source === 'simulated' ? '  SIM' : m.source === 'derived' ? '  CALC' : '') : L('no live reading', '无实时读数');
              if (p.dry && p.dry.env[d.metric] && p.dry.env[d.metric].what_if) chip = { text: L('what-if ', '假设 ') + num(p.dry.env[d.metric].value, 2), color: '#8b7cf6' };
            } else if (n.type === 'condition') {
              l1 = trunc(d.name || L('(unnamed rule)', '（未命名规则）'), 30);
              const eff = effective(d, p.target);
              l2 = (d.operator || '?') + ' ' + (eff === null ? '?' : num(eff, 2)) + (d.track_target ? '  (' + d.track_target + (Number(d.track_offset) ? (Number(d.track_offset) > 0 ? ' +' : ' ') + d.track_offset : '') + ')' : '');
              l3 = L('hyst. ', '回差 ') + (d.hysteresis === null || d.hysteresis === undefined || d.hysteresis === '' ? '—' : d.hysteresis) + '  ·  P' + (d.priority === undefined || d.priority === '' ? 10 : d.priority) + (disabled ? '  ·  ' + L('disabled', '已停用') : '');
              const r = dryRule[n.id];
              if (r) chip = { text: ({ active: L('ACTIVE', '激活'), band: L('in band', '回差区'), released: L('released', '释放'), no_data: L('no data', '无数据'), disabled: L('disabled', '停用') } as any)[r.state] + (r.value !== null ? ' · ' + num(r.value, 2) : ''), color: STATE_COLOR[r.state] };
            } else {
              l1 = subtypeLabel(d.target_subtype || '?', lang);
              l2 = commandText(d.command, d.command_value, L) + '  ·  ' + L('release: ', '释放：') + (d.command === 'set' ? '0 %' : commandText(({ on: 'off', off: 'on', open: 'close', close: 'open' } as any)[d.command] || '?', null, L));
              const g = dryGroup[d.target_subtype];
              if (g) {
                const mine = g.cmd === d.command || (g.decision === 'release');
                chip = { text: g.decision === 'hold' ? L('hold', '保持') : (g.would_switch ? '→ ' : '= ') + commandText(g.cmd || '', g.value, L) + (g.would_switch ? '' : g.note === 'already' ? ' ✓' : g.note === 'dwell' ? ' (' + L('dwell', '驻留') + ')' : g.note === 'not_auto' ? ' (' + L('not auto', '非自动') + ')' : ''), color: g.would_switch ? STATE_COLOR.active : mine ? '#2f8cf0' : STATE_COLOR.released };
                if (g.inhibit) l2 = L('inhibited: ', '抑制：') + g.inhibit;
              }
            }
            return <g key={n.id} transform={'translate(' + n.x + ' ' + n.y + ')'} onPointerDown={(e) => downNode(e, n)} style={{ cursor: p.editable ? 'grab' : 'pointer' }} opacity={disabled ? 0.55 : 1}>
              <rect width={s.w} height={s.h} rx={9} fill={card} stroke={sel ? 'var(--primary)' : iss === 'error' ? '#dc3c3d' : iss === 'warning' ? '#e0a100' : (dark ? '#2c3e5a' : '#cfd8e3')} strokeWidth={sel ? 2.6 : iss === 'error' || iss === 'warning' ? 2 : 1.2} />
              <rect width={6} height={s.h} rx={3} fill={COLOR[n.type]} />
              <text x={16} y={20} fontSize={10.5} fill={COLOR[n.type]} fontWeight={700} letterSpacing={0.6}>{n.type === 'sensor' ? L('SENSOR', '传感器') : n.type === 'condition' ? L('CONDITION', '条件') + (d.rule_id ? '  #' + d.rule_id : '  ' + L('new', '新')) : L('ACTUATOR', '执行器')}</text>
              <text x={16} y={38} fontSize={13.5} fontWeight={700} fill={dark ? '#eef3fa' : '#14233a'}>{l1}</text>
              <text x={16} y={55} fontSize={12} fill={sub}>{trunc(l2, 34)}</text>
              {l3 && <text x={16} y={72} fontSize={11.5} fill={sub}>{l3}</text>}
              {chip && <g transform={'translate(' + (s.w - 8) + ' ' + (s.h - 8) + ')'}>
                <rect x={-Math.min(s.w - 20, chip.text.length * 6.4 + 12)} y={-16} width={Math.min(s.w - 20, chip.text.length * 6.4 + 12)} height={17} rx={8} fill={chip.color} />
                <text x={-6} y={-4} fontSize={10.5} fill="#fff" fontWeight={700} textAnchor="end">{trunc(chip.text, 34)}</text>
              </g>}
              {iss && iss !== 'info' && <g transform={'translate(' + (s.w - 14) + ' 14)'}><circle r={8} fill={iss === 'error' ? '#dc3c3d' : '#e0a100'} /><text y={4} textAnchor="middle" fontSize={11} fontWeight={800} fill="#fff">!</text></g>}
              {n.type !== 'sensor' && <circle cx={0} cy={s.h / 2} r={6} fill={card} stroke={COLOR[n.type]} strokeWidth={2} />}
              {n.type !== 'action' && <circle cx={s.w} cy={s.h / 2} r={7} fill={COLOR[n.type]} stroke={card} strokeWidth={2} style={{ cursor: p.editable ? 'crosshair' : 'default' }} onPointerDown={(e) => downPort(e, n)}><title>{L('Drag to connect', '拖动以连接')}</title></circle>}
            </g>;
          })}
        </g>
      </svg>
      {!p.graph.nodes.length && <div className="dim" style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>{L('No rules yet - add a sensor, a condition and an actuator from the palette and connect them.', '暂无规则 — 从组件面板添加传感器、条件和执行器并连接。')}</div>}
    </div>
  );
}
