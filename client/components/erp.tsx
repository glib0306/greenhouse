import React, { useState } from 'react';
import { Plus, Trash2, Banknote, XCircle } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, d, today, addDays, CUR } from '../lib/format';
import { Async, Pill, Btn, Table, Select, Confirm, Pager } from './ui';
import { ResourceForm, FieldDef } from './ResourceForm';

/** Money with two decimals. The currency is shown in column headers and KPI units, not on every value. */
export const money = (v: any) => num(v, 2);
export { CUR };

/** An amount in a document's currency: the code is added when it is not the base currency (column headers name the base). */
export function Amt({ v, c, strong }: { v: any; c?: string | null; strong?: boolean }) {
  const m = money(v); const foreign = !!c && c !== CUR;
  return <>{strong ? <b>{m}</b> : m}{foreign && <span className="dim" style={{ fontSize: 12 }}> {c}</span>}</>;
}

/** Currency field of an order editor: empty = the party's default. Shows the rate the order will take, or why it cannot be saved. */
export function DocCurrency({ value, onChange, partyCurrency, options, effective, rate, message }: { value: string; onChange: (v: string) => void; partyCurrency?: string | null; options: { value: string; label: string }[]; effective: string; rate: number | null; message?: string }) {
  const { L } = useApp();
  return <div className="field"><label>{L('Currency', '币种')}</label>
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)}><option value="">{L('Party default', '往来方默认')} ({partyCurrency || CUR})</option>{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
    {effective !== CUR && <span className={'hint' + (rate ? '' : ' down')}>{rate ? '1 ' + effective + ' = ' + rate + ' ' + CUR : (message || L('No exchange rate for this date', '该日期无汇率'))}</span>}
  </div>;
}

/** Active currencies for selects; the first option (empty) means the party's default currency, or the base. */
export function useCurrencies() {
  const q = useApi<any>('/finance/currencies');
  const list: any[] = q.data ? q.data.currencies.filter((c: any) => c.is_active) : [];
  const options = list.map((c: any) => ({ value: c.code, label: c.code + ' · ' + c.name + (c.is_base ? ' (base)' : '') }));
  return { base: q.data ? q.data.base : CUR, list, options, multi: list.length > 1 };
}

/** Run a document action (confirm, deliver, receive, …) with a toast; resolves true on success. */
export function useAction() {
  const { toast } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (key: string, path: string, body: any, okMsg: string) => {
    setBusy(key);
    try { await api(path, { method: 'POST', body: body || {} }); toast(okMsg, 'success'); return true; }
    catch (e) { toast((e as Error).message, 'error'); return false; }
    finally { setBusy(null); }
  };
  return { busy, run };
}

/** Month picker with a custom range: this month, last month, or from/to dates. */
export function PeriodBar({ from, to, onChange }: { from: string; to: string; onChange: (from: string, to: string) => void }) {
  const { L } = useApp();
  const t = today(); const first = t.slice(0, 8) + '01';
  const lastEnd = addDays(first, -1); const lastFirst = lastEnd.slice(0, 8) + '01';
  const preset = from === first && to === t ? 'this' : from === lastFirst && to === lastEnd ? 'last' : from === addDays(t, -89) && to === t ? 'q' : 'custom';
  return <div className="row" style={{ gap: 8 }}>
    <Select value={preset} ariaLabel={L('Period', '期间')} onChange={(v) => { if (v === 'this') onChange(first, t); else if (v === 'last') onChange(lastFirst, lastEnd); else if (v === 'q') onChange(addDays(t, -89), t); }}
      options={[{ value: 'this', label: L('This month', '本月') }, { value: 'last', label: L('Last month', '上月') }, { value: 'q', label: L('Last 90 days', '近90天') }, { value: 'custom', label: L('Custom', '自定义') }]} />
    <input className="input" type="date" value={from} max={to} onChange={(e) => e.target.value && onChange(e.target.value, to)} aria-label={L('From', '开始')} />
    <span className="dim">–</span>
    <input className="input" type="date" value={to} min={from} onChange={(e) => e.target.value && onChange(from, e.target.value)} aria-label={L('To', '结束')} />
  </div>;
}

