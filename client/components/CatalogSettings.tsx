/**
 * Settings for the database-held catalogues: value lists (crop / expense categories), the pest & disease catalogue
 * of the risk model, and the valid sensor ranges of the CPS engine.
 */
import React, { useEffect, useState } from 'react';
import { Plus, Pencil, Trash2, Save } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num } from '../lib/format';
import { Panel, Async, Pill, Btn, Table, Select, Confirm } from './ui';
import { ResourceForm, FieldDef } from './ResourceForm';

const LIST_NAMES: Record<string, [string, string]> = { crop_category: ['Crop categories', '作物类别'], expense_category: ['Expense categories', '费用类别'] };

export function ValueLists() {
  const { L, lang, can } = useApp(); const w = can('settings:write');
  const [list, setList] = useState('crop_category'); const [form, setForm] = useState<any>(null); const [del, setDel] = useState<any>(null);
  const q = useApi<any>('/lookups?list=' + list);
  const fields: FieldDef[] = [
    { name: 'code', label: L('Code', '编码'), required: true, hint: L('Stored on the records; lower-case letters, digits and _. Cannot change once used.', '保存在业务记录中；小写字母、数字和 _，使用后不可修改。') },
    { name: 'name_en', label: L('Name (EN)', '名称（英文）'), required: true }, { name: 'name_zh', label: L('Name (ZH)', '名称（中文）') },
    { name: 'sort_order', label: L('Sort order', '排序'), type: 'number' }, { name: 'is_active', label: L('Active (offered in forms)', '启用（表单中可选）'), type: 'bool' }
  ];
  return <Panel title={L('Value Lists', '值列表')} right={<><Select value={list} onChange={setList} options={Object.keys(LIST_NAMES).map((k) => ({ value: k, label: lang === 'zh' ? LIST_NAMES[k][1] : LIST_NAMES[k][0] }))} />
    {w && <Btn size="sm" kind="accent" icon={<Plus size={14} />} onClick={() => setForm({ list, is_active: 1 })}>{L('Add', '新增')}</Btn>}</>}>
    <p className="dim" style={{ marginTop: 0, fontSize: 13 }}>{L('Choices offered in Crops & Varieties and Finance. A value in use can be renamed or deactivated (old records keep it) but not deleted.', '作物与品种、财务中可选的值。已使用的值可改名或停用（旧记录保留），但不能删除。')}</p>
    <Async q={q}>{(d) => <Table rows={d.rows} columns={[
      { key: 'code', label: L('Code', '编码'), render: (r: any) => <code>{r.code}</code> }, { key: 'name_en', label: L('Name (EN)', '名称（英文）') }, { key: 'name_zh', label: L('Name (ZH)', '名称（中文）') },
      { key: 'sort_order', label: L('Order', '排序'), num: true }, { key: 'is_active', label: L('Status', '状态'), render: (r: any) => <Pill status={r.is_active ? 'active' : 'inactive'} /> },
      { key: 'a', label: '', render: (r: any) => w && <span className="row" style={{ gap: 2 }}><button className="act" title={L('Edit', '编辑')} onClick={() => setForm(Object.assign({}, r, { is_active: r.is_active ? 1 : 0 }))}><Pencil size={15} /></button><button className="act" title={L('Delete', '删除')} onClick={() => setDel(r)}><Trash2 size={15} /></button></span> }
    ]} />}</Async>
    {form && <ResourceForm title={L('Value', '值') + ' · ' + (lang === 'zh' ? LIST_NAMES[list][1] : LIST_NAMES[list][0])} path="/lookups" id={form.id} fields={fields} initial={form} transform={(b) => Object.assign(b, form.id ? {} : { list })} onClose={() => setForm(null)} onSaved={() => q.reload(true)} />}
    {del && <Confirm title={L('Delete value', '删除值')} danger message={<>{L('Delete ', '删除 ')}<b>{del.code}</b>? {L('Values in use cannot be deleted - deactivate them instead.', '已使用的值不能删除，请改为停用。')}</>} onConfirm={async () => { await api('/lookups/' + del.id, { method: 'DELETE' }); q.reload(true); }} onClose={() => setDel(null)} />}
  </Panel>;
}

