import React, { useState } from 'react';
import Link from 'next/link';
import { Plus, Trash2, Send, CheckCircle2, XCircle, ShoppingCart, Pencil, Ban } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, d, dt, today, addDays, CUR } from '../lib/format';
import { Panel, Async, Btn, Table, Select, Pill, Modal, Pager, statusLabel } from './ui';
import { money } from './erp';

/** Purchase requisitions: raise (inventory:write), approve or reject (purchasing:approve), order (purchasing:write). */
export function RequisitionsTab() {
  const { L, can } = useApp();
  const [status, setStatus] = useState('open'); const [page, setPage] = useState(1); const [mine, setMine] = useState(false);
  const [tick, setTick] = useState(0); const changed = () => setTick((x) => x + 1);
  const [edit, setEdit] = useState<any>(null); const [view, setView] = useState<number | null>(null);
  const q = useApi<any>('/purchase-requisitions?pageSize=20&page=' + page + '&status=' + status + (mine ? '&mine=1' : ''), { deps: [tick] });
  return <Panel title={L('Purchase Requisitions', '采购申请')} right={<div className="row" style={{ gap: 8 }}>
    <Select value={mine ? 'mine' : 'all'} ariaLabel={L('Whose', '申请人')} onChange={(v) => { setMine(v === 'mine'); setPage(1); }} options={[{ value: 'all', label: L('Everyone', '全部人员') }, { value: 'mine', label: L('Mine', '我的') }]} />
    <Select value={status} ariaLabel={L('Status', '状态')} onChange={(v) => { setStatus(v); setPage(1); }} options={[{ value: 'open', label: L('Open', '未完成') }, { value: 'submitted', label: L('Waiting for approval', '待审批') }, { value: 'approved', label: L('Approved, not ordered', '已批准未下单') }, { value: 'ordered', label: L('Ordered', '已下单') }, { value: 'rejected', label: L('Rejected', '已驳回') }, { value: 'cancelled', label: L('Cancelled', '已取消') }, { value: 'all', label: L('All', '全部') }]} />
    {can('inventory:write') && <Btn kind="accent" size="sm" icon={<Plus size={14} />} onClick={() => setEdit({ need_date: addDays(today(), 7), lines: [] })}>{L('New Requisition', '新建申请')}</Btn>}
  </div>}>
    <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Ask for materials before they are bought. A purchasing approver (not the requester) approves or rejects; approved lines become draft purchase orders, one per supplier.', '采购前先申请物料。由采购审批人（非申请人）批准或驳回；批准的明细按供应商生成采购订单草稿。')}</p>
    <Async q={q}>{(x) => <>
      <Table rows={x.rows} empty={L('No requisitions', '暂无采购申请')} columns={[
        { key: 'req_no', label: L('No.', '单号'), render: (r: any) => <a className="link" style={{ cursor: 'pointer', fontWeight: 700 }} onClick={() => setView(r.id)}>{r.req_no}</a> },
        { key: 'created_at', label: L('Raised', '申请时间'), render: (r: any) => dt(r.created_at) }, { key: 'requested_by_name', label: L('By', '申请人') },
        { key: 'department', label: L('Department', '部门'), render: (r: any) => [r.department, r.greenhouse_code].filter(Boolean).join(' · ') || '—' },
        { key: 'need_date', label: L('Needed by', '需求日期'), render: (r: any) => d(r.need_date) }, { key: 'reason', label: L('Reason', '事由'), render: (r: any) => <span style={{ maxWidth: 260, display: 'inline-block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', verticalAlign: 'bottom' }}>{r.reason || '—'}</span> },
        { key: 'line_count', label: L('Lines', '行数'), num: true }, { key: 'est_total', label: L('Estimate', '预估') + ' (' + CUR + ')', num: true, render: (r: any) => money(r.est_total) },
        { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> }
      ]} />
      <Pager page={x.page} pageSize={x.pageSize} total={x.total} onPage={setPage} />
    </>}</Async>
    {edit && <RequisitionForm r={edit} onClose={() => setEdit(null)} onSaved={(id) => { changed(); setView(id); }} />}
    {view && <RequisitionView id={view} key={view + ':' + tick} onClose={() => setView(null)} onChanged={changed} onEdit={(r) => { setView(null); setEdit(r); }} />}
  </Panel>;
}

