import React, { useContext, useEffect, useRef, useState } from 'react';
import { Search, X, ChevronLeft, ChevronRight, ChevronDown, AlertTriangle, CheckCircle2, Info, Loader2, Maximize2, Minimize2 } from 'lucide-react';
import { useRouter } from 'next/router';
import ReactDOM from 'react-dom';
import { useApp } from '../lib/app';
import { ApiError } from '../lib/api';
import { imperialUnit, labelUnit, convertCell, convertible } from '../lib/format';
import * as layout from '../lib/layout';

/**
 * What a visual inside a panel needs to size itself: whether the panel is full screen, and how many pixels
 * the user has added to (or taken from) the panel's height with its resize grip.
 */
type PanelSize = { full: boolean; dh: number; register: () => () => void };
const FullCtx = React.createContext<PanelSize>({ full: false, dh: 0, register: () => () => {} });
/**
 * Height for a chart or 3D view: its normal height plus the user's resize of the panel, or most of the screen
 * when its panel is full screen. `share` divides the space when a panel shows several visuals stacked
 * (e.g. 2 = half the screen each, half the extra height each).
 */
export function useFullHeight(normal: number, share = 1) {
  const ctx = useContext(FullCtx);
  const full = ctx.full;
  useEffect(() => ctx.register(), [ctx.register]); // eslint-disable-line react-hooks/exhaustive-deps
  const [vh, setVh] = useState(typeof window === 'undefined' ? 900 : window.innerHeight);
  useEffect(() => { if (!full) return; const f = () => setVh(window.innerHeight); f(); window.addEventListener('resize', f); return () => window.removeEventListener('resize', f); }, [full]);
  if (full) return Math.max(normal, Math.floor((vh - 150) / share));
  return Math.max(120, Math.round(normal + ctx.dh / share));
}
/** True when the surrounding panel is full screen. Call it from a component rendered inside the panel. */
export function useIsFull() { return useContext(FullCtx).full; }
/**
 * Render-prop form of useFullHeight. Use it inside <Panel> when the component that renders the panel needs the
 * height: a hook called next to <Panel> sits outside the panel's context and never sees full screen.
 */
export function FullHeight({ normal, share, children }: { normal: number; share?: number; children: (h: number) => React.ReactNode }) {
  const h = useFullHeight(normal, share);
  return <>{children(h)}</>;
}

/** Plain text of a React title, used to tell panels apart when their sizes are saved. */
function textOf(n: React.ReactNode): string {
  if (n == null || typeof n === 'boolean') return '';
  if (typeof n === 'string' || typeof n === 'number') return String(n);
  if (Array.isArray(n)) return n.map(textOf).join('');
  if (React.isValidElement(n)) return textOf((n.props as any).children);
  return '';
}

