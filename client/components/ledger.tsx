import React, { useState } from 'react';
import { Plus, Trash2, BookOpen, Send, Scale, CheckCircle2, AlertTriangle } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, d, today } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, Select, Pager, Modal, Empty } from './ui';
import { CrudPanel } from './crud';
import { money, CUR } from './erp';

const TYPES = ['asset', 'liability', 'equity', 'revenue', 'expense'];
function typeLabel(L: (e: string, z: string) => string, t: string) {
  return ({ asset: L('Asset', '资产'), liability: L('Liability', '负债'), equity: L('Equity', '所有者权益'), revenue: L('Revenue', '收入'), expense: L('Expense', '费用') } as any)[t] || t;
}
function srcLabel(L: (e: string, z: string) => string, s: string) {
  return ({ manual: L('Manual', '手工'), invoice: L('Invoice', '发票'), payment: L('Payment', '收付款'), expense: L('Expense', '费用'), payroll: L('Payroll', '工资计提'), payroll_pay: L('Wages paid', '工资发放') } as any)[s] || s;
}

/** Manual journal entry: at least two lines, each either a debit or a credit; totals must balance. */
function JournalForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { L, lang, toast } = useApp();
  const accts = useApi<any>('/gl-accounts?pageSize=500');
  const [date, setDate] = useState(today()); const [memo, setMemo] = useState('');
  const [lines, setLines] = useState<any[]>([{ account_id: '', debit: '', credit: '', memo: '' }, { account_id: '', debit: '', credit: '', memo: '' }]);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const dr = lines.reduce((s, l) => s + (Number(l.debit) || 0), 0), cr = lines.reduce((s, l) => s + (Number(l.credit) || 0), 0);
  const diff = Math.round((dr - cr) * 100) / 100;
  const set = (i: number, k: string, v: any) => setLines(lines.map((l, j) => j === i ? Object.assign({}, l, { [k]: v }, k === 'debit' && v ? { credit: '' } : {}, k === 'credit' && v ? { debit: '' } : {}) : l));
  const save = async () => {
    setBusy(true); setErr('');
    try {
      await api('/gl/journals', { method: 'POST', body: { entry_date: date, memo, lines: lines.filter((l) => l.account_id).map((l) => ({ account_id: Number(l.account_id), debit: Number(l.debit) || 0, credit: Number(l.credit) || 0, memo: l.memo || null })) } });
      toast(L('Journal posted', '凭证已过账'), 'success'); onSaved(); onClose();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const opts = accts.data ? accts.data.rows.filter((a: any) => a.is_active).map((a: any) => ({ value: a.id, label: a.code + ' · ' + (lang === 'zh' && a.name_zh ? a.name_zh : a.name) })) : [];
  return (
    <Modal wide title={L('New Journal Entry', '新建记账凭证')} onClose={onClose} footer={<><Btn onClick={onClose}>{L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy} disabled={diff !== 0 || dr <= 0} onClick={save}>{L('Post journal', '过账')}</Btn></>}>
      <div className="form-grid">
        <div className="field"><label>{L('Date', '日期')}</label><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div>
        <div className="field"><label>{L('Memo', '摘要')}</label><input className="input" value={memo} onChange={(e) => setMemo(e.target.value)} placeholder={L('e.g. Opening balances, depreciation, correction of JE-…', '如：期初余额、折旧、更正凭证…')} /></div>
      </div>
      <table className="tbl doc-lines mt">
        <colgroup><col style={{ width: '42%' }} /><col style={{ width: '16%' }} /><col style={{ width: '16%' }} /><col /><col style={{ width: 36 }} /></colgroup>
        <thead><tr><th>{L('Account', '科目')}</th><th className="num">{L('Debit', '借方')}</th><th className="num">{L('Credit', '贷方')}</th><th>{L('Line memo', '行摘要')}</th><th /></tr></thead>
        <tbody>{lines.map((l, i) => <tr key={i}>
          <td><Select value={l.account_id} onChange={(v) => set(i, 'account_id', v)} options={[{ value: '', label: L('Choose account…', '选择科目…') }].concat(opts)} style={{ width: '100%' }} /></td>
          <td><input className="input" type="number" min="0" step="0.01" value={l.debit} onChange={(e) => set(i, 'debit', e.target.value)} style={{ textAlign: 'right' }} /></td>
          <td><input className="input" type="number" min="0" step="0.01" value={l.credit} onChange={(e) => set(i, 'credit', e.target.value)} style={{ textAlign: 'right' }} /></td>
          <td><input className="input" value={l.memo} onChange={(e) => set(i, 'memo', e.target.value)} /></td>
          <td>{lines.length > 2 && <button className="act del" aria-label={L('Remove line', '删除行')} onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 size={15} /></button>}</td>
        </tr>)}</tbody>
        <tfoot><tr><td><Btn size="sm" icon={<Plus size={14} />} onClick={() => setLines(lines.concat([{ account_id: '', debit: '', credit: '', memo: '' }]))}>{L('Add line', '添加行')}</Btn></td>
          <td className="num"><b>{money(dr)}</b></td><td className="num"><b>{money(cr)}</b></td>
          <td colSpan={2}>{diff === 0 ? (dr > 0 ? <span className="up row"><CheckCircle2 size={15} />{L('Balanced', '借贷平衡')}</span> : null) : <span className="down row"><AlertTriangle size={15} />{L('Difference ', '差额 ')}{money(Math.abs(diff))}</span>}</td></tr></tfoot>
      </table>
      {err && <p className="err-text">{err}</p>}
    </Modal>
  );
}

function JournalDetail({ id, canWrite, onClose, onChanged }: { id: number; canWrite: boolean; onClose: () => void; onChanged: () => void }) {
  const { L, lang, toast } = useApp();
  const q = useApi<any>('/gl/journals/' + id);
  const [reason, setReason] = useState(''); const [busy, setBusy] = useState(false);
  return (
    <Modal wide title={L('Journal ', '凭证 ') + (q.data ? q.data.journal_no : '')} onClose={onClose}>
      <Async q={q}>{(j) => <>
        <dl className="kv" style={{ marginTop: 0 }}>
          <dt>{L('Date', '日期')}</dt><dd>{d(j.entry_date)}</dd><dt>{L('Memo', '摘要')}</dt><dd>{j.memo}</dd>
          <dt>{L('Source', '来源')}</dt><dd>{srcLabel(L, j.source_type)}{j.source_id ? ' #' + j.source_id : ''}</dd>
          <dt>{L('Status', '状态')}</dt><dd><Pill status={j.status} /></dd><dt>{L('Entered by', '制单人')}</dt><dd>{j.username || '—'}</dd>
        </dl>
        <Table rows={j.lines} columns={[
          { key: 'code', label: L('Account', '科目'), render: (l: any) => <span><b>{l.code}</b> {lang === 'zh' && l.name_zh ? l.name_zh : l.name}</span> },
          { key: 'debit', label: L('Debit', '借方'), num: true, render: (l: any) => Number(l.debit) ? money(l.debit) : '' },
          { key: 'credit', label: L('Credit', '贷方'), num: true, render: (l: any) => Number(l.credit) ? money(l.credit) : '' },
          { key: 'memo', label: L('Memo', '摘要'), render: (l: any) => [l.memo, l.greenhouse_code].filter(Boolean).join(' · ') || '—' }
        ]} />
        {canWrite && j.source_type === 'manual' && j.status === 'posted' && <div className="row mt">
          <input className="input" style={{ flex: 1 }} placeholder={L('Reason for voiding', '作废原因')} value={reason} onChange={(e) => setReason(e.target.value)} />
          <Btn kind="danger" busy={busy} disabled={!reason.trim()} onClick={async () => { setBusy(true); try { await api('/gl/journals/' + j.id + '/void', { method: 'POST', body: { reason } }); toast(L('Journal voided', '凭证已作废'), 'success'); onChanged(); onClose(); } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); } }}>{L('Void journal', '作废凭证')}</Btn>
        </div>}
        {j.source_type !== 'manual' && <p className="dim" style={{ fontSize: 12.5 }}>{L('Automatic journals cannot be changed. Post a manual journal to correct one.', '自动凭证不可修改，如需更正请录入手工凭证。')}</p>}
      </>}</Async>
    </Modal>
  );
}