function RequisitionForm({ r, onClose, onSaved }: { r: any; onClose: () => void; onSaved: (id: number) => void }) {
  const { L, lang, toast } = useApp();
  const mats = useApi<any>('/materials?pageSize=500');
  const sups = useApi<any>('/suppliers?pageSize=200&status=active');
  const ghs = useApi<any>('/greenhouses?pageSize=100');
  const [h, setH] = useState<any>({ department: r.department || '', greenhouse_id: r.greenhouse_id || '', need_date: r.need_date ? d(r.need_date) : '', reason: r.reason || '' });
  const [lines, setLines] = useState<any[]>(() => r.lines && r.lines.length ? r.lines.map((l: any) => ({ material_id: l.material_id, quantity: Number(l.quantity), est_unit_price: l.est_unit_price === null ? '' : Number(l.est_unit_price), supplier_id: l.supplier_id || '', notes: l.notes || '' })) : [{ material_id: '', quantity: '', est_unit_price: '', supplier_id: '', notes: '' }]);
  const [busy, setBusy] = useState(''); const [err, setErr] = useState('');
  const mat = (id: any) => mats.data && mats.data.rows.find((m: any) => String(m.id) === String(id));
  const setLine = (i: number, p: any) => setLines(lines.map((l, j) => j === i ? Object.assign({}, l, p) : l));
  const est = lines.reduce((s, l) => { const m = mat(l.material_id); return s + (Number(l.quantity) || 0) * (l.est_unit_price !== '' ? Number(l.est_unit_price) : m ? Number(m.unit_cost) || 0 : 0); }, 0);
  const save = async (submit: boolean) => {
    setBusy(submit ? 'submit' : 'save'); setErr('');
    try {
      const body = Object.assign({}, h, { lines: lines.filter((l) => l.material_id) });
      let id = r.id;
      if (r.id) { await api('/purchase-requisitions/' + r.id, { method: 'PUT', body }); if (submit) await api('/purchase-requisitions/' + r.id + '/submit', { method: 'POST', body: {} }); }
      else id = (await api<any>('/purchase-requisitions', { method: 'POST', body: Object.assign(body, { submit }) })).id;
      toast(submit ? L('Requisition submitted for approval', '申请已提交审批') : L('Requisition saved', '申请已保存'), 'success'); onSaved(id); onClose();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(''); }
  };
  const set = (k: string) => (e: any) => setH(Object.assign({}, h, { [k]: e.target.value }));
  return <Modal wide title={r.id ? L('Edit Requisition ', '编辑采购申请 ') + r.req_no : L('New Purchase Requisition', '新建采购申请')} onClose={onClose} footer={<><Btn onClick={onClose}>{L('Cancel', '取消')}</Btn><Btn busy={busy === 'save'} disabled={!!busy} onClick={() => save(false)}>{L('Save draft', '保存草稿')}</Btn><Btn kind="primary" icon={<Send size={15} />} busy={busy === 'submit'} disabled={!!busy} onClick={() => save(true)}>{L('Submit for approval', '提交审批')}</Btn></>}>
    <div className="form-grid">
      <div className="field"><label>{L('Department', '部门')}</label><input className="input" value={h.department} onChange={set('department')} placeholder={L('e.g. Growing, Packhouse', '如：种植、包装')} /></div>
      <div className="field"><label>{L('Greenhouse (optional)', '温室（可选）')}</label><select className="input" value={h.greenhouse_id} onChange={set('greenhouse_id')}><option value="">—</option>{ghs.data && ghs.data.rows.map((g: any) => <option key={g.id} value={g.id}>{g.code} · {g.name}</option>)}</select></div>
      <div className="field"><label>{L('Needed by', '需求日期')}</label><input className="input" type="date" min={today()} value={h.need_date} onChange={set('need_date')} /></div>
      <div className="field full"><label>{L('Reason', '事由')}</label><input className="input" value={h.reason} onChange={set('reason')} /></div>
    </div>
    <h4 style={{ margin: '16px 0 8px' }}>{L('Materials', '物料')}</h4>
    <div className="table-wrap"><table className="tbl doc-lines">
      <thead><tr><th style={{ width: 260 }}>{L('Material', '物料')}</th><th className="num" style={{ width: 110 }}>{L('Quantity', '数量')}</th><th style={{ width: 120 }}>{L('In stock', '库存')}</th><th className="num" style={{ width: 120 }}>{L('Est. unit price', '预估单价')}</th><th style={{ width: 200 }}>{L('Supplier', '供应商')}</th><th>{L('Notes', '备注')}</th><th style={{ width: 34 }} /></tr></thead>
      <tbody>{lines.map((l, i) => { const m = mat(l.material_id); return <tr key={i}>
        <td><select className="input" value={l.material_id} onChange={(e) => setLine(i, { material_id: e.target.value })}><option value="">{L('— select —', '— 请选择 —')}</option>{mats.data && mats.data.rows.map((x: any) => <option key={x.id} value={x.id}>{x.code} · {lang === 'zh' && x.name_zh ? x.name_zh : x.name}</option>)}</select></td>
        <td className="num"><input className="input" type="number" min="0" step="any" style={{ textAlign: 'right' }} value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} /></td>
        <td className="dim" style={{ fontSize: 12.5 }}>{m ? num(m.current_stock, 1) + ' ' + (m.unit || '') + (Number(m.current_stock) < Number(m.min_stock) ? ' · ' + L('below minimum', '低于最低') : '') : '—'}</td>
        <td className="num"><input className="input" type="number" min="0" step="any" style={{ textAlign: 'right' }} value={l.est_unit_price} placeholder={m && m.unit_cost !== null ? String(Number(m.unit_cost)) : ''} onChange={(e) => setLine(i, { est_unit_price: e.target.value })} /></td>
        <td><select className="input" value={l.supplier_id} onChange={(e) => setLine(i, { supplier_id: e.target.value })}><option value="">{L('Usual supplier', '常用供应商')}</option>{sups.data && sups.data.rows.map((s: any) => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}</select></td>
        <td><input className="input" value={l.notes} onChange={(e) => setLine(i, { notes: e.target.value })} /></td>
        <td><button className="act" title={L('Remove line', '删除行')} aria-label={L('Remove line', '删除行')} disabled={lines.length <= 1} onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 size={15} /></button></td>
      </tr>; })}</tbody>
    </table></div>
    <div className="row mt"><Btn size="sm" icon={<Plus size={14} />} onClick={() => setLines(lines.concat([{ material_id: '', quantity: '', est_unit_price: '', supplier_id: '', notes: '' }]))}>{L('Add line', '添加行')}</Btn><div className="spacer" style={{ flex: 1 }} /><span className="dim">{L('Estimate', '预估')}</span><b style={{ fontSize: 16 }}>{money(est)} {CUR}</b></div>
    <p className="dim" style={{ margin: '8px 0 0', fontSize: 12 }}>{L('An empty price uses the material\'s last cost. An empty supplier uses the material\'s usual supplier.', '单价留空则按物料最近成本；供应商留空则按物料常用供应商。')}</p>
    {err && <p className="err-text" role="alert">{err}</p>}
  </Modal>;
}

