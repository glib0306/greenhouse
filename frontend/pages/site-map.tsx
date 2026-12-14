import React, { useMemo, useState } from 'react';
import { useRouter } from 'next/router';
import { Map as MapIcon, Pencil, Save, X, Maximize, MapPin, RotateCw, Wand2, AlertTriangle, ExternalLink } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi, useLive } from '../lib/api';
import { num, dt } from '../lib/format';
import { Panel, Async, Btn, Select, FullHeight, Empty, Pill } from '../components/ui';
import { Pose, cornersOf, overlaps, rotateAbout, centerOf, round2, normRot } from '../components/sitemap/geometry';
import { SiteData, SiteHouse, Layer, LAYERS, houseColor, cropColor, HUM_STOPS, CO2_STOPS, MODE_COLOR, MODE_LABEL, NO_DATA } from '../components/sitemap/layers';
import SitePlan, { layerValue } from '../components/sitemap/SitePlan';

const TEMP_LEGEND: [string, string][] = [['#2f6fd6', '< 16 °C'], ['#2fa7d6', '16–20 °C'], ['#16a34a', '20–26 °C'], ['#e0a100', '26–32 °C'], ['#dc3c3d', '≥ 32 °C']];
const LIVE = ['temperature', 'humidity', 'co2', 'light', 'soil_moisture'];

function legendFor(layer: Layer, houses: SiteHouse[], L: (a: string, b: string) => string, lang: string): [string, string][] {
  const rng = (stops: [number, string][], unit: string): [string, string][] => stops.map((s, i) => [s[1], i === 0 ? '< ' + s[0] + ' ' + unit : s[0] === Infinity ? '≥ ' + stops[i - 1][0] + ' ' + unit : stops[i - 1][0] + '–' + s[0] + ' ' + unit]);
  let out: [string, string][] = [];
  if (layer === 'temperature') out = TEMP_LEGEND.slice();
  else if (layer === 'humidity') out = rng(HUM_STOPS, '%');
  else if (layer === 'co2') out = rng(CO2_STOPS, 'ppm');
  else if (layer === 'alarms') out = [['#16a34a', L('Normal', '正常')], ['#e0a100', L('Minor alarm / device down', '次要报警 / 设备离线')], ['#f26b1d', L('Major alarm', '重要报警')], ['#dc3c3d', L('Critical alarm', '严重报警')]];
  else if (layer === 'mode') out = Object.keys(MODE_COLOR).map((k) => [MODE_COLOR[k], lang === 'zh' ? MODE_LABEL[k][1] : MODE_LABEL[k][0]] as [string, string]);
  else {
    const seen: Record<string, string> = {};
    houses.forEach((g) => g.batches.forEach((b) => { seen[b.crop_name] = lang === 'zh' && b.crop_name_zh ? b.crop_name_zh : b.crop_name; }));
    out = Object.keys(seen).sort().map((k) => [cropColor(k), seen[k]] as [string, string]);
    out.push([NO_DATA, L('Empty zone', '空置区域')]);
    return out;
  }
  out.push([NO_DATA, L('No data / offline', '无数据 / 离线')]);
  return out;
}