function AccountLedger({ acct, from, to, onClose }: { acct: any; from: string; to: string; onClose: () => void }) {
  const { L, lang } = useApp();
  const q = useApi<any>('/gl/accounts/' + acct.id + '/ledger?from=' + from + '&to=' + to);
  return (
    <Modal wide title={acct.code + ' · ' + (lang === 'zh' && acct.name_zh ? acct.name_zh : acct.name)} onClose={onClose}>
      <Async q={q}>{(x) => <>
        <p className="dim" style={{ marginTop: 0 }}>{from} ~ {to} · {L('Opening', '期初')} <b>{money(x.opening)}</b> · {L('Closing', '期末')} <b>{money(x.closing)}</b> {CUR}</p>
        <div className="table-wrap" style={{ maxHeight: '55vh', overflow: 'auto' }}><Table rows={x.rows} empty={L('No entries in this period', '该期间无记录')} columns={[
          { key: 'entry_date', label: L('Date', '日期'), render: (r: any) => d(r.entry_date) }, { key: 'journal_no', label: L('Journal', '凭证'), render: (r: any) => <b>{r.journal_no}</b> },
          { key: 'memo', label: L('Memo', '摘要'), render: (r: any) => r.line_memo || r.memo }, { key: 'debit', label: L('Debit', '借方'), num: true, render: (r: any) => Number(r.debit) ? money(r.debit) : '' },
          { key: 'credit', label: L('Credit', '贷方'), num: true, render: (r: any) => Number(r.credit) ? money(r.credit) : '' }, { key: 'balance', label: L('Balance', '余额'), num: true, render: (r: any) => <b>{money(r.balance)}</b> }
        ]} /></div>
      </>}</Async>
    </Modal>
  );
}

