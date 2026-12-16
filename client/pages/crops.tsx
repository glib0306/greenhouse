import React, { useState } from 'react';
import { Plus, Pencil, Sprout, Thermometer, Droplets, Sun, Zap, Clock, ShieldAlert, ImagePlus, Trash2 } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num } from '../lib/format';
import { Panel, Async, Pill, Btn, Table, SearchBox, Select, Pager, Tabs, Empty } from '../components/ui';
import { ResourceForm, FieldDef } from '../components/ResourceForm';
import { BomEditor } from '../components/chain';
import { useLookup, cropPhotoUrl, PLANT_FORMS, GROWING_SYSTEMS, formLabel } from '../lib/catalogs';
import { ActivitiesPanel, SuccessionTab, PerformanceTab, LibraryTab, SchedulesTab } from '../components/cultivation';

/** Crop photo (stored in the database) with its credit on hover; a sprout icon when the crop has none. */
function CropPhoto({ crop, size }: { crop: any; size: number }) {
  const src = cropPhotoUrl(crop.id, crop.photo_at); const [bad, setBad] = useState('');
  const box: React.CSSProperties = { width: size, height: size, borderRadius: size > 60 ? 10 : 6, flex: '0 0 auto', overflow: 'hidden', background: 'rgba(31,202,99,.12)', display: 'flex', alignItems: 'center', justifyContent: 'center' };
  if (!src || bad === src) return <span style={box}><Sprout size={Math.round(size * 0.5)} color="var(--good)" /></span>;
  return <span style={box} title={crop.photo_credit ? 'Photo: ' + crop.photo_credit : undefined}><img src={src} alt="" onError={() => setBad(src)} style={{ width: '100%', height: '100%', objectFit: 'cover' }} /></span>;
}

/** Shrink to at most 1280 px on the long side and encode as JPEG (keeps uploads well under the 1.2 MB limit). */
function toJpeg(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const rd = new FileReader();
    rd.onerror = () => reject(new Error('Cannot read the file'));
    rd.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Not an image'));
      img.onload = () => {
        const k = Math.min(1, 1280 / Math.max(img.width, img.height)); const cv = document.createElement('canvas');
        cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k); cv.getContext('2d')!.drawImage(img, 0, 0, cv.width, cv.height);
        resolve(cv.toDataURL('image/jpeg', 0.85));
      };
      img.src = String(rd.result);
    };
    rd.readAsDataURL(file);
  });
}

/** Upload / replace / remove the crop photo. */
function PhotoTools({ crop, onChanged }: { crop: any; onChanged: (photoAt: string | null, credit: string | null) => void }) {
  const { L, toast } = useApp(); const [busy, setBusy] = useState(false); const [credit, setCredit] = useState(crop.photo_credit || '');
  const fileRef = React.useRef<HTMLInputElement>(null);
  const pick = async (file?: File) => {
    if (!file) return; setBusy(true);
    try { const data = await toJpeg(file); await api('/crops/' + crop.id + '/photo', { method: 'PUT', body: { data, credit: credit.trim() || null } }); onChanged(new Date().toISOString(), credit.trim() || null); toast(L('Photo saved', '照片已保存'), 'success'); }
    catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); if (fileRef.current) fileRef.current.value = ''; }
  };
  const remove = async () => { setBusy(true); try { await api('/crops/' + crop.id + '/photo', { method: 'DELETE' }); onChanged(null, null); toast(L('Photo removed', '照片已删除'), 'success'); } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); } };
  return <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap', fontSize: 12.5 }}>
    <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" style={{ display: 'none' }} onChange={(e) => pick(e.target.files ? e.target.files[0] : undefined)} />
    <input className="input" style={{ width: 210, height: 30, fontSize: 12.5 }} value={credit} onChange={(e) => setCredit(e.target.value)} placeholder={L('Photo credit / source (optional)', '照片来源（可选）')} />
    <Btn size="sm" icon={<ImagePlus size={14} />} disabled={busy} onClick={() => fileRef.current && fileRef.current.click()}>{crop.photo_at ? L('Replace photo', '更换照片') : L('Upload photo', '上传照片')}</Btn>
    {crop.photo_at && <Btn size="sm" icon={<Trash2 size={14} />} disabled={busy} onClick={remove}>{L('Remove', '删除')}</Btn>}
  </div>;
}

const range = (a: any, b: any, u: string) => a === null && b === null ? '—' : num(a, 0) + ' – ' + num(b, 0) + ' ' + u;

