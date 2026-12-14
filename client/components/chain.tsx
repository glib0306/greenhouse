import React, { useState } from 'react';
import { ShoppingCart, CalendarClock, Factory, Thermometer, Truck, Wallet, PackageCheck, Plus, Trash2, Pencil, CalendarPlus } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, d } from '../lib/format';
import { Async, Pill, Btn, Table, Empty, Confirm } from './ui';
import { ResourceForm, FieldDef } from './ResourceForm';

/** The six steps of the value chain and the system that owns each one. */
export const STAGES: { key: string; en: string; zh: string; sys: string; icon: any }[] = [
  { key: 'order', en: 'Customer order', zh: '客户订单', sys: 'ERP', icon: ShoppingCart },
  { key: 'plan', en: 'Supply plan', zh: '供应计划', sys: 'ERP → MES', icon: CalendarClock },
  { key: 'produce', en: 'Production', zh: '生产', sys: 'MES', icon: Factory },
  { key: 'climate', en: 'Growing climate', zh: '生长环境', sys: 'CPS', icon: Thermometer },
  { key: 'deliver', en: 'Delivery', zh: '交货', sys: 'MES → ERP', icon: Truck },
  { key: 'cash', en: 'Invoice & cash', zh: '开票收款', sys: 'ERP', icon: Wallet }
];
const STATE_COLOR: Record<string, string> = { done: 'var(--good)', active: 'var(--info)', todo: 'var(--text-3)', warn: 'var(--warning)', blocked: 'var(--critical)', skip: 'var(--text-3)' };
const SYS_COLOR: Record<string, string> = { ERP: 'var(--s2)', MES: 'var(--s1)', CPS: 'var(--s5)' };

export function stateLabel(s: string, L: (a: string, b: string) => string) {
  return ({ done: L('Done', '完成'), active: L('In progress', '进行中'), todo: L('To do', '待办'), warn: L('Attention', '需关注'), blocked: L('Blocked', '受阻'), skip: L('Not needed', '不适用') } as any)[s] || s;
}

/** Compact stage dots for list rows. */
export function StageDots({ stages }: { stages: Record<string, string> }) {
  const { L } = useApp();
  return <span className="row" style={{ gap: 4 }}>{STAGES.map((s) => { const st = stages[s.key] || 'todo'; return <span key={s.key} title={L(s.en, s.zh) + ': ' + stateLabel(st, L)} style={{ width: 11, height: 11, borderRadius: 6, display: 'inline-block', background: st === 'skip' || st === 'todo' ? 'transparent' : STATE_COLOR[st], border: '2px ' + (st === 'skip' ? 'dashed' : 'solid') + ' ' + STATE_COLOR[st] }} />; })}</span>;
}

/** Full flow: one card per stage with its owner system, state and a short summary. */
export function ChainFlow({ stages, summary }: { stages: Record<string, string>; summary: Record<string, React.ReactNode> }) {
  const { L } = useApp();
  return <div className="grid" style={{ gridTemplateColumns: 'repeat(6, minmax(0,1fr))', gap: 8 }}>
    {STAGES.map((s, i) => {
      const st = stages[s.key] || 'todo'; const I = s.icon; const c = STATE_COLOR[st];
      return <div key={s.key} style={{ position: 'relative', border: '1px ' + (st === 'skip' ? 'dashed' : 'solid') + ' var(--border)', borderTop: '3px solid ' + c, borderRadius: 8, padding: '8px 10px', minHeight: 104, background: 'var(--panel-2, transparent)', opacity: st === 'skip' ? 0.65 : 1 }}>
        <div className="row" style={{ justifyContent: 'space-between', gap: 4 }}>
          <span className="row" style={{ gap: 6 }}><I size={16} color={c} /><b style={{ fontSize: 13 }}>{L(s.en, s.zh)}</b></span>
          <span style={{ fontSize: 10.5, fontWeight: 700, color: SYS_COLOR[s.sys.split(' ')[0]], whiteSpace: 'nowrap' }}>{s.sys}</span>
        </div>
        <div style={{ fontSize: 12, color: c, fontWeight: 600, margin: '4px 0' }}>{stateLabel(st, L)}</div>
        <div style={{ fontSize: 12.5 }}>{summary[s.key]}</div>
        {i < STAGES.length - 1 && <span aria-hidden style={{ position: 'absolute', right: -8, top: 40, color: 'var(--text-3)', fontSize: 13 }}>›</span>}
      </div>;
    })}
  </div>;
}