export type DocLine = { key: number; batch_id?: any; crop_id?: any; material_id?: any; description: string; quantity: any; unit?: string; unit_price: any; available?: number | null; open_qty?: number };
let lineSeq = 1;
export const newLine = (o?: Partial<DocLine>): DocLine => Object.assign({ key: lineSeq++, description: '', quantity: '', unit: 'kg', unit_price: '' }, o || {});

/** Editable document lines with live amounts and totals. kind 'so' = sales (batch / crop / free text), 'po' = purchase (material). */
export function LinesEditor({ kind, lines, setLines, taxRate, options, currency }: { kind: 'so' | 'po'; lines: DocLine[]; setLines: (l: DocLine[]) => void; taxRate: number; options: { batches?: any[]; crops?: any[]; materials?: any[]; cropInfo?: Record<string, any> }; currency?: string }) {
  const { L, lang } = useApp();
  const info = (l: DocLine) => (!l.batch_id && l.crop_id && options.cropInfo ? options.cropInfo[String(l.crop_id)] : null);
  const set = (k: number, patch: Partial<DocLine>) => setLines(lines.map((l) => l.key === k ? Object.assign({}, l, patch) : l));
  const amount = (l: DocLine) => Math.round((Number(l.quantity) || 0) * (Number(l.unit_price) || 0) * 100) / 100;
  const sub = lines.reduce((t, l) => t + amount(l), 0); const tax = Math.round(sub * (Number(taxRate) || 0)) / 100;
  const cropName = (c: any) => lang === 'zh' && c.name_zh ? c.name_zh : c.name_en;
  const matName = (m: any) => m.code + ' · ' + (lang === 'zh' && m.name_zh ? m.name_zh : m.name);
  return <div>
    <div className="table-wrap"><table className="tbl doc-lines">
      <thead><tr>
        {kind === 'so' ? <><th style={{ width: 190 }}>{L('Batch (traced)', '批次（可追溯）')}</th><th style={{ width: 200 }}>{L('Crop', '作物')}</th></> : <th style={{ width: 260 }}>{L('Material', '物料')}</th>}
        <th>{L('Description', '描述')}</th><th className="num" style={{ width: 90 }}>{L('Qty', '数量')}</th><th style={{ width: 70 }}>{L('Unit', '单位')}</th>
        <th className="num" style={{ width: 96 }}>{L('Unit price', '单价')}</th><th className="num" style={{ width: 100 }}>{L('Amount', '金额')}</th><th style={{ width: 34 }} />
      </tr></thead>
      <tbody>{lines.map((l) => <tr key={l.key}>
        {kind === 'so' ? <>
          <td><select className="input" value={l.batch_id || ''} onChange={(e) => {
            const b = (options.batches || []).find((x) => String(x.id) === e.target.value);
            set(l.key, b ? { batch_id: b.id, crop_id: b.crop_id, unit: 'kg', available: Number(b.available_kg), description: l.description || ((lang === 'zh' && b.crop_name_zh ? b.crop_name_zh : b.crop_name) + (b.variety_name ? ' ' + b.variety_name : '') + ' · ' + b.batch_no) } : { batch_id: null, available: null });
          }}><option value="">{L('— none —', '— 无 —')}</option>{(options.batches || []).map((b) => <option key={b.id} value={b.id}>{b.batch_no} · {lang === 'zh' && b.crop_name_zh ? b.crop_name_zh : b.crop_name} ({num(b.available_kg)} kg)</option>)}</select>
            {l.available !== null && l.available !== undefined && <span className={'hint ' + (Number(l.quantity) > l.available ? 'down' : '')}>{L('Available', '可售')} {num(l.available, 1)} kg</span>}</td>
          <td><select className="input" value={l.crop_id || ''} disabled={!!l.batch_id} onChange={(e) => {
            const c = (options.crops || []).find((x) => String(x.id) === e.target.value); const ci = c && options.cropInfo ? options.cropInfo[String(c.id)] : null;
            const patch: Partial<DocLine> = { crop_id: e.target.value || null };
            // Fill what is still empty: the crop name, the unit and the last price it sold for (this customer's first)
            if (c && !l.description) patch.description = cropName(c);
            if (ci && ci.last_unit && (!l.quantity || l.unit === 'kg')) patch.unit = ci.last_unit;
            if (ci && ci.last_price && (l.unit_price === '' || l.unit_price === null || l.unit_price === undefined)) patch.unit_price = ci.last_price;
            set(l.key, patch);
          }}><option value="">—</option>{(options.crops || []).map((c) => <option key={c.id} value={c.id}>{cropName(c)}</option>)}</select>
            {info(l) && (() => { const ci = info(l); const q = l.unit === 'kg' ? Number(l.quantity) || 0 : 0; const have = ci.stock_kg + ci.growing_kg;
              return <span className="hint" title={ci.price_source ? L('Last price', '上次价格') + ': ' + money(ci.last_price) + ' / ' + ci.last_unit + (ci.price_source === 'customer' ? L(' (this customer)', '（该客户）') : '') : ''}>
                {L('Stock', '库存')} {num(ci.stock_kg, 0)} kg{ci.growing_kg > 0 ? ' · ' + L('growing', '在种') + ' ' + num(ci.growing_kg, 0) + ' kg' + (ci.next_ready ? ' (' + L('from', '自') + ' ' + String(ci.next_ready).slice(5, 10) + ')' : '') : ''}
                {l.unit === 'kg' && q > have ? <span className="down"> · {L('short', '缺')} {num(q - have, 0)} kg → {L('production', '生产')}</span> : null}
                {l.unit !== 'kg' && l.quantity ? <span> · {L('non-kg lines are produced to order', '非 kg 明细按单生产')}</span> : null}
              </span>; })()}</td>
        </> : <td><select className="input" value={l.material_id || ''} onChange={(e) => { const m = (options.materials || []).find((x) => String(x.id) === e.target.value); set(l.key, m ? { material_id: m.id, unit: m.unit, unit_price: l.unit_price === '' ? m.unit_cost : l.unit_price } : { material_id: null }); }}>
          <option value="">{L('— select —', '— 请选择 —')}</option>{(options.materials || []).map((m) => <option key={m.id} value={m.id}>{matName(m)}</option>)}</select></td>}
        <td><input className="input" value={l.description || ''} onChange={(e) => set(l.key, { description: e.target.value })} placeholder={kind === 'so' ? L('Required', '必填') : L('Optional', '可选')} /></td>
        <td className="num"><input className="input" type="number" min="0" step="any" style={{ textAlign: 'right' }} value={l.quantity} onChange={(e) => set(l.key, { quantity: e.target.value })} /></td>
        <td>{kind === 'so' ? <input className="input" value={l.unit || ''} disabled={!!l.batch_id} onChange={(e) => set(l.key, { unit: e.target.value })} /> : <span className="dim">{l.unit || '—'}</span>}</td>
        <td className="num"><input className="input" type="number" min="0" step="any" style={{ textAlign: 'right' }} value={l.unit_price} onChange={(e) => set(l.key, { unit_price: e.target.value })} /></td>
        <td className="num"><b>{money(amount(l))}</b></td>
        <td><button className="act" title={L('Remove line', '删除行')} aria-label={L('Remove line', '删除行')} disabled={lines.length <= 1} onClick={() => setLines(lines.filter((x) => x.key !== l.key))}><Trash2 size={15} /></button></td>
      </tr>)}</tbody>
    </table></div>
    <div className="row mt"><Btn size="sm" icon={<Plus size={14} />} onClick={() => setLines(lines.concat([newLine({ unit: kind === 'so' ? 'kg' : '' })]))}>{L('Add line', '添加行')}</Btn><div className="spacer" style={{ flex: 1 }} />
      <span className="dim">{L('Subtotal', '小计')}</span><b>{money(sub)}</b><span className="dim">{L('Tax', '税额')} ({num(taxRate, 1)}%)</span><b>{money(tax)}</b><span className="dim">{L('Total', '合计')}</span><b style={{ fontSize: 16 }}>{money(sub + tax)} {currency || CUR}</b></div>
  </div>;
}

