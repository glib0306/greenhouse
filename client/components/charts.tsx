import React, { useEffect, useRef, useState } from 'react';
import { num } from '../lib/format';
import { Empty, useFullHeight } from './ui';

/** Categorical slots in fixed order (validated palette; CSS vars switch per theme). Never cycled. */
export const SERIES = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)', 'var(--s5)', 'var(--s6)', 'var(--s7)'];
export const OTHER = 'var(--s-other)';

function useWidth(): [React.RefObject<HTMLDivElement>, number] {
  const ref = useRef<HTMLDivElement>(null); const [w, setW] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new (window as any).ResizeObserver((e: any) => setW(Math.floor(e[0].contentRect.width)));
    ro.observe(ref.current); return () => ro.disconnect();
  }, []);
  return [ref, w];
}
function niceTicks(min: number, max: number, count = 5) {
  if (!isFinite(min) || !isFinite(max)) return [0, 1];
  if (min === max) { max = min + 1; min = min - 1; }
  const span = max - min; const step0 = span / count; const mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) || mag * 10;
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  const t: number[] = []; for (let v = lo; v <= hi + step / 2; v += step) t.push(Math.round(v * 1e6) / 1e6); return t;
}
function Tip({ x, y, w, children }: { x: number; y: number; w: number; children: React.ReactNode }) {
  const left = x > w - 170 ? x - 160 : x + 12;
  return <div className="tip" style={{ left, top: Math.max(0, y - 10) }}>{children}</div>;
}

export function Legend({ items }: { items: { name: string; color: string; dash?: boolean }[] }) {
  if (items.length < 2) return null;
  return <div className="chart-legend">{items.map((s) => <span key={s.name}><i style={{ background: s.color, height: s.dash ? 2 : 3 }} />{s.name}</span>)}</div>;
}

// ---------------- Donut ----------------
export function Donut(p: { data: { label: string; value: number; color: string; display?: string }[]; center: React.ReactNode; sub?: React.ReactNode; size?: number; legend?: boolean; unit?: string }) {
  const size = p.size || 190; const r = size / 2 - 4; const inner = r * 0.66;
  const total = p.data.reduce((a, d) => a + Math.max(0, d.value), 0);
  const [hover, setHover] = useState<number | null>(null);
  let a0 = -Math.PI / 2;
  const arcs = p.data.map((d, i) => {
    const frac = total ? Math.max(0, d.value) / total : 0; const a1 = a0 + frac * Math.PI * 2;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const pt = (rad: number, a: number) => [size / 2 + rad * Math.cos(a), size / 2 + rad * Math.sin(a)];
    const [x0, y0] = pt(r, a0), [x1, y1] = pt(r, a1 - 0.0001), [x2, y2] = pt(inner, a1 - 0.0001), [x3, y3] = pt(inner, a0);
    const path = frac >= 0.9999 ? '' : `M${x0},${y0} A${r},${r} 0 ${large} 1 ${x1},${y1} L${x2},${y2} A${inner},${inner} 0 ${large} 0 ${x3},${y3} Z`;
    const res = { path, d, i, frac, full: frac >= 0.9999 }; a0 = a1; return res;
  });
  return (
    <div className="row" style={{ gap: 22, alignItems: 'center', flexWrap: 'wrap' }}>
      <div className="chart" style={{ width: size, height: size, flexShrink: 0 }}>
        <svg width={size} height={size} role="img" aria-label="donut chart">
          {total === 0 && <circle cx={size / 2} cy={size / 2} r={(r + inner) / 2} fill="none" stroke="var(--panel-hover)" strokeWidth={r - inner} />}
          {arcs.map((a) => a.full
            ? <circle key={a.i} cx={size / 2} cy={size / 2} r={(r + inner) / 2} fill="none" stroke={a.d.color} strokeWidth={r - inner} onMouseEnter={() => setHover(a.i)} onMouseLeave={() => setHover(null)} />
            : a.frac > 0 && <path key={a.i} d={a.path} fill={a.d.color} stroke="var(--panel)" strokeWidth={2} opacity={hover === null || hover === a.i ? 1 : 0.45} onMouseEnter={() => setHover(a.i)} onMouseLeave={() => setHover(null)} style={{ cursor: 'default', transition: 'opacity .15s' }} />)}
        </svg>
        <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none', textAlign: 'center' }}>
          {hover !== null ? <><div style={{ fontSize: 13, color: 'var(--text-2)' }}>{p.data[hover].label}</div><div style={{ fontSize: 22, fontWeight: 700 }}>{p.data[hover].display || num(p.data[hover].value)}</div><div style={{ fontSize: 12, color: 'var(--text-2)' }}>{num(total ? 100 * p.data[hover].value / total : 0, 1)}%</div></>
            : <><div style={{ fontSize: 26, fontWeight: 700, lineHeight: 1.1 }}>{p.center}</div><div style={{ fontSize: 13.5, color: 'var(--text-2)' }}>{p.sub}</div></>}
        </div>
      </div>
      {p.legend !== false && (
        <div className="legend" style={{ flex: 1, minWidth: 180 }}>
          {p.data.map((d, i) => <div className="row" key={d.label} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}><span className="sw" style={{ background: d.color }} /><span className="name">{d.label}</span><span className="v">{d.display || num(d.value)} ({num(total ? 100 * d.value / total : 0, 1)}%)</span></div>)}
        </div>
      )}
    </div>
  );
}

