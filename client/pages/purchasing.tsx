import React, { useEffect, useState } from 'react';
import { Plus, Pencil, Truck, ClipboardList, PackageCheck, AlertTriangle, FileText, Wallet, Send, XCircle, Trash2, Receipt, ShoppingBasket, Wand2 } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, d, dt, today, addDays } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, SearchBox, Select, Pager, Tabs, Modal, Confirm, Bar } from '../components/ui';
import { RequisitionsTab } from '../components/requisitions';
import { money, CUR, Amt, useAction, LinesEditor, DocLine, newLine, InvoiceList, RankBars, useCurrencies, DocCurrency } from '../components/erp';

const STATUSES = ['draft', 'ordered', 'partial', 'received', 'closed', 'cancelled'];

/** Create or edit a draft purchase order (optionally pre-filled from reorder suggestions). */
function PoEditor({ order, onClose, onSaved }: { order: any; onClose: () => void; onSaved: (id: number) => void }) {
  const { L, toast } = useApp();
  const sups = useApi<any>('/suppliers?pageSize=200&status=active');
  const mats = useApi<any>('/materials?pageSize=500&status=active');
  const settings = useApi<any>('/settings');
  const [h, setH] = useState<any>({ supplier_id: order.supplier_id || '', order_date: d(order.order_date || today()), expected_date: order.expected_date ? d(order.expected_date) : addDays(today(), 7), tax_rate: order.tax_rate === undefined ? '' : order.tax_rate, notes: order.notes || '', currency: order.currency && order.currency !== CUR ? order.currency : '' });
  const curs = useCurrencies();
  const party = sups.data && sups.data.rows.find((s: any) => String(s.id) === String(h.supplier_id));
  const cur = h.currency || (party && party.currency) || CUR;
  const rq = useApi<any>(cur !== CUR ? '/finance/rate?currency=' + cur + '&date=' + h.order_date : null, { deps: [cur, h.order_date] });
  const rate = cur === CUR ? 1 : rq.data ? rq.data.rate : null;
  const [lines, setLines] = useState<DocLine[]>(order.prefill && order.prefill.length ? order.prefill.map((p: any) => newLine({ material_id: p.id, unit: p.unit, quantity: p.suggested_qty, unit_price: Number(p.unit_cost) })) : [newLine({ unit: '' })]);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  useEffect(() => { if (h.tax_rate === '' && settings.data) setH((x: any) => Object.assign({}, x, { tax_rate: settings.data['erp.tax_rate'] || 0 })); }, [settings.data]);
  useEffect(() => {
    if (!order.id) return;
    api<any>('/purchase-orders/' + order.id + '/lines').then((r) => setLines(r.rows.map((l: any) => newLine({ material_id: l.material_id, unit: l.unit, description: l.description || '', quantity: Number(l.quantity), unit_price: Number(l.unit_price) }))));
  }, [order.id]);
  const save = async () => {
    setBusy(true); setErr('');
    try {
      const body = Object.assign({}, h, { lines: lines.map((l) => ({ material_id: l.material_id, description: l.description || null, quantity: l.quantity, unit_price: l.unit_price })) });
      const r = await api<any>(order.id ? '/purchase-orders/' + order.id : '/purchase-orders', { method: order.id ? 'PUT' : 'POST', body });
      toast(order.id ? L('Purchase order saved', '采购订单已保存') : L('Purchase order ' + r.po_no + ' created', '采购订单 ' + r.po_no + ' 已创建'), 'success'); onSaved(r.id); onClose();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const set = (k: string) => (e: any) => setH(Object.assign({}, h, { [k]: e.target.value }));
  return <Modal wide title={order.id ? L('Edit Purchase Order ', '编辑采购订单 ') + order.po_no : L('New Purchase Order', '新建采购订单')} onClose={onClose} footer={<><Btn onClick={onClose}>{L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy} onClick={save}>{L('Save draft', '保存草稿')}</Btn></>}>
    <div className="form-grid">
      <div className="field"><label>{L('Supplier', '供应商')}<span style={{ color: 'var(--critical)' }}> *</span></label><select className="input" value={h.supplier_id} onChange={set('supplier_id')}><option value="">{L('— select —', '— 请选择 —')}</option>{sups.data && sups.data.rows.map((s: any) => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}</select></div>
      <div className="field"><label>{L('VAT rate (%)', '增值税率 (%)')}</label><input className="input" type="number" step="any" min="0" value={h.tax_rate} onChange={set('tax_rate')} /></div>
      <div className="field"><label>{L('Order date', '订单日期')}</label><input className="input" type="date" value={h.order_date} onChange={set('order_date')} /></div>
      {curs.multi && <DocCurrency value={h.currency} onChange={(v) => setH(Object.assign({}, h, { currency: v }))} partyCurrency={party && party.currency} options={curs.options} effective={cur} rate={rate} message={rq.data && rq.data.message} />}
      <div className="field"><label>{L('Expected delivery', '预计到货')}</label><input className="input" type="date" value={h.expected_date} onChange={set('expected_date')} /></div>
      <div className="field full"><label>{L('Notes', '备注')}</label><input className="input" value={h.notes} onChange={set('notes')} /></div>
    </div>
    <h4 style={{ margin: '16px 0 8px' }}>{L('Lines', '明细')}</h4>
    <LinesEditor kind="po" currency={cur} lines={lines} setLines={setLines} taxRate={Number(h.tax_rate) || 0} options={{ materials: mats.data ? mats.data.rows : [] }} />
    {err && <p className="err-text" role="alert">{err}</p>}
  </Modal>;
}

/** Goods receipt: received quantity and lot per open line. Posts stock receipts in Inventory. */
function ReceiveForm({ po, onClose, onSaved }: { po: any; onClose: () => void; onSaved: () => void }) {
  const { L, lang, toast } = useApp();
  const q = useApi<any>('/purchase-orders/' + po.id + '/lines');
  const locs = useApi<any>('/stock-locations?pageSize=200&status=active');
  const [v, setV] = useState<Record<number, { quantity: any; lot_no: string; expiry_date: string; location_id: string }>>({});
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  useEffect(() => { if (q.data) { const o: any = {}; q.data.rows.forEach((l: any) => { o[l.id] = { quantity: Number(l.open_qty) || '', lot_no: '', expiry_date: '', location_id: '' }; }); setV(o); } }, [q.data]);
  const setF = (id: number, k: string, x: any) => setV(Object.assign({}, v, { [id]: Object.assign({}, v[id], { [k]: x }) }));
  const save = async () => {
    setBusy(true); setErr('');
    try {
      const lines = Object.keys(v).map((k) => { const x = v[Number(k)]; return { line_id: Number(k), quantity: Number(x.quantity) || 0, lot_no: x.lot_no || null, expiry_date: x.expiry_date || null, location_id: x.location_id ? Number(x.location_id) : null }; }).filter((l) => l.quantity > 0);
      const r = await api<any>('/purchase-orders/' + po.id + '/receive', { method: 'POST', body: { lines } });
      toast(L(r.lines_posted + ' line(s) received into stock', '已入库 ' + r.lines_posted + ' 行'), 'success'); onSaved(); onClose();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return <Modal wide title={L('Receive Goods — ', '收货 — ') + po.po_no} onClose={onClose} footer={<><Btn onClick={onClose}>{L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy} icon={<PackageCheck size={15} />} onClick={save}>{L('Post receipt', '过账入库')}</Btn></>}>
    <p className="dim" style={{ marginTop: 0, fontSize: 13 }}>{L('Each received line is booked as a stock receipt at the order price, with the supplier and lot for traceability, into the chosen location (or the home location of the material) with the expiry date of the lot. Up to 10% over-delivery is accepted.', '每行收货将按订单单价记为入库，并记录供应商和批号以便追溯，存入所选库位（或物料默认库位），并记录批号有效期。允许最多 10% 的超量交货。')}</p>
    <Async q={q}>{(l) => <Table rows={l.rows} columns={[
      { key: 'material', label: L('Material', '物料'), render: (r: any) => <b>{r.material_code} · {lang === 'zh' && r.material_name_zh ? r.material_name_zh : r.material_name}</b> },
      { key: 'quantity', label: L('Ordered', '订购'), num: true, render: (r: any) => num(r.quantity, 2) + ' ' + r.unit },
      { key: 'received_qty', label: L('Received', '已收'), num: true, render: (r: any) => num(r.received_qty, 2) },
      { key: 'open_qty', label: L('Open', '未收'), num: true, render: (r: any) => <b>{num(r.open_qty, 2)}</b> },
      { key: 'rcv', label: L('Receive now', '本次收货'), render: (r: any) => <input className="input" type="number" min="0" step="any" style={{ width: 110, textAlign: 'right' }} value={v[r.id] ? v[r.id].quantity : ''} onChange={(e) => setV(Object.assign({}, v, { [r.id]: Object.assign({}, v[r.id], { quantity: e.target.value }) }))} aria-label={L('Receive now', '本次收货')} /> },
      { key: 'lot', label: L('Lot no.', '批号'), render: (r: any) => <input className="input" style={{ width: 120 }} value={v[r.id] ? v[r.id].lot_no : ''} onChange={(e) => setF(r.id, 'lot_no', e.target.value)} aria-label={L('Lot no.', '批号')} /> },
      { key: 'exp', label: L('Expiry', '有效期'), render: (r: any) => <input className="input" type="date" style={{ width: 150 }} value={v[r.id] ? v[r.id].expiry_date : ''} onChange={(e) => setF(r.id, 'expiry_date', e.target.value)} aria-label={L('Expiry', '有效期')} /> },
      { key: 'loc', label: L('Into', '入库位'), render: (r: any) => <Select value={v[r.id] ? v[r.id].location_id : ''} onChange={(x) => setF(r.id, 'location_id', x)} ariaLabel={L('Into', '入库位')} options={[{ value: '', label: L('Home location', '默认库位') }].concat((locs.data ? locs.data.rows : []).map((l: any) => ({ value: String(l.id), label: l.code })))} /> }
    ]} />}</Async>
    {err && <p className="err-text" role="alert">{err}</p>}
  </Modal>;
}

function PoDetail({ id, onClose, onChanged, onEdit }: { id: number; onClose: () => void; onChanged: () => void; onEdit: (o: any) => void }) {
  const { L, lang, can } = useApp();
  const q = useApi<any>('/purchase-orders/' + id);
  const lines = useApi<any>('/purchase-orders/' + id + '/lines');
  const grs = useApi<any>('/goods-receipts?pageSize=100&purchase_order_id=' + id);
  const { busy, run } = useAction();
  const [ask, setAsk] = useState<null | 'cancel' | 'delete' | 'bill'>(null); const [recv, setRecv] = useState(false);
  const w = can('purchasing:write');
  const after = () => { q.reload(true); lines.reload(true); grs.reload(true); onChanged(); };
  return <Async q={q}>{(o) => <Modal wide title={<span className="row">{L('Purchase Order', '采购订单')} {o.po_no} <Pill status={o.status} /></span>} onClose={onClose} footer={<>
    {w && (o.status === 'draft' || o.status === 'cancelled') && <Btn icon={<Trash2 size={15} />} onClick={() => setAsk('delete')}>{L('Delete', '删除')}</Btn>}
    {w && o.status === 'draft' && <Btn icon={<Pencil size={15} />} onClick={() => onEdit(o)}>{L('Edit', '编辑')}</Btn>}
    {w && (o.status === 'draft' || o.status === 'ordered') && <Btn icon={<XCircle size={15} />} onClick={() => setAsk('cancel')}>{L('Cancel order', '取消订单')}</Btn>}
    {w && o.status === 'draft' && <Btn kind="primary" icon={<Send size={15} />} busy={busy === 'send'} onClick={async () => { if (await run('send', '/purchase-orders/' + id + '/send', {}, L('Order sent to supplier', '订单已发送给供应商'))) after(); }}>{L('Mark as ordered', '标记为已下单')}</Btn>}
    {w && can('inventory:write') && (o.status === 'ordered' || o.status === 'partial') && <Btn kind="primary" icon={<PackageCheck size={15} />} onClick={() => setRecv(true)}>{L('Receive goods', '收货')}</Btn>}
    {w && (o.status === 'partial' || o.status === 'received') && !o.inv_no && <Btn kind={o.status === 'received' ? 'primary' : 'default'} icon={<Receipt size={15} />} onClick={() => setAsk('bill')}>{L('Enter supplier bill', '录入供应商账单')}</Btn>}
  </>}>
    <div className="grid" style={{ gridTemplateColumns: 'repeat(4, minmax(0,1fr))', gap: 10, marginBottom: 12 }}>
      <div><div className="dim">{L('Supplier', '供应商')}</div><b>{o.supplier_name}</b></div>
      <div><div className="dim">{L('Order date', '订单日期')}</div>{d(o.order_date)}</div>
      <div><div className="dim">{L('Expected', '预计到货')}</div><span className={o.status === 'ordered' && o.expected_date && d(o.expected_date) < today() ? 'down' : ''}>{d(o.expected_date)}</span></div>
      <div><div className="dim">{L('Supplier bill', '供应商账单')}</div>{o.inv_no || '—'}</div>
      <div style={{ gridColumn: 'span 2' }}><div className="dim">{L('Received', '收货进度')}</div><div className="row"><div style={{ flex: 1 }}><Bar value={Number(o.received_pct) || 0} /></div>{num(o.received_pct)}%</div></div>
      <div style={{ gridColumn: 'span 2' }}><div className="dim">{L('Notes', '备注')}</div>{o.notes || '—'}</div>
    </div>
    <Async q={lines}>{(l) => <Table rows={l.rows} columns={[
      { key: 'material', label: L('Material', '物料'), render: (r: any) => <b>{r.material_code} · {lang === 'zh' && r.material_name_zh ? r.material_name_zh : r.material_name}</b> },
      { key: 'description', label: L('Description', '描述') },
      { key: 'quantity', label: L('Qty', '数量'), num: true, render: (r: any) => num(r.quantity, 2) + ' ' + r.unit },
      { key: 'received_qty', label: L('Received', '已收'), num: true, render: (r: any) => num(r.received_qty, 2) },
      { key: 'unit_price', label: L('Unit price', '单价'), num: true, render: (r: any) => money(r.unit_price) },
      { key: 'amount', label: L('Amount', '金额'), num: true, render: (r: any) => <b>{money(r.amount)}</b> }
    ]} />}</Async>
    <div className="row mt" style={{ justifyContent: 'flex-end', gap: 16 }}><span className="dim">{L('Subtotal', '小计')} <b>{money(o.subtotal)}</b></span><span className="dim">{L('Tax', '税额')} <b>{money(o.tax_amount)}</b></span><span>{L('Total', '合计')} <b style={{ fontSize: 17 }}>{money(o.total)} {o.currency || CUR}</b>{o.currency && o.currency !== CUR && <span className="dim" style={{ fontSize: 12 }}> · {L('rate', '汇率')} {Number(o.fx_rate)} ≈ {money(Number(o.total) * Number(o.fx_rate))} {CUR}</span>}</span></div>
    <Async q={grs}>{(g) => g.rows.length > 0 && <><h4 style={{ margin: '16px 0 8px' }}>{L('Goods receipts', '收货记录')}</h4><Table rows={g.rows} columns={[
      { key: 'gr_no', label: L('Receipt', '收货单'), render: (r: any) => <b>{r.gr_no}</b> }, { key: 'received_at', label: L('Time', '时间'), render: (r: any) => dt(r.received_at) },
      { key: 'material', label: L('Material', '物料'), render: (r: any) => r.material_code + ' · ' + (lang === 'zh' && r.material_name_zh ? r.material_name_zh : r.material_name) },
      { key: 'quantity', label: L('Qty', '数量'), num: true, render: (r: any) => num(r.quantity, 2) + ' ' + r.unit }, { key: 'lot_no', label: L('Lot', '批号') }, { key: 'username', label: L('User', '用户') }
    ]} /></>}</Async>
    {recv && <ReceiveForm po={o} onClose={() => setRecv(false)} onSaved={after} />}
    {ask === 'bill' && <Confirm title={L('Enter supplier bill', '录入供应商账单')} message={L('Create a payable for the received value of ' + o.po_no + ' (received quantities × order prices, plus tax)?', '按 ' + o.po_no + ' 的已收货价值（已收数量 × 订单单价，含税）生成应付账款？')} confirmLabel={L('Create bill', '生成账单')} onConfirm={async () => { await api('/purchase-orders/' + id + '/bill', { method: 'POST', body: {} }); after(); }} onClose={() => setAsk(null)} />}
    {ask === 'cancel' && <Confirm danger title={L('Cancel order', '取消订单')} message={L('Cancel purchase order ' + o.po_no + '?', '取消采购订单 ' + o.po_no + '？')} confirmLabel={L('Cancel order', '取消订单')} onConfirm={async () => { await api('/purchase-orders/' + id + '/cancel', { method: 'POST' }); after(); }} onClose={() => setAsk(null)} />}
    {ask === 'delete' && <Confirm danger title={L('Delete order', '删除订单')} message={L('Delete purchase order ' + o.po_no + ' permanently?', '永久删除采购订单 ' + o.po_no + '？')} confirmLabel={L('Delete', '删除')} onConfirm={async () => { await api('/purchase-orders/' + id, { method: 'DELETE' }); onChanged(); onClose(); }} onClose={() => setAsk(null)} />}
  </Modal>}</Async>;
}

export default function Purchasing() {
  const { L, lang, can, toast } = useApp();
  const [tab, setTab] = useState('orders');
  const [status, setStatus] = useState('all'); const [search, setSearch] = useState(''); const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<number | null>(null); const [edit, setEdit] = useState<any>(null);
  const [tick, setTick] = useState(0);
  const stats = useApi<any>('/purchasing/stats', { refreshMs: 60000, deps: [tick] });
  const orders = useApi<any>(tab === 'orders' ? '/purchase-orders?pageSize=15&page=' + page + '&status=' + status + '&search=' + encodeURIComponent(search) : null, { deps: [tick] });
  const sugg = useApi<any>(tab === 'reorder' ? '/purchasing/suggestions' : null, { deps: [tick] });
  const grs = useApi<any>(tab === 'receipts' ? '/goods-receipts?pageSize=20&page=' + page + '&search=' + encodeURIComponent(search) : null, { deps: [tick] });
  const w = can('purchasing:write');
  const changed = () => setTick((t) => t + 1);
  const [drafting, setDrafting] = useState(false);
  const autoDraft = async () => {
    setDrafting(true);
    try {
      const r = await api<any>('/purchasing/auto-drafts', { method: 'POST', body: {} });
      toast(r.created.length ? L('Draft purchase orders created: ', '已生成采购草稿：') + r.created.map((x: any) => x.po_no + ' · ' + x.supplier_name).join(', ') + (r.no_supplier && r.no_supplier.length ? L('; no supplier for ', '；无供应商：') + r.no_supplier.map((x: any) => x.code || x).join(', ') : '') : L('No production shortfall needs a new draft', '无需为生产缺口新建草稿'), r.created.length ? 'success' : 'info');
      changed();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setDrafting(false); }
  };
  const nm = (r: any) => lang === 'zh' && r.name_zh ? r.name_zh : r.name;

  return (
    <>
      <div className="page-head"><h1 className="page-title">{L('Purchasing', '采购管理')}</h1><div className="spacer" />
        {w && <Btn kind="accent" icon={<Plus size={16} />} onClick={() => setEdit({})}>{L('New Purchase Order', '新建采购订单')}</Btn>}
      </div>
      <Async q={stats}>{(s) => <div className="kpis">
        <Kpi icon={<Wallet size={24} />} color="var(--s2)" label={L('Ordered This Month', '本月采购额')} value={num(s.month_spend)} unit={CUR} />
        <Kpi icon={<ClipboardList size={24} />} color="var(--info)" label={L('Open Orders', '未完成订单')} value={s.open_orders} />
        <Kpi icon={<Truck size={24} />} color="var(--warning)" label={L('Awaiting Delivery', '待到货')} value={s.to_receive} sub={<span className={s.late ? 'down' : 'muted'}>{s.late} {L('late', '逾期')}</span>} />
        <Kpi icon={<FileText size={24} />} color="var(--serious)" label={L('Payables', '应付账款')} value={num(s.open_ap)} unit={CUR} sub={<span className={s.overdue_ap > 0 ? 'down' : 'muted'}>{L('Overdue', '逾期')} {num(s.overdue_ap)}</span>} />
        <Kpi icon={<AlertTriangle size={24} />} color="var(--critical)" label={L('Below Minimum Stock', '低于最低库存')} value={s.low_stock} />
        <Kpi icon={<Receipt size={24} />} color="var(--s5)" label={L('Received, Not Billed', '已收货未开账单')} value={s.to_bill} />
      </div>}</Async>
      <Tabs value={tab} onChange={(k) => { setTab(k); setSearch(''); setPage(1); }} tabs={[{ key: 'orders', label: L('Purchase Orders', '采购订单') }, { key: 'reorder', label: L('Reorder Suggestions', '补货建议') }, { key: 'requisitions', label: L('Requisitions', '采购申请') }, { key: 'receipts', label: L('Goods Receipts', '收货记录') }].concat(can('finance:read') ? [{ key: 'ap', label: L('Payables', '应付账款') }] : [])} />

      {tab === 'orders' && <div className="grid" style={{ gridTemplateColumns: 'minmax(0,2.3fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={L('Purchase Orders', '采购订单')} right={<><Select value={status} onChange={(v) => { setStatus(v); setPage(1); }} options={[{ value: 'all', label: L('All Statuses', '全部状态') }].concat(STATUSES.map((x) => ({ value: x, label: x })))} /><SearchBox value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder={L('Search order or supplier…', '搜索订单或供应商…')} /></>}>
          <Async q={orders}>{(o) => <>
            <Table rows={o.rows} onRowClick={(r: any) => setDetail(r.id)} empty={L('No purchase orders', '暂无采购订单')} columns={[
              { key: 'po_no', label: L('Order', '订单号'), render: (r: any) => <b>{r.po_no}</b> }, { key: 'supplier_name', label: L('Supplier', '供应商') },
              { key: 'order_date', label: L('Date', '日期'), render: (r: any) => d(r.order_date) },
              { key: 'expected_date', label: L('Expected', '预计到货'), render: (r: any) => <span className={r.status === 'ordered' && r.expected_date && d(r.expected_date) < today() ? 'down' : ''}>{d(r.expected_date)}</span> },
              { key: 'received_pct', label: L('Received', '收货'), render: (r: any) => <div className="row" style={{ gap: 6, minWidth: 90 }}><div style={{ flex: 1 }}><Bar value={Number(r.received_pct) || 0} /></div><span className="dim" style={{ fontSize: 12 }}>{num(r.received_pct)}%</span></div> },
              { key: 'total', label: L('Total', '合计') + ' (' + CUR + ')', num: true, render: (r: any) => <Amt v={r.total} c={r.currency} strong /> },
              { key: 'inv_no', label: L('Bill', '账单'), render: (r: any) => r.inv_no || '—' },
              { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> }
            ]} />
            <Pager page={o.page} pageSize={o.pageSize} total={o.total} onPage={setPage} />
          </>}</Async>
        </Panel>
        <Panel title={L('Spend by Supplier (12 months)', '供应商采购额（12个月）')}>
          <Async q={stats}>{(s) => <RankBars color="var(--s2)" rows={s.by_supplier.map((x: any) => ({ label: x.name, value: Number(x.spend) }))} />}</Async>
        </Panel>
      </div>}

      {tab === 'reorder' && <Panel title={L('Reorder Suggestions: Production Demand and Minimum Stock', '补货建议：生产需求与最低库存')} right={<span className="row" style={{ gap: 10 }}><span className="dim" style={{ fontSize: 12.5 }}>{L('Suggested = production demand + 2 × minimum − stock − on order', '建议数量 = 生产需求 + 2 × 最低库存 − 当前库存 − 在途数量')}</span>{w && <Btn size="sm" icon={<Wand2 size={14} />} busy={drafting} onClick={autoDraft} title={L('One draft purchase order per supplier for materials short for production; skips materials already on a draft', '按供应商为生产缺料生成采购草稿；已在草稿中的物料不会重复')}>{L('Auto-draft for shortfalls', '为缺料自动生成草稿')}</Btn>}</span>}>
        <Async q={sugg}>{(sg) => <Table rows={sg.rows} empty={L('Stock covers production demand and minimum stock for every material', '所有物料库存均满足生产需求与最低库存')} columns={[
          { key: 'code', label: L('Code', '编码') }, { key: 'name', label: L('Material', '物料'), render: (r: any) => <b>{nm(r)}</b> },
          { key: 'current_stock', label: L('Stock', '库存'), num: true, render: (r: any) => <span className={Number(r.current_stock) < Number(r.min_stock) ? 'down' : ''}>{num(r.current_stock, 2)} {r.unit}</span> },
          { key: 'min_stock', label: L('Min', '最低'), num: true, render: (r: any) => num(r.min_stock) },
          { key: 'production_demand', label: L('Production demand', '生产需求'), num: true, render: (r: any) => r.production_demand ? <span title={r.for_orders.join(', ')}>{num(r.production_demand, 2)}</span> : '—' },
          { key: 'on_order', label: L('On order', '在途'), num: true, render: (r: any) => num(r.on_order, 2) },
          { key: 'reason', label: L('Reason', '原因'), render: (r: any) => <span title={r.for_orders.join(', ')}><Pill status={r.reason} /></span> },
          { key: 'suggested_qty', label: L('Suggested', '建议采购'), num: true, render: (r: any) => <b>{num(r.suggested_qty)}</b> },
          { key: 'supplier_name', label: L('Usual supplier', '常用供应商'), render: (r: any) => r.supplier_name || '—' },
          { key: 'value', label: L('Est. value', '预估金额'), num: true, render: (r: any) => money(r.suggested_qty * r.unit_cost) },
          { key: 'a', label: '', render: (r: any) => w && r.suggested_qty > 0 && <Btn size="sm" icon={<ShoppingBasket size={14} />} title={L('Draft a purchase order with every suggestion for this supplier', '为该供应商的全部建议物料生成采购订单草稿')} onClick={() => setEdit({ supplier_id: r.supplier_id || '', prefill: sg.rows.filter((x: any) => x.suggested_qty > 0 && (r.supplier_id ? x.supplier_id === r.supplier_id : x.id === r.id)) })}>{L('Order', '下单')}</Btn> }
        ]} />}</Async>
      </Panel>}

      {tab === 'receipts' && <Panel title={L('Goods Receipts', '收货记录')} right={<SearchBox value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder={L('Search receipt, order, lot…', '搜索收货单、订单、批号…')} />}>
        <Async q={grs}>{(g) => <>
          <Table rows={g.rows} empty={L('No goods receipts', '暂无收货记录')} columns={[
            { key: 'gr_no', label: L('Receipt', '收货单'), render: (r: any) => <b>{r.gr_no}</b> }, { key: 'received_at', label: L('Time', '时间'), render: (r: any) => dt(r.received_at) },
            { key: 'po_no', label: L('Order', '订单'), render: (r: any) => <a href="#" onClick={(e) => { e.preventDefault(); setDetail(r.purchase_order_id); }}>{r.po_no}</a> }, { key: 'supplier_name', label: L('Supplier', '供应商') },
            { key: 'material', label: L('Material', '物料'), render: (r: any) => r.material_code + ' · ' + (lang === 'zh' && r.material_name_zh ? r.material_name_zh : r.material_name) },
            { key: 'quantity', label: L('Qty', '数量'), num: true, render: (r: any) => num(r.quantity, 2) + ' ' + r.unit },
            { key: 'unit_cost', label: L('Unit cost', '单价'), num: true, render: (r: any) => money(r.unit_cost) }, { key: 'lot_no', label: L('Lot', '批号') }, { key: 'username', label: L('User', '用户') }
          ]} />
          <Pager page={g.page} pageSize={g.pageSize} total={g.total} onPage={setPage} />
        </>}</Async>
      </Panel>}

      {tab === 'requisitions' && <RequisitionsTab />}
      {tab === 'ap' && <Panel title={L('Supplier Bills', '供应商账单')}><InvoiceList kind="ap" canWrite={can('finance:write')} onChanged={changed} refreshKey={tick} /></Panel>}

      {detail !== null && <PoDetail id={detail} onClose={() => setDetail(null)} onChanged={changed} onEdit={(o) => { setDetail(null); setEdit(o); }} />}
      {edit && <PoEditor order={edit} onClose={() => setEdit(null)} onSaved={(id) => { changed(); setDetail(id); }} />}
    </>
  );
}