/** Record a payment against an invoice (AR receipt or AP payment). */
export function PaymentForm({ inv, onClose, onSaved }: { inv: any; onClose: () => void; onSaved: () => void }) {
  const { L } = useApp();
  const balance = Math.round((Number(inv.total) - Number(inv.paid_amount)) * 100) / 100;
  const cur = inv.currency || CUR; const foreign = cur !== CUR;
  const fields: FieldDef[] = [
    { name: 'amount', label: L('Amount', '金额') + ' (' + cur + ')', type: 'number', required: true, hint: L('Open balance', '未结余额') + ': ' + money(balance) + ' ' + cur },
    { name: 'pay_date', label: L('Date', '日期'), type: 'date', required: true },
    { name: 'method', label: L('Method', '方式'), type: 'select', required: true, options: [['bank', L('Bank transfer', '银行转账')], ['cash', L('Cash', '现金')], ['wechat', L('WeChat Pay', '微信支付')], ['alipay', L('Alipay', '支付宝')], ['cheque', L('Cheque', '支票')], ['card', L('Card', '银行卡')], ['other', L('Other', '其他')]].map((x) => ({ value: x[0], label: x[1] })) },
    ...(foreign ? [{ name: 'fx_rate', label: L('Actual rate', '实际汇率') + ' (1 ' + cur + ' = ? ' + CUR + ')', type: 'number', hint: L('Empty = the rate entered for the payment date. Invoice rate', '留空 = 付款日录入的汇率。发票汇率') + ': ' + Number(inv.fx_rate || 1) + '. ' + L('The difference is booked as an exchange gain or loss.', '差额记入汇兑损益。') } as FieldDef] : []),
    { name: 'reference', label: L('Reference', '参考号') }, { name: 'notes', label: L('Notes', '备注'), type: 'textarea' }
  ];
  return <ResourceForm title={(inv.kind === 'ar' ? L('Receive Payment — ', '收款 — ') : L('Pay Bill — ', '付款 — ')) + inv.inv_no + (inv.party_name ? ' · ' + inv.party_name : '')} path={'/invoices/' + inv.id + '/payments'} method="POST" fields={fields} initial={{ amount: balance, pay_date: today(), method: 'bank' }} onClose={onClose} onSaved={onSaved} />;
}

