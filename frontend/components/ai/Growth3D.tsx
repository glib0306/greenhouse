import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Play, Pause, RotateCcw } from 'lucide-react';
import { useApp } from '../../lib/app';
import { num } from '../../lib/format';
import { cropPhotoUrl, formLabel, GROWING_SYSTEMS } from '../../lib/catalogs';
import { useIsFull } from '../ui';
import { GrowthScene, kindOf } from './GrowthScene';

import { GrowthRow, stateAt } from './growthModel';
export type { GrowthRow } from './growthModel';

const STAGE_COLORS = ['#8fb36a', '#5fa83c', '#3f8f2f', '#d4a72c', '#d9622b', '#b8455a'];

/**
 * Growth view of one batch: the 3D crop in its growing system, a stage timeline and (wide or full screen) a card with a
 * reference photo of the crop and the model figures. Day slider: past = measured climate, future = forecast at the current rate.
 */
export default function Growth3D({ g, height, compact }: { g: GrowthRow; height: number; compact?: boolean }) {
  const { L, lang, theme } = useApp();
  const full = useIsFull();
  const dark = theme !== 'light';
  const host = useRef<HTMLDivElement>(null); const sc = useRef<GrowthScene | null>(null);
  const [ok, setOk] = useState<boolean | null>(null);
  const maxDay = Math.max(g.days, g.days + Math.max(0, Math.ceil((g.target_gdd - g.gdd) / Math.max(0.1, g.rate_7d))) + 3);
  const [day, setDay] = useState(g.days); const [playing, setPlaying] = useState(false);
  useEffect(() => { setDay(g.days); setPlaying(false); }, [g.batch_id]);
  const s = useMemo(() => stateAt(g, day), [g, day]);
  const small = !!compact && !full;

  useEffect(() => {
    if (!host.current) return;
    let scene: GrowthScene;
    try { const c = document.createElement('canvas'); if (!(c.getContext('webgl2') || c.getContext('webgl'))) throw new Error('no webgl'); scene = new GrowthScene(host.current); } catch (e) { setOk(false); return; }
    sc.current = scene; setOk(true);
    const ro = new (window as any).ResizeObserver((e: any) => scene.resize(Math.floor(e[0].contentRect.width), Math.floor(e[0].contentRect.height)));
    ro.observe(host.current); scene.resize(host.current.clientWidth, host.current.clientHeight || height);
    return () => { ro.disconnect(); scene.dispose(); sc.current = null; };
  }, []);
  useEffect(() => {
    if (!ok || !sc.current) return;
    sc.current.build({ form: g.plant_form, system: g.growing_system, kind: kindOf(g.plant_form, g.growing_system), progress: s.progress, compact: small, dark: dark, seed: g.batch_id * 97 + 13 });
  }, [ok, g.batch_id, g.plant_form, g.growing_system, Math.round(s.progress * 150), dark, small]);
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => setDay((d) => { if (d >= maxDay) { setPlaying(false); return d; } return d + 1; }), 320);
    return () => clearInterval(t);
  }, [playing, maxDay]);

  const nm = (x: { name: string; name_zh?: string | null } | null) => (x ? (lang === 'zh' && x.name_zh ? x.name_zh : x.name) : '—');
  // Stage timeline in physiological days (degree-days / (optimum - base)), the scale the stages are defined on.
  const pd = (gdd: number) => gdd / Math.max(1, g.opt_temp - g.base_temp);
  const total = Math.max(1, g.stages.length ? g.stages[g.stages.length - 1].day_end : 0, pd(g.target_gdd));
  const pct = (v: number) => Math.max(0, Math.min(100, (100 * v) / total)) + '%';
  const photo = cropPhotoUrl(g.crop_id, g.photo_at);
  const cropName = lang === 'zh' ? g.crop_name_zh : g.crop_name;

  const timeline = g.stages.length > 0 && <div className="gt-line" aria-label={L('Growth stages', '生长阶段')}>
    <div className="gt-bar">
      {g.stages.map((st, i) => <div key={st.seq} className={'gt-seg' + (s.stage && s.stage.seq === st.seq ? ' on' : '')} style={{ left: pct(st.day_start), width: 'calc(' + pct(st.day_end - st.day_start) + ' - 2px)', background: STAGE_COLORS[i % STAGE_COLORS.length] }} title={nm(st) + ' · ' + st.day_start + '–' + st.day_end + ' d'}><span>{nm(st)}</span></div>)}
      <i className="gt-mark today" style={{ left: pct(pd(g.gdd)) }} title={L('Today', '今天')} />
      <i className="gt-mark ready" style={{ left: pct(pd(g.target_gdd)) }} title={L('Expected ready', '预计就绪')} />
      <i className="gt-mark now" style={{ left: pct(pd(s.gdd)) }} />
    </div>
  </div>;

  return <div className={'growth3d' + (small ? '' : ' with-side')}>
    <div className="growth3d-main">
      <div ref={host} className="growth3d-canvas" style={{ height }}>
        {ok === false && <div className="empty" style={{ height }}>{L('3D view needs WebGL, which is not available on this computer.', '三维视图需要 WebGL，此电脑不支持。')}</div>}
        <div className="growth3d-hud">
          <b>{cropName}{g.variety_name ? ' · ' + g.variety_name : ''}</b>
          <span>{L('Day', '第')} {day}{lang === 'zh' ? ' 天' : ''} · {s.date}{s.forecast ? ' · ' + L('forecast', '预测') : ''}</span>
          <span>{nm(s.stage)} · {num(Math.min(125, 100 * s.progress), 0)}% · {num(s.gdd, 0)} °C·d</span>
        </div>
      </div>
      {timeline}
      <div className="growth3d-bar">
        <button className="iconbtn" aria-label={playing ? L('Pause', '暂停') : L('Play growth', '播放生长')} onClick={() => { if (!playing && day >= maxDay) setDay(0); setPlaying(!playing); }}>{playing ? <Pause size={15} /> : <Play size={15} />}</button>
        <button className="iconbtn" aria-label={L('Back to today', '回到今天')} title={L('Back to today', '回到今天')} onClick={() => { setPlaying(false); setDay(g.days); }}><RotateCcw size={15} /></button>
        <input type="range" min={0} max={maxDay} value={day} onChange={(e) => { setPlaying(false); setDay(Number(e.target.value)); }} aria-label={L('Day after sowing', '播种后天数')} style={{ flex: 1 }} />
        <span className="dim" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{L('today', '今天')} = {g.days}</span>
      </div>
    </div>
    {!small && <aside className="growth3d-side">
      {photo && <figure className="gs-photo">
        <img src={photo} alt={cropName} loading="lazy" />
        <figcaption>{L('Reference photo of ', '参考照片：')}{cropName}{L(' (not this batch)', '（非本批次）')}{g.photo_credit ? ' · ' + g.photo_credit : ''}</figcaption>
      </figure>}
      <dl className="gs-facts">
        <dt>{L('Batch', '批次')}</dt><dd>{g.batch_no} · {g.greenhouse_code}{g.zone_code ? '/' + g.zone_code : ''}</dd>
        <dt>{L('System', '栽培系统')}</dt><dd>{formLabel(GROWING_SYSTEMS, g.growing_system, lang)}</dd>
        <dt>{L('Sown', '播种')}</dt><dd>{g.start_date} · {L('day', '第')} {g.days}{lang === 'zh' ? ' 天' : ''}</dd>
        <dt>{L('Stage', '阶段')}</dt><dd><b>{nm(g.stage)}</b></dd>
        <dt>{L('Thermal time', '积温')}</dt><dd>{num(g.gdd, 0)} / {num(g.target_gdd, 0)} °C·d ({num(Math.min(125, 100 * g.progress), 0)}%)</dd>
        <dt>{L('Rate, last 7 d', '近7天速率')}</dt><dd>{num(g.rate_7d, 1)} °C·d/{L('day', '天')} · {L('base', '基温')} {num(g.base_temp, 0)} °C</dd>
        <dt>{L('Expected ready', '预计就绪')}</dt><dd><b>{g.predicted_ready || '—'}</b>{g.planned_harvest ? <span className="dim"> · {L('plan', '计划')} {g.planned_harvest}</span> : null}{g.delta_days ? <span className={g.delta_days > 0 ? 'down' : 'up'}> ({g.delta_days > 0 ? '+' : ''}{g.delta_days} d)</span> : null}</dd>
        <dt>{L('Target from', '目标来源')}</dt><dd>{g.target_source === 'learned' ? L('learned from ', '学习自 ') + g.target_n + L(' harvests', ' 个采收批次') : L('planned cycle', '计划周期')}</dd>
        <dt>{L('Climate data', '环境数据')}</dt><dd>{g.measured_days} / {g.days + 1} {L('days measured', '天有实测')}</dd>
      </dl>
      <p className="dim" style={{ fontSize: 11.5, margin: 0 }}>{L('The 3D crop is drawn from the growth model (degree-days and stage), not from a camera.', '三维作物根据生长模型（积温与阶段）绘制，并非摄像头画面。')}</p>
    </aside>}
  </div>;
}
