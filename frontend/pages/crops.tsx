import React, { useState } from 'react';
import { Plus, Pencil, Sprout, Thermometer, Droplets, Sun, Zap, Clock, ShieldAlert } from 'lucide-react';
import { useApp } from '../lib/app';
import { useApi } from '../lib/api';
import { num } from '../lib/format';
import { Panel, Async, Pill, Btn, Table, SearchBox, Select, Pager, Tabs, Empty } from '../components/ui';
import { ResourceForm, FieldDef } from '../components/ResourceForm';

const CATS = ['rice', 'vegetables', 'fruits', 'flowers', 'seedlings', 'ornamentals', 'others'];
const CAT_ZH: Record<string, string> = { rice: '水稻', vegetables: '蔬菜', fruits: '水果', flowers: '花卉', seedlings: '育苗', ornamentals: '观赏植物', others: '其他' };
const range = (a: any, b: any, u: string) => a === null && b === null ? '—' : num(a, 0) + ' – ' + num(b, 0) + ' ' + u;

export default function Crops() {
  const { L, lang, can } = useApp();
  const [tab, setTab] = useState('crops');
  const [cat, setCat] = useState('all'); const [search, setSearch] = useState(''); const [page, setPage] = useState(1);
  const [sel, setSel] = useState<any>(null); const [form, setForm] = useState<{ kind: string; v: any } | null>(null);
  const catLabel = (c: string) => lang === 'zh' ? CAT_ZH[c] || c : c.charAt(0).toUpperCase() + c.slice(1);
  const crops = useApi<any>('/crops?pageSize=15&page=' + page + '&category=' + cat + '&search=' + encodeURIComponent(search));
  const varieties = useApi<any>(tab === 'varieties' || sel ? '/varieties?pageSize=200' + (sel && tab === 'crops' ? '&crop_id=' + sel.id : '') + (tab === 'varieties' ? '&search=' + encodeURIComponent(search) : '') : null);
  const stages = useApi<any>(sel ? '/growth-stages?pageSize=50&crop_id=' + sel.id : null);
  const profiles = useApi<any>(tab === 'profiles' ? '/climate-profiles?pageSize=100&search=' + encodeURIComponent(search) : null);
  const w = can('crops:write');

  const cropFields: FieldDef[] = [
    { name: 'code', label: L('Code', '编码'), required: true }, { name: 'category', label: L('Category', '类别'), type: 'select', required: true, options: CATS.map((c) => ({ value: c, label: catLabel(c) })) },
    { name: 'name_en', label: L('Name (EN)', '名称（英文）'), required: true }, { name: 'name_zh', label: L('Name (ZH)', '名称（中文）') },
    { name: 'temp_min', label: L('Temp. min (°C)', '最低温度 (°C)'), type: 'number' }, { name: 'temp_max', label: L('Temp. max (°C)', '最高温度 (°C)'), type: 'number' },
    { name: 'hum_min', label: L('Humidity min (%)', '最低湿度 (%)'), type: 'number' }, { name: 'hum_max', label: L('Humidity max (%)', '最高湿度 (%)'), type: 'number' },
    { name: 'light_min', label: L('Light min (lx)', '最低光照 (lx)'), type: 'number' }, { name: 'light_max', label: L('Light max (lx)', '最高光照 (lx)'), type: 'number' },
    { name: 'ec_min', label: L('EC min (mS/cm)', 'EC 最低'), type: 'number' }, { name: 'ec_max', label: L('EC max (mS/cm)', 'EC 最高'), type: 'number' },
    { name: 'cycle_days_min', label: L('Cycle min (days)', '周期最短 (天)'), type: 'number' }, { name: 'cycle_days_max', label: L('Cycle max (days)', '周期最长 (天)'), type: 'number' },
    { name: 'irrigation_per_day', label: L('Irrigation per day', '每日灌溉') }, { name: 'production_method', label: L('Production method', '生产方式') },
    { name: 'germination_requirements', label: L('Germination requirements', '发芽要求'), type: 'textarea' }, { name: 'harvest_conditions', label: L('Harvest conditions', '采收条件'), type: 'textarea' },
    { name: 'status', label: L('Status', '状态'), type: 'select', options: [{ value: 'active', label: L('Active', '启用') }, { value: 'inactive', label: L('Inactive', '停用') }] }
  ];
  const varFields: FieldDef[] = [
    { name: 'crop_id', label: L('Crop', '作物'), type: 'select', required: true, optionsFrom: { path: '/crops?pageSize=200', label: (r) => r.code + ' · ' + r.name_en } },
    { name: 'code', label: L('Code', '编码'), required: true }, { name: 'name', label: L('Name', '名称'), required: true }, { name: 'name_zh', label: L('Name (ZH)', '中文名') },
    { name: 'supplier_id', label: L('Seed supplier', '种子供应商'), type: 'select', optionsFrom: { path: '/suppliers?pageSize=200', label: (r) => r.code + ' · ' + r.name } },
    { name: 'tray_spec', label: L('Tray spec', '穴盘规格') }, { name: 'seed_rate_g_per_tray', label: L('Seed rate (g/tray)', '播种量 (g/盘)'), type: 'number' },
    { name: 'germination_rate_min', label: L('Min germination (%)', '最低发芽率 (%)'), type: 'number' },
    { name: 'status', label: L('Status', '状态'), type: 'select', options: [{ value: 'active', label: L('Active', '启用') }, { value: 'inactive', label: L('Inactive', '停用') }] },
    { name: 'notes', label: L('Notes', '备注'), type: 'textarea' }
  ];
  const stageFields: FieldDef[] = [
    { name: 'seq', label: L('Sequence', '顺序'), type: 'number', required: true }, { name: 'name', label: L('Stage name', '阶段名称'), required: true }, { name: 'name_zh', label: L('Name (ZH)', '中文名') },
    { name: 'day_start', label: L('Start day', '开始天'), type: 'number', required: true }, { name: 'day_end', label: L('End day', '结束天'), type: 'number', required: true },
    { name: 'temp_min', label: L('Temp. min (°C)', '最低温度'), type: 'number' }, { name: 'temp_max', label: L('Temp. max (°C)', '最高温度'), type: 'number' },
    { name: 'hum_min', label: L('Humidity min (%)', '最低湿度'), type: 'number' }, { name: 'hum_max', label: L('Humidity max (%)', '最高湿度'), type: 'number' }, { name: 'notes', label: L('Notes', '备注'), type: 'textarea' }
  ];
  const profileFields: FieldDef[] = [
    { name: 'code', label: L('Code', '编码'), required: true }, { name: 'name', label: L('Name', '名称'), required: true }, { name: 'name_zh', label: L('Name (ZH)', '中文名') }, { name: 'location', label: L('Location', '地点') },
    { name: 'climate_type', label: L('Climate type', '气候类型') }, { name: 'season', label: L('Season', '季节'), type: 'select', options: ['all', 'spring', 'summer', 'autumn', 'winter'].map((x) => ({ value: x, label: x })) },
    { name: 'temp_min', label: L('Temp. min (°C)', '最低温度'), type: 'number', required: true }, { name: 'temp_max', label: L('Temp. max (°C)', '最高温度'), type: 'number', required: true },
    { name: 'hum_min', label: L('Humidity min (%)', '最低湿度'), type: 'number', required: true }, { name: 'hum_max', label: L('Humidity max (%)', '最高湿度'), type: 'number', required: true },
    { name: 'co2_min', label: 'CO₂ min (ppm)', type: 'number' }, { name: 'co2_max', label: 'CO₂ max (ppm)', type: 'number' },
    { name: 'light_min', label: L('Light min (lx)', '最低光照'), type: 'number' }, { name: 'light_max', label: L('Light max (lx)', '最高光照'), type: 'number' },
    { name: 'frost_protect_temp', label: L('Frost protection (°C)', '防冻温度 (°C)'), type: 'number' },
    { name: 'is_verified', label: L('Verified by agronomist', '已经农艺师验证'), type: 'bool', hint: L('Only mark verified after local agronomic review.', '仅在当地农艺审核后标记。') },
    { name: 'notes', label: L('Notes', '备注'), type: 'textarea' }
  ];

  const cropName = (r: any) => lang === 'zh' && r.name_zh ? r.name_zh : r.name_en;
  return (
    <>
      <div className="page-head"><h1 className="page-title">{L('Crops & Varieties', '作物与品种')}</h1><div className="spacer" />
        {w && tab === 'crops' && <Btn kind="accent" icon={<Plus size={16} />} onClick={() => setForm({ kind: 'crop', v: { status: 'active' } })}>{L('Add Crop', '新增作物')}</Btn>}
        {w && tab === 'varieties' && <Btn kind="accent" icon={<Plus size={16} />} onClick={() => setForm({ kind: 'variety', v: { status: 'active' } })}>{L('Add Variety', '新增品种')}</Btn>}
        {can('climate:write') && tab === 'profiles' && <Btn kind="accent" icon={<Plus size={16} />} onClick={() => setForm({ kind: 'profile', v: { season: 'all' } })}>{L('Add Profile', '新增方案')}</Btn>}
      </div>
      <Tabs value={tab} onChange={(k) => { setTab(k); setSearch(''); setPage(1); }} tabs={[{ key: 'crops', label: L('Crops', '作物') }, { key: 'varieties', label: L('Varieties', '品种') }, { key: 'profiles', label: L('Climate Profiles', '气候方案') }]} />

      {tab === 'crops' && <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.5fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={L('Crop Library', '作物库')} right={<><Select value={cat} onChange={(v) => { setCat(v); setPage(1); }} options={[{ value: 'all', label: L('All Categories', '全部类别') }].concat(CATS.map((c) => ({ value: c, label: catLabel(c) })))} /><SearchBox value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder={L('Search crop…', '搜索作物…')} /></>}>
          <Async q={crops}>{(data) => <>
            <Table rows={data.rows} selectedId={sel && sel.id} onRowClick={setSel} columns={[
              { key: 'code', label: L('Code', '编码') }, { key: 'name', label: L('Crop', '作物'), render: (r: any) => <span className="row" style={{ gap: 6 }}><Sprout size={15} color="var(--good)" /><b>{cropName(r)}</b></span> },
              { key: 'category', label: L('Category', '类别'), render: (r: any) => <span className="tag">{catLabel(r.category)}</span> },
              { key: 't', label: L('Temperature', '温度'), render: (r: any) => range(r.temp_min, r.temp_max, '°C') },
              { key: 'cycle', label: L('Cycle', '周期'), render: (r: any) => r.cycle_days_min ? num(r.cycle_days_min) + '–' + num(r.cycle_days_max) + ' ' + L('d', '天') : '—' },
              { key: 'variety_count', label: L('Varieties', '品种'), num: true }, { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
              { key: 'a', label: '', render: (r: any) => w && <button className="act" title={L('Edit', '编辑')} onClick={(e) => { e.stopPropagation(); setForm({ kind: 'crop', v: r }); }}><Pencil size={15} /></button> }
            ]} />
            <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
          </>}</Async>
        </Panel>
        <Panel title={sel ? cropName(sel) + ' — ' + L('Requirements', '生长要求') : L('Crop Details', '作物详情')}>
          {!sel ? <Empty>{L('Select a crop to view its requirements, stages and varieties', '选择作物以查看其生长要求、阶段与品种')}</Empty> : <>
            <div className="grid" style={{ gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: 10 }}>
              {[[<Thermometer key="t" size={16} />, L('Temperature', '温度'), range(sel.temp_min, sel.temp_max, '°C')], [<Droplets key="h" size={16} />, L('Humidity', '湿度'), range(sel.hum_min, sel.hum_max, '%')], [<Sun key="l" size={16} />, L('Light', '光照'), range(sel.light_min, sel.light_max, 'lx')], [<Zap key="e" size={16} />, 'EC', sel.ec_min === null ? '—' : num(sel.ec_min, 1) + ' – ' + num(sel.ec_max, 1) + ' mS/cm'], [<Droplets key="i" size={16} />, L('Irrigation', '灌溉'), sel.irrigation_per_day || '—'], [<Clock key="c" size={16} />, L('Cycle', '周期'), sel.cycle_days_min ? sel.cycle_days_min + '–' + sel.cycle_days_max + ' ' + L('days', '天') : '—']].map((x: any, i) => <div className="tile" key={i}><div className="row dim" style={{ gap: 6, fontSize: 12.5 }}>{x[0]}{x[1]}</div><div style={{ fontWeight: 650, marginTop: 4 }}>{x[2]}</div></div>)}
            </div>
            {(sel.germination_requirements || sel.harvest_conditions) && <dl className="kv mt">{sel.germination_requirements && <><dt>{L('Germination', '发芽')}</dt><dd style={{ whiteSpace: 'normal', fontWeight: 500 }}>{sel.germination_requirements}</dd></>}{sel.harvest_conditions && <><dt>{L('Harvest', '采收')}</dt><dd style={{ whiteSpace: 'normal', fontWeight: 500 }}>{sel.harvest_conditions}</dd></>}</dl>}
            <div className="row mt" style={{ justifyContent: 'space-between' }}><h3 style={{ margin: 0, fontSize: 14.5 }}>{L('Growth Stages', '生长阶段')}</h3>{w && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setForm({ kind: 'stage', v: { crop_id: sel.id, seq: (stages.data ? stages.data.rows.length : 0) + 1 } })}>{L('Add', '添加')}</Btn>}</div>
            <Async q={stages}>{(sd) => <Table rows={sd.rows} onRowClick={w ? (r: any) => setForm({ kind: 'stage', v: r }) : undefined} columns={[{ key: 'seq', label: '#' }, { key: 'name', label: L('Stage', '阶段'), render: (r: any) => lang === 'zh' && r.name_zh ? r.name_zh : r.name }, { key: 'days', label: L('Days', '天数'), render: (r: any) => r.day_start + '–' + r.day_end }, { key: 't', label: L('Temp.', '温度'), render: (r: any) => range(r.temp_min, r.temp_max, '°C') }]} empty={L('No stages defined', '未定义阶段')} />}</Async>
            <h3 style={{ margin: '14px 0 6px', fontSize: 14.5 }}>{L('Varieties', '品种')}</h3>
            <Async q={varieties}>{(vd) => <Table rows={vd.rows} columns={[{ key: 'code', label: L('Code', '编码') }, { key: 'name', label: L('Variety', '品种') }, { key: 'supplier_name', label: L('Supplier', '供应商') }, { key: 'germination_rate_min', label: L('Min germ. %', '最低发芽率'), num: true }]} empty={L('No varieties', '暂无品种')} />}</Async>
          </>}
        </Panel>
      </div>}

      {tab === 'varieties' && <Panel title={L('Varieties', '品种')} right={<SearchBox value={search} onChange={setSearch} placeholder={L('Search variety…', '搜索品种…')} />}>
        <Async q={varieties}>{(vd) => <Table rows={vd.rows} columns={[
          { key: 'code', label: L('Code', '编码') }, { key: 'name', label: L('Variety', '品种'), render: (r: any) => <b>{lang === 'zh' && r.name_zh ? r.name_zh : r.name}</b> }, { key: 'crop', label: L('Crop', '作物'), render: (r: any) => lang === 'zh' && r.crop_name_zh ? r.crop_name_zh : r.crop_name },
          { key: 'supplier_name', label: L('Supplier', '供应商') }, { key: 'tray_spec', label: L('Tray', '穴盘') }, { key: 'seed_rate_g_per_tray', label: L('Seed g/tray', '播种量 g/盘'), num: true },
          { key: 'germination_rate_min', label: L('Min germ. %', '最低发芽率'), num: true }, { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
          { key: 'a', label: '', render: (r: any) => w && <button className="act" onClick={() => setForm({ kind: 'variety', v: r })} title={L('Edit', '编辑')}><Pencil size={15} /></button> }
        ]} />}</Async>
      </Panel>}

      {tab === 'profiles' && <Panel title={L('Climate Profiles', '气候方案')} right={<SearchBox value={search} onChange={setSearch} placeholder={L('Search profile…', '搜索方案…')} />}>
        <p className="dim" style={{ marginTop: 0, fontSize: 13 }}><ShieldAlert size={14} style={{ verticalAlign: -2 }} /> {L('Profiles marked Unverified are starting points only and must be reviewed by a local agronomist before production use.', '标记为“未校验”的方案仅为初始参考，生产使用前须经当地农艺师审核。')}</p>
        <Async q={profiles}>{(pd) => <Table rows={pd.rows} columns={[
          { key: 'code', label: L('Code', '编码') }, { key: 'name', label: L('Profile', '方案'), render: (r: any) => <b>{lang === 'zh' && r.name_zh ? r.name_zh : r.name}</b> }, { key: 'location', label: L('Location', '地点') }, { key: 'season', label: L('Season', '季节') },
          { key: 't', label: L('Temperature', '温度'), render: (r: any) => range(r.temp_min, r.temp_max, '°C') }, { key: 'h', label: L('Humidity', '湿度'), render: (r: any) => range(r.hum_min, r.hum_max, '%') },
          { key: 'c', label: 'CO₂', render: (r: any) => range(r.co2_min, r.co2_max, 'ppm') }, { key: 'frost_protect_temp', label: L('Frost °C', '防冻 °C'), num: true },
          { key: 'v', label: L('Review', '审核'), render: (r: any) => <Pill status={r.is_verified ? 'ok' : 'unverified'} label={r.is_verified ? L('Verified', '已验证') : undefined} /> },
          { key: 'a', label: '', render: (r: any) => can('climate:write') && <button className="act" onClick={() => setForm({ kind: 'profile', v: r })} title={L('Edit', '编辑')}><Pencil size={15} /></button> }
        ]} />}</Async>
      </Panel>}

      {form && form.kind === 'crop' && <ResourceForm title={form.v.id ? L('Edit Crop', '编辑作物') : L('Add Crop', '新增作物')} path="/crops" id={form.v.id} fields={cropFields} initial={form.v} onClose={() => setForm(null)} onSaved={() => { crops.reload(); if (sel && form.v.id === sel.id) setSel(null); }} />}
      {form && form.kind === 'variety' && <ResourceForm title={form.v.id ? L('Edit Variety', '编辑品种') : L('Add Variety', '新增品种')} path="/varieties" id={form.v.id} fields={varFields} initial={form.v} onClose={() => setForm(null)} onSaved={() => { varieties.reload(); crops.reload(true); }} />}
      {form && form.kind === 'stage' && <ResourceForm title={L('Growth Stage', '生长阶段')} path="/growth-stages" id={form.v.id} fields={stageFields} initial={form.v} transform={(b) => Object.assign(b, { crop_id: form.v.crop_id })} onClose={() => setForm(null)} onSaved={() => stages.reload()} />}
      {form && form.kind === 'profile' && <ResourceForm title={L('Climate Profile', '气候方案')} path="/climate-profiles" id={form.v.id} fields={profileFields} initial={form.v} onClose={() => setForm(null)} onSaved={() => profiles.reload()} />}
    </>
  );
}
