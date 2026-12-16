import React, { useEffect, useState } from 'react';
import { Plus, Trash2, CheckCircle2, RotateCcw, Lock, Pencil, Wand2 } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, pct, CUR } from '../lib/format';
import { Panel, Kpi, Async, Btn, Table, Select, Pill, Modal, Confirm } from './ui';
import { BarChart, Legend, SERIES } from './charts';
import { ResourceForm } from './ResourceForm';
import { money } from './erp';

const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Finance → Budgets: yearly budgets per account and month, compared with the posted ledger (SRS 3.15). */
export function BudgetsTab() {
  const { L, can, toast, lang } = useApp();
  const w = can('finance:write'); const ap = can('finance:approve');
  const [tick, setTick] = useState(0); const changed = () => setTick((x) => x + 1);
  const list = useApi<any[]>('/finance/budgets', { deps: [tick] });
  const [sel, setSel] = useState<number | null>(null);
  const [form, setForm] = useState<any>(null); const [grid, setGrid] = useState<any>(null); const [fill, setFill] = useState<any>(null); const [del, setDel] = useState<any>(null);
  useEffect(() => { if (list.data && list.data.length && (sel === null || !list.data.some((b) => b.id === sel))) setSel(list.data[0].id); }, [list.data]);
  const b = list.data && list.data.find((x) => x.id === sel);
  const act = async (path: string, ok: string) => { try { await api(path, { method: 'POST', body: {} }); toast(ok, 'success'); changed(); } catch (e) { toast((e as Error).message, 'error'); } };
  const name = (r: any) => r.code + ' · ' + (lang === 'zh' && r.name_zh ? r.name_zh : r.name);
  return <>
    <Panel title={L('Budgets', '预算')} right={w && <Btn kind="accent" size="sm" icon={<Plus size={14} />} onClick={() => setForm({ fiscal_year: new Date().getFullYear(), code: 'BUD-' + new Date().getFullYear() })}>{L('New Budget', '新建预算')}</Btn>}>
      <Async q={list}>{(rows) => <Table rows={rows} empty={L('No budgets yet. A budget sets monthly amounts per revenue and expense account; the ledger supplies the actuals.', '暂无预算。预算按收入和费用科目设定每月金额，实际数取自总账。')} columns={[
        { key: 'code', label: L('Code', '编号'), render: (r: any) => <a className="link" onClick={() => setSel(r.id)} style={{ cursor: 'pointer', fontWeight: r.id === sel ? 700 : 500 }}>{r.code}</a> },
        { key: 'name', label: L('Name', '名称') }, { key: 'fiscal_year', label: L('Year', '年度') },
        { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
        { key: 'revenue', label: L('Revenue', '收入') + ' (' + CUR + ')', num: true, render: (r: any) => money(r.revenue) },
        { key: 'expense', label: L('Expenses', '费用'), num: true, render: (r: any) => money(r.expense) },
        { key: 'net', label: L('Net', '净额'), num: true, render: (r: any) => <b className={r.revenue - r.expense < 0 ? 'down' : ''}>{money(r.revenue - r.expense)}</b> },
        { key: 'line_count', label: L('Lines', '行数'), num: true }, { key: 'approved_by_name', label: L('Approved by', '审批人'), render: (r: any) => r.approved_by_name || '—' }
      ]} />}</Async>
    </Panel>
    {b && <BudgetCompare key={b.id + ':' + tick} b={b} actions={<div className="row" style={{ gap: 6 }}>
      {w && b.status === 'draft' && <Btn size="sm" icon={<Pencil size={14} />} onClick={async () => setGrid(await api('/finance/budgets/' + b.id))}>{L('Edit amounts', '编辑金额')}</Btn>}
      {w && b.status === 'draft' && <Btn size="sm" icon={<Wand2 size={14} />} onClick={() => setFill({ year: b.fiscal_year - 1, uplift_pct: 0 })}>{L('Fill from actuals', '按实际数填充')}</Btn>}
      {ap && b.status === 'draft' && <Btn size="sm" kind="primary" icon={<CheckCircle2 size={14} />} onClick={() => act('/finance/budgets/' + b.id + '/approve', L('Budget approved', '预算已审批'))}>{L('Approve', '审批')}</Btn>}
      {ap && b.status === 'approved' && <Btn size="sm" icon={<Lock size={14} />} onClick={() => act('/finance/budgets/' + b.id + '/close', L('Budget closed', '预算已关闭'))}>{L('Close', '关闭')}</Btn>}
      {ap && b.status !== 'draft' && <Btn size="sm" icon={<RotateCcw size={14} />} onClick={() => act('/finance/budgets/' + b.id + '/reopen', L('Budget reopened as draft', '预算已退回草稿'))}>{L('Reopen', '退回草稿')}</Btn>}
      {can('finance:delete') && b.status === 'draft' && <button className="act" title={L('Delete', '删除')} aria-label={L('Delete', '删除')} onClick={() => setDel(b)}><Trash2 size={15} /></button>}
    </div>} name={name} />}
    {form && <ResourceForm title={L('New Budget', '新建预算')} path="/finance/budgets" method="POST" initial={form} onClose={() => setForm(null)} onSaved={(r: any) => { changed(); if (r && r.id) setSel(r.id); }} fields={[
      { name: 'code', label: L('Code', '编号'), required: true }, { name: 'fiscal_year', label: L('Fiscal year', '会计年度'), type: 'number', required: true },
      { name: 'name', label: L('Name', '名称'), required: true, full: true }, { name: 'notes', label: L('Notes', '备注'), type: 'textarea' }]} />}
    {fill && b && <ResourceForm title={L('Fill from Actuals — ', '按实际数填充 — ') + b.code} path={'/finance/budgets/' + b.id + '/fill'} method="POST" initial={fill} onClose={() => setFill(null)} onSaved={changed} fields={[
      { name: 'year', label: L('Actuals of year', '取实际数的年度'), type: 'number', required: true, hint: L('Posted revenue and expenses of that year, month by month, for the whole farm. Replaces the current amounts.', '该年度已过账的收入和费用（按月、全场），将替换当前金额。') },
      { name: 'uplift_pct', label: L('Change (%)', '调整 (%)'), type: 'number', hint: L('e.g. 5 = 5 % more than last year', '如 5 = 比上年多 5%') }]} />}
    {grid && <BudgetGrid b={grid} onClose={() => setGrid(null)} onSaved={changed} />}
    {del && <Confirm danger title={L('Delete budget', '删除预算')} message={L('Delete ' + del.code + ' and all its amounts?', '删除 ' + del.code + ' 及其全部金额？')} confirmLabel={L('Delete', '删除')} onConfirm={async () => { await api('/finance/budgets/' + del.id, { method: 'DELETE' }); setSel(null); changed(); }} onClose={() => setDel(null)} />}
  </>;
}

function BudgetCompare({ b, actions, name }: { b: any; actions: React.ReactNode; name: (r: any) => string }) {
  const { L } = useApp();
  const [through, setThrough] = useState('');
  const q = useApi<any>('/finance/budgets/' + b.id + '/compare' + (through ? '?through=' + through : ''), { deps: [through] });
  return <Async q={q}>{(c) => <>
    <div className="kpis mt">
      <Kpi icon={<CheckCircle2 size={22} />} color="var(--good)" label={L('Revenue vs budget', '收入 对比 预算')} value={num(c.totals.revenue.actual)} unit={CUR} sub={<span className="muted">{L('Budget', '预算')} {num(c.totals.revenue.budget)} · {pct(c.totals.revenue.budget ? 100 * c.totals.revenue.actual / c.totals.revenue.budget : null)}</span>} />
      <Kpi icon={<CheckCircle2 size={22} />} color="var(--warning)" label={L('Expenses vs budget', '费用 对比 预算')} value={num(c.totals.expense.actual)} unit={CUR} sub={<span className={c.totals.expense.actual > c.totals.expense.budget ? 'down' : 'muted'}>{L('Budget', '预算')} {num(c.totals.expense.budget)} · {pct(c.totals.expense.budget ? 100 * c.totals.expense.actual / c.totals.expense.budget : null)}</span>} />
      <Kpi icon={<CheckCircle2 size={22} />} color={c.net.variance >= 0 ? 'var(--good)' : 'var(--critical)'} label={L('Net result', '净结果')} value={<span className={c.net.actual < 0 ? 'down' : ''}>{num(c.net.actual)}</span>} unit={CUR} sub={<span className={c.net.variance >= 0 ? 'up' : 'down'}>{c.net.variance >= 0 ? '+' : ''}{num(c.net.variance)} {L('vs budget', '对比预算')}</span>} />
      <Kpi icon={<Lock size={22} />} color="var(--s5)" label={L('Year budget (net)', '全年预算（净额）')} value={num(c.net.budget_year)} unit={CUR} sub={<span className="muted">{c.through ? L('Compared through ', '对比至 ') + MONTHS_EN[c.through - 1] : L('Year not started', '年度未开始')}</span>} />
    </div>
    <div className="grid mt">
      <Panel title={b.code + ' · ' + b.name + ' (' + b.fiscal_year + ')'} right={<div className="row" style={{ gap: 8 }}>
        <Select value={through} ariaLabel={L('Through month', '截至月份')} onChange={setThrough} options={[{ value: '', label: L('Year to date', '年初至今') }].concat(MONTHS_EN.map((m, i) => ({ value: String(i + 1), label: L('Through ', '截至 ') + m })))} />{actions}</div>}>
        <Table rows={c.rows} rowKey={(r: any) => r.account_id + ':' + r.greenhouse_id} empty={L('No amounts yet: use Edit amounts or Fill from actuals', '尚无金额：请使用“编辑金额”或“按实际数填充”')} columns={[
          { key: 'code', label: L('Account', '科目'), render: (r: any) => <span>{name(r)}{r.not_budgeted && <span className="muted" style={{ fontSize: 12 }}> · {L('not budgeted', '未编预算')}</span>}</span> },
          { key: 'greenhouse_code', label: L('Greenhouse', '温室'), render: (r: any) => r.greenhouse_code || L('Whole farm', '全场') },
          { key: 'budget_ytd', label: L('Budget', '预算'), num: true, render: (r: any) => money(r.budget_ytd) },
          { key: 'actual_ytd', label: L('Actual', '实际'), num: true, render: (r: any) => <b>{money(r.actual_ytd)}</b> },
          { key: 'variance', label: L('Variance', '差异'), num: true, render: (r: any) => <span className={r.variance >= 0 ? 'up' : 'down'} title={L('Positive = favourable (more revenue or less cost than budgeted)', '正数 = 有利（收入高于或成本低于预算）')}>{r.variance >= 0 ? '+' : ''}{money(r.variance)}{r.variance_pct !== null ? ' (' + num(r.variance_pct, 1) + '%)' : ''}</span> },
          { key: 'total', label: L('Year budget', '全年预算'), num: true, render: (r: any) => money(r.total) },
          { key: 'used_pct', label: L('Used', '已用'), num: true, render: (r: any) => r.used_pct === null ? '—' : <span className={r.acct_type === 'expense' && r.used_pct > 100 ? 'down' : ''}>{num(r.used_pct, 1)}%</span> }
        ]} />
        <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Actuals are posted ledger journals in ', '实际数为已过账的总账凭证，单位 ') + c.base_currency + L('. Post operations under General Ledger to bring recent invoices, payments, expenses and payroll in.', '。请在“总账”中执行“过账业务”以纳入最近的发票、收付款、费用和工资。')}</p>
      </Panel>
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.4fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={L('Net result by month', '每月净结果') + ' (k ' + CUR + ')'}>
          <Legend items={[{ name: L('Budget', '预算'), color: SERIES[4] }, { name: L('Actual', '实际'), color: SERIES[0] }]} />
          <BarChart x={c.monthly.map((m: any) => MONTHS_EN[m.month - 1])} digits={1} height={200} series={[{ name: L('Budget', '预算'), color: SERIES[4], values: c.monthly.map((m: any) => m.budget_net / 1000) }, { name: L('Actual', '实际'), color: SERIES[0], values: c.monthly.map((m: any) => m.actual_net === null ? null : m.actual_net / 1000) }]} />
        </Panel>
        <Panel title={L('Over budget', '超出预算')}>
          {c.over.length ? <Table rows={c.over} rowKey={(r: any) => r.code + (r.greenhouse_code || '')} columns={[
            { key: 'code', label: L('Account', '科目'), render: (r: any) => r.code + ' ' + r.name + (r.greenhouse_code ? ' · ' + r.greenhouse_code : '') },
            { key: 'over_by', label: L('Over by', '超出'), num: true, render: (r: any) => <b className="down">{money(r.over_by)}</b> },
            { key: 'variance_pct', label: '%', num: true, render: (r: any) => r.variance_pct === null ? '—' : num(-r.variance_pct, 1) + '%' }]} />
            : <p className="dim" style={{ margin: 0 }}>{L('No expense account is over its budget.', '没有费用科目超出预算。')}</p>}
        </Panel>
      </div>
    </div>
  </>}</Async>;
}

/** Grid editor: one row per account (and greenhouse), twelve months. Typing a year total spreads it evenly. */
function BudgetGrid({ b, onClose, onSaved }: { b: any; onClose: () => void; onSaved: () => void }) {
  const { L, lang, toast } = useApp();
  const accts = useApi<any>('/gl-accounts?pageSize=300');
  const ghs = useApi<any>('/greenhouses?pageSize=100');
  const [rows, setRows] = useState<any[]>(() => b.lines.map((l: any) => ({ account_id: l.account_id, greenhouse_id: l.greenhouse_id || 0, months: l.months.slice() })));
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const options = accts.data ? accts.data.rows.filter((a: any) => a.acct_type === 'revenue' || a.acct_type === 'expense') : [];
  const setRow = (i: number, p: any) => setRows(rows.map((r, j) => j === i ? Object.assign({}, r, p) : r));
  const total = (r: any) => r.months.reduce((s: number, v: any) => s + (Number(v) || 0), 0);
  const save = async () => {
    setBusy(true); setErr('');
    try { await api('/finance/budgets/' + b.id + '/lines', { method: 'PUT', body: { lines: rows.filter((r) => r.account_id).map((r) => ({ account_id: Number(r.account_id), greenhouse_id: Number(r.greenhouse_id) || 0, months: r.months.map((v: any) => Number(v) || 0) })) } }); toast(L('Budget saved', '预算已保存'), 'success'); onSaved(); onClose(); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const sumMonth = (m: number, type: string) => rows.reduce((s, r) => { const a = options.find((x: any) => String(x.id) === String(r.account_id)); return s + (a && a.acct_type === type ? Number(r.months[m]) || 0 : 0); }, 0);
  return <Modal wide title={L('Budget amounts — ', '预算金额 — ') + b.code + ' (' + b.fiscal_year + ', ' + CUR + ')'} onClose={onClose} footer={<><Btn onClick={onClose}>{L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy} onClick={save}>{L('Save', '保存')}</Btn></>}>
    <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Revenue and expense accounts only. One account is budgeted either for the whole farm or per greenhouse. Typing a year total spreads it over the twelve months.', '仅限收入和费用科目。同一科目只能按全场或按温室编制。输入全年合计会平均分配到12个月。')}</p>
    <div className="table-wrap"><table className="tbl doc-lines" style={{ fontSize: 12.5 }}>
      <thead><tr><th style={{ minWidth: 200 }}>{L('Account', '科目')}</th><th style={{ minWidth: 110 }}>{L('Greenhouse', '温室')}</th>{MONTHS_EN.map((m) => <th key={m} className="num" style={{ minWidth: 74 }}>{m}</th>)}<th className="num" style={{ minWidth: 96 }}>{L('Year', '全年')}</th><th /></tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}>
        <td><select className="input" value={r.account_id || ''} onChange={(e) => setRow(i, { account_id: e.target.value })}><option value="">{L('— select —', '— 请选择 —')}</option>{options.map((a: any) => <option key={a.id} value={a.id}>{a.code} · {lang === 'zh' && a.name_zh ? a.name_zh : a.name}</option>)}</select></td>
        <td><select className="input" value={r.greenhouse_id} onChange={(e) => setRow(i, { greenhouse_id: Number(e.target.value) })}><option value={0}>{L('Whole farm', '全场')}</option>{ghs.data && ghs.data.rows.map((g: any) => <option key={g.id} value={g.id}>{g.code}</option>)}</select></td>
        {r.months.map((v: any, m: number) => <td key={m} className="num"><input className="input" type="number" min="0" step="any" style={{ textAlign: 'right', padding: '4px 6px' }} value={v} onChange={(e) => { const ms = r.months.slice(); ms[m] = e.target.value; setRow(i, { months: ms }); }} /></td>)}
        <td className="num"><input className="input" type="number" min="0" step="any" style={{ textAlign: 'right', padding: '4px 6px', fontWeight: 700 }} value={Math.round(total(r) * 100) / 100} onChange={(e) => { const t = Number(e.target.value) || 0; const each = Math.floor(t / 12 * 100) / 100; const ms = MONTHS_EN.map(() => each); ms[11] = Math.round((t - each * 11) * 100) / 100; setRow(i, { months: ms }); }} /></td>
        <td><button className="act" title={L('Remove line', '删除行')} aria-label={L('Remove line', '删除行')} onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 size={15} /></button></td>
      </tr>)}</tbody>
      <tfoot><tr><td colSpan={2} className="dim">{L('Net (revenue − expenses)', '净额（收入 − 费用）')}</td>{MONTHS_EN.map((m, k) => <td key={m} className="num"><b>{num(sumMonth(k, 'revenue') - sumMonth(k, 'expense'))}</b></td>)}<td className="num"><b>{num(MONTHS_EN.reduce((s, m, k) => s + sumMonth(k, 'revenue') - sumMonth(k, 'expense'), 0))}</b></td><td /></tr></tfoot>
    </table></div>
    <div className="row mt"><Btn size="sm" icon={<Plus size={14} />} onClick={() => setRows(rows.concat([{ account_id: '', greenhouse_id: 0, months: MONTHS_EN.map(() => 0) }]))}>{L('Add line', '添加行')}</Btn></div>
    {err && <p className="err-text" role="alert">{err}</p>}
  </Modal>;
}
