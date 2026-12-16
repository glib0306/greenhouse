import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Pencil, Truck, CheckCircle2, XCircle, Trash2, Receipt, AlertTriangle } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, d, dt, today, addDays } from '../lib/format';
import { Async, Pill, Btn, Table, Modal, Confirm } from './ui';
import { money, CUR, useAction, LinesEditor, DocLine, newLine, useCurrencies, DocCurrency } from './erp';
import { SupplyCheck } from './chain';

/** Create or edit a draft sales order. */
export function OrderEditor({ order, onClose, onSaved }: { order: any; onClose: () => void; onSaved: (id: number) => void }) {
  const { L, lang, toast } = useApp();
  const custs = useApi<any>('/customers?pageSize=500&status=active');
  const batches = useApi<any>('/sales/available-batches');
  const crops = useApi<any>('/crops?pageSize=200');
  const settings = useApi<any>('/settings');
  const [h, setH] = useState<any>({ customer_id: order.customer_id || '', order_date: d(order.order_date || today()), delivery_date: order.delivery_date ? d(order.delivery_date) : addDays(today(), 3), tax_rate: order.tax_rate === undefined ? '' : order.tax_rate, notes: order.notes || '', currency: order.currency && order.currency !== CUR ? order.currency : '' });
  const [lines, setLines] = useState<DocLine[]>([newLine()]);
  const curs = useCurrencies();
  const [busy, setBusy] = useState<string | null>(null); const [err, setErr] = useState('');
  const ctx = useApi<any>('/sales/order-context?customer_id=' + (h.customer_id || 0) + '&due=' + (h.delivery_date || '') + (order.id ? '&exclude=' + order.id : ''), { deps: [h.customer_id, h.delivery_date] });
  const cu = ctx.data && ctx.data.customer;
  const sub = lines.reduce((t, l) => t + Math.round((Number(l.quantity) || 0) * (Number(l.unit_price) || 0) * 100) / 100, 0);
  const total = Math.round(sub * (1 + (Number(h.tax_rate) || 0) / 100) * 100) / 100;
  const party = custs.data && custs.data.rows.find((c: any) => String(c.id) === String(h.customer_id));
  const cur = h.currency || (party && party.currency) || CUR;
  const rq = useApi<any>(cur !== CUR ? '/finance/rate?currency=' + cur + '&date=' + h.order_date : null, { deps: [cur, h.order_date] });
  const rate = cur === CUR ? 1 : rq.data ? rq.data.rate : null;
  // Credit is in the base currency
  const overCredit = !!(cu && cu.headroom !== null && total * (rate || 1) > cu.headroom);
  const badDate = !!(h.delivery_date && h.order_date && h.delivery_date < h.order_date);
  useEffect(() => { if (h.tax_rate === '' && settings.data) setH((x: any) => Object.assign({}, x, { tax_rate: settings.data['erp.tax_rate'] || 0 })); }, [settings.data]);
  useEffect(() => {
    if (!order.id) return;
    api<any>('/sales-orders/' + order.id + '/lines').then((r) => setLines(r.rows.map((l: any) => newLine({ batch_id: l.batch_id, crop_id: l.crop_id, description: l.description, quantity: Number(l.quantity), unit: l.unit, unit_price: Number(l.unit_price) }))));
  }, [order.id]);
  const avail = batches.data ? batches.data.rows : [];
  const save = async (andConfirm?: boolean) => {
    if (badDate) { setErr(L('Requested delivery cannot be before the order date', '要求交货日期不能早于订单日期')); return; }
    setBusy(andConfirm ? 'confirm' : 'save'); setErr('');
    try {
      const body = Object.assign({}, h, { lines: lines.map((l) => ({ batch_id: l.batch_id || null, crop_id: l.crop_id || null, description: l.description, quantity: l.quantity, unit: l.unit, unit_price: l.unit_price })) });
      const r = await api<any>(order.id ? '/sales-orders/' + order.id : '/sales-orders', { method: order.id ? 'PUT' : 'POST', body });
      const id = r.id || order.id; const no = r.so_no || order.so_no;
      if (andConfirm) {
        try {
          const c = await api<any>('/sales-orders/' + id + '/confirm', { method: 'POST', body: {} });
          toast(L('Order ' + no + ' confirmed', '订单 ' + no + ' 已确认') + (c.planned && c.planned.length ? L('; production planned: ', '；已安排生产：') + c.planned.map((x: any) => x.order_no).join(', ') : c.supply === 'short' ? L('; some lines are still short', '；部分明细仍有缺口') : ''), 'success');
        } catch (e) { toast(L('Saved as draft, not confirmed: ', '已存为草稿，未确认：') + (e as Error).message, 'error'); }
      } else toast(order.id ? L('Order saved', '订单已保存') : L('Order ' + no + ' created', '订单 ' + no + ' 已创建'), 'success');
      onSaved(id); onClose();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };
  const set = (k: string) => (e: any) => setH(Object.assign({}, h, { [k]: e.target.value }));
  return <Modal wide title={order.id ? L('Edit Sales Order ', '编辑销售订单 ') + order.so_no : L('New Sales Order', '新建销售订单')} onClose={onClose} footer={<><Btn onClick={onClose}>{L('Cancel', '取消')}</Btn><Btn busy={busy === 'save'} disabled={!!busy} onClick={() => save(false)}>{L('Save draft', '保存草稿')}</Btn><Btn kind="primary" icon={<CheckCircle2 size={15} />} busy={busy === 'confirm'} disabled={!!busy} onClick={() => save(true)} title={L('Save, confirm and plan production for any shortfall', '保存、确认并为缺口安排生产')}>{L('Save & confirm', '保存并确认')}</Btn></>}>
    <div className="form-grid">
      <div className="field"><label>{L('Customer', '客户')}<span style={{ color: 'var(--critical)' }}> *</span></label><select className="input" value={h.customer_id} onChange={set('customer_id')}><option value="">{L('— select —', '— 请选择 —')}</option>{custs.data && custs.data.rows.map((c: any) => <option key={c.id} value={c.id}>{c.code} · {lang === 'zh' && c.name_zh ? c.name_zh : c.name}</option>)}</select></div>
      <div className="field"><label>{L('VAT rate (%)', '增值税率 (%)')}</label><input className="input" type="number" step="any" min="0" value={h.tax_rate} onChange={set('tax_rate')} /></div>
      <div className="field"><label>{L('Order date', '订单日期')}</label><input className="input" type="date" value={h.order_date} onChange={set('order_date')} /></div>
      {curs.multi && <DocCurrency value={h.currency} onChange={(v) => setH(Object.assign({}, h, { currency: v }))} partyCurrency={party && party.currency} options={curs.options} effective={cur} rate={rate} message={rq.data && rq.data.message} />}
      <div className="field"><label>{L('Requested delivery', '要求交货日期')}</label><input className="input" type="date" min={h.order_date} value={h.delivery_date} onChange={set('delivery_date')} style={badDate ? { borderColor: 'var(--critical)' } : undefined} />{badDate && <span className="hint down">{L('Before the order date', '早于订单日期')}</span>}</div>
      <div className="field full"><label>{L('Notes', '备注')}</label><input className="input" value={h.notes} onChange={set('notes')} /></div>
    </div>
    {cu && <div className="row wrap" style={{ gap: 18, marginTop: 10, padding: '8px 12px', border: '1px solid ' + (overCredit || cu.overdue_ar > 0 ? 'var(--warning)' : 'var(--border)'), borderRadius: 8, background: 'var(--panel-2)', fontSize: 13 }}>
      <span className="dim">{L('Credit, in', '信用额度，单位')} {CUR}:</span>
      <span><span className="dim">{L('Payment terms', '付款期限')} </span><b>{cu.payment_terms_days} {L('days', '天')}</b></span>
      <span><span className="dim">{L('Open receivables', '未结应收')} </span><b>{money(cu.open_ar)}</b>{cu.overdue_ar > 0 && <span className="down"> ({L('overdue', '逾期')} {money(cu.overdue_ar)})</span>}</span>
      <span><span className="dim">{L('Confirmed orders not invoiced', '已确认未开票')} </span><b>{money(cu.open_so)}</b></span>
      <span><span className="dim">{L('Credit limit', '信用额度')} </span><b>{cu.credit_limit > 0 ? money(cu.credit_limit) : L('no limit', '不限')}</b></span>
      {cu.headroom !== null && <span><span className="dim">{L('Available', '可用')} </span><b className={overCredit ? 'down' : 'up'}>{money(cu.headroom)}</b></span>}
      {overCredit && <span className="down" style={{ width: '100%' }}><AlertTriangle size={14} style={{ verticalAlign: -2 }} /> {L('This order (' + (money(total * (rate || 1)) + ' ' + CUR) + ') exceeds the available credit: confirming it needs a credit override.', '本订单（' + (money(total * (rate || 1)) + ' ' + CUR) + '）超出可用额度：确认时需要越权批准。')}</span>}
    </div>}
    <h4 style={{ margin: '16px 0 8px' }}>{L('Lines', '明细')}</h4>
    <p className="dim" style={{ margin: '0 0 8px', fontSize: 12.5 }}>{L('Pick a harvested batch to sell traced produce: delivery records the customer on the batch for forward traceability.', '选择已采收批次以销售可追溯产品：交货时会在批次上记录客户，实现正向追溯。')}</p>
    <LinesEditor kind="so" currency={cur} lines={lines} setLines={setLines} taxRate={Number(h.tax_rate) || 0} options={{ batches: avail, crops: crops.data ? crops.data.rows : [], cropInfo: ctx.data ? ctx.data.crops : undefined }} />
    <p className="dim" style={{ margin: '8px 0 0', fontSize: 12 }}>{L('Choosing a crop fills the description, unit and last price. Stock and growing supply are counted up to the requested delivery date; a shortfall is planned as production when the order is confirmed.', '选择作物会自动填入描述、单位和上次价格。库存和在种供应按要求交货日期计算；确认订单时，缺口会自动安排生产。')}</p>
    {err && <p className="err-text" role="alert">{err}</p>}
  </Modal>;
}

/** Order detail with the actions allowed in its status. */
export function OrderDetail({ id, onClose, onChanged, onEdit, hideFollow }: { id: number; onClose: () => void; onChanged: () => void; onEdit: (o: any) => void; hideFollow?: boolean }) {
  const { L, lang, can, toast } = useApp();
  const q = useApi<any>('/sales-orders/' + id);
  const lines = useApi<any>('/sales-orders/' + id + '/lines');
  const { busy, run } = useAction();
  const [ask, setAsk] = useState<null | 'cancel' | 'delete' | 'credit'>(null); const [creditMsg, setCreditMsg] = useState('');
  const w = can('sales:write');
  const after = () => { q.reload(true); onChanged(); };
  const act = async (a: string, msg: string, body?: any) => { if (await run(a, '/sales-orders/' + id + '/' + a, body, msg)) after(); };
  const confirm = async () => {
    try { const r = await api<any>('/sales-orders/' + id + '/confirm', { method: 'POST', body: {} }); toast(r.planned && r.planned.length ? L('Order confirmed; production planned automatically: ' + r.planned.map((x: any) => x.order_no + (x.late ? ' (late)' : '')).join(', '), '订单已确认；已自动安排生产：' + r.planned.map((x: any) => x.order_no + (x.late ? '（将延误）' : '')).join('，')) : r.supply === 'short' ? L('Order confirmed: ' + r.short_lines + ' line(s) not yet covered by stock or production — plan production below', '订单已确认：' + r.short_lines + ' 行尚未被库存或生产覆盖——请在下方安排生产') : L('Order confirmed', '订单已确认'), r.supply === 'short' ? 'info' : 'success'); after(); }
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
    <div className="row mt" style={{ justifyContent: 'flex-end', gap: 16 }}><span className="dim">{L('Subtotal', '小计')} <b>{money(o.subtotal)}</b></span><span className="dim">{L('Tax', '税额')} <b>{money(o.tax_amount)}</b></span><span>{L('Total', '合计')} <b style={{ fontSize: 17 }}>{money(o.total)} {o.currency || CUR}</b>{o.currency && o.currency !== CUR && <span className="dim" style={{ fontSize: 12 }}> · {L('rate', '汇率')} {Number(o.fx_rate)} ≈ {money(Number(o.total) * Number(o.fx_rate))} {CUR}</span>}</span></div>
    <SupplyCheck key={o.status} soId={id} onPlanned={after} />
    {can('sales:read') && !hideFollow && <div className="mt"><Link href={'/value-chain?so=' + id}><a className="link-btn">{L('Follow this order through production, climate and cash →', '查看本订单的生产、环境与收款全过程 →')}</a></Link></div>}
    {ask === 'credit' && <Confirm title={L('Credit limit exceeded', '超出信用额度')} message={<><p style={{ marginTop: 0 }}>{creditMsg}</p><p>{L('Confirm the order anyway? The override is recorded in the audit log.', '仍要确认订单？此次越权操作将记录在审计日志中。')}</p></>} confirmLabel={L('Confirm anyway', '仍然确认')}
      onConfirm={async () => { await api('/sales-orders/' + id + '/confirm', { method: 'POST', body: { override_credit: true } }); after(); }} onClose={() => setAsk(null)} />}
    {ask === 'cancel' && <Confirm danger title={L('Cancel order', '取消订单')} message={L('Cancel order ' + o.so_no + '?', '取消订单 ' + o.so_no + '？')} confirmLabel={L('Cancel order', '取消订单')} onConfirm={async () => { await api('/sales-orders/' + id + '/cancel', { method: 'POST' }); after(); }} onClose={() => setAsk(null)} />}
    {ask === 'delete' && <Confirm danger title={L('Delete order', '删除订单')} message={L('Delete order ' + o.so_no + ' permanently?', '永久删除订单 ' + o.so_no + '？')} confirmLabel={L('Delete', '删除')} onConfirm={async () => { await api('/sales-orders/' + id, { method: 'DELETE' }); onChanged(); onClose(); }} onClose={() => setAsk(null)} />}
  </Modal>}</Async>;
}
