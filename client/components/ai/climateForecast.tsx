import React, { useState } from 'react';
import { useApp } from '../../lib/app';
import { useApi } from '../../lib/api';
import { num } from '../../lib/format';
import { Panel, Async, Select } from '../ui';
import { LineChart, SERIES } from '../charts';
import { useGreenhouses, GhSelect } from '../common';

const M: Record<string, [string, string, string, number]> = { temperature: ['Temperature', '温度', '°C', 1], humidity: ['Humidity', '湿度', '%', 1], co2: ['CO₂', 'CO₂', 'ppm', 0] };

/**
 * Climate prediction: the next hours of one greenhouse from its own history (daily profile + decaying anomaly), the
 * last 24 h measured, the strictest crop limits, and the backtest error against persistence (holding the last value).
 */
export function ClimateForecastTab() {
  const { L, lang } = useApp();
  const gh = useGreenhouses(); const [hours, setHours] = useState('24');
  const q = useApi<any>(gh.sel ? '/ai/climate-forecast?greenhouse_id=' + gh.sel + '&hours=' + hours : null, { deps: [gh.sel, hours] });
  const nm = (m: string) => lang === 'zh' ? M[m][1] : M[m][0];
  return <>
    <div className="row" style={{ gap: 8, marginBottom: 10 }}>
      <GhSelect list={gh.list} value={gh.sel} onChange={gh.setSel} />
      <Select value={hours} onChange={setHours} options={[['12', L('Next 12 h', '未来 12 小时')], ['24', L('Next 24 h', '未来 24 小时')], ['48', L('Next 48 h', '未来 48 小时')]].map((o) => ({ value: o[0], label: o[1] }))} />
    </div>
    <Async q={q}>{(f: any) => <>
      {f.warnings.length > 0 && <Panel title={L('Predicted outside the crop limits', '预计超出作物适宜范围')}>
        {f.warnings.map((w: any, i: number) => <div key={i} style={{ fontSize: 13.5, marginBottom: 4 }}>
          <b>{nm(w.metric)}</b> {w.kind === 'low' ? L('below ', '低于 ') : L('above ', '高于 ')}{num(w.limit, M[w.metric][3])} {M[w.metric][2]} {L('from ', '自 ')}{String(w.first).slice(5, 16)} {L('for ', '共 ')}{w.hours} h ({L('extreme ', '极值 ')}{num(w.extreme, M[w.metric][3])} {M[w.metric][2]})
        </div>)}
        <div className="dim" style={{ fontSize: 12 }}>{L('Limits: strictest range of ', '范围：取以下作物中最严格者 ')}{f.limits ? f.limits.crops.join(', ') : ''}. {L('Advice only; check the climate strategy before the period.', '仅供参考；请提前检查环境策略。')}</div>
      </Panel>}
      <div className="grid2">
        {Object.keys(M).map((m) => {
          const x = f.metrics[m];
          if (!x) return <Panel key={m} title={nm(m)}><div className="dim">{L('Not enough readings (needs 48 hours).', '读数不足（至少 48 小时）。')}</div></Panel>;
          const labels = x.recent.map((p: any) => p.hour).concat(x.points.map((p: any) => p.hour));
          const meas = x.recent.map((p: any) => p.value).concat(x.points.map(() => null));
          const pred = x.recent.map((_: any, i: number) => i === x.recent.length - 1 ? x.recent[i].value : null).concat(x.points.map((p: any) => p.value));
          const lim = f.limits && f.limits[m];
          const series: any[] = [{ name: L('Measured', '实测'), color: SERIES[0], values: meas }, { name: L('Predicted', '预测'), color: SERIES[1], values: pred, dash: true }];
          if (lim && lim[0] !== null) series.push({ name: L('Crop min', '作物下限'), color: 'var(--s-other)', values: labels.map(() => lim[0]), dash: true });
          if (lim && lim[1] !== null) series.push({ name: L('Crop max', '作物上限'), color: 'var(--s-other)', values: labels.map(() => lim[1]), dash: true });
          const bt = x.backtest;
          return <Panel key={m} title={nm(m) + ' (' + M[m][2] + ')'}>
            <LineChart x={labels} series={series} unit={' ' + M[m][2]} digits={M[m][3]} xFormat={(s) => s.slice(11, 13) + 'h'} height={200} />
            <div className="dim" style={{ fontSize: 12.5, marginTop: 4 }}>
              {bt ? <>{L('Backtest ', '回测 ')}{bt.days} {L('days, 24 h ahead: error ', '天，提前 24 小时：误差 ')}<b>{num(bt.mae, M[m][3] + 1)} {M[m][2]}</b>{L(' vs ', '，持续法 ')}{num(bt.mae_persistence, M[m][3] + 1)}{L(' holding the last value', '')}{bt.skill_pct !== null && <> ({bt.skill_pct >= 0 ? L('better by ', '优于 ') + bt.skill_pct + ' %' : L('worse by ', '劣于 ') + -bt.skill_pct + ' %'})</>}</> : L('Too little history for a backtest.', '历史不足，无法回测。')}
            </div>
          </Panel>;
        })}
      </div>
      <p className="dim" style={{ fontSize: 12 }}>{L('Method: the mean of each hour of the day over the last ' + f.profile_days + ' days, plus the present offset from it, fading with a ' + f.tau_h + '-hour time constant. Computed on this server from stored readings; no weather service is used, so sudden outside changes are not foreseen.', '方法：最近 ' + f.profile_days + ' 天各小时的均值，加上当前偏差，偏差按 ' + f.tau_h + ' 小时时间常数衰减。在本服务器上由已存读数计算，不使用天气服务，因此无法预见室外突变。')}</p>
    </>}</Async>
  </>;
}
