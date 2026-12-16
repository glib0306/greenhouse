import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { Workflow, PackageX, CalendarClock, Boxes, Thermometer, Receipt, AlarmClock, ChevronRight, Plus, Pencil, CheckCircle2, Truck, Wallet, FileText } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, d, dt } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, SearchBox, Tabs, Empty } from '../components/ui';
import { ChainFlow, StageDots, ClimateBadge, ClimateDetail, SupplyCheck, OrderMaterials } from '../components/chain';
import { money, CUR, useAction, PaymentForm } from '../components/erp';
import { OrderEditor, OrderDetail } from '../components/salesOrder';

/** Climate detail of one batch, loaded on demand. */
function BatchClimate({ id }: { id: number }) {
  const q = useApi<any>('/batches/' + id + '/climate');
  return <Async q={q}>{(c) => <ClimateDetail c={c} />}</Async>;
}

/** The order's next step, with the action buttons for it. */
function NextStep({ so, inv, supply, changed, onOpen, onEdit, onPay }: { so: any; inv: any; supply: any; changed: () => void; onOpen: () => void; onEdit: (so: any) => void; onPay: (inv: any) => void }) {
  const { L, can, toast } = useApp();
  const { busy, run } = useAction();
  const w = can('sales:write'); const fw = can('finance:write');
  const act = async (a: string, msg: string) => { if (await run(a, '/sales-orders/' + so.id + '/' + a, {}, msg)) changed(); };
  const confirm = async () => {
    try {
      const r = await api<any>('/sales-orders/' + so.id + '/confirm', { method: 'POST', body: {} });
      toast(r.planned && r.planned.length ? L('Order confirmed; production planned automatically: ', '订单已确认；已自动安排生产：') + r.planned.map((x: any) => x.order_no).join(', ') : r.supply === 'short' ? L('Order confirmed; some lines are still short — plan production below', '订单已确认；部分明细仍有缺口——请在下方安排生产') : L('Order confirmed', '订单已确认'), r.supply === 'short' ? 'info' : 'success');
      changed();
    } catch (e) { const m = (e as Error).message; if (/credit limit/i.test(m)) { toast(m, 'error'); onOpen(); } else toast(m, 'error'); }
  };
  const open = inv && (inv.status === 'open' || inv.status === 'partial');
  const step = so.status === 'draft' ? L('Next: check the lines and confirm the order', '下一步：核对明细并确认订单')
    : so.status === 'confirmed' ? (supply.short_lines ? L('Next: plan production for the shortfall, then deliver', '下一步：为缺口安排生产，然后交货') : L('Next: deliver the order', '下一步：交货'))
    : so.status === 'delivered' ? L('Next: invoice the customer', '下一步：向客户开票')
    : open ? L('Next: record the customer payment', '下一步：登记客户收款')
    : so.status === 'cancelled' ? L('Order cancelled', '订单已取消') : L('Order complete: delivered, invoiced and paid', '订单已完成：已交货、已开票、已收款');
  return <div className="row wrap" style={{ gap: 8, margin: '0 0 12px', padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 8, background: 'var(--panel-2)' }}>
    <b style={{ flex: 1, minWidth: 220, fontSize: 13.5 }}>{step}</b>
    {w && so.status === 'draft' && <Btn size="sm" icon={<Pencil size={14} />} onClick={() => onEdit(so)}>{L('Edit order', '编辑订单')}</Btn>}
    {w && so.status === 'draft' && <Btn size="sm" kind="primary" icon={<CheckCircle2 size={14} />} onClick={confirm}>{L('Confirm order', '确认订单')}</Btn>}
    {w && so.status === 'confirmed' && <Btn size="sm" kind={supply.short_lines ? 'default' : 'primary'} icon={<Truck size={14} />} busy={busy === 'deliver'} onClick={() => act('deliver', L('Delivered', '已交货'))}>{L('Deliver', '交货')}</Btn>}
    {w && (so.status === 'confirmed' || so.status === 'delivered') && !inv && <Btn size="sm" kind={so.status === 'delivered' ? 'primary' : 'default'} icon={<Receipt size={14} />} busy={busy === 'invoice'} onClick={() => act('invoice', L('Invoice created', '发票已生成'))}>{L('Create invoice', '开具发票')}</Btn>}
    {fw && open && <Btn size="sm" kind="primary" icon={<Wallet size={14} />} onClick={() => onPay({ id: inv.id, inv_no: inv.inv_no, total: inv.total, paid_amount: inv.paid_amount, kind: 'ar', party_name: so.customer_name })}>{L('Receive payment', '登记收款')}</Btn>}
    <Btn size="sm" icon={<FileText size={14} />} onClick={onOpen}>{L('Order details', '订单详情')}</Btn>
  </div>;
}