export function Panel(p: { title?: React.ReactNode; right?: React.ReactNode; children: React.ReactNode; style?: React.CSSProperties; className?: string; noFullscreen?: boolean; noResize?: boolean; layoutId?: string }) {
  const { L } = useApp();
  const router = useRouter();
  const path = router ? router.pathname : '';
  const ref = useRef<HTMLElement>(null);
  const [full, setFull] = useState(false);
  const [key, setKey] = useState<string | null>(null);
  const [rec, setRec] = useState<layout.PanelRec>({});
  const [drag, setDrag] = useState(false);
  const consumers = useRef(0);
  const [hasVisual, setHasVisual] = useState(false);
  const register = React.useCallback(() => { consumers.current++; setHasVisual(true); return () => { consumers.current--; if (consumers.current <= 0) { consumers.current = 0; setHasVisual(false); } }; }, []);
  const title = textOf(p.title);

  useEffect(() => {
    const f = () => setFull(!!ref.current && document.fullscreenElement === ref.current);
    document.addEventListener('fullscreenchange', f);
    return () => document.removeEventListener('fullscreenchange', f);
  }, []);
  // Identify the panel by where it sits on the page and its title, then load its saved size.
  useEffect(() => {
    if (p.noResize || !ref.current) return;
    const root = ref.current.closest('.content');
    const k = p.layoutId || ((root ? layout.domPath(ref.current, root) : '') + '|' + title);
    setKey(k);
    setRec(layout.getPanel(path, k));
    return layout.subscribe(() => setRec(layout.getPanel(path, k)));
  }, [path, title, p.layoutId, p.noResize]);

  const toggle = () => {
    if (full) { document.exitFullscreen().catch(() => {}); return; }
    if (ref.current && ref.current.requestFullscreen) ref.current.requestFullscreen().catch(() => {});
  };
  const saveRec = (r: layout.PanelRec) => { setRec(r); if (key) layout.setPanel(path, key, r); };
  const collapse = () => saveRec({ ...rec, collapsed: !rec.collapsed });

  const startResize = (e: React.PointerEvent) => {
    if (e.button !== 0 || !ref.current) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const y0 = e.clientY;
    const h0 = ref.current.offsetHeight;
    const dh0 = rec.dh || 0;
    const visual = consumers.current > 0;
    let next: layout.PanelRec = rec;
    let raf = 0;
    setDrag(true);
    document.body.classList.add('ghn-resizing-y');
    const move = (ev: PointerEvent) => {
      const d = ev.clientY - y0;
      next = visual ? { ...rec, collapsed: false, dh: Math.max(-400, dh0 + d), h: undefined } : { ...rec, collapsed: false, h: Math.max(90, h0 + d), dh: undefined };
      if (!raf) raf = window.requestAnimationFrame(() => { raf = 0; setRec(next); });
    };
    const up = () => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
      if (raf) cancelAnimationFrame(raf);
      setDrag(false);
      document.body.classList.remove('ghn-resizing-y');
      saveRec(next);
    };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  };
  const resetSize = () => saveRec({ collapsed: rec.collapsed });

  const resizable = !p.noResize && !full;
  const collapsed = !!rec.collapsed && !full;
  const style: React.CSSProperties | undefined = full ? undefined : { ...(p.style || {}), ...(rec.h && !collapsed && !hasVisual ? { height: rec.h, maxHeight: 'none' } : {}) };
  const fsBtn = p.noFullscreen ? null : (
    <button type="button" className="act fs-btn" onClick={toggle} title={full ? L('Exit full screen (Esc)', '退出全屏 (Esc)') : L('Full screen', '全屏')} aria-label={full ? L('Exit full screen', '退出全屏') : L('Full screen', '全屏')}>
      {full ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
    </button>
  );
  const colBtn = resizable && p.title ? (
    <button type="button" className="act col-btn" onClick={collapse} aria-expanded={!collapsed} title={collapsed ? L('Expand', '展开') : L('Collapse', '折叠')} aria-label={collapsed ? L('Expand', '展开') : L('Collapse', '折叠')}>
      <ChevronDown size={16} style={{ transform: collapsed ? 'rotate(-90deg)' : undefined, transition: 'transform .15s' }} />
    </button>
  ) : null;
  const ctx = React.useMemo<PanelSize>(() => ({ full, dh: collapsed ? 0 : rec.dh || 0, register }), [full, collapsed, rec.dh, register]);
  const cls = 'panel ' + (full ? 'is-full ' : '') + (collapsed ? 'is-collapsed ' : '') + (drag ? 'is-resizing ' : '') + ((rec.h || rec.dh) && !collapsed ? 'is-sized ' : '') + (rec.h && !hasVisual && !collapsed ? 'is-fixed ' : '') + (p.className || '');
  return (
    <section ref={ref} className={cls} style={style}>
      {(p.title || p.right) ? <div className={"panel-head" + (colBtn || fsBtn ? " has-tools" : "")} onDoubleClick={(e) => { if (resizable && p.title && (e.target as HTMLElement).closest('.panel-title')) collapse(); }}><h2 className="panel-title">{p.title}</h2><div className="spacer" />{!collapsed && p.right}{(colBtn || fsBtn) && <div className="panel-tools">{colBtn}{fsBtn}</div>}</div> : fsBtn && <div className="fs-float">{fsBtn}</div>}
      <FullCtx.Provider value={ctx}><div className="panel-body" hidden={collapsed}>{p.children}</div></FullCtx.Provider>
      {resizable && !collapsed && <div className="row-grip" role="separator" aria-orientation="horizontal" onPointerDown={startResize} onDoubleClick={resetSize}
        title={L('Drag to resize height · double-click to reset', '拖动调整高度 · 双击恢复')}><span /></div>}
    </section>
  );
}