// ---------------- Line / area (single y-axis) ----------------
export type LineSeries = { name: string; color: string; values: (number | null)[]; area?: boolean; dash?: boolean; markers?: boolean; band?: { low: (number | null)[]; high: (number | null)[] } };
export function LineChart(p: { x: string[]; series: LineSeries[]; height?: number; unit?: string; yMin?: number; yMax?: number; xFormat?: (s: string) => string; digits?: number; markers?: boolean }) {
  const [ref, w] = useWidth(); const h = useFullHeight(p.height || 220); const [hi, setHi] = useState<number | null>(null);
  const pad = { l: 44, r: 12, t: p.unit ? 20 : 10, b: 26 };
  const vals: number[] = []; p.series.forEach((s) => { s.values.forEach((v) => { if (v !== null && isFinite(v)) vals.push(v); }); if (s.band) { s.band.low.concat(s.band.high).forEach((v) => { if (v !== null) vals.push(v); }); } });
  if (!p.x.length || !vals.length) return <div ref={ref}><Empty /></div>;
  const ticks = niceTicks(p.yMin !== undefined ? Math.min(p.yMin, Math.min.apply(null, vals)) : Math.min.apply(null, vals), p.yMax !== undefined ? Math.max(p.yMax, Math.max.apply(null, vals)) : Math.max.apply(null, vals));
  const y0 = ticks[0], y1 = ticks[ticks.length - 1];
  const iw = Math.max(10, w - pad.l - pad.r), ih = h - pad.t - pad.b;
  const X = (i: number) => pad.l + (p.x.length === 1 ? iw / 2 : (i * iw) / (p.x.length - 1));
  const Y = (v: number) => pad.t + ih - ((v - y0) / (y1 - y0 || 1)) * ih;
  const path = (vs: (number | null)[]) => { let d = ''; let pen = false; vs.forEach((v, i) => { if (v === null || !isFinite(v)) { pen = false; return; } d += (pen ? 'L' : 'M') + X(i).toFixed(1) + ',' + Y(v).toFixed(1); pen = true; }); return d; };
  const step = Math.max(1, Math.ceil(p.x.length / Math.max(2, Math.floor(iw / 70))));
  const fmt = p.xFormat || ((s: string) => s);
  return (
    <div className="chart" ref={ref} style={{ height: h }} onMouseLeave={() => setHi(null)}>
      {w > 0 && <svg width={w} height={h} onMouseMove={(e) => { const r = (e.currentTarget as any).getBoundingClientRect(); const i = Math.round(((e.clientX - r.left - pad.l) / iw) * (p.x.length - 1)); setHi(Math.max(0, Math.min(p.x.length - 1, i))); }}>
        {ticks.map((t) => <g key={t}><line x1={pad.l} x2={w - pad.r} y1={Y(t)} y2={Y(t)} stroke="var(--grid)" /><text x={pad.l - 6} y={Y(t) + 4} textAnchor="end" fontSize={11} fill="var(--axis)">{num(t, Math.abs(y1 - y0) < 10 ? 1 : 0)}</text></g>)}
        {p.unit && <text x={4} y={10} fontSize={10.5} fill="var(--axis)">{p.unit}</text>}
        {p.x.map((x, i) => i % step === 0 && <text key={i} x={X(i)} y={h - 6} textAnchor="middle" fontSize={11} fill="var(--axis)">{fmt(x)}</text>)}
        {p.series.map((s) => s.band && <path key={s.name + 'b'} d={(() => { let d = ''; s.band!.high.forEach((v, i) => { if (v !== null) d += (d ? 'L' : 'M') + X(i) + ',' + Y(v); }); for (let i = s.band!.low.length - 1; i >= 0; i--) { const v = s.band!.low[i]; if (v !== null) d += 'L' + X(i) + ',' + Y(v); } return d + 'Z'; })()} fill={s.color} opacity={0.14} />)}
        {p.series.map((s) => s.area && <path key={s.name + 'a'} d={path(s.values) + `L${X(s.values.length - 1)},${Y(y0)}L${X(s.values.findIndex((v) => v !== null))},${Y(y0)}Z`} fill={s.color} opacity={0.14} />)}
        {p.series.map((s) => <path key={s.name} d={path(s.values)} fill="none" stroke={s.color} strokeWidth={2} strokeDasharray={s.dash ? '5 4' : undefined} strokeLinejoin="round" />)}
        {p.markers !== false && p.x.length <= 40 && p.series.map((s) => s.markers !== false && s.values.map((v, i) => v !== null && <circle key={s.name + i} cx={X(i)} cy={Y(v)} r={4} fill={s.color} stroke="var(--panel)" strokeWidth={2} />))}
        {hi !== null && <g><line x1={X(hi)} x2={X(hi)} y1={pad.t} y2={pad.t + ih} stroke="var(--text-3)" strokeDasharray="3 3" />{p.series.map((s) => s.values[hi] !== null && s.values[hi] !== undefined && <circle key={s.name} cx={X(hi)} cy={Y(s.values[hi] as number)} r={5} fill={s.color} stroke="var(--panel)" strokeWidth={2} />)}</g>}
      </svg>}
      {hi !== null && w > 0 && <Tip x={X(hi)} y={pad.t} w={w}><div className="t">{fmt(p.x[hi])}</div>{p.series.map((s) => <div className="r" key={s.name}><i style={{ background: s.color }} />{s.name}: <b>{s.values[hi] === null || s.values[hi] === undefined ? '—' : num(s.values[hi], p.digits === undefined ? 1 : p.digits)}</b>{s.band && s.band.low[hi] !== null && <span className="muted"> ({num(s.band.low[hi], p.digits || 1)}–{num(s.band.high[hi], p.digits || 1)})</span>}</div>)}</Tip>}
    </div>
  );
}

