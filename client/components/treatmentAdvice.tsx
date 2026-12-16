import React, { useState } from 'react';
import { Lightbulb, SprayCan, AlertTriangle, Ban } from 'lucide-react';
import { useApp } from '../lib/app';
import { useApi } from '../lib/api';
import { num, d } from '../lib/format';
import { Panel, Async, Pill, Btn, Select, Empty } from './ui';
import { CrudPanel } from './crud';

const METHOD: Record<string, [string, string]> = { chemical: ['Chemical', '化学防治'], biological: ['Biological', '生物防治'], cultural: ['Cultural', '农业防治'], mechanical: ['Mechanical', '物理防治'] };
const UNITS = ['ml/L', 'g/L', 'L/ha', 'kg/ha', 'ml/m2', 'g/m2', 'units/m2', 'other'];

/**
 * Treatment recommendations (SRS AIH-008): ranked options from the treatment register for one pest in one greenhouse /
 * batch, with stock, pre-harvest interval, application limits, mode-of-action rotation and past efficacy.
 * "Use" opens the treatment form pre-filled; nothing is applied from here.
 */
export function AdviceTab({ onUse }: { onUse: (prefill: any) => void }) {
  const { L, lang, can } = useApp();
  const cat = useApi<any>('/scouting/catalog');
  const ghs = useApi<any>('/greenhouses?pageSize=100');
  const [pest, setPest] = useState(''); const [gh, setGh] = useState(''); const [batch, setBatch] = useState(''); const [sev, setSev] = useState('');
  const [n, setN] = useState(0);
  const batches = useApi<any>(gh ? '/batches?pageSize=100&status=in_progress&greenhouse_id=' + gh : null, { deps: [gh] });
  const q = useApi<any>(pest ? '/ai/treatment-advice?pest=' + encodeURIComponent(pest) + (gh ? '&greenhouse_id=' + gh : '') + (batch ? '&batch_id=' + batch : '') + (sev !== '' ? '&severity=' + sev : '') : null, { deps: [pest, gh, batch, sev, n] });
  const pests = cat.data ? (cat.data.rows || cat.data) : [];
  const nm = (en: string, zh: string) => lang === 'zh' && zh ? zh : en;
  const msg = (x: any) => lang === 'zh' ? x.zh : x.en;
  return <>
    <Panel title={<><Lightbulb size={16} /> {L('Treatment advice', '防治建议')}</>}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
        <Select value={pest} onChange={setPest} options={[{ value: '', label: L('Pest or disease…', '选择病虫害…') }].concat(pests.map((p: any) => ({ value: p.code, label: nm(p.en || p.name_en, p.zh || p.name_zh) })))} />
        <Select value={gh} onChange={(v) => { setGh(v); setBatch(''); }} options={[{ value: '', label: L('Any greenhouse', '任意温室') }].concat((ghs.data ? ghs.data.rows : []).map((g: any) => ({ value: String(g.id), label: g.code + ' · ' + g.name })))} />
        <Select value={batch} onChange={setBatch} options={[{ value: '', label: gh ? L('Whole greenhouse', '整个温室') : L('Pick a greenhouse for a batch', '先选温室再选批次') }].concat((batches.data ? batches.data.rows : []).map((b: any) => ({ value: String(b.id), label: b.batch_no + ' · ' + nm(b.crop_name, b.crop_name_zh) })))} />
        <Select value={sev} onChange={setSev} options={[{ value: '', label: L('Severity not given', '未给出严重度') }, { value: '0', label: L('0 None', '0 未发现') }, { value: '1', label: L('1 Trace', '1 零星') }, { value: '2', label: L('2 Light', '2 轻') }, { value: '3', label: L('3 Moderate', '3 中') }, { value: '4', label: L('4 Severe', '4 重') }]} />
      </div>
      {!pest ? <Empty>{L('Choose a pest or disease to see the options from the treatment register.', '选择病虫害以查看防治登记中的方案。')}</Empty> : <Async q={q}>{(a: any) => <>
        <p style={{ marginTop: 0 }}><b>{nm(a.pest.name_en, a.pest.name_zh)}</b>{a.batch && <> · {a.batch.batch_no} ({nm(a.batch.crop_name, a.batch.crop_name_zh)}){a.batch.expected_harvest && <span className="dim"> · {L('expected harvest ', '预计采收 ')}{d(a.batch.expected_harvest)} ({a.batch.days_to_harvest} {L('d', '天')}, {a.batch.expected_source})</span>}</>}</p>
        {(a.pest.advice_en || a.pest.advice_zh) && <p className="dim" style={{ marginTop: 0 }}>{nm(a.pest.advice_en, a.pest.advice_zh)}</p>}
        {a.ipm_first && <p className="dim" style={{ marginTop: 0 }}>{L('Low severity: biological, cultural and mechanical options are listed before chemical ones (IPM).', '严重度低：生物、农业和物理防治排在化学防治之前（综合防治）。')}</p>}
        {a.register_empty ? <Empty>{L('No products registered for this pest yet. Add them from the labels in the register below.', '该病虫害尚无登记产品。请根据标签在下方登记表中添加。')}</Empty> :
          <div className="advice-list">{a.options.map((o: any) => <div key={o.id} className="card" style={{ padding: 12, marginBottom: 8, opacity: o.usable ? 1 : 0.75 }}>
            <div className="row" style={{ gap: 8, alignItems: 'center' }}>
              <b>{o.rank}. {o.product_name}</b>
              <span className="tag">{nm(METHOD[o.method][0], METHOD[o.method][1])}</span>
              {o.moa_group && <span className="tag">{o.moa_group}</span>}
              <div className="spacer" />
              {o.usable ? <Pill status="good" label={L('Can be used', '可用')} /> : <Pill status="critical" label={L('Not now', '暂不可用')} />}
              {can('scouting:write') && <Btn size="sm" icon={<SprayCan size={14} />} disabled={!o.usable} onClick={() => onUse(o.prefill)}>{L('Use', '采用')}</Btn>}
            </div>
            <div className="dim" style={{ fontSize: 13, marginTop: 4 }}>
              {o.active_ingredient && <>{o.active_ingredient} · </>}
              {o.dose !== null && <>{L('Dose ', '剂量 ')}{num(o.dose, 3)} {o.dose_unit}{o.water_l_per_100m2 ? ' · ' + num(o.water_l_per_100m2, 0) + L(' L water / 100 m²', ' 升水 / 100 m²') : ''} · </>}
              REI {o.rei_hours} h · PHI {o.phi_days} {L('d', '天')}
              {o.max_per_cycle && <> · {L('max ', '每周期最多 ')}{o.max_per_cycle}{L(' per cycle', ' 次')}</>}
            </div>
            {o.need && <div style={{ fontSize: 13, marginTop: 4 }}>{L('For ', '面积 ')}{num(o.area_m2, 0)} m²: <b>{num(o.need.qty, 3)} {o.need.unit}</b>{o.need.water_l ? L(' in ', '，兑水 ') + num(o.need.water_l, 0) + ' L' : ''}{o.stock && <span className="dim"> · {L('in stock ', '库存 ')}{num(o.stock.on_hand, 3)} {o.stock.unit} ({o.stock.code})</span>}</div>}
            <div className="dim" style={{ fontSize: 12, marginTop: 4 }}>{o.evidence.uses ? <>{L('Used ', '已用 ')}{o.evidence.uses}{L(' times against this pest', ' 次防治此病虫害')}{o.evidence.mean_efficacy_pct !== null ? <> · {L('mean efficacy ', '平均防效 ')}<b>{num(o.evidence.mean_efficacy_pct, 0)} %</b> (n={o.evidence.rated})</> : ''}{o.evidence.last_here ? <> · {L('last here ', '本温室上次 ')}{d(o.evidence.last_here)}</> : ''}</> : L('No applications recorded yet', '尚无施用记录')}</div>
            {o.blocked.map((b: any, i: number) => <div key={'b' + i} style={{ fontSize: 13, color: 'var(--critical)' }}><Ban size={12} /> {msg(b)}</div>)}
            {o.warnings.map((w: any, i: number) => <div key={'w' + i} style={{ fontSize: 13, color: 'var(--serious)' }}><AlertTriangle size={12} /> {msg(w)}</div>)}
          </div>)}</div>}
        <p className="dim" style={{ fontSize: 12 }}>{L('Advice only: doses come from the register, which the agronomist keeps from the product labels. Always follow the label and local regulations.', '仅供参考：剂量来自登记表，由农艺师依据产品标签维护。请始终遵守标签和当地法规。')}</p>
      </>}</Async>}
    </Panel>
    <CrudPanel title={L('Treatment register (from product labels)', '防治登记表（依据产品标签）')} path="/treatment-products" noun={L('register entry', '登记条目')} canWrite={can('scouting:write')} canDelete={can('scouting:write')}
      query={pest ? 'pest_code=' + encodeURIComponent(pest) : ''} onChanged={() => setN((x) => x + 1)} initial={{ pest_code: pest || undefined, method: 'chemical', rei_hours: 12, phi_days: 3, is_active: true }}
      empty={L('Nothing registered', '暂无登记')}
      columns={[
        { key: 'pest_code', label: L('Pest', '病虫害'), render: (r: any) => nm(r.pest_name || r.pest_code, r.pest_name_zh) },
        { key: 'product_name', label: L('Product', '产品'), render: (r: any) => <><b>{r.product_name}</b>{r.active_ingredient ? <span className="dim"> · {r.active_ingredient}</span> : null}</> },
        { key: 'method', label: L('Method', '方式'), render: (r: any) => nm(METHOD[r.method] ? METHOD[r.method][0] : r.method, METHOD[r.method] ? METHOD[r.method][1] : '') },
        { key: 'moa_group', label: L('MoA group', '作用机理组'), render: (r: any) => r.moa_group || '—' },
        { key: 'dose', label: L('Dose', '剂量'), render: (r: any) => r.dose !== null ? num(r.dose, 3) + ' ' + (r.dose_unit || '') : '—' },
        { key: 'phi_days', label: 'REI / PHI', render: (r: any) => r.rei_hours + ' h / ' + r.phi_days + ' ' + L('d', '天') },
        { key: 'material_code', label: L('Stock', '库存'), render: (r: any) => r.material_code ? r.material_code + ' (' + num(r.current_stock, 2) + ' ' + r.stock_unit + ')' : '—' },
        { key: 'is_active', label: L('Active', '启用'), render: (r: any) => Number(r.is_active) ? L('Yes', '是') : L('No', '否') }
      ]}
      fields={[
        { name: 'pest_code', label: L('Pest / disease', '病虫害'), type: 'select', required: true, optionsFrom: { path: '/scouting/catalog', value: 'code', label: (r) => (lang === 'zh' ? r.zh || r.en : r.en) } },
        { name: 'method', label: L('Method', '防治方式'), type: 'select', required: true, options: Object.keys(METHOD).map((k) => ({ value: k, label: nm(METHOD[k][0], METHOD[k][1]) })) },
        { name: 'product_name', label: L('Product', '产品'), required: true }, { name: 'active_ingredient', label: L('Active ingredient', '有效成分') },
        { name: 'moa_group', label: L('Mode-of-action group', '作用机理组'), hint: L('IRAC / FRAC code, e.g. IRAC 4A, FRAC 7; BIO or CULT for non-chemical', 'IRAC / FRAC 编码，如 IRAC 4A、FRAC 7；非化学防治填 BIO 或 CULT') },
        { name: 'material_id', label: L('Stock material', '库存物料'), type: 'select', optionsFrom: { path: '/materials?pageSize=500&status=active', label: (r) => r.code + ' · ' + r.name } },
        { name: 'dose', label: L('Label dose', '标签剂量'), type: 'number', step: '0.001' }, { name: 'dose_unit', label: L('Dose unit', '剂量单位'), type: 'select', options: UNITS.map((u) => ({ value: u, label: u })) },
        { name: 'water_l_per_100m2', label: L('Spray volume (L / 100 m²)', '喷液量（升 / 100 m²）'), type: 'number', showIf: (v) => v.dose_unit === 'g/L' || v.dose_unit === 'ml/L' },
        { name: 'rei_hours', label: L('Re-entry interval (h)', '禁入期（小时）'), type: 'number' }, { name: 'phi_days', label: L('Pre-harvest interval (d)', '安全间隔期（天）'), type: 'number' },
        { name: 'max_per_cycle', label: L('Max applications per cycle', '每周期最多施用次数'), type: 'number' }, { name: 'min_interval_days', label: L('Minimum interval (d)', '最短间隔（天）'), type: 'number' },
        { name: 'crop_categories', label: L('Crop categories', '适用作物类别'), hint: L('Comma-separated (vegetables, fruits, flowers, rice, seedlings); empty = all', '逗号分隔（vegetables、fruits、flowers、rice、seedlings）；空 = 全部') },
        { name: 'notes', label: L('Notes', '备注'), full: true }, { name: 'is_active', label: L('Active', '启用'), type: 'bool' }
      ]} />
  </>;
}