export function Kpi(p: { icon: React.ReactNode; color: string; label: string; value: React.ReactNode; unit?: string; sub?: React.ReactNode; title?: string }) {
  return (
    <div className="kpi" title={p.title}>
      <div className="ico" style={{ background: 'color-mix(in srgb, ' + p.color + ' 18%, transparent)', color: p.color, boxShadow: '0 0 18px color-mix(in srgb, ' + p.color + ' 25%, transparent)' }}>{p.icon}</div>
      <div style={{ minWidth: 0 }}>
        <div className="lbl">{p.label}</div>
        <div className="val">{p.value}{p.unit && <small>{p.unit}</small>}</div>
        {p.sub && <div className="sub">{p.sub}</div>}
      </div>
    </div>
  );
}

export function Tabs(p: { tabs: { key: string; label: string }[]; value: string; onChange: (k: string) => void }) {
  return <div className="tabs" role="tablist">{p.tabs.map((t) => <button key={t.key} role="tab" aria-selected={p.value === t.key} className={p.value === t.key ? 'on' : ''} onClick={() => p.onChange(t.key)}>{t.label}</button>)}</div>;
}

/** Status → reserved status colour + label (never colour alone: always text + dot). */
const STATUS: Record<string, [string, string, string]> = {
  online: ['good', 'Online', '在线'], offline: ['neutral', 'Offline', '离线'], fault: ['critical', 'Fault', '故障'], maintenance: ['warning', 'Maintenance', '维护中'],
  normal: ['good', 'Normal', '正常'], warning: ['warning', 'Warning', '警告'], alarm: ['critical', 'Alarm', '报警'],
  active: ['good', 'Active', '启用'], inactive: ['neutral', 'Inactive', '停用'], submitted: ['warning', 'Submitted', '待审批'],
  planned: ['warning', 'Planned', '已计划'], in_progress: ['good', 'In Progress', '进行中'], completed: ['info', 'Completed', '已完成'], delayed: ['critical', 'Delayed', '延误'], cancelled: ['neutral', 'Cancelled', '已取消'],
  pending: ['warning', 'Pending', '待开始'], on_hold: ['serious', 'On Hold', '暂停'],
  passed: ['good', 'Passed', '合格'], failed: ['critical', 'Failed', '不合格'],
  open: ['info', 'Open', '待处理'], closed: ['neutral', 'Closed', '已关闭'],
  low_stock: ['critical', 'Low Stock', '库存不足'], expiring: ['warning', 'Expiring', '即将过期'],
  critical: ['critical', 'Critical', '严重'], major: ['serious', 'Major', '重要'], minor: ['warning', 'Minor', '次要'],
  acknowledged: ['info', 'Acknowledged', '已确认'], cleared: ['good', 'Cleared', '已清除'],
  running: ['good', 'Running', '运行中'], scheduled: ['info', 'Scheduled', '已排程'], aborted: ['critical', 'Aborted', '已中止'], skipped: ['neutral', 'Skipped', '已跳过'],
  high: ['critical', 'High', '高'], medium: ['warning', 'Medium', '中'], low: ['neutral', 'Low', '低'],
  ok: ['good', 'OK', '正常'], unverified: ['warning', 'Unverified', '未校验'], sent: ['info', 'Sent', '已发送'], rejected: ['critical', 'Rejected', '已拒绝'],
  draft: ['neutral', 'Draft', '草稿'], confirmed: ['info', 'Confirmed', '已确认'], delivered: ['warning', 'Delivered', '已交货'], invoiced: ['good', 'Invoiced', '已开票'],
  ordered: ['info', 'Ordered', '已下单'], partial: ['warning', 'Partial', '部分'], received: ['good', 'Received', '已收货'], paid: ['good', 'Paid', '已付清'], approved: ['info', 'Approved', '已审批'], overdue: ['critical', 'Overdue', '逾期'],
  present: ['good', 'Present', '出勤'], absent: ['critical', 'Absent', '缺勤'], leave: ['info', 'Leave', '请假'], sick: ['warning', 'Sick', '病假'],
  superseded: ['neutral', 'Superseded', '已替代'], obsolete: ['neutral', 'Obsolete', '已作废'], held: ['good', 'Held', '已召开'], monitoring: ['info', 'Monitoring', '监控中'], retired: ['neutral', 'Retired', '已停用'],
  on_target: ['good', 'On Target', '达标'], off_target: ['critical', 'Off Target', '未达标'], no_data: ['neutral', 'No Data', '无数据'],
  major_nc: ['critical', 'Major NC', '严重不符合'], minor_nc: ['warning', 'Minor NC', '轻微不符合'], observation: ['info', 'Observation', '观察项'], opportunity: ['good', 'Improvement', '改进机会'],
  attention: ['warning', 'Attention', '需关注'], gap: ['critical', 'Gap', '缺失'],
  covered: ['good', 'Covered', '已覆盖'], in_stock: ['good', 'From Stock', '库存供货'], short: ['critical', 'Short', '缺口'], growing: ['info', 'From Growing Crop', '在种作物供货'], late: ['serious', 'Late', '将延误'], fulfilled: ['neutral', 'Fulfilled', '已履行'], batch: ['info', 'Traced Batch', '追溯批次'],
  info: ['info', 'Info', '信息'], investigating: ['warning', 'Investigating', '调查中'], notified: ['info', 'Notified', '已通知'], recovered: ['good', 'Recovered', '已召回'], posted: ['good', 'Posted', '已过账'], void: ['neutral', 'Void', '已作废'],
  good: ['good', 'Good', '良好'], watch: ['warning', 'Watch', '需关注'], at_risk: ['critical', 'At Risk', '有风险'],
  available: ['good', 'Available', '可发料'], issued: ['info', 'Issued', '已发料'], no_bom: ['neutral', 'No BOM', '无物料清单'], production: ['info', 'Production', '生产需求'], min_stock: ['warning', 'Min. Stock', '最低库存'],
  packed: ['info', 'Packed', '已包装'], stored: ['good', 'In Store', '在库'], dispatched: ['neutral', 'Dispatched', '已发运'], discarded: ['critical', 'Discarded', '已报废'],
  loaded: ['info', 'Loaded', '已装车'], in_transit: ['warning', 'In Transit', '运输中'],
  occupied: ['info', 'Occupied', '已占用'], free: ['good', 'Free', '空闲'], out_of_service: ['critical', 'Out of Service', '停用检修']
};
export function Pill({ status, label }: { status: string; label?: string }) {
  const { lang } = useApp();
  const s = STATUS[status] || ['neutral', status, status];
  return <span className={'pill ' + s[0]}><span className="dot" />{label || (lang === 'zh' ? s[2] : s[1])}</span>;
}
export function statusLabel(status: string, lang: string) { const s = STATUS[status]; return s ? (lang === 'zh' ? s[2] : s[1]) : status; }