/** Invoices list (AR, AP or both) with status filter, payment and cancel actions. */
export function InvoiceList({ kind, canWrite, onChanged, refreshKey }: { kind: 'ar' | 'ap' | 'all'; canWrite: boolean; onChanged?: () => void; refreshKey?: number }) {
  const { L } = useApp();
  const [status, setStatus] = useState('unpaid'); const [page, setPage] = useState(1); const [k, setK] = useState(kind === 'all' ? 'all' : kind);
  const [pay, setPay] = useState<any>(null); const [cancel, setCancel] = useState<any>(null);
  const st = status === 'unpaid' ? '' : status;
  const q = useApi<any>('/invoices?pageSize=15&page=' + page + '&kind=' + k + (st ? '&status=' + st : '') + (status === 'unpaid' ? '&unpaid=1&sort=due_date&dir=asc' : ''), { deps: [refreshKey] });
  const done = () => { q.reload(true); if (onChanged) onChanged(); };
  return <>
    <div className="row" style={{ marginBottom: 10, gap: 8 }}>
      {kind === 'all' && <Select value={k} onChange={(v) => { setK(v as any); setPage(1); }} options={[{ value: 'all', label: L('Receivable & payable', '应收与应付') }, { value: 'ar', label: L('Receivable (customers)', '应收（客户）') }, { value: 'ap', label: L('Payable (suppliers)', '应付（供应商）') }]} />}
      <Select value={status} onChange={(v) => { setStatus(v); setPage(1); }} options={[{ value: 'unpaid', label: L('Unpaid', '未结清') }, { value: 'all', label: L('All statuses', '全部状态') }, { value: 'open', label: L('Open', '待付') }, { value: 'partial', label: L('Partially paid', '部分已付') }, { value: 'paid', label: L('Paid', '已付清') }, { value: 'cancelled', label: L('Cancelled', '已取消') }]} />
    </div>
    <Async q={q}>{(data) => <>
      <Table rows={data.rows} empty={L('No invoices', '暂无发票')} columns={[
        { key: 'inv_no', label: L('No.', '单号'), render: (r: any) => <b>{r.inv_no}</b> },
        { key: 'kind', label: L('Type', '类型'), render: (r: any) => r.kind === 'ar' ? L('Receivable', '应收') : L('Payable', '应付') },
        { key: 'party_name', label: L('Customer / supplier', '客户/供应商') },
        { key: 'src', label: L('Source', '来源'), render: (r: any) => r.so_no || r.po_no || L('Manual', '手工') },
        { key: 'issue_date', label: L('Issued', '开票日'), render: (r: any) => d(r.issue_date) },
        { key: 'due_date', label: L('Due', '到期日'), render: (r: any) => <span className={Number(r.overdue) ? 'down' : ''}>{d(r.due_date)}{Number(r.overdue) ? ' (' + r.days_overdue + ' ' + L('d late', '天逾期') + ')' : ''}</span> },
        { key: 'total', label: L('Total', '合计') + ' (' + CUR + ')', num: true, render: (r: any) => <Amt v={r.total} c={r.currency} /> },
        { key: 'balance', label: L('Balance', '余额'), num: true, render: (r: any) => <Amt v={r.balance} c={r.currency} strong /> },
        { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={Number(r.overdue) ? 'overdue' : r.status} /> },
        { key: 'a', label: '', render: (r: any) => canWrite && <span className="actions">
          {(r.status === 'open' || r.status === 'partial') && <Btn size="sm" icon={<Banknote size={14} />} onClick={() => setPay(r)}>{r.kind === 'ar' ? L('Receive', '收款') : L('Pay', '付款')}</Btn>}
          {r.status === 'open' && <button className="act" title={L('Cancel invoice', '取消发票')} aria-label={L('Cancel invoice', '取消发票')} onClick={() => setCancel(r)}><XCircle size={15} /></button>}
        </span> }
      ]} />
      <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
    </>}</Async>
    {pay && <PaymentForm inv={pay} onClose={() => setPay(null)} onSaved={done} />}
    {cancel && <Confirm danger title={L('Cancel invoice', '取消发票')} message={L('Cancel ' + cancel.inv_no + '? Its source order can then be invoiced again.', '取消 ' + cancel.inv_no + '？取消后来源订单可重新开票。')} confirmLabel={L('Cancel invoice', '取消发票')}
      onConfirm={async () => { await api('/invoices/' + cancel.id + '/cancel', { method: 'POST' }); done(); }} onClose={() => setCancel(null)} />}
  </>;
}

/** Horizontal bars for a ranked list (top customers, supplier spend, aging buckets). */
export function RankBars({ rows, color }: { rows: { label: string; value: number; sub?: string }[]; color: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return <div>{rows.map((r) => <div key={r.label} style={{ padding: '6px 0' }}>
    <div className="row" style={{ fontSize: 13 }}><span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.label}</span><b>{money(r.value)}</b>{r.sub && <span className="dim" style={{ fontSize: 12 }}>{r.sub}</span>}</div>
    <div className="bar-track"><div className="bar-fill" style={{ width: (100 * Math.max(0, r.value) / max) + '%', background: color }} /></div>
  </div>)}</div>;
}
