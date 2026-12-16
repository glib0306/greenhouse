import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Plus, Pencil, Trash2, CheckCircle2, Lock, Unlock, Factory, ShieldCheck, CalendarRange, Users, LayoutGrid, AlertTriangle, Settings2 } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, d, today } from '../lib/format';
import { Panel, Async, Pill, Btn, Table, Bar, Select, Tabs, Confirm, Modal, Kpi, Toggle } from '../components/ui';
import { BarChart, SERIES, Legend } from '../components/charts';
import { ResourceForm, FieldDef } from '../components/ResourceForm';

const SEASONS = ['annual', 'spring', 'summer', 'autumn', 'winter', 'custom'];
const PLAN_STATUSES = ['draft', 'approved', 'active', 'closed'];
type Tr = (en: string, zh: string) => string;

function seasonLabel(s: string, L: Tr) {
  const m: Record<string, [string, string]> = { annual: ['Annual', '全年'], spring: ['Spring', '春季'], summer: ['Summer', '夏季'], autumn: ['Autumn', '秋季'], winter: ['Winter', '冬季'], custom: ['Custom period', '自定义周期'] };
  const x = m[s]; return x ? L(x[0], x[1]) : s;
}
/** ISO-8601 week label (2027-W05) of a YYYY-MM-DD date. */
function isoWeek(s: string) {
  const x = new Date(String(s).slice(0, 10) + 'T00:00:00Z'); const day = (x.getUTCDay() + 6) % 7; x.setUTCDate(x.getUTCDate() - day + 3);
  const y = x.getUTCFullYear(); const jan4 = new Date(Date.UTC(y, 0, 4));
  return 'W' + String(1 + Math.round(((x.getTime() - jan4.getTime()) / 864e5 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7)).padStart(2, '0');
}
const ms = (s: string) => new Date(String(s).slice(0, 10) + 'T00:00:00Z').getTime();

function planFields(L: Tr): FieldDef[] {
  return [
    { name: 'name', label: L('Plan name', '计划名称'), required: true, full: true },
    { name: 'code', label: L('Code', '编号'), hint: L('Leave empty to number automatically (PP-year-0001)', '留空自动编号（PP-年份-0001）') },
    { name: 'year', label: L('Year', '年度'), type: 'number', required: true, step: '1' },
    { name: 'season', label: L('Season / period', '季节 / 周期'), type: 'select', options: SEASONS.map((s) => ({ value: s, label: seasonLabel(s, L) })) },
    { name: 'start_date', label: L('Start', '开始日期'), type: 'date', required: true },
    { name: 'end_date', label: L('End', '结束日期'), type: 'date', required: true },
    { name: 'notes', label: L('Notes', '备注'), type: 'textarea' }
  ];
}
function lineFields(L: Tr): FieldDef[] {
  return [
    { name: 'crop_id', label: L('Crop', '作物'), type: 'select', required: true, optionsFrom: { path: '/crops?pageSize=200&status=active', label: (r) => r.code + ' · ' + r.name_en + (r.name_zh ? ' / ' + r.name_zh : '') } },
    { name: 'variety_id', label: L('Variety (optional)', '品种（可选）'), type: 'select', optionsFrom: { path: '/varieties?pageSize=500', label: (r) => r.crop_name + ' · ' + r.name } },
    { name: 'greenhouse_id', label: L('Greenhouse', '温室'), type: 'select', required: true, optionsFrom: { path: '/greenhouses?pageSize=100', label: (r) => r.code + ' · ' + r.name } },
    { name: 'zone_id', label: L('Zone (optional)', '区域（可选）'), type: 'select', optionsFrom: { path: '/zones?pageSize=200', label: (r) => r.greenhouse_code + ' / ' + r.code + ' ' + r.name + ' (' + num(r.area_m2) + ' m²)' } },
    { name: 'quantity', label: L('Planned quantity', '计划数量'), type: 'number', required: true },
    { name: 'unit', label: L('Unit', '单位'), type: 'select', options: ['trays', 'plants', 'kg', 'units'].map((x) => ({ value: x, label: x })) },
    { name: 'area_m2', label: L('Planned area (m²)', '计划面积（m²）'), type: 'number', hint: L('Used by capacity planning; checked against the zone / greenhouse growing area', '用于产能计划；不得超过区域 / 温室种植面积') },
    { name: 'expected_yield_kg', label: L('Expected yield (kg, target)', '预期产量（kg，目标）'), type: 'number' },
    { name: 'start_date', label: L('Window start', '窗口开始'), type: 'date', required: true, hint: (v: any) => v.start_date ? L('Week ', '第 ') + isoWeek(v.start_date) : '' },
    { name: 'end_date', label: L('Window end', '窗口结束'), type: 'date', required: true, hint: (v: any) => v.end_date ? L('Week ', '第 ') + isoWeek(v.end_date) : '' },
    { name: 'notes', label: L('Notes', '备注'), type: 'textarea' }
  ];
}

/** Season timeline: one row per greenhouse, a bar per plan line over the plan period (fill = completed share). */
function SeasonTimeline({ plan, lines }: { plan: any; lines: any[] }) {
  const { L, lang } = useApp();
  if (!lines.length) return <div className="empty">{L('No plan lines yet', '尚无计划行')}</div>;
  const s0 = ms(plan.start_date), s1 = ms(plan.end_date) + 864e5, span = s1 - s0;
  const pct = (s: string, end?: boolean) => Math.max(0, Math.min(100, 100 * (ms(s) + (end ? 864e5 : 0) - s0) / span));
  const crops = Array.from(new Set(lines.map((l) => l.crop_id)));
  const color = (cropId: number) => SERIES[crops.indexOf(cropId) % SERIES.length];
  const ghs = Array.from(new Set(lines.map((l) => l.greenhouse_code))).sort();
  const months: string[] = [];
  const m = new Date(s0); m.setUTCDate(1); if (m.getTime() < s0) m.setUTCMonth(m.getUTCMonth() + 1);
  while (m.getTime() < s1) { months.push(m.toISOString().slice(0, 10)); m.setUTCMonth(m.getUTCMonth() + 1); }
  const t = today(); const showToday = ms(t) >= s0 && ms(t) < s1;
  return (
    <div style={{ fontSize: 13 }}>
      <div style={{ display: 'grid', gridTemplateColumns: '110px 1fr', gap: 8, marginBottom: 6 }}>
        <span className="dim">{L('Greenhouse', '温室')}</span>
        <div style={{ position: 'relative', height: 16 }}>{months.map((x) => <span key={x} className="muted" style={{ position: 'absolute', left: pct(x) + '%', fontSize: 11.5 }}>{x.slice(0, 7)}</span>)}</div>
      </div>
      {ghs.map((g) => {
        const mine = lines.filter((l) => l.greenhouse_code === g);
        const lanes: any[][] = [];
        mine.slice().sort((a, b) => a.start_date < b.start_date ? -1 : 1).forEach((l) => { const lane = lanes.find((ln) => ln[ln.length - 1].end_date < l.start_date); if (lane) lane.push(l); else lanes.push([l]); });
        return (
          <div key={g} style={{ display: 'grid', gridTemplateColumns: '110px 1fr', gap: 8, alignItems: 'center', padding: '5px 0', borderBottom: '1px solid var(--grid)' }}>
            <b>{g}</b>
            <div style={{ position: 'relative', height: lanes.length * 24 + 4, background: 'var(--panel-hover)', borderRadius: 5 }}>
              {months.map((x) => <span key={x} style={{ position: 'absolute', left: pct(x) + '%', top: 0, bottom: 0, borderLeft: '1px solid var(--grid)' }} />)}
              {lanes.map((ln, i) => ln.map((l) => {
                const a = pct(l.start_date), b = pct(l.end_date, true); const c = color(l.crop_id);
                const name = (lang === 'zh' && l.crop_name_zh ? l.crop_name_zh : l.crop_name) + (l.zone_code ? ' · ' + l.zone_code : '');
                return <div key={l.id} title={'#' + l.line_no + ' ' + name + ': ' + l.start_date + ' → ' + l.end_date + ' (' + isoWeek(l.start_date) + '–' + isoWeek(l.end_date) + ') · ' + num(l.quantity) + ' ' + l.unit + ' · ' + L('ordered ', '已下单 ') + num(l.ordered_pct, 0) + '% · ' + L('completed ', '已完成 ') + num(l.completed_pct, 0) + '%'}
                  style={{ position: 'absolute', left: a + '%', width: Math.max(0.5, b - a) + '%', top: 4 + i * 24, height: 20, borderRadius: 4, background: 'color-mix(in srgb, ' + c + ' 35%, transparent)', border: '1px solid ' + c, overflow: 'hidden' }}>
                  <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: Math.min(100, l.completed_pct) + '%', background: c, opacity: 0.8 }} />
                  <span style={{ position: 'relative', padding: '0 6px', fontSize: 11.5, whiteSpace: 'nowrap', lineHeight: '18px' }}>#{l.line_no} {name}</span>
                </div>;
              }))}
              {showToday && <span style={{ position: 'absolute', left: pct(t) + '%', top: -3, bottom: -3, borderLeft: '2px dashed var(--warning)' }} title={L('Today', '今天')} />}
            </div>
          </div>
        );
      })}
      <div className="mt"><Legend items={crops.map((c) => { const l = lines.find((x) => x.crop_id === c); return { name: lang === 'zh' && l.crop_name_zh ? l.crop_name_zh : l.crop_name, color: color(c) }; }).concat([{ name: L('Today', '今天'), color: 'var(--warning)' }])} /></div>
      <p className="dim" style={{ fontSize: 12, margin: '6px 0 0' }}>{L('Bar = line window; filled part = completed quantity of its orders.', '条形 = 计划行窗口；实心部分 = 其订单的完成数量。')}</p>
    </div>
  );
}