/** Marks where a value came from: simulator, field measurement or derived calculation. */
export function Src({ source }: { source?: string | null }) {
  const { L } = useApp();
  if (!source) return null;
  if (String(source).indexOf('simulated') >= 0) return <span className="src sim" title={L('Value produced by the simulator, not a field measurement', '模拟器生成的数值，非现场实测')}>SIM</span>;
  if (source === 'derived') return <span className="src derived" title={L('Calculated from measured values', '由测量值计算得出')}>CALC</span>;
  return <span className="src meas" title={L('Field measurement', '现场实测')}>LIVE</span>;
}

export function Btn(p: React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'primary' | 'accent' | 'danger' | 'default'; size?: 'sm'; icon?: React.ReactNode; busy?: boolean }) {
  const { kind, size, icon, busy, className, children, ...rest } = p;
  return <button {...rest} disabled={rest.disabled || busy} className={'btn ' + (kind && kind !== 'default' ? kind : '') + (size ? ' ' + size : '') + ' ' + (className || '')}>{busy ? <Loader2 size={15} className="spin" /> : icon}{children}</button>;
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  useEffect(() => { const t = setTimeout(() => { if (v !== value) onChange(v); }, 300); return () => clearTimeout(t); }, [v]);
  return <div className="search"><Search size={15} /><input className="input" value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} aria-label={placeholder} />{v && <button className="act" style={{ position: 'absolute', right: 2 }} onClick={() => { setV(''); onChange(''); }} aria-label="clear"><X size={14} /></button>}</div>;
}

export function Select(p: { value: any; onChange: (v: string) => void; options: { value: any; label: string }[]; style?: React.CSSProperties; ariaLabel?: string }) {
  return <select className="input" value={p.value === null || p.value === undefined ? '' : p.value} onChange={(e) => p.onChange(e.target.value)} style={p.style} aria-label={p.ariaLabel}>{p.options.map((o) => <option key={String(o.value)} value={o.value}>{o.label}</option>)}</select>;
}