// ---------------- Bars (grouped or stacked, single y-axis) ----------------
export function BarChart(p: { x: string[]; series: { name: string; color: string; values: (number | null)[] }[]; height?: number; stacked?: boolean; unit?: string; xFormat?: (s: string) => string; digits?: number }) {
  const [ref, w] = useWidth(); const h = useFullHeight(p.height || 220); const [hi, setHi] = useState<number | null>(null);
  const pad = { l: 44, r: 10, t: p.unit ? 20 : 10, b: 26 };
  const totals = p.x.map((_, i) => p.stacked ? p.series.reduce((a, s) => a + (s.values[i] || 0), 0) : Math.max.apply(null, p.series.map((s) => s.values[i] || 0)));
  if (!p.x.length || !p.series.length) return <div ref={ref}><Empty /></div>;
  const top = Math.max.apply(null, totals);
  const ticks = niceTicks(0, top > 0 ? top : 1);
  const ymax = ticks[ticks.length - 1];
  // Axis labels need as many decimals as the tick step (prices of 0.4-1.2 must not print as 0 / 1)
  const tStep = ticks.length > 1 ? ticks[1] - ticks[0] : 1;
  let tDigits = 0; while (tDigits < 4 && Math.abs(Math.round(tStep * Math.pow(10, tDigits)) - tStep * Math.pow(10, tDigits)) > 1e-6) tDigits++;
  const iw = Math.max(10, w - pad.l - pad.r), ih = h - pad.t - pad.b;
  const slot = iw / p.x.length; const groupW = Math.min(56, slot * 0.62);
  const Y = (v: number) => pad.t + ih - (v / ymax) * ih;
  const fmt = p.xFormat || ((s: string) => s);
  const step = Math.max(1, Math.ceil(p.x.length / Math.max(2, Math.floor(iw / 60))));
  const rounded = (x: number, y: number, bw: number, bh: number) => { const r = Math.min(4, bw / 2, bh); return `M${x},${y + bh}V${y + r}Q${x},${y} ${x + r},${y}H${x + bw - r}Q${x + bw},${y} ${x + bw},${y + r}V${y + bh}Z`; };
  return (
    <div className="chart" ref={ref} style={{ height: h }} onMouseLeave={() => setHi(null)}>
      {w > 0 && <svg width={w} height={h}>
        {ticks.map((t) => <g key={t}><line x1={pad.l} x2={w - pad.r} y1={Y(t)} y2={Y(t)} stroke="var(--grid)" /><text x={pad.l - 6} y={Y(t) + 4} textAnchor="end" fontSize={11} fill="var(--axis)">{num(t, tDigits)}</text></g>)}
        {p.unit && <text x={4} y={10} fontSize={10.5} fill="var(--axis)">{p.unit}</text>}
        {p.x.map((x, i) => {
          const cx = pad.l + slot * i + slot / 2; let acc = 0;
          const bars = p.series.map((s, k) => {
            const v = s.values[i] || 0; if (v <= 0) return null;
            if (p.stacked) {
              const yTop = Y(acc + v), yBot = Y(acc); const isTop = p.series.slice(k + 1).every((s2) => !(s2.values[i] > 0)); acc += v;
              const bh = Math.max(0, yBot - yTop - (acc - v > 0 ? 2 : 0));
              return isTop ? <path key={k} d={rounded(cx - groupW / 2, yTop, groupW, bh)} fill={s.color} /> : <rect key={k} x={cx - groupW / 2} y={yTop} width={groupW} height={bh} fill={s.color} />;
            }
            const bw = (groupW - 2 * (p.series.length - 1)) / p.series.length; const bx = cx - groupW / 2 + k * (bw + 2);
            return <path key={k} d={rounded(bx, Y(v), bw, Y(0) - Y(v))} fill={s.color} />;
          });
          return <g key={i} opacity={hi === null || hi === i ? 1 : 0.55}>{bars}<rect x={pad.l + slot * i} y={pad.t} width={slot} height={ih} fill="transparent" onMouseEnter={() => setHi(i)} />{i % step === 0 && <text x={cx} y={h - 6} textAnchor="middle" fontSize={11} fill="var(--axis)">{fmt(x)}</text>}</g>;
        })}
      </svg>}
      {hi !== null && w > 0 && <Tip x={pad.l + slot * hi + slot / 2} y={pad.t} w={w}><div className="t">{fmt(p.x[hi])}</div>{p.series.map((s) => <div className="r" key={s.name}><i style={{ background: s.color }} />{s.name}: <b>{num(s.values[hi], p.digits || 0)}</b></div>)}{p.stacked && p.series.length > 1 && <div className="r">Σ <b>{num(totals[hi], p.digits || 0)}</b></div>}</Tip>}
    </div>
  );
}