function RequisitionView({ id, onClose, onChanged, onEdit }: { id: number; onClose: () => void; onChanged: () => void; onEdit: (r: any) => void }) {
  const { L, lang, can, toast, user } = useApp();
  const q = useApi<any>('/purchase-requisitions/' + id);
  const [note, setNote] = useState(''); const [busy, setBusy] = useState('');
  const act = async (a: string, body?: any) => {
    setBusy(a);
    try { const r = await api<any>('/purchase-requisitions/' + id + '/' + a, { method: 'POST', body: body || {} }); toast(a === 'order' ? L('Draft purchase orders: ', '采购订单草稿：') + r.orders.map((o: any) => o.po_no).join(', ') : L('Requisition: ', '采购申请：') + statusLabel(r.status, lang), 'success'); onChanged(); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); }
  };
  return <Async q={q}>{(r) => { const own = user && r.requested_by === user.id; const editable = r.status === 'draft' || r.status === 'rejected';
    return <Modal wide title={L('Requisition ', '采购申请 ') + r.req_no} onClose={onClose} footer={<>
      {(own || can('purchasing:approve')) && ['draft', 'submitted', 'approved', 'rejected'].indexOf(r.status) >= 0 && <Btn icon={<Ban size={15} />} busy={busy === 'cancel'} onClick={() => act('cancel')}>{L('Cancel requisition', '取消申请')}</Btn>}
      {editable && can('inventory:write') && <Btn icon={<Pencil size={15} />} onClick={() => onEdit(r)}>{L('Edit', '编辑')}</Btn>}
      {r.status === 'draft' && can('inventory:write') && <Btn kind="primary" icon={<Send size={15} />} busy={busy === 'submit'} onClick={() => act('submit')}>{L('Submit', '提交')}</Btn>}
      {r.status === 'submitted' && can('purchasing:approve') && <><Btn kind="danger" icon={<XCircle size={15} />} busy={busy === 'reject'} disabled={!note.trim()} title={note.trim() ? '' : L('Write the reason first', '请先填写原因')} onClick={() => act('reject', { note })}>{L('Reject', '驳回')}</Btn><Btn kind="primary" icon={<CheckCircle2 size={15} />} busy={busy === 'approve'} onClick={() => act('approve', { note })}>{L('Approve', '批准')}</Btn></>}
      {r.status === 'approved' && can('purchasing:write') && <Btn kind="primary" icon={<ShoppingCart size={15} />} busy={busy === 'order'} onClick={() => act('order')}>{L('Create purchase orders', '生成采购订单')}</Btn>}
    </>}>
      <div className="grid" style={{ gridTemplateColumns: 'repeat(4, minmax(0,1fr))', gap: 10, marginBottom: 12 }}>
        <div><div className="dim">{L('Status', '状态')}</div><Pill status={r.status} /></div>
        <div><div className="dim">{L('Raised by', '申请人')}</div>{r.requested_by_name || '—'} <span className="dim">{dt(r.created_at)}</span></div>
        <div><div className="dim">{L('Department', '部门')}</div>{[r.department, r.greenhouse_code].filter(Boolean).join(' · ') || '—'}</div>
        <div><div className="dim">{L('Needed by', '需求日期')}</div>{d(r.need_date)}</div>
        <div style={{ gridColumn: 'span 2' }}><div className="dim">{L('Reason', '事由')}</div>{r.reason || '—'}</div>
        <div style={{ gridColumn: 'span 2' }}><div className="dim">{L('Decision', '审批')}</div>{r.decided_by_name ? r.decided_by_name + ' · ' + dt(r.decided_at) + (r.decision_note ? ' — ' + r.decision_note : '') : '—'}</div>
      </div>
      <Table rows={r.lines} columns={[
        { key: 'material_code', label: L('Material', '物料'), render: (l: any) => <b>{l.material_code} · {lang === 'zh' && l.material_name_zh ? l.material_name_zh : l.material_name}</b> },
        { key: 'quantity', label: L('Quantity', '数量'), num: true, render: (l: any) => num(l.quantity, 2) + ' ' + (l.unit || '') },
        { key: 'stock', label: L('In stock', '库存'), num: true, render: (l: any) => <span className={Number(l.current_stock) < Number(l.min_stock) ? 'down' : 'dim'}>{num(l.current_stock, 1)}</span> },
        { key: 'price', label: L('Est. price', '预估单价'), num: true, render: (l: any) => money(l.est_unit_price !== null ? l.est_unit_price : l.unit_cost) },
        { key: 'amount', label: L('Estimate', '预估金额'), num: true, render: (l: any) => <b>{money(Number(l.quantity) * Number(l.est_unit_price !== null ? l.est_unit_price : l.unit_cost || 0))}</b> },
        { key: 'supplier_name', label: L('Supplier', '供应商'), render: (l: any) => l.supplier_name || <span className="down">{L('none — choose one', '无 — 请选择')}</span> },
        { key: 'notes', label: L('Notes', '备注'), render: (l: any) => l.notes || '—' },
        { key: 'po_no', label: L('Purchase order', '采购订单'), render: (l: any) => l.po_no ? <Link href={'/purchasing'}><a className="link">{l.po_no}</a></Link> : '—' }
      ]} />
      <div className="row mt" style={{ justifyContent: 'flex-end' }}><span className="dim">{L('Estimate', '预估')}&nbsp;</span><b style={{ fontSize: 16 }}>{money(r.est_total)} {CUR}</b></div>
      {r.status === 'submitted' && can('purchasing:approve') && <div className="field mt"><label>{L('Decision note (required to reject)', '审批意见（驳回时必填）')}</label><input className="input" value={note} onChange={(e) => setNote(e.target.value)} /></div>}
    </Modal>; }}</Async>;
}