export function Toggle({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return <button type="button" className={'toggle' + (on ? ' on' : '')} onClick={() => onChange(!on)} disabled={disabled} role="switch" aria-checked={on} aria-label={label} />;
}

export function Modal(p: { title: React.ReactNode; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode; wide?: boolean }) {
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') p.onClose(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [p.onClose]);
  // Rendered at page level (or inside the full-screen panel), so a panel never clips or offsets the dialog.
  const [host, setHost] = useState<Element | null>(null);
  useEffect(() => { setHost(document.fullscreenElement || document.body); }, []);
  if (!host) return null;
  return ReactDOM.createPortal(
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) p.onClose(); }}>
      <div className={'modal' + (p.wide ? ' wide' : '')} role="dialog" aria-modal="true">
        <div className="modal-head"><h3>{p.title}</h3><div className="spacer" /><button className="act" onClick={p.onClose} aria-label="close"><X size={18} /></button></div>
        <div className="modal-body">{p.children}</div>
        {p.footer && <div className="modal-foot">{p.footer}</div>}
      </div>
    </div>, host
  );
}

export function Confirm(p: { title: string; message: React.ReactNode; onConfirm: () => Promise<any> | void; onClose: () => void; danger?: boolean; confirmLabel?: string }) {
  const { L, toast } = useApp(); const [busy, setBusy] = useState(false);
  return <Modal title={p.title} onClose={p.onClose} footer={<><Btn onClick={p.onClose}>{L('Cancel', '取消')}</Btn><Btn kind={p.danger ? 'danger' : 'primary'} busy={busy} onClick={async () => { setBusy(true); try { await p.onConfirm(); p.onClose(); } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); } }}>{p.confirmLabel || L('Confirm', '确认')}</Btn></>}>{p.message}</Modal>;
}

export function Empty({ children }: { children?: React.ReactNode }) { const { L } = useApp(); return <div className="empty"><Info size={20} />{children || L('No data', '暂无数据')}</div>; }
export function Loading() { const { L } = useApp(); return <div className="empty"><Loader2 size={20} className="spin" />{L('Loading…', '加载中…')}</div>; }
export function ErrorBox({ error, onRetry }: { error: ApiError | Error | null; onRetry?: () => void }) {
  const { L } = useApp();
  if (!error) return null;
  return <div className="empty" style={{ color: 'var(--critical)' }}><AlertTriangle size={20} />{error.message}{onRetry && <Btn size="sm" onClick={onRetry}>{L('Retry', '重试')}</Btn>}</div>;
}
/** Renders loading / error / content for a useApi result. */
export function Async<T>({ q, children }: { q: { data: T | null; error: any; loading: boolean; reload: () => void }; children: (d: T) => React.ReactNode }) {
  if (q.error && !q.data) return <ErrorBox error={q.error} onRetry={() => q.reload()} />;
  if (!q.data) return <Loading />;
  return <>{children(q.data)}</>;
}

/** unit: the metric unit of the values, shown in the header and converted for imperial display; delta: the values are differences (°C converts without +32);
 *  conv: cells carry their own metric unit as text ("1,234 kg") and convert; raw: never convert. Other columns are left alone:
 *  ERP quantities stay in the material's unit of measure, next to prices per that unit. */