/** CPS climate compliance badge: score and status. */
export function ClimateBadge({ c }: { c: any }) {
  const { L } = useApp();
  if (!c || c.score === null || c.score === undefined) return <span className="dim">{L('No climate data', '无环境数据')}</span>;
  return <span className="row" style={{ gap: 6 }}><b>{num(c.score, 1)}%</b><Pill status={c.status} /></span>;
}

/** Detailed climate compliance (trace view, chain view). */
export function ClimateDetail({ c }: { c: any }) {
  const { L } = useApp();
  if (!c || c.score === null) return <Empty>{L('No sensor data for this growing period', '该生长期没有传感器数据')}</Empty>;
  const m = (x: any, u: string, name: string) => <tr><td>{name}</td><td className="num">{x.score === null ? '—' : num(x.score, 1) + '%'}</td><td className="num">{x.min === null ? '—' : num(x.min, 1) + ' – ' + num(x.max, 1) + ' ' + u}</td><td className="num">{x.range[0] === null ? '—' : num(x.range[0], 0) + ' – ' + num(x.range[1], 0) + ' ' + u}</td><td className="num">{x.low_hours}</td><td className="num">{x.high_hours}</td></tr>;
  return <>
    <div className="row wrap" style={{ gap: 16, marginBottom: 8 }}>
      <span><span className="dim">{L('Compliance', '达标率')} </span><ClimateBadge c={c} /></span>
      <span><span className="dim">{L('Period', '期间')} </span>{d(c.from)} → {d(c.to)}</span>
      <span><span className="dim">{L('Hours judged', '评估小时数')} </span>{num(c.in_range_hours)} / {num(c.hours)}</span>
      <span><span className="dim">{L('Alarms', '报警')} </span>{c.alarms.total}{c.alarms.critical ? <span className="down"> ({c.alarms.critical} {L('critical', '严重')})</span> : null}</span>
    </div>
    <div className="table-wrap"><table className="tbl"><thead><tr><th>{L('Parameter', '参数')}</th><th className="num">{L('In range', '达标')}</th><th className="num">{L('Measured', '实测')}</th><th className="num">{L('Crop range', '作物范围')}</th><th className="num">{L('Hours low', '偏低小时')}</th><th className="num">{L('Hours high', '偏高小时')}</th></tr></thead>
      <tbody>{m(c.temperature, '°C', L('Temperature', '温度'))}{m(c.humidity, '%', L('Humidity', '湿度'))}</tbody></table></div>
    <p className="dim" style={{ fontSize: 12, margin: '6px 0 0' }}>{L('Hourly greenhouse readings are judged against the growth stage range for that day (crop range otherwise), with a tolerance of ±' + c.tolerance.temperature + ' °C and ±' + c.tolerance.humidity + ' %RH. Good ≥ ' + c.thresholds.good + '%, at risk < ' + c.thresholds.watch + '%: an at-risk batch needs a passed final inspection before harvest.',
      '按当天所处生长阶段的范围（无阶段时用作物范围）评估温室每小时读数，容差 ±' + c.tolerance.temperature + ' °C、±' + c.tolerance.humidity + ' %RH。良好 ≥ ' + c.thresholds.good + '%，低于 ' + c.thresholds.watch + '% 为有风险：有风险批次须通过终检后才能采收。')}</p>
  </>;
}

