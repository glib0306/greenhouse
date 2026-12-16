import React, { useState } from 'react';
import { Plus, Pencil, Trash2, BadgeCheck, ShieldCheck, AlertTriangle, Snowflake, ClipboardCheck } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, d, today } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, Select, Pager, Confirm } from './ui';
import { ResourceForm, FieldDef } from './ResourceForm';

const FS_TYPES: [string, string, string][] = [
  ['hygiene', 'Hygiene (swab)', '卫生（拭子）'], ['sanitation', 'Sanitation', '清洁消毒'], ['water_test', 'Water test', '水质检测'], ['residue_test', 'Residue test', '农残检测'],
  ['pest_control', 'Pest control', '虫鼠害防控'], ['temperature', 'Temperature', '温度'], ['hand_washing', 'Hand washing', '洗手设施'], ['foreign_body', 'Foreign body', '异物'],
  ['allergen', 'Allergen', '过敏原'], ['audit', 'Audit', '审核'], ['other', 'Other', '其他']
];
const RESULT_STATUS: Record<string, string> = { pass: 'passed', fail: 'failed', na: 'skipped' };

/** Food safety records (SRS 3.17): checks with a corrective action for every failure, verified by a second person. */
export function FoodSafetyTab() {
  const { L, lang, can, user, toast } = useApp();
  const w = can('quality:write');
  const [type, setType] = useState('all'); const [result, setResult] = useState('all'); const [unver, setUnver] = useState('0'); const [page, setPage] = useState(1);
  const [edit, setEdit] = useState<any>(null); const [del, setDel] = useState<any>(null); const [tick, setTick] = useState(0);
  const sum = useApi<any>('/food-safety/summary?days=90', { deps: [tick] });
  const q = useApi<any>('/food-safety?pageSize=20&page=' + page + '&type=' + type + '&result=' + result + (unver === '1' ? '&unverified=1' : ''), { deps: [tick] });
  const typeName = (t: string) => { const x = FS_TYPES.filter((y) => y[0] === t)[0]; return x ? (lang === 'zh' ? x[2] : x[1]) : t; };
  const reload = () => setTick((t) => t + 1);
  const verify = async (r: any) => { try { await api('/food-safety/' + r.id + '/verify', { method: 'POST', body: {} }); toast(r.rec_no + L(' verified', ' 已验证'), 'success'); reload(); } catch (e) { toast((e as Error).message, 'error'); } };
  const fields: FieldDef[] = [
    { name: 'record_type', label: L('Check', '检查类型'), type: 'select', required: true, options: FS_TYPES.map((t) => ({ value: t[0], label: lang === 'zh' ? t[2] : t[1] })) },
    { name: 'record_date', label: L('Date', '日期'), type: 'date', required: true },
    { name: 'area', label: L('Area', '区域'), hint: L('e.g. Packhouse, Irrigation tank', '如：包装车间、灌溉水池') },
    { name: 'greenhouse_id', label: L('Greenhouse', '温室'), type: 'select', optionsFrom: { path: '/greenhouses?pageSize=100', label: (r) => r.code + ' · ' + r.name } },
    { name: 'cold_room_id', label: L('Cold room', '冷库'), type: 'select', optionsFrom: { path: '/cold-rooms?pageSize=100', label: (r) => r.code + ' · ' + r.name } },
    { name: 'batch_id', label: L('Batch', '批次'), type: 'select', optionsFrom: { path: '/batches?pageSize=200', label: (r) => r.batch_no + ' · ' + r.crop_name } },
    { name: 'parameter', label: L('What was checked', '检查项目'), full: true },
    { name: 'value', label: L('Value', '数值'), type: 'number', step: 'any' }, { name: 'unit', label: L('Unit', '单位') },
    { name: 'limit_text', label: L('Limit', '限值'), hint: L('e.g. < 150 RLU', '如：< 150 RLU') },
    { name: 'result', label: L('Result', '结果'), type: 'select', required: true, options: [{ value: 'pass', label: L('Pass', '合格') }, { value: 'fail', label: L('Fail', '不合格') }, { value: 'na', label: L('Not applicable', '不适用') }] },
    { name: 'corrective_action', label: L('Corrective action', '纠正措施'), type: 'textarea', full: true, showIf: (v) => v.result === 'fail', hint: L('Required for a failed check', '不合格时必填') },
    { name: 'notes', label: L('Notes', '备注'), type: 'textarea', full: true }
  ];
  return <>
    <Async q={sum}>{(s) => <div className="kpis">
      <Kpi icon={<ClipboardCheck size={24} />} color="var(--s1)" label={L('Checks (90 d)', '检查次数（90天）')} value={s.total} />
      <Kpi icon={<ShieldCheck size={24} />} color="var(--good)" label={L('Pass Rate', '合格率')} value={s.pass_rate === null ? '—' : num(s.pass_rate, 1)} unit="%" />
      <Kpi icon={<AlertTriangle size={24} />} color={s.open_fails ? 'var(--critical)' : 'var(--warning)'} label={L('Failures (unverified)', '不合格（未验证）')} value={s.fails + ' (' + s.open_fails + ')'} />
      <Kpi icon={<BadgeCheck size={24} />} color="var(--warning)" label={L('Awaiting Verification', '待验证')} value={s.unverified} />
      <Kpi icon={<Snowflake size={24} />} color="var(--info)" label={L('Cold Chain Compliance', '冷链达标率')} value={s.cold_chain.compliance_pct === null ? '—' : num(s.cold_chain.compliance_pct, 1)} unit="%" sub={s.cold_chain.out_of_range + ' / ' + s.cold_chain.readings + ' ' + L('readings out of range', '次读数超限')} />
    </div>}</Async>
    <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1fr)', alignItems: 'start' }}>
      <Panel title={L('Food Safety Records', '食品安全记录')} right={<>
        <Select value={type} onChange={(x) => { setType(x); setPage(1); }} options={[{ value: 'all', label: L('All checks', '全部类型') }].concat(FS_TYPES.map((t) => ({ value: t[0], label: lang === 'zh' ? t[2] : t[1] })))} />
        <Select value={result} onChange={(x) => { setResult(x); setPage(1); }} options={[{ value: 'all', label: L('All results', '全部结果') }, { value: 'pass', label: L('Pass', '合格') }, { value: 'fail', label: L('Fail', '不合格') }]} />
        <Select value={unver} onChange={(x) => { setUnver(x); setPage(1); }} options={[{ value: '0', label: L('All', '全部') }, { value: '1', label: L('Not verified', '未验证') }]} />
        {w && <Btn size="sm" kind="accent" icon={<Plus size={14} />} onClick={() => setEdit({ record_date: today(), result: 'pass', record_type: 'hygiene' })}>{L('New Record', '新建记录')}</Btn>}</>}>
        <Async q={q}>{(x) => <>
          <Table rows={x.rows} empty={L('No records', '暂无记录')} columns={[
            { key: 'rec_no', label: L('Record', '编号'), render: (r: any) => <b>{r.rec_no}</b> },
            { key: 'record_date', label: L('Date', '日期'), render: (r: any) => d(r.record_date) },
            { key: 'record_type', label: L('Check', '类型'), render: (r: any) => typeName(r.record_type) },
            { key: 'where', label: L('Where', '位置'), render: (r: any) => [r.area, r.greenhouse_code, r.room_code, r.batch_no, r.lot_no].filter(Boolean).join(' · ') || '—' },
            { key: 'parameter', label: L('Checked', '检查项目'), render: (r: any) => r.parameter || '—' },
            { key: 'value', label: L('Value (limit)', '数值（限值）'), render: (r: any) => (r.value === null ? '' : num(r.value, 2) + (r.unit ? ' ' + r.unit : '')) + (r.limit_text ? ' (' + r.limit_text + ')' : '') || '—' },
            { key: 'result', label: L('Result', '结果'), render: (r: any) => <span title={r.corrective_action || ''}><Pill status={RESULT_STATUS[r.result] || r.result} /></span> },
            { key: 'verified', label: L('Verified', '验证'), render: (r: any) => r.verified_by ? <span className="up" title={d(r.verified_at)}>{r.verified_by_name}</span> : w && user && r.performed_by !== user.id ? <Btn size="sm" icon={<BadgeCheck size={14} />} onClick={() => verify(r)}>{L('Verify', '验证')}</Btn> : <span className="dim">{L('pending', '待验证')}</span> },
            { key: 'a', label: '', render: (r: any) => w && !r.verified_by && <span className="row" style={{ gap: 2 }}>
              <button className="act" title={L('Edit', '编辑')} onClick={() => setEdit(r)}><Pencil size={15} /></button>
              {can('quality:delete') && <button className="act" title={L('Delete', '删除')} onClick={() => setDel(r)}><Trash2 size={15} /></button>}</span> }
          ]} />
          <Pager page={x.page} pageSize={x.pageSize} total={x.total} onPage={setPage} />
        </>}</Async>
      </Panel>
      <Panel title={L('By Check (90 days)', '按检查类型（90天）')} style={{ maxWidth: 720 }}>
        <Async q={sum}>{(s) => <Table rows={s.by_type} rowKey={(r: any) => r.record_type} empty={L('No checks', '暂无检查')} columns={[
          { key: 'record_type', label: L('Check', '类型'), render: (r: any) => typeName(r.record_type) },
          { key: 'checks', label: L('Checks', '次数'), num: true },
          { key: 'fail', label: L('Fail', '不合格'), num: true, render: (r: any) => <span className={r.fail ? 'down' : ''}>{r.fail}</span> },
          { key: 'last_date', label: L('Last', '最近'), render: (r: any) => d(r.last_date) }
        ]} />}</Async>
        <p className="dim" style={{ fontSize: 12.5 }}>{L('A failed check needs the corrective action taken. Someone other than the person who made the record verifies it; a verified record is locked.', '不合格检查须填写纠正措施。记录须由他人验证，验证后锁定。')}</p>
      </Panel>
    </div>
    {edit && <ResourceForm title={edit.id ? L('Edit ', '编辑 ') + edit.rec_no : L('New Food Safety Record', '新建食品安全记录')} path="/food-safety" id={edit.id} fields={fields} initial={Object.assign({}, edit, { record_date: d(edit.record_date) })} onClose={() => setEdit(null)} onSaved={reload} />}
    {del && <Confirm danger title={L('Delete ', '删除 ') + del.rec_no} message={L('This record is not verified yet and will be removed.', '该记录尚未验证，将被删除。')} onConfirm={async () => { await api('/food-safety/' + del.id, { method: 'DELETE' }); reload(); }} onClose={() => setDel(null)} />}
  </>;
}