/** General ledger (SRS 3.15): statements, trial balance, journals and chart of accounts over the Finance period. */
export function LedgerTab({ from, to }: { from: string; to: string }) {
  const { L, lang, can, toast } = useApp();
  const w = can('finance:write');
  const [view, setView] = useState('tb'); const [tick, setTick] = useState(0); const [page, setPage] = useState(1); const [src, setSrc] = useState('all');
  const [newJ, setNewJ] = useState(false); const [jid, setJid] = useState<number | null>(null); const [acct, setAcct] = useState<any>(null); const [busy, setBusy] = useState(false);
  const changed = () => setTick((x) => x + 1);
  const pend = useApi<any>('/gl/unposted', { deps: [tick] });
  const sum = useApi<any>('/gl/summary?from=' + from + '&to=' + to, { deps: [tick] });
  const tb = useApi<any>(view === 'tb' ? '/gl/trial-balance?from=' + from + '&to=' + to : null, { deps: [tick] });
  const js = useApi<any>(view === 'journals' ? '/gl/journals?pageSize=25&page=' + page + '&from=' + from + '&to=' + to + '&source_type=' + src : null, { deps: [tick] });
  const post = async () => {
    setBusy(true);
    try { const r = await api<any>('/gl/post-operations', { method: 'POST', body: {} }); toast(L('Posted ', '已过账 ') + r.posted + L(' journals', ' 张凭证'), 'success'); changed(); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  return (
    <>
      <Async q={sum}>{(s) => <div className="kpis">
        <Kpi icon={<BookOpen size={24} />} color="var(--good)" label={L('Revenue (ledger)', '收入（总账）')} value={num(s.income.revenue)} unit={CUR} />
        <Kpi icon={<BookOpen size={24} />} color="var(--s3)" label={L('Expenses (ledger)', '费用（总账）')} value={num(s.income.expenses)} unit={CUR} />
        <Kpi icon={<Scale size={24} />} color="var(--s2)" label={L('Net income', '净利润')} value={<span className={s.income.net_income >= 0 ? '' : 'down'}>{num(s.income.net_income)}</span>} unit={CUR} />
        <Kpi icon={<Scale size={24} />} color="var(--s5)" label={L('Assets at ', '资产 截至 ') + to} value={num(s.balance.assets)} unit={CUR} sub={<span className="muted">{L('Liabilities', '负债')} {num(s.balance.liabilities)} · {L('Equity', '权益')} {num(s.balance.equity + s.balance.earnings_to_date)}</span>} />
        <Kpi icon={Math.abs(s.balance.check) < 0.01 ? <CheckCircle2 size={24} /> : <AlertTriangle size={24} />} color={Math.abs(s.balance.check) < 0.01 ? 'var(--good)' : 'var(--critical)'} label={L('Balance check', '平衡校验')} value={Math.abs(s.balance.check) < 0.01 ? L('Balanced', '平衡') : num(s.balance.check, 2)} title={L('Assets = liabilities + equity + earnings to date', '资产 = 负债 + 权益 + 累计利润')} />
      </div>}</Async>
      <Panel title={L('General Ledger', '总账')} right={<>
        <Select value={view} onChange={(v) => { setView(v); setPage(1); }} options={[{ value: 'tb', label: L('Trial balance', '试算平衡表') }, { value: 'journals', label: L('Journals', '记账凭证') }, { value: 'accounts', label: L('Chart of accounts', '会计科目') }]} />
        {w && <Btn size="sm" busy={busy} icon={<Send size={14} />} disabled={!pend.data || !pend.data.total} onClick={post} title={L('Create journals for invoices, payments, expenses and payroll not yet in the ledger', '为尚未入账的发票、收付款、费用和工资生成凭证')}>{L('Post operations', '业务过账')}{pend.data && pend.data.total ? ' (' + pend.data.total + ')' : ''}</Btn>}
        {w && <Btn size="sm" kind="primary" icon={<Plus size={14} />} onClick={() => setNewJ(true)}>{L('Journal', '凭证')}</Btn>}
      </>}>
        <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Double-entry ledger. "Post operations" turns invoices, payments, expenses and approved payroll into journals once each; automatic journals are locked, manual journals can be voided. Material issues are not posted, so the Profit & Loss tab (management view) can differ from the ledger.', '复式记账。"业务过账"将发票、收付款、费用和已审批工资各生成一次凭证；自动凭证锁定，手工凭证可作废。领料未过账，因此"损益"页（管理口径）可能与总账不同。')}</p>
        {view === 'tb' && <Async q={tb}>{(t) => <>
          <div className="table-wrap"><Table rows={t.rows.filter((r: any) => r.opening || r.debit || r.credit || r.closing)} onRowClick={(r: any) => setAcct(r)} empty={<Empty>{L('Nothing posted yet. Use "Post operations".', '尚无过账记录，请点击"业务过账"。')}</Empty>} columns={[
            { key: 'code', label: L('Code', '编码'), render: (r: any) => <b>{r.code}</b> }, { key: 'name', label: L('Account', '科目'), render: (r: any) => lang === 'zh' && r.name_zh ? r.name_zh : r.name },
            { key: 'acct_type', label: L('Type', '类型'), render: (r: any) => <span className="tag">{typeLabel(L, r.acct_type)}</span> },
            { key: 'opening', label: L('Opening', '期初'), num: true, render: (r: any) => money(r.opening) }, { key: 'debit', label: L('Debit', '借方'), num: true, render: (r: any) => money(r.debit) },
            { key: 'credit', label: L('Credit', '贷方'), num: true, render: (r: any) => money(r.credit) },
            { key: 'closing_debit', label: L('Closing Dr', '期末借'), num: true, render: (r: any) => r.closing_debit ? <b>{money(r.closing_debit)}</b> : '' },
            { key: 'closing_credit', label: L('Closing Cr', '期末贷'), num: true, render: (r: any) => r.closing_credit ? <b>{money(r.closing_credit)}</b> : '' }
          ]} /></div>
          <div className="row mt" style={{ justifyContent: 'flex-end', gap: 18 }}>
            <span className="dim">{L('Total debit', '借方合计')} <b>{money(t.total_debit)}</b></span><span className="dim">{L('Total credit', '贷方合计')} <b>{money(t.total_credit)}</b></span>
            {t.balanced ? <Pill status="good" label={L('Trial balance agrees', '试算平衡')} /> : <Pill status="critical" label={L('Out of balance', '不平衡')} />}
          </div>
        </>}</Async>}
        {view === 'journals' && <>
          <div className="row" style={{ marginBottom: 8 }}><Select value={src} onChange={(v) => { setSrc(v); setPage(1); }} options={[{ value: 'all', label: L('All sources', '全部来源') }].concat(['manual', 'invoice', 'payment', 'expense', 'payroll', 'payroll_pay'].map((x) => ({ value: x, label: srcLabel(L, x) })))} /></div>
          <Async q={js}>{(x) => <>
            <div className="table-wrap"><Table rows={x.rows} onRowClick={(r: any) => setJid(r.id)} empty={L('No journals in this period', '该期间无凭证')} columns={[
              { key: 'journal_no', label: L('Journal', '凭证号'), render: (r: any) => <b>{r.journal_no}</b> }, { key: 'entry_date', label: L('Date', '日期'), render: (r: any) => d(r.entry_date) },
              { key: 'memo', label: L('Memo', '摘要') }, { key: 'source_type', label: L('Source', '来源'), render: (r: any) => <span className="tag">{srcLabel(L, r.source_type)}</span> },
              { key: 'amount', label: L('Amount', '金额'), num: true, render: (r: any) => money(r.amount) }, { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> }
            ]} /></div>
            {x.total > 25 && <Pager page={page} pageSize={25} total={x.total} onPage={setPage} />}
          </>}</Async>
        </>}
      </Panel>
      {view === 'accounts' && <div className="mt"><CrudPanel title={L('Chart of Accounts', '会计科目表')} path="/gl-accounts" noun={L('account', '科目')} canWrite={w} pageSize={100} refreshKey={tick} initial={{ acct_type: 'expense', is_active: 1 }}
        columns={[{ key: 'code', label: L('Code', '编码'), render: (r: any) => <b>{r.code}</b> }, { key: 'name', label: L('Name', '名称') }, { key: 'name_zh', label: L('Name (ZH)', '中文名'), render: (r: any) => r.name_zh || '—' },
          { key: 'acct_type', label: L('Type', '类型'), render: (r: any) => typeLabel(L, r.acct_type) }, { key: 'is_system', label: L('Used by automatic posting', '自动过账使用'), render: (r: any) => r.is_system ? L('Yes', '是') : '' },
          { key: 'is_active', label: L('Status', '状态'), render: (r: any) => <Pill status={r.is_active ? 'active' : 'inactive'} /> }]}
        fields={[{ name: 'code', label: L('Code', '编码'), required: true }, { name: 'acct_type', label: L('Type', '类型'), type: 'select', required: true, options: TYPES.map((t) => ({ value: t, label: typeLabel(L, t) })) },
          { name: 'name', label: L('Name', '名称'), required: true }, { name: 'name_zh', label: L('Name (ZH)', '中文名') }, { name: 'is_active', label: L('Active', '启用'), type: 'bool' }]} /></div>}
      {newJ && <JournalForm onClose={() => setNewJ(false)} onSaved={changed} />}
      {jid && <JournalDetail id={jid} canWrite={w} onClose={() => setJid(null)} onChanged={changed} />}
      {acct && <AccountLedger acct={acct} from={from} to={to} onClose={() => setAcct(null)} />}
    </>
  );
}