export default function SiteMapPage() {
  const { L, lang, can, toast, units } = useApp();
  const router = useRouter();
  const q = useApi<SiteData>('/site-map', { refreshMs: 60000 });
  const [env, setEnv] = useState<Record<string, any> | null>(null);
  useLive((type, d) => { if (type === 'tick' && d && d.env) setEnv(d.env); if (type === 'alarm') q.reload(true); });
  const [layer, setLayer] = useState<Layer>('temperature');
  const [siteId, setSiteId] = useState<number | null>(null);
  const [edit, setEdit] = useState(false);
  const [draft, setDraft] = useState<Record<number, Pose> | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [fitKey, setFitKey] = useState(0);
  const [busy, setBusy] = useState(false);

  const data = q.data;
  const site = data ? (data.sites.filter((s) => s.id === siteId)[0] || data.sites[0] || null) : null;
  const houses: SiteHouse[] = useMemo(() => {
    if (!data) return [];
    return data.greenhouses.filter((g) => !site || g.site_id === site.id).map((g) => {
      const e = env && env[g.id]; if (!e) return g;
      const ne: Record<string, any> = {}; LIVE.forEach((k) => { if (e[k]) ne[k] = { value: e[k].value, unit: e[k].unit, source: e[k].source, at: e[k].at }; });
      return Object.assign({}, g, { env: ne });
    });
  }, [data, env, site ? site.id : null]);
  const saved: Record<number, Pose> = useMemo(() => {
    const o: Record<number, Pose> = {};
    houses.forEach((g) => { if (g.placed) o[g.id] = { x: Number(g.site_x_m), y: Number(g.site_y_m), rot: Number(g.site_rotation_deg || 0) }; });
    return o;
  }, [houses]);
  const poses = draft || saved;
  const unplaced = houses.filter((g) => !poses[g.id]);
  const canEdit = !!(data && data.can_edit) && can('greenhouse:write');
  const changed = draft ? houses.filter((g) => { const a = draft[g.id], b = saved[g.id]; return !a !== !b || (a && b && (a.x !== b.x || a.y !== b.y || normRot(a.rot) !== normRot(b.rot))); }) : [];
  const overlapPairs = useMemo(() => {
    const list = houses.filter((g) => poses[g.id]).map((g) => ({ g, pts: cornersOf(poses[g.id], g.length_m, g.width_m) }));
    const out: string[] = [];
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) if (overlaps(list[i].pts, list[j].pts)) out.push(list[i].g.code + ' ↔ ' + list[j].g.code);
    return out;
  }, [houses, poses]);
  const selH = sel !== null ? houses.filter((g) => g.id === sel)[0] || null : null;

  const open = (id: number) => { window.localStorage.setItem('ghn_gh', String(id)); router.push('/greenhouse'); };
  const setPose = (id: number, p: Pose) => setDraft((d) => Object.assign({}, d || saved, { [id]: p }));
  const startEdit = () => { setDraft(Object.assign({}, saved)); setEdit(true); };
  const cancel = () => { setDraft(null); setEdit(false); setSel(null); };
  const place = (g: SiteHouse) => {
    const all = Object.keys(poses).map(Number).filter((id) => houses.some((h) => h.id === id));
    let x = 0, y = 0;
    if (all.length) {
      const pts = ([] as number[][]).concat.apply([], all.map((id) => { const h = houses.filter((k) => k.id === id)[0]; return cornersOf(poses[id], h.length_m, h.width_m); }));
      x = Math.ceil(Math.max.apply(null, pts.map((p) => p[0])) + 12); y = Math.floor(Math.min.apply(null, pts.map((p) => p[1])));
    }
    setPose(g.id, { x, y, rot: 0 }); setSel(g.id); setFitKey((k) => k + 1);
  };
  const unplace = (id: number) => setDraft((d) => { const o = Object.assign({}, d || saved); delete o[id]; return o; });
  const save = async () => {
    if (!changed.length) { cancel(); return; }
    setBusy(true);
    try {
      const items = changed.map((g) => { const p = draft![g.id]; return p ? { id: g.id, site_x_m: round2(p.x), site_y_m: round2(p.y), site_rotation_deg: normRot(p.rot) } : { id: g.id, site_x_m: null, site_y_m: null, site_rotation_deg: 0 }; });
      const r = await api<any>('/site-map/layout', { method: 'PUT', body: { items } });
      toast(L('Site layout saved', '场区布局已保存') + ' (' + r.changed + ')', 'success');
      if (r.overlaps && r.overlaps.length) toast(L('Overlapping greenhouses: ', '温室重叠：') + r.overlaps.map((o: any) => (lang === 'zh' ? o.zh : o.en)).join('; '), 'error');
      setDraft(null); setEdit(false); await q.reload(true);
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  const autoPlace = async () => {
    setBusy(true);
    try { const r = await api<any>('/site-map/auto-place', { method: 'POST' }); toast(L('Placed in a default row: ', '已按默认行排列：') + r.placed.length, 'success'); await q.reload(true); setFitKey((k) => k + 1); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  const nudge = (field: 'x' | 'y' | 'rot', value: string) => {
    if (!selH || !poses[selH.id]) return; const n = Number(value); if (!isFinite(n)) return;
    const p = poses[selH.id];
    if (field === 'rot') setPose(selH.id, rotateAbout(centerOf(p, selH.length_m, selH.width_m), n, selH.length_m, selH.width_m));
    else setPose(selH.id, Object.assign({}, p, { [field]: round2(n) }));
  };

  const legend = legendFor(layer, houses, L, lang);
  return (
    <>
      <div className="page-head">
        <h1 className="page-title">{L('Site Map', '场区平面图')}{site ? ' — ' + (lang === 'zh' && site.name_zh ? site.name_zh : site.name) : ''}</h1>
        <div className="spacer" />
        {data && data.sites.length > 1 && <Select ariaLabel={L('Site', '场区')} value={site ? site.id : ''} onChange={(v) => { setSiteId(Number(v)); setSel(null); setFitKey((k) => k + 1); }} options={data.sites.map((s) => ({ value: s.id, label: s.code + ' · ' + (lang === 'zh' && s.name_zh ? s.name_zh : s.name) }))} />}
        <div className="seg" role="tablist" aria-label={L('Map layer', '图层')}>
          {LAYERS.map((l) => <button key={l.key} role="tab" aria-selected={layer === l.key} className={layer === l.key ? 'on' : ''} onClick={() => setLayer(l.key)}>{lang === 'zh' ? l.zh : l.en}</button>)}
        </div>
      </div>
      <Async q={q}>{(d) => !d.greenhouses.length ? <Empty>{L('No greenhouses yet', '暂无温室')}</Empty> : (
        <div className="grid" style={{ gridTemplateColumns: 'minmax(0,3fr) minmax(260px,1fr)', alignItems: 'start' }}>
          <Panel title={<span className="row"><MapIcon size={18} />{edit ? L('Edit site layout', '编辑场区布局') : L('Site plan', '场区平面')}</span>}
            right={<div className="row">
              <span className="dim" style={{ fontSize: 12 }}>{L('Live', '实时')}: {dt(d.at)}</span>
              <Btn size="sm" icon={<Maximize size={14} />} onClick={() => setFitKey((k) => k + 1)}>{L('Fit', '适配')}</Btn>
              {canEdit && !edit && <Btn size="sm" icon={<Pencil size={14} />} onClick={startEdit}>{L('Edit layout', '编辑布局')}</Btn>}
              {edit && <><Btn size="sm" icon={<X size={14} />} onClick={cancel}>{L('Cancel', '取消')}</Btn><Btn size="sm" kind="primary" busy={busy} icon={<Save size={14} />} onClick={save}>{L('Save layout', '保存布局')}{changed.length ? ' (' + changed.length + ')' : ''}</Btn></>}
            </div>}>
            <FullHeight normal={580}>{(H) => <SitePlan houses={houses} poses={poses} layer={layer} edit={edit} selected={sel} height={H} fitKey={fitKey}
              onSelect={setSel} onOpen={open} onPose={setPose} />}</FullHeight>
            <p className="dim" style={{ fontSize: 12, margin: '8px 0 0' }}>
              {edit ? L('Drag a greenhouse to move it (0.5 m snap, Alt = free), drag the round handle to rotate (5° steps, Shift = 1°). Arrow keys nudge 1 m (Shift 10 m), [ ] rotate 15°.', '拖动温室移动（0.5 米吸附，按住 Alt 自由移动），拖动圆形手柄旋转（5° 步进，Shift 为 1°）。方向键微移 1 米（Shift 为 10 米），[ ] 旋转 15°。')
                : L('To scale: x east, y south, plan north up. Scroll to zoom, drag to pan, hover for live values, click a greenhouse to open it and its 3D twin. Values marked SIM come from the simulator.', '按比例绘制：x 向东，y 向南，图北向上。滚轮缩放，拖动平移，悬停查看实时数值，点击温室打开详情与三维孪生。标记 SIM 的数值来自模拟器。')}
            </p>
          </Panel>
          <div className="grid">
            <Panel title={L('Legend', '图例') + ' · ' + (lang === 'zh' ? LAYERS.filter((x) => x.key === layer)[0].zh : LAYERS.filter((x) => x.key === layer)[0].en)} noFullscreen>
              <div className="legend">{legend.map((x) => <div className="row" key={x[1]}><span className="sw" style={{ background: x[0] }} /><span className="name">{x[1]}</span></div>)}</div>
            </Panel>
            {edit && <Panel title={L('Selected greenhouse', '所选温室')} noFullscreen>
              {!selH ? <Empty>{L('Click a greenhouse on the plan', '在平面图上点击温室')}</Empty> : poses[selH.id] ? <>
                <div style={{ fontWeight: 700, marginBottom: 8 }}>{selH.code} · {num(selH.length_m)} × {num(selH.width_m)} m</div>
                <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr 1fr' }}>
                  <div className="field"><label>x (m)</label><input className="input" type="number" step="0.5" value={poses[selH.id].x} onChange={(e) => nudge('x', e.target.value)} /></div>
                  <div className="field"><label>y (m)</label><input className="input" type="number" step="0.5" value={poses[selH.id].y} onChange={(e) => nudge('y', e.target.value)} /></div>
                  <div className="field"><label>{L('Rotation °', '旋转 °')}</label><input className="input" type="number" step="5" value={poses[selH.id].rot} onChange={(e) => nudge('rot', e.target.value)} /></div>
                </div>
                <div className="row wrap mt">
                  <Btn size="sm" icon={<RotateCw size={14} />} onClick={() => nudge('rot', String(poses[selH.id].rot + 90))}>+90°</Btn>
                  <Btn size="sm" kind="danger" onClick={() => { unplace(selH.id); setSel(null); }}>{L('Remove from plan', '移出平面图')}</Btn>
                </div>
                <p className="dim" style={{ fontSize: 12 }}>{L('x/y is the origin corner of the greenhouse (where its length and width axes start); rotation turns it about its centre here.', 'x/y 为温室原点角（长、宽轴起点）；此处旋转围绕其中心进行。')}</p>
              </> : <Empty>{L('Not on the plan', '未在平面图上')}</Empty>}
            </Panel>}
            {overlapPairs.length > 0 && <Panel noFullscreen title={<span className="row" style={{ color: 'var(--critical)' }}><AlertTriangle size={16} />{L('Overlapping footprints', '占地重叠')}</span>}>
              {overlapPairs.map((s) => <div key={s} className="list-row">{s}</div>)}
            </Panel>}
            <Panel noFullscreen title={<span className="row"><MapPin size={16} />{L('Not on the plan', '未放置温室')} ({unplaced.length})</span>}
              right={canEdit && !edit && unplaced.length > 0 ? <Btn size="sm" icon={<Wand2 size={14} />} busy={busy} onClick={autoPlace}>{L('Default row', '默认排列')}</Btn> : undefined}>
              {!unplaced.length ? <p className="dim" style={{ margin: 0, fontSize: 12.5 }}>{L('All greenhouses have site coordinates.', '所有温室均已设置场区坐标。')}</p> :
                unplaced.map((g) => <div key={g.id} className="list-row"><b>{g.code}</b><span className="dim" style={{ flex: 1 }}>{num(g.length_m)} × {num(g.width_m)} m</span>{edit ? <Btn size="sm" onClick={() => place(g)}>{L('Place', '放置')}</Btn> : <Btn size="sm" icon={<ExternalLink size={13} />} onClick={() => open(g.id)}>{L('Open', '打开')}</Btn>}</div>)}
              {houses.some((g) => g.default_layout) && <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Default layout (not surveyed): ', '默认布局（未实测）：')}{houses.filter((g) => g.default_layout).map((g) => g.code).join(', ')}{canEdit ? L(' — edit the layout to set real positions.', ' — 请编辑布局设置实际位置。') : ''}</p>}
            </Panel>
            <Panel noFullscreen title={L('Greenhouses', '温室')}>
              {houses.map((g) => <div key={g.id} className="list-row" style={{ cursor: 'pointer' }} onClick={() => open(g.id)} title={L('Open greenhouse', '打开温室')}>
                <span style={{ width: 11, height: 11, borderRadius: 3, background: layer === 'crops' ? (g.batches.length ? cropColor(g.batches[0].crop_name) : NO_DATA) : houseColor(g, layer), flexShrink: 0 }} />
                <b>{g.code}</b><span className="dim" style={{ flex: 1, fontSize: 12.5 }}>{layerValue(g, layer, L, lang, units)}</span><Pill status={g.status} />
              </div>)}
            </Panel>
          </div>
        </div>
      )}</Async>
    </>
  );
}