export default function Crops() {
  const { L, lang, can } = useApp();
  const [tab, setTab] = useState('crops');
  const [cat, setCat] = useState('all'); const [search, setSearch] = useState(''); const [page, setPage] = useState(1);
  const [sel, setSel] = useState<any>(null); const [dtab, setDtab] = useState('req'); const [form, setForm] = useState<{ kind: string; v: any } | null>(null);
  const cats = useLookup('crop_category'); const catLabel = cats.label;
  const crops = useApi<any>('/crops?pageSize=15&page=' + page + '&category=' + cat + '&search=' + encodeURIComponent(search));
  const varieties = useApi<any>(tab === 'varieties' || sel ? '/varieties?pageSize=200' + (sel && tab === 'crops' ? '&crop_id=' + sel.id : '') + (tab === 'varieties' ? '&search=' + encodeURIComponent(search) : '') : null);
  const stages = useApi<any>(sel ? '/growth-stages?pageSize=50&crop_id=' + sel.id : null);
  const profiles = useApi<any>(tab === 'profiles' ? '/climate-profiles?pageSize=100&search=' + encodeURIComponent(search) : null);
  const w = can('crops:write');

  const cropFields: FieldDef[] = [
    { name: 'code', label: L('Code', '编码'), required: true }, { name: 'category', label: L('Category', '类别'), type: 'select', required: true, options: cats.options, hint: L('Lists are edited in Settings → Catalogues', '在 设置 → 目录 中维护') },
    { name: 'plant_form', label: L('Plant form (growth view)', '植株形态（生长视图）'), type: 'select', options: PLANT_FORMS.map((x) => ({ value: x[0], label: lang === 'zh' ? x[2] : x[1] })) },
    { name: 'growing_system', label: L('Growing system', '栽培系统'), type: 'select', options: GROWING_SYSTEMS.map((x) => ({ value: x[0], label: lang === 'zh' ? x[2] : x[1] })) },
    { name: 'soil_moisture_min', label: L('Substrate moisture min (%)', '基质湿度下限 (%)'), type: 'number', hint: L('Irrigation lengthens runs below this. Empty = site default.', '低于此值延长灌溉。留空 = 场地默认。') },
    { name: 'soil_moisture_max', label: L('Substrate moisture max (%)', '基质湿度上限 (%)'), type: 'number', hint: L('Irrigation skips runs at or above this.', '达到此值时跳过灌溉。') },
    { name: 'name_en', label: L('Name (EN)', '名称（英文）'), required: true }, { name: 'name_zh', label: L('Name (ZH)', '名称（中文）') },
    { name: 'family', label: L('Botanical family', '植物科'), hint: L('e.g. Solanaceae, Cucurbitaceae', '如 茄科 Solanaceae、葫芦科 Cucurbitaceae') },
    { name: 'rotation_gap_days', label: L('Rotation gap in soil (days)', '土壤轮作间隔（天）'), type: 'number', hint: L('Days the same family should stay out of a soil bed. Empty = no rule.', '同科作物再次种植于同一土壤畦前应间隔的天数。留空 = 不检查。') },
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
        {w && tab === 'crops' && <Btn kind="accent" icon={<Plus size={16} />} onClick={() => setForm({ kind: 'crop', v: { status: 'active', plant_form: 'generic', growing_system: 'soil_bed' } })}>{L('Add Crop', '新增作物')}</Btn>}
        {w && tab === 'varieties' && <Btn kind="accent" icon={<Plus size={16} />} onClick={() => setForm({ kind: 'variety', v: { status: 'active' } })}>{L('Add Variety', '新增品种')}</Btn>}
        {can('climate:write') && tab === 'profiles' && <Btn kind="accent" icon={<Plus size={16} />} onClick={() => setForm({ kind: 'profile', v: { season: 'all' } })}>{L('Add Profile', '新增方案')}</Btn>}
      </div>
      <Tabs value={tab} onChange={(k) => { setTab(k); setSearch(''); setPage(1); }} tabs={[{ key: 'crops', label: L('Crops', '作物') }, { key: 'varieties', label: L('Varieties', '品种') }, { key: 'activities', label: L('Crop Work', '农事记录') }, { key: 'schedules', label: L('Schedules', '栽培计划') }, { key: 'rotation', label: L('Rotation', '轮作茬口') }, { key: 'performance', label: L('Performance', '作物表现') }, { key: 'library', label: L('Crop Library', '作物参考库') }, { key: 'profiles', label: L('Climate Profiles', '气候方案') }]} />
      {tab === 'activities' && <ActivitiesPanel title={L('Crop Work', '农事记录')} />}
      {tab === 'schedules' && <SchedulesTab />}
      {tab === 'rotation' && <SuccessionTab />}
      {tab === 'performance' && <PerformanceTab />}
      {tab === 'library' && <LibraryTab onImported={() => crops.reload(true)} />}

      {tab === 'crops' && <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.5fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={L('Crop Library', '作物库')} right={<><Select value={cat} onChange={(v) => { setCat(v); setPage(1); }} options={[{ value: 'all', label: L('All Categories', '全部类别') }].concat(cats.options)} /><SearchBox value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder={L('Search crop…', '搜索作物…')} /></>}>
          <Async q={crops}>{(data) => <>
            <Table rows={data.rows} selectedId={sel && sel.id} onRowClick={setSel} columns={[
              { key: 'code', label: L('Code', '编码') }, { key: 'name', label: L('Crop', '作物'), render: (r: any) => <span className="row" style={{ gap: 10 }}><CropPhoto crop={r} size={36} /><b>{cropName(r)}</b></span> },
              { key: 'category', label: L('Category', '类别'), render: (r: any) => <span className="tag">{catLabel(r.category)}</span> },
              { key: 't', label: L('Temperature', '温度'), render: (r: any) => range(r.temp_min, r.temp_max, '°C') },
              { key: 'cycle', label: L('Cycle', '周期'), render: (r: any) => r.cycle_days_min ? num(r.cycle_days_min) + '–' + num(r.cycle_days_max) + ' ' + L('d', '天') : '—' },
              { key: 'variety_count', label: L('Varieties', '品种'), num: true }, { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
              { key: 'a', label: '', render: (r: any) => w && <button className="act" title={L('Edit', '编辑')} onClick={(e) => { e.stopPropagation(); setForm({ kind: 'crop', v: r }); }}><Pencil size={15} /></button> }
            ]} />
            <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
          </>}</Async>
        </Panel>
        <Panel title={L('Crop Details', '作物详情')}>
          {!sel ? <Empty>{L('Select a crop to view its requirements, stages and varieties', '选择作物以查看其生长要求、阶段与品种')}</Empty> : <>
            <div className="row" style={{ gap: 14, alignItems: 'stretch', marginBottom: 12 }}>
              <CropPhoto crop={sel} size={132} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><b style={{ fontSize: 18 }}>{cropName(sel)}</b>{lang !== 'zh' && sel.name_zh && <span className="dim">{sel.name_zh}</span>}<Pill status={sel.status} /></div>
                <div className="row dim" style={{ gap: 8, marginTop: 4, flexWrap: 'wrap', fontSize: 13 }}><span>{sel.code}</span><span className="tag">{catLabel(sel.category)}</span>{sel.family && <span>{sel.family}{sel.rotation_gap_days ? ' · ' + L('rotation ', '轮作 ') + sel.rotation_gap_days + L(' d', ' 天') : ''}</span>}{sel.production_method && <span>{sel.production_method}</span>}</div>
                <div className="dim" style={{ fontSize: 12.5, marginTop: 4 }}>{formLabel(PLANT_FORMS, sel.plant_form, lang)} · {formLabel(GROWING_SYSTEMS, sel.growing_system, lang)}</div>
                <div className="row" style={{ gap: 18, marginTop: 10, flexWrap: 'wrap', fontSize: 13 }}>
                  <span><span className="dim">{L('Cycle', '周期')} </span><b>{sel.cycle_days_min ? sel.cycle_days_min + '–' + sel.cycle_days_max + ' ' + L('days', '天') : '—'}</b></span>
                  <span><span className="dim">{L('Varieties', '品种')} </span><b>{varieties.data ? varieties.data.rows.length : sel.variety_count}</b></span>
                  <span><span className="dim">{L('Stages', '阶段')} </span><b>{stages.data ? stages.data.rows.length : sel.stage_count}</b></span>
                </div>
                {w && <PhotoTools key={sel.id} crop={sel} onChanged={(at, credit) => { setSel(Object.assign({}, sel, { photo_at: at, photo_credit: credit })); crops.reload(true); }} />}
              </div>
            </div>
            <Tabs value={dtab} onChange={setDtab} tabs={[{ key: 'req', label: L('Requirements', '生长要求') }, { key: 'stages', label: L('Stages', '阶段') }, { key: 'varieties', label: L('Varieties', '品种') + ' (' + (varieties.data ? varieties.data.rows.length : sel.variety_count) + ')' }, { key: 'bom', label: L('Materials', '物料') }]} />
            {dtab === 'req' && <>
              <div className="grid" style={{ gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: 10 }}>
                {[[<Thermometer key="t" size={16} />, L('Temperature', '温度'), range(sel.temp_min, sel.temp_max, '°C')], [<Droplets key="h" size={16} />, L('Humidity', '湿度'), range(sel.hum_min, sel.hum_max, '%')], [<Sun key="l" size={16} />, L('Light', '光照'), range(sel.light_min, sel.light_max, 'lx')], [<Zap key="e" size={16} />, 'EC', sel.ec_min === null ? '—' : num(sel.ec_min, 1) + ' – ' + num(sel.ec_max, 1) + ' mS/cm'], [<Droplets key="i" size={16} />, L('Irrigation', '灌溉'), sel.irrigation_per_day || '—'], [<Clock key="c" size={16} />, L('Cycle', '周期'), sel.cycle_days_min ? sel.cycle_days_min + '–' + sel.cycle_days_max + ' ' + L('days', '天') : '—']].map((x: any, i) => <div className="tile" key={i}><div className="row dim" style={{ gap: 6, fontSize: 12.5 }}>{x[0]}{x[1]}</div><div style={{ fontWeight: 650, marginTop: 4 }}>{x[2]}</div></div>)}
              </div>
              {(sel.germination_requirements || sel.harvest_conditions) && <dl className="kv mt">{sel.germination_requirements && <><dt>{L('Germination', '发芽')}</dt><dd style={{ whiteSpace: 'normal', fontWeight: 500 }}>{sel.germination_requirements}</dd></>}{sel.harvest_conditions && <><dt>{L('Harvest', '采收')}</dt><dd style={{ whiteSpace: 'normal', fontWeight: 500 }}>{sel.harvest_conditions}</dd></>}</dl>}
            </>}
            {dtab === 'stages' && <>
              {w && <div className="row" style={{ justifyContent: 'flex-end', marginBottom: 6 }}><Btn size="sm" icon={<Plus size={14} />} onClick={() => setForm({ kind: 'stage', v: { crop_id: sel.id, seq: (stages.data ? stages.data.rows.length : 0) + 1 } })}>{L('Add stage', '添加阶段')}</Btn></div>}
              <Async q={stages}>{(sd) => <Table rows={sd.rows} onRowClick={w ? (r: any) => setForm({ kind: 'stage', v: r }) : undefined} columns={[{ key: 'seq', label: '#' }, { key: 'name', label: L('Stage', '阶段'), render: (r: any) => lang === 'zh' && r.name_zh ? r.name_zh : r.name }, { key: 'days', label: L('Days', '天数'), render: (r: any) => r.day_start + '–' + r.day_end }, { key: 't', label: L('Temp.', '温度'), render: (r: any) => range(r.temp_min, r.temp_max, '°C') }, { key: 'h', label: L('Humidity', '湿度'), render: (r: any) => range(r.hum_min, r.hum_max, '%') }]} empty={L('No stages defined', '未定义阶段')} />}</Async>
            </>}
            {dtab === 'varieties' && <>
              {w && <div className="row" style={{ justifyContent: 'flex-end', marginBottom: 6 }}><Btn size="sm" icon={<Plus size={14} />} onClick={() => setForm({ kind: 'variety', v: { status: 'active', crop_id: sel.id } })}>{L('Add variety', '添加品种')}</Btn></div>}
              <Async q={varieties}>{(vd) => vd.rows.length ? <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10 }}>
                {vd.rows.map((v: any) => <div key={v.id} className="tile" style={{ cursor: w ? 'pointer' : 'default' }} onClick={w ? () => setForm({ kind: 'variety', v }) : undefined} title={w ? L('Edit variety', '编辑品种') : undefined}>
                  <div className="row" style={{ justifyContent: 'space-between', gap: 6 }}><b style={{ fontSize: 14.5 }}>{lang === 'zh' && v.name_zh ? v.name_zh : v.name}</b><Pill status={v.status} /></div>
                  <div className="dim" style={{ fontSize: 12, marginTop: 2 }}>{v.code}{lang !== 'zh' && v.name_zh ? ' · ' + v.name_zh : ''}</div>
                  <dl className="kv" style={{ marginTop: 8, fontSize: 12.5, gridTemplateColumns: 'auto 1fr' }}>
                    <dt>{L('Supplier', '供应商')}</dt><dd>{v.supplier_name || '—'}</dd>
                    <dt>{L('Tray', '穴盘')}</dt><dd>{v.tray_spec || '—'}</dd>
                    <dt>{L('Seed rate', '播种量')}</dt><dd>{v.seed_rate_g_per_tray ? num(v.seed_rate_g_per_tray) + ' g/' + L('tray', '盘') : '—'}</dd>
                    <dt>{L('Min. germination', '最低发芽率')}</dt><dd>{v.germination_rate_min ? num(v.germination_rate_min) + '%' : '—'}</dd>
                  </dl>
                  {v.notes && <div className="dim" style={{ fontSize: 12, marginTop: 6, whiteSpace: 'normal' }}>{v.notes}</div>}
                </div>)}
              </div> : <Empty>{L('No varieties yet for this crop', '该作物暂无品种')}</Empty>}</Async>
            </>}
            {dtab === 'bom' && <BomEditor key={sel.id} cropId={sel.id} />}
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