export function PestCatalog() {
  const { L, lang, can } = useApp(); const w = can('settings:write');
  const q = useApi<any>('/pests'); const cats = useApi<any>('/lookups?list=crop_category');
  const [form, setForm] = useState<any>(null); const [del, setDel] = useState<any>(null);
  const catName = (c: string) => { const r = cats.data && cats.data.rows.find((x: any) => x.code === c); return r ? (lang === 'zh' && r.name_zh ? r.name_zh : r.name_en) : c; };
  const featList = (q.data ? q.data.features : []).map((f: any) => f.code + ' (' + (lang === 'zh' ? f.label[1] : f.label[0]) + ')').join(', ');
  const fields: FieldDef[] = [
    { name: 'code', label: L('Code', '编码'), required: true, hint: L('Used in the scouting log; cannot change once used.', '用于巡查记录；使用后不可修改。') },
    { name: 'kind', label: L('Kind', '类型'), type: 'select', required: true, options: [{ value: 'pest', label: L('Pest', '虫害') }, { value: 'disease', label: L('Disease', '病害') }] },
    { name: 'name_en', label: L('Name (EN)', '名称（英文）'), required: true }, { name: 'name_zh', label: L('Name (ZH)', '名称（中文）') },
    { name: 'hosts', label: L('Host crop categories', '寄主作物类别'), full: true, hint: L('Comma-separated category codes: ', '以逗号分隔的类别编码：') + (cats.data ? cats.data.rows.map((x: any) => x.code).join(', ') : '') },
    { name: 'rule', label: L('Rule weights (JSON)', '规则权重 (JSON)'), type: 'textarea', rows: 3, required: true, hint: L('Logit weights of the starting rule, "_" is the intercept. Features: ', '初始规则的 logit 权重，"_" 为截距。特征：') + featList + '. ' + L('Used until the scouting log trains a model for this entry.', '在巡查记录训练出该条目的模型前使用。') },
    { name: 'advice_en', label: L('Advice (EN)', '建议（英文）'), type: 'textarea' }, { name: 'advice_zh', label: L('Advice (ZH)', '建议（中文）'), type: 'textarea' },
    { name: 'sort_order', label: L('Sort order', '排序'), type: 'number' }, { name: 'is_active', label: L('Active (scouted and forecast)', '启用（巡查与预测）'), type: 'bool' }
  ];
  const edit = (r: any) => setForm(Object.assign({}, r, { hosts: (r.hosts || []).join(', '), rule: JSON.stringify(r.rule), is_active: r.is_active ? 1 : 0 }));
  const ruleText = (r: any) => Object.keys(r.rule).map((k) => (k === '_' ? 'b0' : k) + ' ' + num(r.rule[k], 3)).join(' · ');
  return <Panel title={L('Pest & Disease Catalogue', '病虫害目录')} right={w && <Btn size="sm" kind="accent" icon={<Plus size={14} />} onClick={() => setForm({ kind: 'disease', is_active: 1, rule: '{"_": -3, "prev": 1.6, "host": 0.5}' })}>{L('Add', '新增')}</Btn>}>
    <p className="dim" style={{ marginTop: 0, fontSize: 13 }}>{L('What scouts record and the AI forecasts. Each entry starts from its rule; once the scouting log has enough rounds a learned model replaces it (AI → Pest risk).', '巡查记录与 AI 预测的对象。每个条目先使用规则；巡查记录足够后由学习模型替代（AI → 病虫害风险）。')}</p>
    <Async q={q}>{(d) => <Table rows={d.rows} columns={[
      { key: 'code', label: L('Code', '编码'), render: (r: any) => <code>{r.code}</code> }, { key: 'name', label: L('Name', '名称'), render: (r: any) => <b>{lang === 'zh' && r.name_zh ? r.name_zh : r.name_en}</b> },
      { key: 'kind', label: L('Kind', '类型'), render: (r: any) => <span className="tag">{r.kind === 'pest' ? L('Pest', '虫害') : L('Disease', '病害')}</span> },
      { key: 'hosts', label: L('Hosts', '寄主'), render: (r: any) => (r.hosts || []).map(catName).join(', ') || '—' },
      { key: 'rule', label: L('Rule', '规则'), render: (r: any) => <span className="dim" style={{ fontSize: 12, whiteSpace: 'normal' }}>{ruleText(r)}</span> },
      { key: 'is_active', label: L('Status', '状态'), render: (r: any) => <Pill status={r.is_active ? 'active' : 'inactive'} /> },
      { key: 'a', label: '', render: (r: any) => w && <span className="row" style={{ gap: 2 }}><button className="act" title={L('Edit', '编辑')} onClick={() => edit(r)}><Pencil size={15} /></button><button className="act" title={L('Delete', '删除')} onClick={() => setDel(r)}><Trash2 size={15} /></button></span> }
    ]} />}</Async>
    {form && <ResourceForm title={L('Pest / disease', '病虫害')} path="/pests" id={form.id} fields={fields} initial={form} onClose={() => setForm(null)} onSaved={() => q.reload(true)} />}
    {del && <Confirm title={L('Delete entry', '删除条目')} danger message={<>{L('Delete ', '删除 ')}<b>{del.code}</b>? {L('Entries used in the scouting log cannot be deleted - deactivate them instead.', '巡查记录中使用过的条目不能删除，请改为停用。')}</>} onConfirm={async () => { await api('/pests/' + del.id, { method: 'DELETE' }); q.reload(true); }} onClose={() => setDel(null)} />}
  </Panel>;
}