// ---------------- Scatter with OLS trend ----------------
export function Scatter(p: { points: { x: number; y: number; label?: string }[]; xLabel: string; yLabel: string; height?: number; color?: string }) {
  const [ref, w] = useWidth(); const h = useFullHeight(p.height || 220); const [hi, setHi] = useState<number | null>(null);
  const pad = { l: 44, r: 12, t: 10, b: 34 };
  if (p.points.length < 2) return <div ref={ref}><Empty /></div>;
  const xs = p.points.map((q) => q.x), ys = p.points.map((q) => q.y);
  const xt = niceTicks(Math.min.apply(null, xs), Math.max.apply(null, xs)), yt = niceTicks(Math.min.apply(null, ys), Math.max.apply(null, ys));
  const iw = Math.max(10, w - pad.l - pad.r), ih = h - pad.t - pad.b;
  const X = (v: number) => pad.l + ((v - xt[0]) / (xt[xt.length - 1] - xt[0] || 1)) * iw;
  const Y = (v: number) => pad.t + ih - ((v - yt[0]) / (yt[yt.length - 1] - yt[0] || 1)) * ih;
  const n = xs.length, mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  const sxx = xs.reduce((a, x) => a + (x - mx) * (x - mx), 0); const b = sxx ? xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / sxx : 0; const a = my - b * mx;
  const ssr = ys.reduce((acc, y, i) => acc + Math.pow(y - (a + b * xs[i]), 2), 0), sst = ys.reduce((acc, y) => acc + Math.pow(y - my, 2), 0);
  const color = p.color || 'var(--s1)';
  return (
    <div className="chart" ref={ref} style={{ height: h }}>
      {w > 0 && <svg width={w} height={h}>
        {yt.map((t) => <g key={'y' + t}><line x1={pad.l} x2={w - pad.r} y1={Y(t)} y2={Y(t)} stroke="var(--grid)" /><text x={pad.l - 6} y={Y(t) + 4} textAnchor="end" fontSize={11} fill="var(--axis)">{num(t, 1)}</text></g>)}
        {xt.map((t) => <text key={'x' + t} x={X(t)} y={h - 18} textAnchor="middle" fontSize={11} fill="var(--axis)">{num(t, 0)}</text>)}
        <text x={pad.l + iw / 2} y={h - 3} textAnchor="middle" fontSize={11} fill="var(--text-2)">{p.xLabel}</text>
        <line x1={X(xt[0])} x2={X(xt[xt.length - 1])} y1={Y(a + b * xt[0])} y2={Y(a + b * xt[xt.length - 1])} stroke={color} strokeWidth={2} strokeDasharray="5 4" opacity={0.7} />
        {p.points.map((q, i) => <circle key={i} cx={X(q.x)} cy={Y(q.y)} r={hi === i ? 6 : 4.5} fill={color} stroke="var(--panel)" strokeWidth={2} onMouseEnter={() => setHi(i)} onMouseLeave={() => setHi(null)} />)}
      </svg>}
      {hi !== null && <Tip x={X(p.points[hi].x)} y={Y(p.points[hi].y)} w={w}><div className="t">{p.points[hi].label}</div><div className="r">{p.xLabel}: <b>{num(p.points[hi].x, 1)}</b></div><div className="r">{p.yLabel}: <b>{num(p.points[hi].y, 2)}</b></div></Tip>}
      <div className="muted" style={{ position: 'absolute', right: 12, top: 4, fontSize: 11.5 }}>n={n} · R²={num(sst ? 1 - ssr / sst : 0, 2)}</div>
    </div>
  );
}
