import React, { useState } from 'react';
import { Plus, Pencil, Trash2, Play, Eye, X, CalendarClock } from 'lucide-react';
import { useApp, LANGS } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, dt, d, today, addDays } from '../lib/format';
import { Panel, Async, Btn, Table, Modal, Confirm, Select, Empty, Pill } from './ui';
import { useGreenhouses } from './common';

/** Custom reports (SRS 3.19): pick a dataset, columns or groups with totals, filters and a sort; save, run or schedule. */
type Cond = { col: string; op: string; value: string };
type Def = { dataset: string; columns: string[]; group_by: { col: string; grain: string | null }[]; measures: { col: string; agg: string }[]; filters: { greenhouse_id: number | null; crop_id: number | null; conditions: Cond[] }; sort: { col: string; dir: string } | null };
const EMPTY: Def = { dataset: '', columns: [], group_by: [], measures: [], filters: { greenhouse_id: null, crop_id: null, conditions: [] }, sort: null };
const FORMAT_LABEL: Record<string, string> = { xlsx: 'Excel (.xlsx)', csv: 'CSV', pdf: 'PDF', json: 'JSON', xml: 'XML' };

function Builder({ initial, datasets, onClose, onSaved }: { initial: any; datasets: any[]; onClose: () => void; onSaved: () => void }) {
  const { L, lang, toast } = useApp();
  const ghs = useGreenhouses(); const crops = useApi<any>('/crops?limit=500');
  const [name, setName] = useState(initial.name || ''); const [desc, setDesc] = useState(initial.description || '');
  const [format, setFormat] = useState(initial.format || 'xlsx'); const [language, setLanguage] = useState(initial.language || lang); const [schedule, setSchedule] = useState(initial.schedule || 'none');
  const init: Def = Object.assign({}, EMPTY, initial.definition || {}, { filters: Object.assign({}, EMPTY.filters, (initial.definition || {}).filters || {}) });
  const [def, setDef] = useState<Def>(init);
  const [mode, setMode] = useState(init.group_by.length || init.measures.length ? 'grouped' : 'columns');
  const [from, setFrom] = useState(addDays(today(), -29)); const [to, setTo] = useState(today());
  const [prev, setPrev] = useState<any>(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const ds = datasets.filter((x) => x.key === def.dataset)[0];
  const lab = (c: any) => lang === 'zh' ? c.zh : c.en;
  const set = (p: Partial<Def>) => { setDef(Object.assign({}, def, p)); setPrev(null); };
  const setF = (p: any) => set({ filters: Object.assign({}, def.filters, p) });
  const pickDataset = (k: string) => { setDef(Object.assign({}, EMPTY, { dataset: k, filters: Object.assign({}, EMPTY.filters) })); setPrev(null); };
  const colOpts = ds ? ds.columns.map((c: any) => ({ value: c.key, label: lab(c) })) : [];
  const numOpts = ds ? ds.columns.filter((c: any) => c.type === 'num').map((c: any) => ({ value: c.key, label: lab(c) })) : [];
  const typeOf = (k: string) => { const c = ds && ds.columns.filter((x: any) => x.key === k)[0]; return c ? c.type : 'text'; };
  const body = () => {
    const d2: any = { dataset: def.dataset, filters: def.filters, sort: def.sort };
    if (mode === 'columns') { d2.columns = def.columns; d2.group_by = []; d2.measures = []; } else { d2.columns = []; d2.group_by = def.group_by; d2.measures = def.measures; }
    return d2;
  };
  const sortKeys = mode === 'columns' ? def.columns.map((k) => ({ value: k, label: colOpts.filter((o: any) => o.value === k)[0] ? colOpts.filter((o: any) => o.value === k)[0].label : k }))
    : def.group_by.map((g) => ({ value: g.col, label: (colOpts.filter((o: any) => o.value === g.col)[0] || { label: g.col }).label })).concat(def.measures.map((m) => ({ value: m.agg + '_' + m.col, label: m.agg + ' ' + (colOpts.filter((o: any) => o.value === m.col)[0] || { label: m.col }).label })));
  const preview = async () => { setErr(''); setBusy(true); try { setPrev(await api('/report-templates/preview', { method: 'POST', body: { definition: body(), period_start: from, period_end: to, language } })); } catch (e: any) { setErr(e.message); setPrev(null); } finally { setBusy(false); } };
  const save = async () => {
    setErr(''); setBusy(true);
    try {
      const b = { name, description: desc || null, definition: body(), format, language, schedule };
      if (initial.id) await api('/report-templates/' + initial.id, { method: 'PUT', body: b }); else await api('/report-templates', { method: 'POST', body: b });
      toast(L('Report template saved', '报表模板已保存'), 'success'); onSaved(); onClose();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const row = (label: string, el: React.ReactNode) => <div className="field"><label>{label}</label>{el}</div>;
  const xBtn = (on: () => void) => <button className="act del" type="button" title={L('Remove', '移除')} onClick={on}><X size={14} /></button>;
  return <Modal wide title={initial.id ? L('Edit Custom Report', '编辑自定义报表') : L('New Custom Report', '新建自定义报表')} onClose={onClose} footer={<>
    {err && <span className="down" style={{ marginRight: 'auto', fontSize: 13 }}>{err}</span>}
    <Btn onClick={onClose}>{L('Cancel', '取消')}</Btn>
    <Btn icon={<Eye size={15} />} disabled={!ds || busy} onClick={preview}>{L('Preview', '预览')}</Btn>
    <Btn kind="primary" disabled={!ds || !name.trim() || busy} busy={busy} onClick={save}>{L('Save', '保存')}</Btn></>}>
    <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 10 }}>
      {row(L('Name', '名称'), <input className="input" value={name} maxLength={150} onChange={(e) => setName(e.target.value)} />)}
      {row(L('Dataset', '数据集'), <Select value={def.dataset} onChange={pickDataset} options={[{ value: '', label: L('Choose…', '请选择…') }].concat(datasets.map((x) => ({ value: x.key, label: lab(x) })))} />)}
      {row(L('Description', '说明'), <input className="input" value={desc} maxLength={255} onChange={(e) => setDesc(e.target.value)} />)}
      <div className="grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0,1fr))', gap: 8 }}>
        {row(L('Format', '格式'), <Select value={format} onChange={setFormat} options={Object.keys(FORMAT_LABEL).map((k) => ({ value: k, label: FORMAT_LABEL[k] }))} />)}
        {row(L('Language', '语言'), <Select value={language} onChange={setLanguage} options={LANGS} />)}
        {row(L('Schedule', '定时'), <Select value={schedule} onChange={setSchedule} options={[{ value: 'none', label: L('On request', '手动') }, { value: 'daily', label: L('Daily (yesterday)', '每日（昨天）') }, { value: 'weekly', label: L('Weekly (last week)', '每周（上周）') }, { value: 'monthly', label: L('Monthly (last month)', '每月（上月）') }]} />)}
      </div>
    </div>
    {!ds ? <Empty>{L('Choose a dataset to build the report', '请先选择数据集')}</Empty> : <>
      <div className="row" style={{ gap: 6, margin: '12px 0 6px' }}>
        <b style={{ fontSize: 13 }}>{L('Layout', '布局')}</b>
        <Btn size="sm" kind={mode === 'columns' ? 'primary' : 'default'} onClick={() => { setMode('columns'); setPrev(null); set({ sort: null }); }}>{L('List of rows', '明细列表')}</Btn>
        <Btn size="sm" kind={mode === 'grouped' ? 'primary' : 'default'} onClick={() => { setMode('grouped'); setPrev(null); set({ sort: null }); }}>{L('Groups with totals', '分组汇总')}</Btn>
      </div>
      {mode === 'columns' ? <div className="chips" style={{ gap: 6 }}>
        {ds.columns.map((c: any) => { const on = def.columns.indexOf(c.key) >= 0; return <button key={c.key} type="button" className={'chip' + (on ? ' on' : '')} style={on ? { background: 'var(--primary-bg, var(--panel-hover))', borderColor: 'var(--primary-2)', fontWeight: 600 } : { cursor: 'pointer' }} onClick={() => set({ columns: on ? def.columns.filter((k) => k !== c.key) : def.columns.concat([c.key]) })}>{on ? '✓ ' : '+ '}{lab(c)}</button>; })}
      </div> : <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 12 }}>
        <div>
          <div className="dim" style={{ fontSize: 12.5, marginBottom: 4 }}>{L('Group by (up to 4)', '分组（最多 4 个）')}</div>
          {def.group_by.map((g, i) => <div className="row" key={i} style={{ gap: 6, marginBottom: 4 }}>
            <Select value={g.col} onChange={(v) => set({ group_by: def.group_by.map((x, j) => j === i ? { col: v, grain: typeOf(v) === 'date' ? x.grain : null } : x) })} options={colOpts} />
            {typeOf(g.col) === 'date' && <Select value={g.grain || ''} onChange={(v) => set({ group_by: def.group_by.map((x, j) => j === i ? { col: x.col, grain: v || null } : x) })} options={[{ value: '', label: L('exact', '原值') }, { value: 'day', label: L('by day', '按日') }, { value: 'week', label: L('by week', '按周') }, { value: 'month', label: L('by month', '按月') }]} />}
            {xBtn(() => set({ group_by: def.group_by.filter((_, j) => j !== i), sort: null }))}
          </div>)}
          {def.group_by.length < 4 && <Btn size="sm" icon={<Plus size={14} />} onClick={() => set({ group_by: def.group_by.concat([{ col: ds.columns[0].key, grain: ds.columns[0].type === 'date' ? 'month' : null }]) })}>{L('Add group', '添加分组')}</Btn>}
        </div>
        <div>
          <div className="dim" style={{ fontSize: 12.5, marginBottom: 4 }}>{L('Totals (up to 8)', '汇总（最多 8 个）')}</div>
          {def.measures.map((m, i) => <div className="row" key={i} style={{ gap: 6, marginBottom: 4 }}>
            <Select value={m.agg} onChange={(v) => set({ measures: def.measures.map((x, j) => j === i ? { col: v !== 'count' && typeOf(x.col) !== 'num' && numOpts.length ? numOpts[0].value : x.col, agg: v } : x) })} options={[{ value: 'sum', label: L('Total', '合计') }, { value: 'avg', label: L('Average', '平均') }, { value: 'min', label: L('Minimum', '最小') }, { value: 'max', label: L('Maximum', '最大') }, { value: 'count', label: L('Count', '计数') }]} />
            <Select value={m.col} onChange={(v) => set({ measures: def.measures.map((x, j) => j === i ? { col: v, agg: x.agg } : x) })} options={m.agg === 'count' ? colOpts : numOpts} />
            {xBtn(() => set({ measures: def.measures.filter((_, j) => j !== i), sort: null }))}
          </div>)}
          {def.measures.length < 8 && <Btn size="sm" icon={<Plus size={14} />} onClick={() => set({ measures: def.measures.concat([numOpts.length ? { col: numOpts[0].value, agg: 'sum' } : { col: ds.columns[0].key, agg: 'count' }]) })}>{L('Add total', '添加汇总')}</Btn>}
        </div>
      </div>}
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 12, marginTop: 12 }}>
        <div>
          <div className="dim" style={{ fontSize: 12.5, marginBottom: 4 }}>{L('Filters', '筛选')}</div>
          <div className="row" style={{ gap: 6, marginBottom: 4 }}>
            {ds.greenhouse_filter && <Select value={def.filters.greenhouse_id || ''} onChange={(v) => setF({ greenhouse_id: v ? Number(v) : null })} options={([{ value: '', label: L('All greenhouses', '全部温室') }] as { value: any; label: string }[]).concat(ghs.list.map((g) => ({ value: g.id, label: g.code })))} />}
            {ds.crop_filter && <Select value={def.filters.crop_id || ''} onChange={(v) => setF({ crop_id: v ? Number(v) : null })} options={[{ value: '', label: L('All crops', '全部作物') }].concat(crops.data ? crops.data.rows.map((c: any) => ({ value: c.id, label: lang === 'zh' ? c.name_zh || c.name_en : c.name_en })) : [])} />}
          </div>
          {def.filters.conditions.map((c, i) => <div className="row" key={i} style={{ gap: 6, marginBottom: 4 }}>
            <Select value={c.col} onChange={(v) => setF({ conditions: def.filters.conditions.map((x, j) => j === i ? { col: v, op: x.op, value: x.value } : x) })} options={colOpts} />
            <Select value={c.op} onChange={(v) => setF({ conditions: def.filters.conditions.map((x, j) => j === i ? { col: x.col, op: v, value: x.value } : x) })} options={[{ value: 'eq', label: '=' }, { value: 'ne', label: '≠' }, { value: 'gt', label: '>' }, { value: 'gte', label: '≥' }, { value: 'lt', label: '<' }, { value: 'lte', label: '≤' }, { value: 'like', label: L('contains', '包含') }]} />
            <input className="input" style={{ width: 120 }} value={c.value} maxLength={100} onChange={(e) => setF({ conditions: def.filters.conditions.map((x, j) => j === i ? { col: x.col, op: x.op, value: e.target.value } : x) })} />
            {xBtn(() => setF({ conditions: def.filters.conditions.filter((_, j) => j !== i) }))}
          </div>)}
          {def.filters.conditions.length < 6 && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setF({ conditions: def.filters.conditions.concat([{ col: ds.columns[0].key, op: 'eq', value: '' }]) })}>{L('Add condition', '添加条件')}</Btn>}
        </div>
        <div>
          <div className="dim" style={{ fontSize: 12.5, marginBottom: 4 }}>{L('Sort', '排序')}</div>
          <div className="row" style={{ gap: 6 }}>
            <Select value={def.sort ? def.sort.col : ''} onChange={(v) => set({ sort: v ? { col: v, dir: def.sort ? def.sort.dir : 'asc' } : null })} options={[{ value: '', label: L('Default', '默认') }].concat(sortKeys)} />
            {def.sort && <Select value={def.sort.dir} onChange={(v) => set({ sort: { col: def.sort!.col, dir: v } })} options={[{ value: 'asc', label: L('Ascending', '升序') }, { value: 'desc', label: L('Descending', '降序') }]} />}
          </div>
          <div className="dim" style={{ fontSize: 12.5, margin: '10px 0 4px' }}>{L('Preview period', '预览期间')}</div>
          <div className="row" style={{ gap: 6 }}><input className="input" type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPrev(null); }} /><span className="dim">→</span><input className="input" type="date" value={to} onChange={(e) => { setTo(e.target.value); setPrev(null); }} /></div>
        </div>
      </div>
      {prev && <div style={{ marginTop: 12 }}>
        <div className="dim" style={{ fontSize: 12.5, marginBottom: 4 }}>{L('Preview', '预览')}: {prev.rows.length}{prev.more ? '+' : ''} {L('rows', '行')}{prev.more ? L(' (first 200 shown)', '（显示前 200 行）') : ''}</div>
        {prev.rows.length ? <div className="table-wrap" style={{ maxHeight: '34vh' }}><table className="tbl"><thead><tr>{prev.columns.map((c: string) => <th key={c}>{c}</th>)}</tr></thead><tbody>{prev.rows.map((r: any, i: number) => <tr key={i}>{prev.columns.map((c: string) => <td key={c} className={typeof r[c] === 'number' ? 'n' : ''}>{r[c] === null ? '' : typeof r[c] === 'number' ? num(r[c], 2) : /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d/.test(String(r[c])) ? String(r[c]).slice(0, 19) : String(r[c]).slice(0, 80)}</td>)}</tr>)}</tbody></table></div> : <Empty>{L('No rows in this period', '该期间无数据')}</Empty>}
      </div>}
    </>}
  </Modal>;
}

