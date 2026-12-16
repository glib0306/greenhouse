import React, { useEffect, useState } from 'react';
import { Plus, Pencil, ShoppingCart, ClipboardList, Truck, FileText, Wallet, Users, CheckCircle2, XCircle, Trash2, Receipt } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, d, dt, today, addDays } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, SearchBox, Select, Pager, Tabs, Modal, Confirm } from '../components/ui';
import { Donut, SERIES, OTHER } from '../components/charts';
import { ResourceForm, FieldDef } from '../components/ResourceForm';
import { money, CUR, Amt, useAction, LinesEditor, DocLine, newLine, InvoiceList, RankBars, useCurrencies } from '../components/erp';
import { OrderEditor, OrderDetail } from '../components/salesOrder';
import Link from 'next/link';

const STATUSES = ['draft', 'confirmed', 'delivered', 'invoiced', 'cancelled'];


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

  const curs = useCurrencies();
  const custFields: FieldDef[] = [
    ...(curs.multi ? [{ name: 'currency', label: L('Default currency', '默认币种'), type: 'select', options: [{ value: '', label: CUR + ' (' + L('base', '本位币') + ')' }].concat(curs.options.filter((o) => o.value !== CUR)), hint: L('New orders and invoices for this customer use it unless changed', '该客户的新订单和发票默认使用此币种') } as FieldDef] : []),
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
              { key: 'total', label: L('Total', '合计') + ' (' + CUR + ')', num: true, render: (r: any) => <Amt v={r.total} c={r.currency} strong /> },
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