/** Capacity check + order generation for a plan. */
function GenerateModal({ plan, lines, onClose, onDone }: { plan: any; lines: any[]; onClose: () => void; onDone: () => void }) {
  const { L, toast } = useApp();
  const open = lines.filter((l) => l.remaining_qty > 0);
  const [sel, setSel] = useState<number[]>(open.map((l) => l.id));
  const [chk, setChk] = useState<any>(null); const [busy, setBusy] = useState(false);
  const canGen = plan.status === 'approved' || plan.status === 'active';
  useEffect(() => {
    let live = true; setChk(null);
    if (!sel.length) return;
    api('/planning/plans/' + plan.id + '/check', { method: 'POST', body: { line_ids: sel } }).then((r) => { if (live) setChk(r); }).catch((e) => toast(e.message, 'error'));
    return () => { live = false; };
  }, [sel.join(',')]);
  const gen = async (force: boolean) => {
    setBusy(true);
    try {
      const r: any = await api('/planning/plans/' + plan.id + '/generate', { method: 'POST', body: { line_ids: sel, force } });
      if (r.needs_confirm) { setChk({ ok: false, warnings: r.warnings }); toast(L('Capacity warnings: confirm to generate anyway', '存在产能警告：请确认后再生成'), 'error'); return; }
      toast(L('Production orders created: ', '已生成生产订单：') + r.orders.map((o: any) => o.order_no).join(', '), 'success');
      onDone(); onClose();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  const warn = chk && !chk.ok;
  return (
    <Modal wide title={(canGen ? L('Generate production orders · ', '生成生产订单 · ') : L('Capacity check · ', '产能检查 · ')) + plan.code} onClose={onClose}
      footer={<><Btn onClick={onClose}>{L('Close', '关闭')}</Btn>{canGen && <Btn kind={warn ? 'danger' : 'primary'} busy={busy} disabled={!sel.length || !chk} onClick={() => gen(!!warn)}>{warn ? L('Generate anyway', '仍然生成') : L('Generate orders', '生成订单')}</Btn>}</>}>
      {!open.length ? <div className="empty">{L('Every line is fully ordered.', '所有计划行均已全部下单。')}</div> : <>
        <p className="dim" style={{ marginTop: 0 }}>{L('One planned production order is created per selected line for its unordered quantity, over the line window, linked to the line.', '每个选中的计划行将按未下单数量、在其时间窗口内生成一张已计划生产订单，并关联到该计划行。')}</p>
        <Table rows={open} columns={[
          { key: 's', label: '', width: 30, render: (l: any) => <input type="checkbox" checked={sel.indexOf(l.id) >= 0} onChange={(e) => setSel(e.target.checked ? sel.concat([l.id]) : sel.filter((x) => x !== l.id))} aria-label={'#' + l.line_no} /> },
          { key: 'n', label: '#', render: (l: any) => l.line_no },
          { key: 'c', conv: true, label: L('Crop', '作物'), render: (l: any) => l.crop_name + (l.variety_name ? ' / ' + l.variety_name : '') },
          { key: 'g', label: L('Greenhouse / Zone', '温室 / 区域'), render: (l: any) => l.greenhouse_code + (l.zone_code ? ' / ' + l.zone_code : '') },
          { key: 'q', label: L('To order', '待下单'), num: true, render: (l: any) => num(l.remaining_qty) + ' ' + l.unit },
          { key: 'w', label: L('Window', '窗口'), render: (l: any) => d(l.start_date) + ' → ' + d(l.end_date) }
        ]} />
        <h4 style={{ margin: '14px 0 6px' }}>{L('Capacity check (estimate)', '产能检查（估算）')}</h4>
        {!sel.length ? <p className="dim">{L('Select at least one line.', '请至少选择一行。')}</p> : !chk ? <p className="dim">{L('Checking…', '检查中…')}</p> : chk.ok
          ? <p className="row" style={{ color: 'var(--good)' }}><ShieldCheck size={16} />{L('No over-allocation in the greenhouses, zones or labour during these windows.', '在这些时间窗口内，温室、区域与人工均无超负荷。')}</p>
          : <div className="warn-note"><b className="row"><AlertTriangle size={15} />{L('Over-allocation during the selected windows', '所选时间窗口内存在超负荷')} ({chk.warnings.length})</b>
            <ul style={{ margin: '6px 0 0', paddingLeft: 18, maxHeight: 180, overflow: 'auto' }}>{chk.warnings.map((w: any, i: number) => <li key={i}>{w.type === 'labour' ? L('Labour', '人工') + ' ' + isoWeek(w.week) + ': ' + num(w.demand, 1) + ' / ' + num(w.capacity, 0) + ' h' : (w.type === 'zone' ? L('Zone ', '区域 ') : L('Greenhouse ', '温室 ')) + w.code + ' ' + isoWeek(w.week) + ': ' + num(w.demand, 0) + ' / ' + num(w.capacity, 0) + ' m²'}</li>)}</ul></div>}
        {!canGen && <p className="dim">{L('Approve the plan to generate orders.', '审批计划后才能生成订单。')}</p>}
      </>}
    </Modal>
  );
}

function PlanDetail({ id, onChanged }: { id: number; onChanged: () => void }) {
  const { L, lang, can, toast } = useApp();
  const q = useApi<any>('/planning/plans/' + id);
  const [form, setForm] = useState<any>(null); const [lineForm, setLineForm] = useState<any>(null); const [confirm, setConfirm] = useState<any>(null); const [gen, setGen] = useState(false);
  const w = can('production:write');
  const reload = () => { q.reload(true); onChanged(); };
  const act = async (path: string, msg: string) => { await api('/planning/plans/' + id + '/' + path, { method: 'POST' }); toast(msg, 'success'); reload(); };
  return <Async q={q}>{(x) => {
    const p = x.plan; const pr = x.progress; const closed = p.status === 'closed';
    return <>
      <Panel title={<span className="row"><CalendarRange size={18} />{p.code} · {p.name} <Pill status={p.status} /></span>} right={w && <div className="row" style={{ flexWrap: 'wrap' }}>
        {!closed && <Btn size="sm" icon={<Pencil size={14} />} onClick={() => setForm(p)}>{L('Edit', '编辑')}</Btn>}
        {p.status === 'draft' && <Btn size="sm" kind="primary" icon={<CheckCircle2 size={14} />} onClick={() => setConfirm({ t: L('Approve plan', '审批计划'), m: L('Approve plan ', '审批计划 ') + p.code + L('? Orders can then be generated from its lines.', '？审批后可从计划行生成生产订单。'), f: () => act('approve', L('Plan approved', '计划已审批')) })}>{L('Approve', '审批')}</Btn>}
        {(p.status === 'approved' || p.status === 'active') && <Btn size="sm" kind="accent" icon={<Factory size={14} />} onClick={() => setGen(true)}>{L('Generate orders', '生成订单')}</Btn>}
        {p.status === 'draft' && <Btn size="sm" icon={<ShieldCheck size={14} />} onClick={() => setGen(true)}>{L('Check capacity', '检查产能')}</Btn>}
        {(p.status === 'approved' || p.status === 'active') && <Btn size="sm" icon={<Lock size={14} />} onClick={() => setConfirm({ t: L('Close plan', '关闭计划'), m: L('Close plan ', '关闭计划 ') + p.code + L('? A closed plan is read-only and no longer counted in capacity planning.', '？关闭后计划只读，且不再计入产能计划。'), f: () => act('close', L('Plan closed', '计划已关闭')) })}>{L('Close', '关闭')}</Btn>}
        {(closed || (p.status === 'approved' && !x.orders.length)) && <Btn size="sm" icon={<Unlock size={14} />} onClick={() => act('reopen', L('Plan reopened', '计划已重新打开')).catch((e) => toast(e.message, 'error'))}>{closed ? L('Reopen', '重新打开') : L('Back to draft', '退回草稿')}</Btn>}
        {p.status === 'draft' && can('production:delete') && <Btn size="sm" kind="danger" icon={<Trash2 size={14} />} onClick={() => setConfirm({ t: L('Delete plan', '删除计划'), danger: true, m: L('Delete draft plan ', '删除草稿计划 ') + p.code + L(' and its lines?', ' 及其所有计划行？'), f: async () => { await api('/planning/plans/' + id, { method: 'DELETE' }); toast(L('Plan deleted', '计划已删除'), 'success'); onChanged(); } })}>{L('Delete', '删除')}</Btn>}
      </div>}>
        <p className="dim" style={{ marginTop: 0 }}>{p.year} · {seasonLabel(p.season, L)} · {d(p.start_date)} → {d(p.end_date)} ({isoWeek(p.start_date)}–{isoWeek(p.end_date)})
          {p.approved_by_name && <> · {L('Approved by ', '审批人 ')}{p.approved_by_name} {d(p.approved_at)}</>}{p.notes && <> · {p.notes}</>}</p>
        <div className="kpis">
          <Kpi icon={<LayoutGrid size={22} />} color="var(--s1)" label={L('Lines / planned area', '计划行 / 计划面积')} value={pr.lines} unit={' · ' + num(pr.area_m2) + ' m²'} />
          <Kpi icon={<Factory size={22} />} color="var(--s2)" label={L('Ordered (vs planned)', '已下单（对比计划）')} value={num(pr.ordered_pct, 1)} unit="%" sub={L('weighted by planned area', '按计划面积加权')} />
          <Kpi icon={<CheckCircle2 size={22} />} color="var(--good)" label={L('Completed (orders)', '已完成（订单）')} value={num(pr.completed_pct, 1)} unit="%" />
          <Kpi icon={<CalendarRange size={22} />} color="var(--s5)" label={L('Harvested / expected yield', '已收获 / 预期产量')} value={pr.harvested_kg === null ? '—' : num(pr.harvested_kg)} unit={' / ' + num(pr.expected_yield_kg) + ' kg'} sub={pr.yield_pct === null ? L('no harvest recorded yet', '尚无收获记录') : num(pr.yield_pct, 1) + '%'} />
        </div>
        <SeasonTimeline plan={p} lines={x.lines} />
      </Panel>
      <Panel className="mt" title={L('Plan Lines', '计划行')} right={w && !closed && <Btn size="sm" kind="accent" icon={<Plus size={14} />} onClick={() => setLineForm({ unit: 'trays', start_date: p.start_date, end_date: p.end_date })}>{L('Add line', '添加计划行')}</Btn>}>
        <Table rows={x.lines} empty={L('No lines: add what to grow, where and when.', '暂无计划行：请添加种植作物、地点与时间。')} columns={[
          { key: 'n', label: '#', render: (l: any) => l.line_no },
          { key: 'c', conv: true, label: L('Crop / Variety', '作物 / 品种'), render: (l: any) => (lang === 'zh' && l.crop_name_zh ? l.crop_name_zh : l.crop_name) + (l.variety_name ? ' / ' + l.variety_name : '') },
          { key: 'g', label: L('Greenhouse / Zone', '温室 / 区域'), render: (l: any) => l.greenhouse_code + (l.zone_code ? ' / ' + l.zone_code : '') },
          { key: 'q', label: L('Planned', '计划数量'), num: true, render: (l: any) => num(l.quantity) + ' ' + l.unit },
          { key: 'a', label: L('Area m²', '面积 m²'), num: true, render: (l: any) => l.area_m2 === null ? '—' : num(l.area_m2) },
          { key: 'w', label: L('Window', '窗口'), render: (l: any) => <span title={d(l.start_date) + ' → ' + d(l.end_date)}>{d(l.start_date).slice(5)} → {d(l.end_date).slice(5)} <span className="dim">({isoWeek(l.start_date)}–{isoWeek(l.end_date)})</span></span> },
          { key: 'o', label: L('Ordered', '已下单'), render: (l: any) => <div className="row" style={{ minWidth: 140 }}><Bar value={l.ordered_pct} /><span style={{ width: 90, textAlign: 'right' }} title={num(l.ordered_qty) + ' / ' + num(l.quantity)}>{num(l.ordered_qty)} ({num(l.ordered_pct, 0)}%)</span></div> },
          { key: 'd', conv: true, label: L('Completed', '已完成'), render: (l: any) => <div className="row" style={{ minWidth: 140 }}><Bar value={l.completed_pct} color="var(--good)" /><span style={{ width: 90, textAlign: 'right' }}>{num(l.completed_qty)} ({num(l.completed_pct, 0)}%)</span></div> },
          { key: 'y', label: L('Harvested / expected kg', '已收获 / 预期 kg'), num: true, render: (l: any) => (l.harvested_kg === null ? '—' : num(l.harvested_kg)) + ' / ' + (l.expected_yield_kg === null ? '—' : num(l.expected_yield_kg)) },
          { key: 'x', label: '', render: (l: any) => w && !closed && <div className="actions">
            <button className="act" title={L('Edit', '编辑')} onClick={() => setLineForm(l)}><Pencil size={15} /></button>
            {!l.order_count && <button className="act del" title={L('Delete', '删除')} onClick={() => setConfirm({ t: L('Delete line', '删除计划行'), danger: true, m: L('Delete line #', '删除计划行 #') + l.line_no + '?', f: async () => { await api('/planning/lines/' + l.id, { method: 'DELETE' }); reload(); } })}><Trash2 size={15} /></button>}
          </div> }
        ]} />
      </Panel>
      <Panel className="mt" title={L('Production Orders from this Plan', '本计划生成的生产订单')} right={<Link href="/production-orders"><a className="btn sm">{L('All orders', '全部订单')}</a></Link>}>
        <Table rows={x.orders} empty={L('No orders generated yet', '尚未生成订单')} columns={[
          { key: 'order_no', label: L('Order No.', '订单号'), render: (o: any) => <b>{o.order_no}</b> },
          { key: 'l', label: L('Line', '计划行'), render: (o: any) => { const l = x.lines.find((y: any) => y.id === o.plan_line_id); return l ? '#' + l.line_no + ' ' + l.crop_name : '—'; } },
          { key: 'g', label: L('Greenhouse', '温室'), render: (o: any) => o.greenhouse_code },
          { key: 'q', label: L('Quantity', '数量'), num: true, render: (o: any) => num(o.completed_qty) + ' / ' + num(o.quantity) + ' ' + o.unit },
          { key: 'p', label: L('Plan Period', '计划周期'), render: (o: any) => d(o.plan_start) + ' → ' + d(o.plan_end) },
          { key: 'h', label: L('Harvested kg', '已收获 kg'), num: true, render: (o: any) => o.harvested_kg === null ? '—' : num(o.harvested_kg) },
          { key: 's', label: L('Status', '状态'), render: (o: any) => <Pill status={o.status} /> }
        ]} />
      </Panel>
      {form && <ResourceForm title={L('Edit plan ', '编辑计划 ') + p.code} path="/planning/plans" id={p.id} fields={planFields(L)} initial={form} onClose={() => setForm(null)} onSaved={reload} />}
      {lineForm && <ResourceForm title={lineForm.id ? L('Edit line #', '编辑计划行 #') + lineForm.line_no : L('New plan line', '新建计划行')} path={lineForm.id ? '/planning/lines' : '/planning/plans/' + p.id + '/lines'} id={lineForm.id} fields={lineFields(L)} initial={lineForm} onClose={() => setLineForm(null)} onSaved={reload} />}
      {confirm && <Confirm title={confirm.t} danger={confirm.danger} message={<p>{confirm.m}</p>} onConfirm={confirm.f} onClose={() => setConfirm(null)} />}
      {gen && <GenerateModal plan={p} lines={x.lines} onClose={() => setGen(false)} onDone={reload} />}
    </>;
  }}</Async>;
}

function PlansTab() {
  const { L, lang, can } = useApp();
  const [year, setYear] = useState('all'); const [status, setStatus] = useState('all'); const [sel, setSel] = useState<number | null>(null); const [form, setForm] = useState<any>(null);
  const q = useApi<any>('/planning/plans?year=' + year + '&status=' + status);
  useEffect(() => { if (q.data && sel === null && q.data.rows.length) setSel(q.data.rows[0].id); }, [q.data]);
  const y = new Date().getFullYear();
  return <>
    <Panel title={L('Seasonal Production Plans', '季节生产计划')} right={<div className="row">
      <Select ariaLabel={L('Year', '年度')} value={year} onChange={setYear} options={[{ value: 'all', label: L('All years', '全部年度') }].concat(((q.data && q.data.years) || []).map((v: number) => ({ value: String(v), label: String(v) })))} />
      <Select ariaLabel={L('Status', '状态')} value={status} onChange={setStatus} options={[{ value: 'all', label: L('All statuses', '全部状态') }].concat(PLAN_STATUSES.map((s) => ({ value: s, label: s === 'draft' ? L('Draft', '草稿') : s === 'approved' ? L('Approved', '已审批') : s === 'active' ? L('Active', '执行中') : L('Closed', '已关闭') })))} />
      {can('production:write') && <Btn kind="accent" icon={<Plus size={16} />} onClick={() => setForm({ year: y, season: 'annual', start_date: y + '-01-01', end_date: y + '-12-31' })}>{L('New Plan', '新建计划')}</Btn>}
    </div>}>
      <Async q={q}>{(data) => <Table rows={data.rows} selectedId={sel} onRowClick={(r: any) => setSel(r.id)} empty={L('No production plans yet', '暂无生产计划')} columns={[
        { key: 'code', label: L('Code', '编号'), render: (r: any) => <b>{r.code}</b> },
        { key: 'name', label: L('Name', '名称') },
        { key: 'season', label: L('Year / Season', '年度 / 季节'), render: (r: any) => r.year + ' · ' + seasonLabel(r.season, L) },
        { key: 'period', label: L('Period', '周期'), render: (r: any) => d(r.start_date) + ' → ' + d(r.end_date) },
        { key: 'lines', label: L('Lines', '行数'), num: true, render: (r: any) => r.progress.lines },
        { key: 'ord', label: L('Ordered', '已下单'), render: (r: any) => <div className="row" style={{ minWidth: 120 }}><Bar value={r.progress.ordered_pct} /><span style={{ width: 44, textAlign: 'right' }}>{num(r.progress.ordered_pct, 0)}%</span></div> },
        { key: 'done', label: L('Completed', '已完成'), render: (r: any) => <div className="row" style={{ minWidth: 120 }}><Bar value={r.progress.completed_pct} color="var(--good)" /><span style={{ width: 44, textAlign: 'right' }}>{num(r.progress.completed_pct, 0)}%</span></div> },
        { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} label={r.status === 'active' ? (lang === 'zh' ? '执行中' : 'Active') : undefined} /> }
      ]} />}</Async>
    </Panel>
    {sel !== null && <div className="mt"><PlanDetail key={sel} id={sel} onChanged={() => { q.reload(true); }} /></div>}
    {form && <ResourceForm title={L('New Production Plan', '新建生产计划')} path="/planning/plans" fields={planFields(L)} initial={form} onClose={() => setForm(null)} onSaved={(r: any) => { q.reload(); if (r && r.id) setSel(r.id); }} />}
  </>;
}

function heat(pctv: number | null, over: boolean) {
  if (pctv === null) return 'transparent';
  if (over) return 'color-mix(in srgb, var(--critical) 45%, transparent)';
  if (pctv >= 90) return 'color-mix(in srgb, var(--warning) 40%, transparent)';
  if (pctv > 0) return 'color-mix(in srgb, var(--good) ' + Math.round(12 + pctv / 4) + '%, transparent)';
  return 'transparent';
}

function CapacityTab() {
  const { L, lang, can, toast } = useApp();
  const [weeks, setWeeks] = useState('12'); const [draft, setDraft] = useState(false); const [zonesOn, setZonesOn] = useState(true); const [setOpen, setSetOpen] = useState<any>(null);
  const q = useApi<any>('/planning/capacity?weeks=' + weeks + (draft ? '&include_draft=1' : ''));
  return <>
    <Panel title={<span className="row"><LayoutGrid size={18} />{L('Capacity Planning', '产能计划')}</span>} right={<div className="row">
      <Select ariaLabel={L('Weeks', '周数')} value={weeks} onChange={setWeeks} options={['4', '8', '12', '26', '52'].map((x) => ({ value: x, label: L('Next ' + x + ' weeks', '未来 ' + x + ' 周') }))} />
      <span className="row" style={{ gap: 6 }}><Toggle on={draft} onChange={setDraft} label={L('Include draft plans', '包含草稿计划')} /><span className="dim">{L('Include draft plans', '包含草稿计划')}</span></span>
      <span className="row" style={{ gap: 6 }}><Toggle on={zonesOn} onChange={setZonesOn} label={L('Zones', '区域')} /><span className="dim">{L('Zones', '区域')}</span></span>
      {can('production:write') && <Btn size="sm" icon={<Settings2 size={14} />} onClick={() => api<any>('/planning/settings').then((r) => setSetOpen(r.settings)).catch((e) => toast(e.message, 'error'))}>{L('Defaults', '默认值')}</Btn>}
    </div>}>
      <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Estimates: area of growing batches (until harvest), open production orders not yet growing, and the unordered quantity of approved / active plan lines, against the production + nursery zone area. Cells show the occupied share of capacity; red = over-allocated.', '估算值：在种批次（至收获）、尚未开种的未完成生产订单，以及已审批 / 执行中计划行的未下单数量所占面积，对比生产区 + 育苗区面积。单元格显示占用比例；红色 = 超负荷。')}</p>
      <Async q={q}>{(c) => <>
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>{L('Greenhouse / Zone', '温室 / 区域')}</th><th className="num">{L('Capacity m²', '容量 m²')}</th>{c.weeks.map((w: any) => <th key={w.week} className="num" title={w.week}>{w.iso_week.slice(5)}<div className="muted" style={{ fontSize: 10.5, fontWeight: 400 }}>{w.week.slice(5)}</div></th>)}</tr></thead>
            <tbody>{c.area.map((g: any) => <React.Fragment key={g.greenhouse_id}>
              <tr><td><b>{g.code}</b> <span className="dim">{lang === 'zh' && g.name_zh ? g.name_zh : g.name}</span></td><td className="num" title={g.capacity_basis}>{num(g.capacity_m2)}</td>
                {g.weeks.map((w: any) => <td key={w.week} className="num" style={{ background: heat(w.pct, w.over), fontWeight: w.over ? 700 : 400 }} title={L('Batches ', '批次 ') + num(w.batches) + ' + ' + L('orders ', '订单 ') + num(w.orders) + ' + ' + L('plans ', '计划 ') + num(w.plans) + ' = ' + num(w.total) + ' / ' + num(w.capacity) + ' m²'}>{w.pct === null ? '—' : num(w.pct, 0) + '%'}</td>)}</tr>
              {zonesOn && g.zones.map((z: any) => <tr key={z.zone_id}><td style={{ paddingLeft: 22 }} className="dim">{z.code} · {z.name} <span className="muted">({z.zone_type})</span></td><td className="num dim">{num(z.capacity_m2)}</td>
                {z.weeks.map((w: any) => <td key={w.week} className="num" style={{ background: heat(w.pct, w.over), fontSize: 12 }} title={num(w.total) + ' / ' + num(w.capacity) + ' m²'}>{w.total > 0 ? (w.pct === null ? num(w.total) + ' m²' : num(w.pct, 0) + '%') : <span className="muted">·</span>}</td>)}</tr>)}
            </React.Fragment>)}</tbody>
          </table>
        </div>
        <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Zone rows count only occupants assigned to that zone; occupants without a zone count at greenhouse level. Area basis per occupant: recorded batch area, plan-line area, or m² per unit from batch history (default ', '区域行只统计分配到该区域的占用；未指定区域的占用仅计入温室。面积依据：批次记录面积、计划行面积，或批次历史的单位面积（无历史时默认 ')}{num(c.area_basis.default_m2_per_unit, 2)} {L('m²/unit without history).', 'm²/单位）。')}</p>
      </>}</Async>
    </Panel>
    <Async q={q}>{(c) => {
      const lb = c.labour_basis; const overW = c.labour.filter((w: any) => w.over);
      return <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1.6fr) minmax(0,1fr)' }}>
        <Panel title={<span className="row"><Users size={18} />{L('Labour Hours per Week (estimate)', '每周人工工时（估算）')}</span>}>
          <BarChart stacked unit="h" digits={1} x={c.labour.map((w: any) => w.iso_week.slice(5))} series={[
            { name: L('Scheduled tasks', '已排程任务'), color: SERIES[0], values: c.labour.map((w: any) => w.tasks_h) },
            { name: L('Open orders (est.)', '未完成订单（估算）'), color: SERIES[1], values: c.labour.map((w: any) => w.orders_est_h) },
            { name: L('Plan lines (est.)', '计划行（估算）'), color: SERIES[2], values: c.labour.map((w: any) => w.plans_est_h) }
          ]} />
          <Legend items={[{ name: L('Scheduled tasks', '已排程任务'), color: SERIES[0] }, { name: L('Open orders (est.)', '未完成订单（估算）'), color: SERIES[1] }, { name: L('Plan lines (est.)', '计划行（估算）'), color: SERIES[2] }]} />
          <div className="table-wrap mt"><table className="tbl"><thead><tr><th>{L('Week', '周')}</th>{c.labour.map((w: any) => <th key={w.week} className="num">{w.iso_week.slice(5)}</th>)}</tr></thead><tbody>
            <tr><td>{L('Demand h', '需求 h')}</td>{c.labour.map((w: any) => <td key={w.week} className="num" style={{ background: heat(w.pct, w.over), fontWeight: w.over ? 700 : 400 }}>{num(w.demand_h, 0)}</td>)}</tr>
            <tr><td>{L('Available h', '可用 h')}</td>{c.labour.map((w: any) => <td key={w.week} className="num dim">{num(w.available_h, 0)}</td>)}</tr>
            <tr><td>{L('Load', '负荷')}</td>{c.labour.map((w: any) => <td key={w.week} className="num">{w.pct === null ? '—' : num(w.pct, 0) + '%'}</td>)}</tr>
          </tbody></table></div>
          {overW.length > 0 && <div className="warn-note"><AlertTriangle size={14} /> {L('Over capacity in ', '超出产能：')}{overW.map((w: any) => w.iso_week).join(', ')}</div>}
        </Panel>
        <Panel title={L('Labour Basis', '人工计算依据')}>
          <div className="list-row"><span style={{ flex: 1 }}>{L('Available per week', '每周可用工时')}</span><b>{lb.active_employees} {L('active employees', '名在职员工')} × {num(lb.std_hours, 1)} h × {lb.days_per_week} = {num(lb.available_h_per_week)} h</b></div>
          <p className="dim" style={{ fontSize: 12.5 }}>{L('Demand = open tasks (recorded or scheduled hours) + per-crop rate × quantity for open orders and unordered plan lines. Order-weeks that already have scheduled tasks are not estimated again. Standard hours: Settings → ERP (erp.std_hours).', '需求 = 未完成任务（记录或排程工时）+ 未完成订单与未下单计划行的作物工时率 × 数量。已有排程任务的订单周不再重复估算。标准工时：设置 → ERP（erp.std_hours）。')}</p>
          <Table rows={lb.rates} rowKey={(r: any) => r.crop_id + r.unit} empty={L('No recorded labour hours yet', '尚无记录工时')} columns={[
            { key: 'c', conv: true, label: L('Crop', '作物'), render: (r: any) => (lang === 'zh' && r.crop_name_zh ? r.crop_name_zh : r.crop_name) + ' · ' + r.unit },
            { key: 'r', label: L('h / 1000 units / week', '工时 / 千单位 / 周'), num: true, render: (r: any) => r.h_per_unit_week === null ? '—' : num(r.h_per_unit_week * 1000, 2) },
            { key: 'n', label: L('History', '历史'), num: true, render: (r: any) => num(r.hours, 0) + ' h · ' + r.orders + L(' orders', ' 单') }
          ]} />
          <p className={lb.default_used ? 'warn-note' : 'dim'} style={{ fontSize: 12.5 }}>{L('Crops without history use the default of ', '无历史的作物采用默认值 ')}<b>{num(lb.default_h_per_unit_week * 1000, 2)} h / 1000 {L('units / week', '单位 / 周')}</b>{lb.default_used ? L(' (default in use for some orders / lines — an assumption, not a measurement).', '（部分订单 / 计划行正在使用默认值——为假设值，非实测）。') : '.'}</p>
        </Panel>
      </div>;
    }}</Async>
    <Async q={q}>{(c) => <Panel className="mt" title={<span className="row"><AlertTriangle size={18} />{L('Over-allocations', '超负荷')} ({c.over_allocations.length})</span>}>
      <Table rows={c.over_allocations} rowKey={(o: any, i: number) => i} empty={L('No over-allocation in this horizon', '该时间范围内无超负荷')} columns={[
        { key: 'w', label: L('Week', '周'), render: (o: any) => isoWeek(o.week) + ' · ' + d(o.week) },
        { key: 't', label: L('Resource', '资源'), render: (o: any) => o.type === 'labour' ? L('Labour', '人工') : (o.type === 'zone' ? L('Zone ', '区域 ') : L('Greenhouse ', '温室 ')) + o.code },
        { key: 'd', conv: true, label: L('Demand', '需求'), num: true, render: (o: any) => num(o.demand, 0) + (o.type === 'labour' ? ' h' : ' m²') },
        { key: 'c', conv: true, label: L('Capacity', '容量'), num: true, render: (o: any) => num(o.capacity, 0) + (o.type === 'labour' ? ' h' : ' m²') },
        { key: 'p', label: L('Excess', '超出'), num: true, render: (o: any) => <b style={{ color: 'var(--critical)' }}>+{num(o.demand - o.capacity, 0)}{o.type === 'labour' ? ' h' : ' m²'}</b> }
      ]} />
    </Panel>}</Async>
    {setOpen && <ResourceForm title={L('Capacity planning defaults', '产能计划默认值')} path="/planning/settings" method="PUT"
      initial={setOpen} fields={[
        { name: 'plan.labour_h_per_unit_week', label: L('Labour h per unit per week (no history)', '无历史时每单位每周工时'), type: 'number', hint: L('Assumption used only for crops without recorded labour hours', '仅用于没有工时记录的作物的假设值') },
        { name: 'plan.m2_per_unit', label: L('Area m² per unit (no history)', '无历史时每单位面积 m²'), type: 'number' },
        { name: 'plan.capacity_weeks', label: L('Default horizon (weeks)', '默认时间范围（周）'), type: 'number' }
      ]} onClose={() => setSetOpen(null)} onSaved={() => { q.reload(); toast(L('Defaults saved', '默认值已保存'), 'success'); }} />}
  </>;
}

export default function Page() {
  const { L } = useApp();
  const [tab, setTab] = useState('plans');
  return (
    <>
      <div className="page-head"><h1 className="page-title">{L('Production Planning', '生产计划')}</h1><div className="spacer" />
        <Link href="/production-orders"><a className="btn">{L('Production Orders', '生产订单')}</a></Link>
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'plans', label: L('Seasonal Plans', '季节计划') }, { key: 'capacity', label: L('Capacity', '产能') }]} />
      {tab === 'plans' ? <PlansTab /> : <CapacityTab />}
    </>
  );
}
