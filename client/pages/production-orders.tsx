import React, { useState } from 'react';
import { Plus, Pencil, Play, CheckCircle2, XCircle, ClipboardList, Boxes } from 'lucide-react';
import Link from 'next/link';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, d } from '../lib/format';
import { Panel, Async, Pill, Btn, Table, Bar, SearchBox, Select, Pager, Tabs, Confirm, Modal, statusLabel } from '../components/ui';
import { OrderMaterials } from '../components/chain';
import { ResourceForm, FieldDef } from '../components/ResourceForm';

const STATUSES = ['planned', 'in_progress', 'delayed', 'completed', 'cancelled'];

export function orderFields(L: (a: string, b: string) => string): FieldDef[] {
  return [
    { name: 'crop_id', label: L('Crop', '作物'), type: 'select', required: true, optionsFrom: { path: '/crops?pageSize=200&status=active', label: (r) => r.code + ' · ' + r.name_en + (r.name_zh ? ' / ' + r.name_zh : '') } },
    { name: 'variety_id', label: L('Variety', '品种'), type: 'select', optionsFrom: { path: '/varieties?pageSize=500', label: (r) => r.crop_name + ' · ' + r.name } },
    { name: 'greenhouse_id', label: L('Greenhouse', '温室'), type: 'select', required: true, optionsFrom: { path: '/greenhouses?pageSize=100', label: (r) => r.code + ' · ' + r.name } },
    { name: 'zone_id', label: L('Zone', '区域'), type: 'select', optionsFrom: { path: '/zones?pageSize=200&zone_type=production', label: (r) => r.greenhouse_code + ' / ' + r.code + ' ' + r.name } },
    { name: 'quantity', label: L('Quantity', '数量'), type: 'number', required: true },
    { name: 'unit', label: L('Unit', '单位'), type: 'select', options: ['trays', 'plants', 'kg', 'units'].map((x) => ({ value: x, label: x })) },
    { name: 'plan_start', label: L('Plan start', '计划开始'), type: 'date', required: true },
    { name: 'plan_end', label: L('Plan end', '计划结束'), type: 'date', required: true },
    { name: 'priority', label: L('Priority', '优先级'), type: 'select', options: [{ value: 'low', label: L('Low', '低') }, { value: 'normal', label: L('Normal', '普通') }, { value: 'high', label: L('High', '高') }] },
    { name: 'customer', label: L('Customer', '客户') },
    { name: 'completed_qty', label: L('Completed quantity', '完成数量'), type: 'number', showIf: (v) => !!v.id },
    { name: 'notes', label: L('Notes', '备注'), type: 'textarea' }
  ];
}

