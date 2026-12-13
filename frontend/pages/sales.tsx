import React, { useEffect, useState } from 'react';
import { Plus, Pencil, ShoppingCart, ClipboardList, Truck, FileText, Wallet, Users, CheckCircle2, XCircle, Trash2, Receipt } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, d, dt, today, addDays } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, SearchBox, Select, Pager, Tabs, Modal, Confirm } from '../components/ui';
import { Donut, SERIES, OTHER } from '../components/charts';
import { ResourceForm, FieldDef } from '../components/ResourceForm';
import { money, CUR, useAction, LinesEditor, DocLine, newLine, InvoiceList, RankBars } from '../components/erp';

const STATUSES = ['draft', 'confirmed', 'delivered', 'invoiced', 'cancelled'];

/** Create or edit a draft sales order. */
function OrderEditor({ order, onClose, onSaved }: { order: any; onClose: () => void; onSaved: (id: number) => void }) {
  const { L, lang, toast } = useApp();
  const custs = useApi<any>('/customers?pageSize=500&status=active');
  const batches = useApi<any>('/sales/available-batches');
  const crops = useApi<any>('/crops?pageSize=200');
  const settings = useApi<any>('/settings');
  const [h, setH] = useState<any>({ customer_id: order.customer_id || '', order_date: d(order.order_date || today()), delivery_date: order.delivery_date ? d(order.delivery_date) : addDays(today(), 3), tax_rate: order.tax_rate === undefined ? '' : order.tax_rate, notes: order.notes || '' });
  const [lines, setLines] = useState<DocLine[]>([newLine()]);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  useEffect(() => { if (h.tax_rate === '' && settings.data) setH((x: any) => Object.assign({}, x, { tax_rate: settings.data['erp.tax_rate'] || 0 })); }, [settings.data]);
  useEffect(() => {
    if (!order.id) return;
    api<any>('/sales-orders/' + order.id + '/lines').then((r) => setLines(r.rows.map((l: any) => newLine({ batch_id: l.batch_id, crop_id: l.crop_id, description: l.description, quantity: Number(l.quantity), unit: l.unit, unit_price: Number(l.unit_price) }))));
  }, [order.id]);
  const avail = batches.data ? batches.data.rows : [];
  const save = async () => {
    setBusy(true); setErr('');
    try {
      const body = Object.assign({}, h, { lines: lines.map((l) => ({ batch_id: l.batch_id || null, crop_id: l.crop_id || null, description: l.description, quantity: l.quantity, unit: l.unit, unit_price: l.unit_price })) });
      const r = await api<any>(order.id ? '/sales-orders/' + order.id : '/sales-orders', { method: order.id ? 'PUT' : 'POST', body });
      toast(order.id ? L('Order saved', '订单已保存') : L('Order ' + r.so_no + ' created', '订单 ' + r.so_no + ' 已创建'), 'success'); onSaved(r.id); onClose();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const set = (k: string) => (e: any) => setH(Object.assign({}, h, { [k]: e.target.value }));
  return <Modal wide title={order.id ? L('Edit Sales Order ', '编辑销售订单 ') + order.so_no : L('New Sales Order', '新建销售订单')} onClose={onClose} footer={<><Btn onClick={onClose}>{L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy} onClick={save}>{L('Save draft', '保存草稿')}</Btn></>}>
    <div className="form-grid">
      <div className="field"><label>{L('Customer', '客户')}<span style={{ color: 'var(--critical)' }}> *</span></label><select className="input" value={h.customer_id} onChange={set('customer_id')}><option value="">{L('— select —', '— 请选择 —')}</option>{custs.data && custs.data.rows.map((c: any) => <option key={c.id} value={c.id}>{c.code} · {lang === 'zh' && c.name_zh ? c.name_zh : c.name}</option>)}</select></div>
      <div className="field"><label>{L('VAT rate (%)', '增值税率 (%)')}</label><input className="input" type="number" step="any" min="0" value={h.tax_rate} onChange={set('tax_rate')} /></div>
      <div className="field"><label>{L('Order date', '订单日期')}</label><input className="input" type="date" value={h.order_date} onChange={set('order_date')} /></div>
      <div className="field"><label>{L('Requested delivery', '要求交货日期')}</label><input className="input" type="date" value={h.delivery_date} onChange={set('delivery_date')} /></div>
      <div className="field full"><label>{L('Notes', '备注')}</label><input className="input" value={h.notes} onChange={set('notes')} /></div>
    </div>
    <h4 style={{ margin: '16px 0 8px' }}>{L('Lines', '明细')}</h4>
    <p className="dim" style={{ margin: '0 0 8px', fontSize: 12.5 }}>{L('Pick a harvested batch to sell traced produce: delivery records the customer on the batch for forward traceability.', '选择已采收批次以销售可追溯产品：交货时会在批次上记录客户，实现正向追溯。')}</p>
    <LinesEditor kind="so" lines={lines} setLines={setLines} taxRate={Number(h.tax_rate) || 0} options={{ batches: avail, crops: crops.data ? crops.data.rows : [] }} />
    {err && <p className="err-text" role="alert">{err}</p>}
  </Modal>;
}

/** Order detail with the actions allowed in its status. */
function OrderDetail({ id, onClose, onChanged, onEdit }: { id: number; onClose: () => void; onChanged: () => void; onEdit: (o: any) => void }) {
  const { L, lang, can, toast } = useApp();
  const q = useApi<any>('/sales-orders/' + id);
  const lines = useApi<any>('/sales-orders/' + id + '/lines');
  const { busy, run } = useAction();
  const [ask, setAsk] = useState<null | 'cancel' | 'delete' | 'credit'>(null); const [creditMsg, setCreditMsg] = useState('');
  const w = can('sales:write');
  const after = () => { q.reload(true); onChanged(); };
  const act = async (a: string, msg: string, body?: any) => { if (await run(a, '/sales-orders/' + id + '/' + a, body, msg)) after(); };
  const confirm = async () => {
    try { await api('/sales-orders/' + id + '/confirm', { method: 'POST', body: {} }); toast(L('Order confirmed', '订单已确认'), 'success'); after(); }
    catch (e) { const m = (e as Error).message; if (/credit limit/i.test(m)) { setCreditMsg(m); setAsk('credit'); } else toast(m, 'error'); }
  };
  return <Async q={q}>{(o) => <Modal wide title={<span className="row">{L('Sales Order', '销售订单')} {o.so_no} <Pill status={o.status} /></span>} onClose={onClose} footer={<>
    {w && o.status === 'draft' && <><Btn icon={<Trash2 size={15} />} onClick={() => setAsk('delete')}>{L('Delete', '删除')}</Btn><Btn icon={<Pencil size={15} />} onClick={() => onEdit(o)}>{L('Edit', '编辑')}</Btn></>}
    {w && (o.status === 'draft' || o.status === 'confirmed') && <Btn icon={<XCircle size={15} />} onClick={() => setAsk('cancel')}>{L('Cancel order', '取消订单')}</Btn>}
    {w && o.status === 'cancelled' && <Btn icon={<Trash2 size={15} />} onClick={() => setAsk('delete')}>{L('Delete', '删除')}</Btn>}
    {w && o.status === 'draft' && <Btn kind="primary" icon={<CheckCircle2 size={15} />} busy={busy === 'confirm'} onClick={confirm}>{L('Confirm order', '确认订单')}</Btn>}
    {w && o.status === 'confirmed' && <Btn kind="primary" icon={<Truck size={15} />} busy={busy === 'deliver'} onClick={() => act('deliver', L('Delivered', '已交货'))}>{L('Deliver', '交货')}</Btn>}
    {w && (o.status === 'confirmed' || o.status === 'delivered') && <Btn kind={o.status === 'delivered' ? 'primary' : 'default'} icon={<Receipt size={15} />} busy={busy === 'invoice'} onClick={() => act('invoice', L('Invoice created', '发票已生成'))}>{L('Create invoice', '开具发票')}</Btn>}
  </>}>
    <div className="grid" style={{ gridTemplateColumns: 'repeat(4, minmax(0,1fr))', gap: 10, marginBottom: 12 }}>
      <div><div className="dim">{L('Customer', '客户')}</div><b>{lang === 'zh' && o.customer_name_zh ? o.customer_name_zh : o.customer_name}</b></div>
      <div><div className="dim">{L('Order date', '订单日期')}</div>{d(o.order_date)}</div>
      <div><div className="dim">{L('Requested delivery', '要求交货')}</div>{d(o.delivery_date)}</div>
      <div><div className="dim">{L('Delivered', '交货时间')}</div>{dt(o.delivered_at)}</div>
      <div><div className="dim">{L('Invoice', '发票')}</div>{o.inv_no || '—'}</div>
      <div><div className="dim">{L('VAT rate', '税率')}</div>{num(o.tax_rate, 1)}%</div>
      <div style={{ gridColumn: 'span 2' }}><div className="dim">{L('Notes', '备注')}</div>{o.notes || '—'}</div>
    </div>
    <Async q={lines}>{(l) => <Table rows={l.rows} columns={[
      { key: 'batch_no', label: L('Batch', '批次'), render: (r: any) => r.batch_no ? <b>{r.batch_no}</b> : '—' },
      { key: 'crop', label: L('Crop', '作物'), render: (r: any) => (lang === 'zh' && r.crop_name_zh ? r.crop_name_zh : r.crop_name) || '—' },
      { key: 'description', label: L('Description', '描述') },
      { key: 'quantity', label: L('Qty', '数量'), num: true, render: (r: any) => num(r.quantity, 2) + ' ' + r.unit },
      { key: 'unit_price', label: L('Unit price', '单价'), num: true, render: (r: any) => money(r.unit_price) },
      { key: 'amount', label: L('Amount', '金额'), num: true, render: (r: any) => <b>{money(r.amount)}</b> }
    ]} />}</Async>
    <div className="row mt" style={{ justifyContent: 'flex-end', gap: 16 }}><span className="dim">{L('Subtotal', '小计')} <b>{money(o.subtotal)}</b></span><span className="dim">{L('Tax', '税额')} <b>{money(o.tax_amount)}</b></span><span>{L('Total', '合计')} <b style={{ fontSize: 17 }}>{money(o.total)} {CUR}</b></span></div>
    {ask === 'credit' && <Confirm title={L('Credit limit exceeded', '超出信用额度')} message={<><p style={{ marginTop: 0 }}>{creditMsg}</p><p>{L('Confirm the order anyway? The override is recorded in the audit log.', '仍要确认订单？此次越权操作将记录在审计日志中。')}</p></>} confirmLabel={L('Confirm anyway', '仍然确认')}
      onConfirm={async () => { await api('/sales-orders/' + id + '/confirm', { method: 'POST', body: { override_credit: true } }); after(); }} onClose={() => setAsk(null)} />}
    {ask === 'cancel' && <Confirm danger title={L('Cancel order', '取消订单')} message={L('Cancel order ' + o.so_no + '?', '取消订单 ' + o.so_no + '？')} confirmLabel={L('Cancel order', '取消订单')} onConfirm={async () => { await api('/sales-orders/' + id + '/cancel', { method: 'POST' }); after(); }} onClose={() => setAsk(null)} />}
    {ask === 'delete' && <Confirm danger title={L('Delete order', '删除订单')} message={L('Delete order ' + o.so_no + ' permanently?', '永久删除订单 ' + o.so_no + '？')} confirmLabel={L('Delete', '删除')} onConfirm={async () => { await api('/sales-orders/' + id, { method: 'DELETE' }); onChanged(); onClose(); }} onClose={() => setAsk(null)} />}
  </Modal>}</Async>;
}

export default function Sales() {
  const { L, lang, can } = useApp();
  const [tab, setTab] = useState('orders');
  const [status, setStatus] = useState('all'); const [search, setSearch] = useState(''); const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<number | null>(null); const [edit, setEdit] = useState<any>(null); const [cust, setCust] = useState<any>(null);
  const [tick, setTick] = useState(0);
  const stats = useApi<any>('/sales/stats', { refreshMs: 60000, deps: [tick] });
  const orders = useApi<any>(tab === 'orders' ? '/sales-orders?pageSize=15&page=' + page + '&status=' + status + '&search=' + encodeURIComponent(search) : null, { deps: [tick] });
  const custs = useApi<any>(tab === 'customers' ? '/customers?pageSize=200&search=' + encodeURIComponent(search) : null, { deps: [tick] });
  const w = can('sales:write');
  const changed = () => setTick((t) => t + 1);
  const nm = (r: any) => lang === 'zh' && r.name_zh ? r.name_zh : r.name;

  const custFields: FieldDef[] = [
    { name: 'code', label: L('Code', '编码'), required: true }, { name: 'customer_type', label: L('Type', '类型'), type: 'select', options: [['wholesale', L('Wholesale', '批发')], ['retail', L('Retail', '零售')], ['farm', L('Farm / cooperative', '农场/合作社')], ['restaurant', L('Restaurant', '餐饮')], ['export', L('Export', '出口')], ['other', L('Other', '其他')]].map((x) => ({ value: x[0], label: x[1] })) },
    { name: 'name', label: L('Name (EN)', '名称（英文）'), required: true }, { name: 'name_zh', label: L('Name (ZH)', '名称（中文）') },
    { name: 'contact', label: L('Contact', '联系人') }, { name: 'phone', label: L('Phone', '电话') }, { name: 'email', label: L('Email', '邮箱') }, { name: 'country', label: L('Country', '国家') },
    { name: 'address', label: L('Address', '地址'), full: true },
    { name: 'credit_limit', label: L('Credit limit', '信用额度') + ' (' + CUR + ')', type: 'number', hint: L('0 = no limit. Open invoices plus confirmed orders may not exceed it.', '0 = 不限。未结发票与已确认订单之和不得超过该额度。') },
    { name: 'payment_terms_days', label: L('Payment terms (days)', '付款期限（天）'), type: 'number' },
    { name: 'status', label: L('Status', '状态'), type: 'select', options: [{ value: 'active', label: L('Active', '启用') }, { value: 'inactive', label: L('Inactive', '停用') }] }
  ];

  return (
    <>
      <div className="page-head"><h1 className="page-title">{L('Sales & Customers', '销售与客户')}</h1><div className="spacer" />
        {w && tab !== 'customers' && <Btn kind="accent" icon={<Plus size={16} />} onClick={() => setEdit({})}>{L('New Sales Order', '新建销售订单')}</Btn>}
        {w && tab === 'customers' && <Btn kind="accent" icon={<Plus size={16} />} onClick={() => setCust({ status: 'active', customer_type: 'wholesale', payment_terms_days: 30, credit_limit: 0 })}>{L('Add Customer', '新增客户')}</Btn>}
      </div>
      <Async q={stats}>{(s) => <div className="kpis">
        <Kpi icon={<Wallet size={24} />} color="var(--good)" label={L('Revenue This Month', '本月收入')} value={num(s.month_revenue)} unit={CUR} title={L('Invoiced, excluding tax', '已开票，不含税')} />
        <Kpi icon={<ShoppingCart size={24} />} color="var(--s2)" label={L('Orders This Month', '本月订单额')} value={num(s.month_orders)} unit={CUR} />
        <Kpi icon={<ClipboardList size={24} />} color="var(--info)" label={L('Open Orders', '未完成订单')} value={s.open_orders} />
        <Kpi icon={<Truck size={24} />} color="var(--warning)" label={L('To Deliver / Invoice', '待交货 / 待开票')} value={s.to_deliver + ' / ' + s.to_invoice} />
        <Kpi icon={<FileText size={24} />} color="var(--serious)" label={L('Receivables', '应收账款')} value={num(s.open_ar)} unit={CUR} sub={<span className={s.overdue_ar > 0 ? 'down' : 'muted'}>{L('Overdue', '逾期')} {num(s.overdue_ar)}</span>} />
        <Kpi icon={<Users size={24} />} color="var(--s5)" label={L('Active Customers', '活跃客户')} value={s.customers} />
      </div>}</Async>
      <Tabs value={tab} onChange={(k) => { setTab(k); setSearch(''); setPage(1); }} tabs={[{ key: 'orders', label: L('Sales Orders', '销售订单') }, { key: 'customers', label: L('Customers', '客户') }].concat(can('finance:read') ? [{ key: 'ar', label: L('Receivables', '应收账款') }] : [])} />

      {tab === 'orders' && <div className="grid" style={{ gridTemplateColumns: 'minmax(0,2.3fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={L('Sales Orders', '销售订单')} right={<><Select value={status} onChange={(v) => { setStatus(v); setPage(1); }} options={[{ value: 'all', label: L('All Statuses', '全部状态') }].concat(STATUSES.map((x) => ({ value: x, label: x })))} /><SearchBox value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder={L('Search order or customer…', '搜索订单或客户…')} /></>}>
          <Async q={orders}>{(o) => <>
            <Table rows={o.rows} onRowClick={(r: any) => setDetail(r.id)} empty={L('No sales orders', '暂无销售订单')} columns={[
              { key: 'so_no', label: L('Order', '订单号'), render: (r: any) => <b>{r.so_no}</b> },
              { key: 'customer', label: L('Customer', '客户'), render: (r: any) => lang === 'zh' && r.customer_name_zh ? r.customer_name_zh : r.customer_name },
              { key: 'order_date', label: L('Date', '日期'), render: (r: any) => d(r.order_date) }, { key: 'delivery_date', label: L('Delivery', '交货'), render: (r: any) => d(r.delivery_date) },
              { key: 'line_count', label: L('Lines', '行数'), num: true },
              { key: 'total', label: L('Total', '合计') + ' (' + CUR + ')', num: true, render: (r: any) => <b>{money(r.total)}</b> },
              { key: 'inv_no', label: L('Invoice', '发票'), render: (r: any) => r.inv_no || '—' },
              { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> }
            ]} />
            <Pager page={o.page} pageSize={o.pageSize} total={o.total} onPage={setPage} />
          </>}</Async>
        </Panel>
        <div className="grid">
          <Panel title={L('Revenue by Crop (12 months)', '按作物收入（12个月）')}>
            <Async q={stats}>{(s) => { const rows = s.by_crop.filter((c: any) => Number(c.revenue) > 0); const top = rows.slice(0, 6); const other = rows.slice(6).reduce((a: number, c: any) => a + Number(c.revenue), 0); const total = rows.reduce((a: number, c: any) => a + Number(c.revenue), 0);
              return <Donut data={top.map((c: any, i: number) => ({ label: lang === 'zh' && c.name_zh ? c.name_zh : c.name, value: Number(c.revenue), color: SERIES[i], display: money(c.revenue) })).concat(other ? [{ label: L('Other', '其他'), value: other, color: OTHER, display: money(other) }] : [])} center={num(total / 1000, 0) + 'k'} sub={CUR} size={160} />; }}</Async>
          </Panel>
          <Panel title={L('Top Customers (12 months)', '主要客户（12个月）')}>
            <Async q={stats}>{(s) => <RankBars color="var(--s1)" rows={s.top_customers.map((c: any) => ({ label: lang === 'zh' && c.name_zh ? c.name_zh : c.name, value: Number(c.revenue) }))} />}</Async>
          </Panel>
        </div>
      </div>}

      {tab === 'customers' && <Panel title={L('Customers', '客户')} right={<SearchBox value={search} onChange={setSearch} placeholder={L('Search customer…', '搜索客户…')} />}>
        <Async q={custs}>{(c) => <Table rows={c.rows} empty={L('No customers', '暂无客户')} columns={[
          { key: 'code', label: L('Code', '编码') }, { key: 'name', label: L('Customer', '客户'), render: (r: any) => <b>{nm(r)}</b> }, { key: 'customer_type', label: L('Type', '类型') },
          { key: 'contact', label: L('Contact', '联系人') }, { key: 'phone', label: L('Phone', '电话') },
          { key: 'payment_terms_days', label: L('Terms', '账期'), num: true, render: (r: any) => r.payment_terms_days + ' ' + L('d', '天') },
          { key: 'credit_limit', label: L('Credit limit', '信用额度'), num: true, render: (r: any) => Number(r.credit_limit) ? money(r.credit_limit) : L('None', '不限') },
          { key: 'balance', label: L('Open balance', '未结余额'), num: true, render: (r: any) => <span className={Number(r.credit_limit) && Number(r.balance) > Number(r.credit_limit) ? 'down' : ''}>{money(r.balance)}</span> },
          { key: 'revenue_12m', label: L('Revenue 12 m', '12个月收入'), num: true, render: (r: any) => money(r.revenue_12m) },
          { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
          { key: 'a', label: '', render: (r: any) => w && <button className="act" title={L('Edit', '编辑')} aria-label={L('Edit', '编辑')} onClick={() => setCust(r)}><Pencil size={15} /></button> }
        ]} />}</Async>
      </Panel>}

      {tab === 'ar' && <Panel title={L('Customer Invoices', '客户发票')}><InvoiceList kind="ar" canWrite={can('finance:write')} onChanged={changed} refreshKey={tick} /></Panel>}

      {detail !== null && <OrderDetail id={detail} onClose={() => setDetail(null)} onChanged={changed} onEdit={(o) => { setDetail(null); setEdit(o); }} />}
      {edit && <OrderEditor order={edit} onClose={() => setEdit(null)} onSaved={(id) => { changed(); setDetail(id); }} />}
      {cust && <ResourceForm title={cust.id ? L('Edit Customer', '编辑客户') : L('Add Customer', '新增客户')} path="/customers" id={cust.id} fields={custFields} initial={cust} onClose={() => setCust(null)} onSaved={changed} />}
    </>
  );
}