export type Column<T> = { key: string; label: React.ReactNode; render?: (r: T) => React.ReactNode; num?: boolean; width?: number | string; unit?: string; delta?: boolean; conv?: boolean; raw?: boolean };
export function Table<T extends { id?: any }>(p: { columns: Column<T>[]; rows: T[]; onRowClick?: (r: T) => void; selectedId?: any; empty?: React.ReactNode; rowKey?: (r: T, i: number) => any }) {
  const { units } = useApp();
  if (!p.rows.length) return <Empty>{p.empty}</Empty>;
  // Imperial display: a column converts when it names its unit (unit) or its header carries one, as in "Yield (kg/m²)";
  // cells such as "1,234 kg" convert in columns marked conv. Stored values stay metric.
  // A column's header switches unit only when every one of its cells converts, so a header never says °F over a °C value.
  const vals = p.rows.map((r) => p.columns.map((c) => c.render ? c.render(r) : (r as any)[c.key] === null || (r as any)[c.key] === undefined ? '—' : String((r as any)[c.key])));
  const cu = p.columns.map((c, k) => {
    const named: string | null = c.unit || (typeof c.label === 'string' && labelUnit(c.label) ? labelUnit(c.label as string)![0] : null);
    const plain = { unit: null as string | null, label: c.unit && typeof c.label === 'string' ? c.label + ' (' + c.unit + ')' : c.label };
    if (units !== 'imperial' || c.raw || !named || !imperialUnit(named)) return plain;
    if (!vals.every((row) => convertible(row[k], named))) return plain;
    return { unit: named, label: typeof c.label !== 'string' ? c.label : c.unit ? c.label + ' (' + imperialUnit(named) + ')' : labelUnit(c.label)![1] };
  });
  const cell = (c: Column<T>, k: number, v: any) => units === 'imperial' && !c.raw && (cu[k].unit || c.conv) ? convertCell(v, cu[k].unit, units, c.delta) : v;
  return (
    <div className="table-wrap">
      <table className="tbl">
        <thead><tr>{p.columns.map((c, k) => <th key={c.key} className={c.num ? 'num' : ''} style={{ width: c.width }}>{cu[k].label}</th>)}</tr></thead>
        <tbody>{p.rows.map((r, i) => <tr key={p.rowKey ? p.rowKey(r, i) : (r.id !== undefined ? r.id : i)} className={p.selectedId !== undefined && r.id === p.selectedId ? 'sel' : ''} onClick={p.onRowClick ? () => p.onRowClick!(r) : undefined} style={p.onRowClick ? { cursor: 'pointer' } : undefined}>{p.columns.map((c, k) => <td key={c.key} className={c.num ? 'num' : ''}>{cell(c, k, vals[i][k])}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export function Pager(p: { page: number; pageSize: number; total: number; onPage: (n: number) => void; onPageSize?: (n: number) => void }) {
  const { L } = useApp();
  const pages = Math.max(1, Math.ceil(p.total / p.pageSize));
  const list: (number | string)[] = [];
  for (let i = 1; i <= pages; i++) { if (i === 1 || i === pages || Math.abs(i - p.page) <= 2) list.push(i); else if (list[list.length - 1] !== '…') list.push('…'); }
  return (
    <div className="pager">
      <span className="dim">{L('Total', '共')} {p.total} {L('records', '条')}</span><div className="spacer" />
      <button disabled={p.page <= 1} onClick={() => p.onPage(p.page - 1)} aria-label="previous"><ChevronLeft size={15} /></button>
      {list.map((n, i) => typeof n === 'number' ? <button key={i} className={n === p.page ? 'on' : ''} onClick={() => p.onPage(n)}>{n}</button> : <span key={i} className="muted">…</span>)}
      <button disabled={p.page >= pages} onClick={() => p.onPage(p.page + 1)} aria-label="next"><ChevronRight size={15} /></button>
      {p.onPageSize && <select className="input" value={p.pageSize} onChange={(e) => p.onPageSize!(Number(e.target.value))} aria-label="page size">{[10, 20, 50, 100].map((n) => <option key={n} value={n}>{n} / {L('page', '页')}</option>)}</select>}
    </div>
  );
}

export function Toasts() {
  const { toasts } = useApp();
  return <div className="toasts" aria-live="polite">{toasts.map((t) => <div key={t.id} className={'toast ' + t.kind}>{t.kind === 'error' ? <AlertTriangle size={17} color="var(--critical)" /> : t.kind === 'success' ? <CheckCircle2 size={17} color="var(--good)" /> : <Info size={17} color="var(--info)" />}<span>{t.msg}</span></div>)}</div>;
}

export function Bar({ value, color, max = 100 }: { value: number | null; color?: string; max?: number }) {
  const w = value === null || value === undefined ? 0 : Math.max(0, Math.min(100, (100 * value) / max));
  return <div className="bar-track"><div className="bar-fill" style={{ width: w + '%', background: color || 'var(--good)' }} /></div>;
}

export function DemoBanner() {
  const { L } = useApp();
  return <div className="demo-banner"><Info size={15} />{L('Demo dataset and simulated devices. Values marked SIM come from the greenhouse simulator, not from field sensors.', '演示数据与模拟设备。标记 SIM 的数值来自温室模拟器，并非现场传感器实测。')}</div>;
}