/** Valid range per metric (setting cps.valid_ranges); a reading outside is stored as quality "bad" and raises a minor alarm. */
export function SensorRanges({ all, onSaved }: { all: any; onSaved: () => void }) {
  const { L, can, toast } = useApp(); const w = can('settings:write');
  const parse = () => { try { const o = JSON.parse(all['cps.valid_ranges'] || '{}'); return Object.keys(o).map((k) => ({ m: k, lo: String(o[k][0]), hi: String(o[k][1]) })); } catch (e) { return []; } };
  const [rows, setRows] = useState<{ m: string; lo: string; hi: string }[]>(parse); const [busy, setBusy] = useState(false);
  useEffect(() => { setRows(parse()); }, [all]);
  const set = (i: number, k: 'm' | 'lo' | 'hi', v: string) => setRows(rows.map((r, j) => (j === i ? Object.assign({}, r, { [k]: v }) : r)));
  const save = async () => {
    const o: Record<string, [number, number]> = {};
    for (const r of rows) { if (!r.m.trim()) continue; o[r.m.trim()] = [Number(r.lo), Number(r.hi)]; }
    setBusy(true);
    try { await api('/settings', { method: 'PUT', body: { 'cps.valid_ranges': JSON.stringify(o) } }); toast(L('Saved', '已保存'), 'success'); onSaved(); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  return <Panel title={L('Valid Sensor Ranges', '传感器有效范围')} style={{ marginTop: 16 }}>
    <p className="dim" style={{ marginTop: 0, fontSize: 13 }}>{L('Physically plausible limits per metric. A reading outside is stored with quality "bad" (left out of control, compliance and AI) and raises a minor alarm. A device can override these in its own settings (Devices → Edit → Valid ranges).', '各指标的物理合理范围。超出范围的读数标记为“bad”（不用于控制、达标与 AI），并产生一般告警。单个设备可在其设置中覆盖（设备 → 编辑 → 有效范围）。')}</p>
    <table className="tbl" style={{ maxWidth: 560 }}><thead><tr><th>{L('Metric', '指标')}</th><th>{L('Min', '最小')}</th><th>{L('Max', '最大')}</th><th /></tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}>
        <td><input className="input" disabled={!w} value={r.m} onChange={(e) => set(i, 'm', e.target.value)} style={{ width: 190 }} /></td>
        <td><input className="input" disabled={!w} type="number" step="any" value={r.lo} onChange={(e) => set(i, 'lo', e.target.value)} style={{ width: 110 }} /></td>
        <td><input className="input" disabled={!w} type="number" step="any" value={r.hi} onChange={(e) => set(i, 'hi', e.target.value)} style={{ width: 110 }} /></td>
        <td>{w && <button className="act" title={L('Remove', '删除')} onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 size={15} /></button>}</td>
      </tr>)}</tbody></table>
    {w && <div className="row mt" style={{ gap: 8 }}><Btn size="sm" icon={<Plus size={14} />} onClick={() => setRows(rows.concat([{ m: '', lo: '0', hi: '100' }]))}>{L('Add metric', '添加指标')}</Btn><Btn kind="primary" busy={busy} icon={<Save size={15} />} onClick={save}>{L('Save', '保存')}</Btn></div>}
  </Panel>;
}