function RunModal({ t, onClose, onDone }: { t: any; onClose: () => void; onDone: (id: number) => void }) {
  const { L, toast } = useApp();
  const [from, setFrom] = useState(addDays(today(), -29)); const [to, setTo] = useState(today()); const [format, setFormat] = useState(t.format); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const run = async () => { setBusy(true); setErr(''); try { const r = await api('/report-templates/' + t.id + '/run', { method: 'POST', body: { period_start: from, period_end: to, format } }); toast(L('Report written', '报表已生成'), 'success'); onDone(r.id); onClose(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } };
  return <Modal title={L('Run ', '运行：') + t.name} onClose={onClose} footer={<>{err && <span className="down" style={{ marginRight: 'auto', fontSize: 13 }}>{err}</span>}<Btn onClick={onClose}>{L('Cancel', '取消')}</Btn><Btn kind="primary" icon={<Play size={15} />} busy={busy} onClick={run}>{L('Run', '运行')}</Btn></>}>
    <div className="field"><label>{L('From', '开始日期')}</label><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
    <div className="field"><label>{L('To', '结束日期')}</label><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
    <div className="field"><label>{L('Format', '格式')}</label><Select value={format} onChange={setFormat} options={Object.keys(FORMAT_LABEL).map((k) => ({ value: k, label: FORMAT_LABEL[k] }))} /></div>
  </Modal>;
}

export function CustomReports({ onReport }: { onReport: (id: number) => void }) {
  const { L, lang, can } = useApp();
  const q = useApi<any>('/report-templates'); const dsq = useApi<any>('/reports/datasets');
  const [edit, setEdit] = useState<any>(null); const [run, setRun] = useState<any>(null); const [del, setDel] = useState<any>(null);
  const w = can('reports:write');
  const dsName = (k: string) => { const x = dsq.data && dsq.data.datasets.filter((y: any) => y.key === k)[0]; return x ? (lang === 'zh' ? x.zh : x.en) : k; };
  const sched: Record<string, string> = { none: L('On request', '手动'), daily: L('Daily', '每日'), weekly: L('Weekly', '每周'), monthly: L('Monthly', '每月') };
  return <>
    <Panel title={L('Custom Reports', '自定义报表')} right={w && <Btn kind="accent" icon={<Plus size={16} />} disabled={!dsq.data} onClick={() => setEdit({})}>{L('New Custom Report', '新建自定义报表')}</Btn>}>
      <Async q={q}>{(x) => <Table rows={x.rows} rowKey={(r: any) => r.id} columns={[
        { key: 'name', label: L('Report', '报表'), render: (r: any) => <><b>{r.name}</b>{r.description && <div className="dim" style={{ fontSize: 12 }}>{r.description}</div>}</> },
        { key: 'dataset', label: L('Dataset', '数据集'), render: (r: any) => dsName(r.dataset) },
        { key: 'layout', label: L('Layout', '布局'), render: (r: any) => r.definition.columns && r.definition.columns.length ? r.definition.columns.length + ' ' + L('columns', '列') : (r.definition.group_by || []).length + ' ' + ((r.definition.group_by || []).length === 1 ? L('group', '组') : L('groups', '组')) + ' · ' + (r.definition.measures || []).length + ' ' + ((r.definition.measures || []).length === 1 ? L('total', '汇总') : L('totals', '汇总')) },
        { key: 'schedule', label: L('Schedule', '定时'), render: (r: any) => <><span className="row" style={{ gap: 4 }}>{r.schedule !== 'none' && <CalendarClock size={14} color="var(--primary-2)" />}{sched[r.schedule] || r.schedule}</span>
          {r.schedule !== 'none' && <div className="dim" style={{ fontSize: 12 }}>{r.last_period_end ? L('last: ', '上次：') + d(r.last_period_end) : L('not run yet', '尚未运行')}</div>}
          {r.last_error && <div className="down" style={{ fontSize: 12 }} title={r.last_error}>{L('failed: ', '失败：')}{r.last_error.slice(0, 40)}</div>}</> },
        { key: 'format', label: L('Format', '格式'), render: (r: any) => <span className="tag">{r.format.toUpperCase()}</span> },
        { key: 'reports', label: L('Written', '已生成'), num: true, render: (r: any) => r.reports },
        { key: 'by', label: L('Owner', '所有者'), render: (r: any) => r.username || '—' },
        { key: 'a', label: '', render: (r: any) => <span className="actions">
          {!r.allowed && <Pill status="inactive" label={L('no access', '无权限')} />}
          {w && r.allowed && <button className="act" title={L('Run', '运行')} onClick={() => setRun(r)}><Play size={15} /></button>}
          {w && r.allowed && <button className="act" title={L('Edit', '编辑')} onClick={() => setEdit(r)}><Pencil size={15} /></button>}
          {w && <button className="act del" title={L('Delete', '删除')} onClick={() => setDel(r)}><Trash2 size={15} /></button>}
        </span> }
      ]} empty={L('No custom reports yet', '尚无自定义报表')} />}</Async>
      <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('A scheduled report is written by the server for the last complete day, week (Monday–Sunday) or month, as its owner, and appears under Generated Reports.', '定时报表由服务器以所有者身份按最近一个完整的日、周（周一至周日）或月自动生成，显示在“已生成报表”中。')}</p>
    </Panel>
    {edit && dsq.data && <Builder initial={edit} datasets={dsq.data.datasets} onClose={() => setEdit(null)} onSaved={() => q.reload()} />}
    {run && <RunModal t={run} onClose={() => setRun(null)} onDone={(id) => { q.reload(); onReport(id); }} />}
    {del && <Confirm danger title={L('Delete custom report', '删除自定义报表')} message={L('Delete the template ', '删除模板 ') + del.name + L('? Reports already written stay.', '？已生成的报表会保留。')} onConfirm={async () => { await api('/report-templates/' + del.id, { method: 'DELETE' }); q.reload(); }} onClose={() => setDel(null)} />}
  </>;
}