/** Sales order supply check (ERP -> MES) with the action to plan production for the shortfall. */
export function SupplyCheck({ soId, onPlanned }: { soId: number; onPlanned?: () => void }) {
  const { L, lang, can, toast } = useApp();
  const q = useApi<any>('/sales-orders/' + soId + '/fulfilment');
  const [busy, setBusy] = useState(false);
  const plan = async () => {
    setBusy(true);
    try {
      const r = await api<any>('/sales-orders/' + soId + '/plan-production', { method: 'POST', body: {} });
      toast(r.created.length ? L('Planned ', '已计划 ') + r.created.map((x: any) => x.order_no + (x.late ? L(' (late)', '（将延误）') : '')).join(', ') : L('Nothing to plan', '无需计划'), r.created.some((x: any) => x.late) ? 'info' : 'success');
      q.reload(true); if (onPlanned) onPlanned();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  return <Async q={q}>{(f) => {
    const open = f.sales_order.status === 'draft' || f.sales_order.status === 'confirmed';
    return <>
      <div className="row" style={{ justifyContent: 'space-between', margin: '14px 0 6px' }}>
        <h4 style={{ margin: 0 }} className="row"><PackageCheck size={16} />{L('Supply check', '供应检查')} <Pill status={f.status} /></h4>
        {open && f.short_lines > 0 && can('production:write') && <Btn size="sm" kind="primary" icon={<CalendarPlus size={14} />} busy={busy} onClick={plan}>{L('Plan production for shortfall', '为缺口安排生产')}</Btn>}
      </div>
      <Table rows={f.lines} columns={[
        { key: 'description', label: L('Line', '明细') },
        { key: 'quantity', label: L('Ordered', '订购'), num: true, render: (r: any) => num(r.quantity, 2) + ' ' + r.unit },
        { key: 'from_batch', label: L('Traced batch', '追溯批次'), num: true, render: (r: any) => r.batch_no ? r.batch_no : '—' },
        { key: 'from_stock', label: L('From stock', '库存'), num: true, render: (r: any) => r.from_stock ? num(r.from_stock, 2) : '—' },
        { key: 'from_growing', label: L('From growing crop', '在种作物'), num: true, render: (r: any) => r.from_growing ? <span title={(r.growing_batches || []).map((b: any) => b.batch_no + (b.ready ? ' · ' + String(b.ready).slice(0, 10) : '')).join(', ')}>{num(r.from_growing, 2)}</span> : '—' },
        { key: 'from_production', label: L('Planned production', '计划生产'), num: true, render: (r: any) => r.from_production ? num(r.from_production, 2) : '—' },
        { key: 'shortage', label: L('Shortage', '缺口'), num: true, render: (r: any) => r.shortage ? <b className="down">{num(r.shortage, 2)}</b> : '—' },
        { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> }
      ]} />
      {f.production_orders.length > 0 && <div className="mt" style={{ fontSize: 13 }}><span className="dim">{L('Production orders for this order:', '为本订单安排的生产订单：')} </span>{f.production_orders.map((p: any) => <span key={p.id} className="tag" style={{ marginRight: 6 }}>{p.order_no} · {num(p.quantity)} {p.unit} · {d(p.plan_end)} {p.late && <b className="down">{L('late', '延误')}</b>}</span>)}</div>}
      <p className="dim" style={{ fontSize: 12, margin: '6px 0 0' }}>{L('Kg lines are supplied first from fresh harvested stock (last 30 days, net of other confirmed orders); production is sized from the crop\'s historical kg per tray and scheduled back from the requested delivery date.', '按公斤计的明细先由新鲜采收库存（近 30 天，扣除其他已确认订单）供货；生产数量按该作物历史每盘产量计算，并从要求交货日期倒排。')}</p>
    </>;
  }}</Async>;
}

/** Material requirements of a production order from the crop bill of materials (MES -> ERP), with issue. */
export function OrderMaterials({ poId, onChanged }: { poId: number; onChanged?: () => void }) {
  const { L, lang, can, toast } = useApp();
  const q = useApi<any>('/production-orders/' + poId + '/materials');
  const [busy, setBusy] = useState(false);
  const issue = async () => {
    setBusy(true);
    try {
      const r = await api<any>('/production-orders/' + poId + '/issue-materials', { method: 'POST', body: {} });
      toast(L('Issued ', '已发料 ') + r.issued.length + L(' materials', ' 种物料') + (r.short.length ? L('; still short: ', '；仍缺：') + r.short.map((x: any) => x.code + ' ' + x.short + ' ' + x.unit).join(', ') : ''), r.short.length ? 'info' : 'success');
      q.reload(true); if (onChanged) onChanged();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  return <Async q={q}>{(m) => <>
    <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
      <span className="row" style={{ gap: 8 }}><Pill status={m.status} /><span className="dim">{L('Planned material cost', '计划物料成本')} <b>{num(m.planned_cost, 2)}</b></span></span>
      {can('inventory:write') && (m.order.status === 'in_progress' || m.order.status === 'delayed') && m.status !== 'issued' && m.status !== 'no_bom' && <Btn size="sm" kind="primary" busy={busy} onClick={issue}>{L('Issue materials', '按清单发料')}</Btn>}
    </div>
    {m.rows.length ? <Table rows={m.rows} rowKey={(r: any) => r.material_id} columns={[
      { key: 'code', label: L('Material', '物料'), render: (r: any) => <span><b>{r.code}</b> {lang === 'zh' && r.name_zh ? r.name_zh : r.name}</span> },
      { key: 'qty_per_unit', label: L('Per unit', '单位用量'), num: true, render: (r: any) => num(r.qty_per_unit, 4) + ' ' + r.unit + '/' + r.po_unit.replace(/s$/, '') },
      { key: 'required', label: L('Required', '需求'), num: true, render: (r: any) => num(r.required, 2) },
      { key: 'issued', label: L('Issued', '已发'), num: true, render: (r: any) => num(r.issued, 2) },
      { key: 'remaining', label: L('To issue', '待发'), num: true, render: (r: any) => num(r.remaining, 2) },
      { key: 'current_stock', label: L('Stock', '库存'), num: true, render: (r: any) => num(r.current_stock, 2) },
      { key: 'short', label: L('To buy', '需采购'), num: true, render: (r: any) => r.short > 0 ? <b className="down">{num(r.short, 2)}</b> : '—' }
    ]} /> : <Empty>{L('No bill of materials for this crop and unit — add one under Crops & Varieties.', '该作物和单位没有物料清单——请在“作物与品种”中添加。')}</Empty>}
    {m.rows.some((r: any) => r.short > 0) && <p className="dim" style={{ fontSize: 12, margin: '6px 0 0' }}>{L('Shortfalls appear in Purchasing → Reorder suggestions as production demand.', '缺口会作为生产需求出现在“采购 → 补货建议”中。')}</p>}
  </>}</Async>;
}

/** Crop bill of materials editor (per production unit). */
export function BomEditor({ cropId }: { cropId: number }) {
  const { L, lang, can, toast } = useApp();
  const q = useApi<any>('/crop-materials?pageSize=100&crop_id=' + cropId);
  const [form, setForm] = useState<any>(null); const [del, setDel] = useState<any>(null);
  const w = can('crops:write');
  const fields: FieldDef[] = [
    { name: 'material_id', label: L('Material', '物料'), type: 'select', required: true, optionsFrom: { path: '/materials?pageSize=300&status=active', label: (r) => r.code + ' · ' + r.name + ' (' + r.unit + ')' } },
    { name: 'unit', label: L('Per production unit', '每生产单位'), type: 'select', options: ['trays', 'plants', 'kg', 'units'].map((x) => ({ value: x, label: x })) },
    { name: 'qty_per_unit', label: L('Quantity per unit', '单位用量'), type: 'number', required: true },
    { name: 'notes', label: L('Notes', '备注'), full: true }
  ];
  return <>
    <div className="row" style={{ justifyContent: 'space-between', margin: '14px 0 6px' }}><h3 style={{ margin: 0, fontSize: 14.5 }}>{L('Bill of Materials', '物料清单')}</h3>{w && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setForm({ unit: 'trays' })}>{L('Add', '添加')}</Btn>}</div>
    <Async q={q}>{(b) => b.rows.length ? <Table rows={b.rows} columns={[
      { key: 'material', label: L('Material', '物料'), render: (r: any) => <span><b>{r.material_code}</b> {lang === 'zh' && r.material_name_zh ? r.material_name_zh : r.material_name}</span> },
      { key: 'qty_per_unit', label: L('Per unit', '单位用量'), num: true, render: (r: any) => num(r.qty_per_unit, 4) + ' ' + r.material_unit + ' / ' + r.unit.replace(/s$/, '') },
      { key: 'a', label: '', render: (r: any) => w && <span className="actions"><button className="act" title={L('Edit', '编辑')} onClick={() => setForm(r)}><Pencil size={15} /></button><button className="act del" title={L('Remove', '移除')} onClick={() => setDel(r)}><Trash2 size={15} /></button></span> }
    ]} /> : <Empty>{L('No materials yet: production orders for this crop will not generate material requirements.', '暂无物料：该作物的生产订单不会产生物料需求。')}</Empty>}</Async>
    {form && <ResourceForm title={L('Bill of Materials Line', '物料清单行')} path="/crop-materials" id={form.id} fields={fields} initial={form} transform={(x) => Object.assign(x, { crop_id: cropId })} onClose={() => setForm(null)} onSaved={() => q.reload()} />}
    {del && <Confirm danger title={L('Remove material', '移除物料')} message={L('Remove ' + del.material_code + ' from the bill of materials?', '从物料清单中移除 ' + del.material_code + '？')} onConfirm={async () => { await api('/crop-materials/' + del.id, { method: 'DELETE' }); toast(L('Removed', '已移除'), 'success'); q.reload(); }} onClose={() => setDel(null)} />}
  </>;
}