export default function ProductionOrders() {
  const { L, lang, can, toast } = useApp();
  const [status, setStatus] = useState('all'); const [search, setSearch] = useState(''); const [page, setPage] = useState(1); const [pageSize, setPageSize] = useState(20);
  const [form, setForm] = useState<any>(null); const [confirm, setConfirm] = useState<any>(null); const [mat, setMat] = useState<any>(null);
  const q = useApi<any>('/production-orders?page=' + page + '&pageSize=' + pageSize + '&status=' + status + '&search=' + encodeURIComponent(search));
  const stats = useApi<any>('/production/stats');
  const setPo = async (r: any, s: string) => { await api('/production-orders/' + r.id, { method: 'PUT', body: { status: s } }); toast(L('Order updated', '订单已更新'), 'success'); q.reload(true); stats.reload(true); if (s === 'in_progress') setMat(Object.assign({}, r, { status: s })); };
  const w = can('production:write');
  const counts = stats.data ? stats.data.by_status : {};
  return (
    <>
      <div className="page-head">
        <h1 className="page-title">{L('Production Orders', '生产订单')}</h1><div className="spacer" />
        {w && <Btn kind="accent" icon={<Plus size={16} />} onClick={() => setForm({ unit: 'trays', priority: 'normal' })}>{L('New Order', '新建订单')}</Btn>}
      </div>
      <Tabs value={status} onChange={(k) => { setStatus(k); setPage(1); }} tabs={[{ key: 'all', label: L('All', '全部') + (stats.data ? ' (' + stats.data.total + ')' : '') }].concat(STATUSES.map((s) => ({ key: s, label: statusLabel(s, lang) + ' (' + (counts[s] || 0) + ')' })))} />
      <Panel title={<span className="row"><ClipboardList size={18} />{L('Order List', '订单列表')}</span>} right={<SearchBox value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder={L('Search order, crop, variety…', '搜索订单、作物、品种…')} />}>
        <Async q={q}>{(data) => <>
          <Table rows={data.rows} columns={[
            { key: 'order_no', label: L('Order No.', '订单号'), render: (r: any) => <><b>{r.order_no}</b>{r.plan_line_id ? <> <Link href="/planning"><a className="chip" title={L('Generated from a seasonal production plan line', '由季节生产计划行生成')} onClick={(e) => e.stopPropagation()}>{L('Plan', '计划')}</a></Link></> : null}</> },
            { key: 'crop', label: L('Crop / Variety', '作物 / 品种'), render: (r: any) => (lang === 'zh' && r.crop_name_zh ? r.crop_name_zh : r.crop_name) + (r.variety_name ? ' / ' + r.variety_name : '') },
            { key: 'gh', label: L('Greenhouse / Zone', '温室 / 区域'), render: (r: any) => r.greenhouse_code + (r.zone_code ? ' / ' + r.zone_code : '') },
            { key: 'so_no', label: L('Sales order', '销售订单'), render: (r: any) => r.so_no ? <Link href={'/value-chain?so=' + r.sales_order_id}><a onClick={(e) => e.stopPropagation()}>{r.so_no}</a></Link> : <span className="dim">{r.customer || L('Stock', '备货')}</span> },
            { key: 'quantity', label: L('Quantity', '数量'), num: true, render: (r: any) => num(r.quantity) + ' ' + r.unit },
            { key: 'plan', label: L('Plan Period', '计划周期'), render: (r: any) => d(r.plan_start) + ' → ' + d(r.plan_end) },
            { key: 'progress', label: L('Progress', '进度'), render: (r: any) => <div className="row" style={{ minWidth: 150 }}><Bar value={r.progress} color={r.status === 'delayed' ? 'var(--critical)' : undefined} /><span style={{ width: 46, textAlign: 'right' }}>{num(r.progress || 0, 0)}%</span></div> },
            { key: 'priority', label: L('Priority', '优先级'), render: (r: any) => r.priority === 'high' ? <Pill status="high" /> : <span className="dim">{r.priority === 'low' ? L('Low', '低') : L('Normal', '普通')}</span> },
            { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
            { key: 'a', label: '', render: (r: any) => w && <div className="actions">
              <button className="act" title={L('Materials (bill of materials)', '物料（物料清单）')} onClick={() => setMat(r)}><Boxes size={15} /></button>
              <button className="act" title={L('Edit', '编辑')} onClick={() => setForm(r)}><Pencil size={15} /></button>
              {r.status === 'planned' && <button className="act" title={L('Release to production', '下达生产')} onClick={() => setPo(r, 'in_progress').catch((e) => toast(e.message, 'error'))}><Play size={15} /></button>}
              {(r.status === 'in_progress' || r.status === 'delayed') && <button className="act" title={L('Complete', '完成')} onClick={() => setConfirm({ r, s: 'completed' })}><CheckCircle2 size={15} /></button>}
              {r.status !== 'completed' && r.status !== 'cancelled' && <button className="act del" title={L('Cancel order', '取消订单')} onClick={() => setConfirm({ r, s: 'cancelled' })}><XCircle size={15} /></button>}
            </div> }
          ]} />
          <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} onPageSize={(n) => { setPageSize(n); setPage(1); }} />
        </>}</Async>
      </Panel>
      {mat && <Modal wide title={L('Materials for ', '物料需求 ') + mat.order_no + ' · ' + num(mat.quantity) + ' ' + mat.unit} onClose={() => setMat(null)}><OrderMaterials poId={mat.id} onChanged={() => q.reload(true)} /></Modal>}
      {form && <ResourceForm title={form.id ? L('Edit Order', '编辑订单') + ' ' + form.order_no : L('New Production Order', '新建生产订单')} path="/production-orders" id={form.id} fields={orderFields(L)} initial={form} onClose={() => setForm(null)} onSaved={() => { q.reload(); stats.reload(); }} />}
      {confirm && <Confirm title={confirm.s === 'completed' ? L('Complete order', '完成订单') : L('Cancel order', '取消订单')} danger={confirm.s === 'cancelled'} message={<p>{confirm.r.order_no}: {confirm.s === 'completed' ? L('Mark this order completed? Completed quantity is currently ', '确认将该订单标记为完成？当前完成数量 ') + num(confirm.r.completed_qty) + ' / ' + num(confirm.r.quantity) + ' ' + confirm.r.unit : L('Cancel this order? This cannot be undone from the list.', '确认取消该订单？')}</p>} onConfirm={() => setPo(confirm.r, confirm.s)} onClose={() => setConfirm(null)} />}
    </>
  );
}