function OrderChain({ id, onChanged, onOpen, onEdit }: { id: number; onChanged: () => void; onOpen: () => void; onEdit: (so: any) => void }) {
  const { L, lang } = useApp();
  const [pay, setPay] = useState<any>(null);
  const q = useApi<any>('/chain/orders/' + id);
  const [po, setPo] = useState<number | null>(null); const [bt, setBt] = useState<number | null>(null);
  const changed = () => { q.reload(true); onChanged(); };
  return <Async q={q}>{(c) => {
    const so = c.sales_order; const e = c.economics; const inv = c.invoice;
    const worst = c.batches.slice().sort((a: any, b: any) => (a.climate && a.climate.score !== null ? a.climate.score : 101) - (b.climate && b.climate.score !== null ? b.climate.score : 101))[0];
    const summary: Record<string, React.ReactNode> = {
      order: <><b>{so.so_no}</b> <Pill status={so.status} /><div className="dim">{d(so.order_date)} · {money(so.total)} {so.currency || CUR}</div></>,
      plan: c.supply.status === 'fulfilled' ? L('Supplied', '已供货') : <><Pill status={c.supply.status} />{so.status === 'draft' && <div className="dim">{L('Preview: reserved when confirmed', '预览：确认后生效')}</div>}{c.supply.short_lines ? <div className="down">{c.supply.short_lines} {L('line(s) short', '行有缺口')}</div> : null}{c.supply.late_orders ? <div className="down">{c.supply.late_orders} {L('order(s) finish after delivery date', '个订单晚于交货日完成')}</div> : null}</>,
      produce: c.production_orders.length ? c.production_orders.map((p: any) => <div key={p.id}>{p.order_no} <Pill status={p.status} /></div>) : c.batches.length ? <span>{c.batches.length} {L('traced batch(es)', '个追溯批次')}</span> : <span className="dim">{L('From stock', '库存供货')}</span>,
      climate: worst ? <><ClimateBadge c={worst.climate} /><div className="dim">{worst.batch_no}</div></> : <span className="dim">{L('No batch', '无批次')}</span>,
      deliver: so.delivered_at ? <>{dt(so.delivered_at)}</> : <span>{L('Due', '要求')} {d(so.delivery_date)}</span>,
      cash: inv ? <><b>{inv.inv_no}</b> <Pill status={inv.status === 'open' && inv.due_date < new Date().toISOString().slice(0, 10) ? 'overdue' : inv.status} /><div className="dim">{L('Paid', '已收')} {money(inv.paid_amount)} / {money(inv.total)}</div></> : <span className="dim">{L('Not invoiced', '未开票')}</span>
    };
    return <>
      <div className="row wrap" style={{ gap: 14, marginBottom: 10 }}>
        <span><span className="dim">{L('Customer', '客户')} </span><b>{lang === 'zh' && so.customer_name_zh ? so.customer_name_zh : so.customer_name}</b></span>
        <span><span className="dim">{L('Requested delivery', '要求交货')} </span>{d(so.delivery_date)}</span>
      </div>
      <NextStep so={so} inv={inv} supply={c.supply} changed={changed} onOpen={onOpen} onEdit={onEdit} onPay={setPay} />
      <ChainFlow stages={c.stages} summary={summary} />

      <SupplyCheck soId={so.id} onPlanned={changed} />

      {c.production_orders.length > 0 && <>
        <h4 style={{ margin: '16px 0 6px' }}>{L('Production orders (MES)', '生产订单（MES）')}</h4>
        <Table rows={c.production_orders} selectedId={po} onRowClick={(r: any) => setPo(po === r.id ? null : r.id)} columns={[
          { key: 'order_no', label: L('Order', '订单'), render: (r: any) => <b>{r.order_no}</b> },
          { key: 'crop', label: L('Crop', '作物'), render: (r: any) => lang === 'zh' && r.crop_name_zh ? r.crop_name_zh : r.crop_name },
          { key: 'quantity', label: L('Quantity', '数量'), num: true, render: (r: any) => num(r.quantity) + ' ' + r.unit },
          { key: 'gh', label: L('Greenhouse', '温室'), render: (r: any) => r.greenhouse_code },
          { key: 'plan', label: L('Plan', '计划'), render: (r: any) => <span>{d(r.plan_start)} → {d(r.plan_end)} {r.late && <Pill status="late" />}</span> },
          { key: 'materials', label: L('Materials', '物料'), render: (r: any) => <span title={r.materials.short.join(', ')}><Pill status={r.materials.status} /></span> },
          { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> }
        ]} />
        {po !== null && <div className="mt"><OrderMaterials poId={po} onChanged={changed} /></div>}
      </>}

      {c.batches.length > 0 && <>
        <h4 style={{ margin: '16px 0 6px' }}>{L('Batches, growing climate (CPS) and cost', '批次、生长环境（CPS）与成本')}</h4>
        <Table rows={c.batches} selectedId={bt} onRowClick={(r: any) => setBt(bt === r.id ? null : r.id)} columns={[
          { key: 'batch_no', label: L('Batch', '批次'), render: (r: any) => <b style={{ color: 'var(--primary-2)' }}>{r.batch_no}</b> },
          { key: 'gh', label: L('Greenhouse', '温室'), render: (r: any) => r.greenhouse_code + (r.zone_code ? ' / ' + r.zone_code : '') },
          { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
          { key: 'climate', label: L('Climate compliance', '环境达标率'), render: (r: any) => <ClimateBadge c={r.climate} /> },
          { key: 'quality', label: L('Inspections', '检验'), render: (r: any) => <span>{r.quality.passed} ✓{r.quality.failed ? <span className="down"> · {r.quality.failed} ✗</span> : null}{r.quality.open_ncr ? <span className="down"> · NCR</span> : null}</span> },
          { key: 'cost', label: L('Batch cost', '批次成本'), num: true, render: (r: any) => r.cost ? money(r.cost.total) : '—' },
          { key: 'share', label: L('Share for order', '本单占比'), num: true, render: (r: any) => num(r.cost_share, 1) + '%' },
          { key: 'attributed_cost', label: L('Cost to order', '计入本单'), num: true, render: (r: any) => r.attributed_cost === null ? '—' : <b>{money(r.attributed_cost)}</b> }
        ]} />
        {bt !== null && (() => { const b = c.batches.find((x: any) => x.id === bt); return <div className="mt">
          {b && b.cost && <p style={{ margin: '0 0 8px', fontSize: 13 }}><span className="dim">{L('Cost build-up', '成本构成')}: </span>{L('materials', '物料')} {money(b.cost.materials)} · {L('labour', '人工')} {money(b.cost.labor)} · {L('energy (metered)', '能耗（计量）')} {money(b.cost.energy)} · {L('water (metered)', '水（计量）')} {money(b.cost.water)}{b.cost.per_kg ? ' · ' + money(b.cost.per_kg) + ' ' + CUR + '/kg' : ''}</p>}
          <BatchClimate id={bt} />
        </div>; })()}
      </>}

      <h4 style={{ margin: '16px 0 6px' }}>{L('Order economics (ERP)', '订单经济性（ERP）')}</h4>
      <div className="grid" style={{ gridTemplateColumns: 'repeat(4, minmax(0,1fr))', gap: 10 }}>
        <div><div className="dim">{L('Order value (excl. tax)', '订单金额（不含税）')}</div><b>{money(e.order_value)}</b></div>
        <div><div className="dim">{L('Revenue with traced cost', '可追溯成本的收入')}</div><b>{money(e.revenue)}</b></div>
        <div><div className="dim">{e.cost_to_date ? L('Cost to date', '迄今成本') : L('Traced cost', '追溯成本')}</div><b>{e.cost === null ? '—' : money(e.cost)}</b></div>
        <div><div className="dim">{L('Margin', '毛利')}</div><b className={e.margin !== null && e.margin < 0 ? 'down' : ''}>{e.margin === null ? '—' : money(e.margin) + ' (' + num(e.margin_pct, 1) + '%)'}</b></div>
      </div>
      {pay && <PaymentForm inv={pay} onClose={() => setPay(null)} onSaved={() => { setPay(null); changed(); }} />}
      {inv && inv.payments.length > 0 && <p className="dim" style={{ fontSize: 12.5, margin: '8px 0 0' }}>{L('Payments', '收款')}: {inv.payments.map((p: any) => p.pay_no + ' ' + d(p.pay_date) + ' ' + money(p.amount)).join(' · ')}</p>}
    </>;
  }}</Async>;
}

export default function ValueChain() {
  const { L, lang, can } = useApp();
  const [detail, setDetail] = useState<number | null>(null); const [edit, setEdit] = useState<any>(null);
  const router = useRouter();
  const [scope, setScope] = useState('open'); const [search, setSearch] = useState('');
  const [sel, setSel] = useState<number | null>(null); const [focus, setFocus] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const health = useApi<any>('/chain/health', { deps: [tick] });
  const list = useApi<any>('/chain/orders?limit=60&status=' + scope + '&search=' + encodeURIComponent(search), { deps: [tick] });
  useEffect(() => { const s = Number(router.query.so); if (s) setSel(s); }, [router.query.so]);
  useEffect(() => { if (sel === null && list.data && list.data.rows.length) setSel(list.data.rows[0].id); }, [list.data]);
  const pick = (id: number) => { setSel(id); setFocus(null); };
  const K = ({ k, icon, color, label, n, title }: any) => <div role="button" tabIndex={0} style={{ cursor: 'pointer', outline: focus === k ? '2px solid ' + color : 'none', borderRadius: 10 }} onClick={() => setFocus(focus === k ? null : k)} onKeyDown={(e) => { if (e.key === 'Enter') setFocus(focus === k ? null : k); }}><Kpi icon={icon} color={color} label={label} value={n} title={title} /></div>;
  return (
    <>
      <div className="page-head"><h1 className="page-title row"><Workflow size={22} />{L('Value Chain', '价值链')}</h1><div className="spacer" />
        <span className="dim" style={{ fontSize: 13 }}>{L('Customer order → supply plan → production → growing climate → delivery → cash', '客户订单 → 供应计划 → 生产 → 生长环境 → 交货 → 收款')}</span>
        {can('sales:write') && <Btn kind="accent" icon={<Plus size={16} />} onClick={() => setEdit({})}>{L('New Sales Order', '新建销售订单')}</Btn>}
      </div>
      <Async q={health}>{(h) => <>
        <div className="kpis">
          <K k="short" icon={<PackageX size={24} />} color="var(--critical)" label={L('Short of Supply', '供应不足')} n={h.short_orders.length} title={L('Open sales orders with lines not covered by batches, stock or planned production (ERP → MES)', '有明细未被批次、库存或计划生产覆盖的未完成销售订单（ERP → MES）')} />
          <K k="late" icon={<CalendarClock size={24} />} color="var(--serious)" label={L('Late Production', '生产延误')} n={h.late_orders.length} title={L('Orders whose planned production ends after the requested delivery date', '计划生产完成晚于要求交货日期的订单')} />
          <K k="materials" icon={<Boxes size={24} />} color="var(--warning)" label={L('Material Shortages', '生产缺料')} n={h.material_shortages.length} title={L('Bill-of-materials demand of open production orders above stock (MES → ERP purchasing)', '未完成生产订单的物料需求超过库存（MES → ERP 采购）')} />
          <K k="climate" icon={<Thermometer size={24} />} color="var(--s5)" label={L('Climate Risk', '环境风险')} n={h.climate_risks.length} title={L('Growing batches whose greenhouse climate is outside the crop range (CPS → MES quality)', '温室环境偏离作物范围的在产批次（CPS → MES 质量）')} />
          <K k="unbilled" icon={<Receipt size={24} />} color="var(--info)" label={L('Not Invoiced', '未开票')} n={h.unbilled.length} title={L('Delivered sales orders without an invoice', '已交货但未开票的销售订单')} />
          <K k="overdue" icon={<AlarmClock size={24} />} color="var(--critical)" label={L('Overdue Invoices', '逾期应收')} n={h.overdue.length} />
        </div>
        {focus && <Panel title={L('Needs action', '待处理')} right={<Btn size="sm" onClick={() => setFocus(null)}>{L('Close', '关闭')}</Btn>}>
          {focus === 'short' && (h.short_orders.length ? h.short_orders.map((x: any) => <div className="list-row" key={x.id} style={{ cursor: 'pointer' }} onClick={() => pick(x.id)}><b>{x.so_no}</b><span style={{ flex: 1 }}>{x.customer}</span><span className="dim">{L('Delivery', '交货')} {d(x.delivery_date)}</span><span className="down">{x.lines} {L('short', '缺口')}</span></div>) : <Empty />)}
          {focus === 'late' && (h.late_orders.length ? h.late_orders.map((x: any) => <div className="list-row" key={x.id} style={{ cursor: 'pointer' }} onClick={() => pick(x.id)}><b>{x.so_no}</b><span style={{ flex: 1 }}>{x.customer}</span><span className="dim">{L('Delivery', '交货')} {d(x.delivery_date)}</span></div>) : <Empty />)}
          {focus === 'materials' && (h.material_shortages.length ? <><Table rows={h.material_shortages} columns={[
            { key: 'code', label: L('Material', '物料'), render: (r: any) => <span><b>{r.code}</b> {lang === 'zh' && r.name_zh ? r.name_zh : r.name}</span> },
            { key: 'required', label: L('To issue', '待发'), num: true, render: (r: any) => num(r.required, 2) + ' ' + r.unit }, { key: 'stock', label: L('Stock', '库存'), num: true, render: (r: any) => num(r.stock, 2) },
            { key: 'short', label: L('Short', '缺口'), num: true, render: (r: any) => <b className="down">{num(r.short, 2)}</b> }, { key: 'orders', label: L('For orders', '用于订单'), render: (r: any) => r.orders.join(', ') }
          ]} /><div className="mt"><Link href="/purchasing"><a className="link-btn">{L('Open reorder suggestions', '打开补货建议')} <ChevronRight size={13} /></a></Link></div></> : <Empty />)}
          {focus === 'climate' && (h.climate_risks.length ? h.climate_risks.map((x: any) => <div className="list-row" key={x.id}><b>{x.batch_no}</b><span style={{ flex: 1 }}>{lang === 'zh' && x.crop_name_zh ? x.crop_name_zh : x.crop_name} · {x.greenhouse_code}</span><span>{num(x.score, 1)}%</span><Pill status={x.status} /></div>) : <Empty />)}
          {focus === 'climate' && h.climate_risks.length > 0 && <div className="mt"><Link href="/batches"><a className="link-btn">{L('Open batches', '打开批次')} <ChevronRight size={13} /></a></Link> <Link href="/climate"><a className="link-btn">{L('Open climate control', '打开环境控制')} <ChevronRight size={13} /></a></Link></div>}
          {focus === 'unbilled' && (h.unbilled.length ? h.unbilled.map((x: any) => <div className="list-row" key={x.id} style={{ cursor: 'pointer' }} onClick={() => pick(x.id)}><b>{x.so_no}</b><span style={{ flex: 1 }}>{x.customer_name}</span><span className="dim">{dt(x.delivered_at)}</span><b>{money(x.total)}</b></div>) : <Empty />)}
          {focus === 'overdue' && (h.overdue.length ? h.overdue.map((x: any) => <div className="list-row" key={x.id} style={{ cursor: x.sales_order_id ? 'pointer' : 'default' }} onClick={() => x.sales_order_id && pick(x.sales_order_id)}><b>{x.inv_no}</b><span style={{ flex: 1 }}>{x.customer_name}{x.so_no ? ' · ' + x.so_no : ''}</span><span className="down">{L('Due', '到期')} {d(x.due_date)}</span><b>{money(x.balance)}</b></div>) : <Empty />)}
        </Panel>}
      </>}</Async>

      <div className="grid" style={{ gridTemplateColumns: 'minmax(0,340px) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={L('Sales Orders', '销售订单')} right={<SearchBox value={search} onChange={setSearch} placeholder={L('Order or customer…', '订单或客户…')} />}>
          <Tabs value={scope} onChange={setScope} tabs={[{ key: 'open', label: L('Open', '未完成') }, { key: 'all', label: L('All', '全部') }]} />
          <Async q={list}>{(l) => l.rows.length ? <div>{l.rows.map((r: any) => <div key={r.id} className="list-row" role="button" tabIndex={0} onClick={() => pick(r.id)} onKeyDown={(e) => { if (e.key === 'Enter') pick(r.id); }}
            style={{ cursor: 'pointer', flexWrap: 'wrap', rowGap: 4, background: sel === r.id ? 'var(--hover, rgba(127,127,127,.12))' : undefined, borderRadius: 6 }}>
            <b style={{ minWidth: 104 }}>{r.so_no}</b><span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{lang === 'zh' && r.customer_name_zh ? r.customer_name_zh : r.customer_name}</span><Pill status={r.status} />
            <span style={{ width: '100%', display: 'flex', justifyContent: 'space-between' }}><StageDots stages={r.stages} /><span className="dim" style={{ fontSize: 12 }}>{L('Delivery', '交货')} {d(r.delivery_date)}</span></span>
          </div>)}</div> : <Empty>{L('No sales orders', '暂无销售订单')}</Empty>}</Async>
        </Panel>
        <Panel title={L('Order Chain', '订单链路')}>
          {sel === null ? <Empty>{L('Select a sales order to follow it from order to cash', '选择销售订单，查看从订单到收款的全过程')}</Empty> : <OrderChain key={sel + ':' + tick} id={sel} onChanged={() => setTick((t) => t + 1)} onOpen={() => setDetail(sel)} onEdit={(so) => setEdit(so)} />}
        </Panel>
      </div>
      {detail !== null && <OrderDetail id={detail} hideFollow onClose={() => setDetail(null)} onChanged={() => setTick((t) => t + 1)} onEdit={(o) => { setDetail(null); setEdit(o); }} />}
      {edit && <OrderEditor order={edit} onClose={() => setEdit(null)} onSaved={(id) => { setEdit(null); setSel(id); setScope('open'); setTick((t) => t + 1); }} />}
    </>
  );
}
