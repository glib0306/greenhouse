import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { Camera, Upload, ScanLine, Brush, Save, GraduationCap, Sparkles, Trash2, ClipboardCheck } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, dt } from '../lib/format';
import { Panel, Async, Pill, Btn, Table, Select, Modal, DemoBanner, Empty } from '../components/ui';
import { useGreenhouses } from '../components/common';
import { DiagnosisSection } from '../components/diagnosis';
import { InferenceHistory, HealthHistoryPanel } from '../components/imageHistory';

const CLS: { id: number; en: string; zh: string; color: [number, number, number] }[] = [
  { id: 0, en: 'Background', zh: '背景', color: [0, 0, 0] }, { id: 1, en: 'Healthy leaf', zh: '健康叶片', color: [60, 170, 60] },
  { id: 2, en: 'Chlorosis (yellowing)', zh: '黄化', color: [240, 220, 40] }, { id: 3, en: 'Necrosis (spots)', zh: '坏死斑', color: [140, 60, 30] }, { id: 4, en: 'Powdery mildew', zh: '白粉', color: [245, 245, 245] }
];
const SYM: Record<string, [string, string]> = { healthy: ['Healthy', '健康'], chlorosis: ['Chlorosis', '黄化'], necrosis: ['Necrosis', '坏死斑'], powdery: ['Powdery mildew', '白粉'] };

/** Scale a photo to at most 640 px and return a PNG data URL (also makes HEIC/JPEG uploads PNG for the Node fallback). */
function toPng(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file); const img = new Image();
    img.onload = () => { const s = Math.min(1, 640 / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s); c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url); resolve(c.toDataURL('image/png')); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Not an image')); };
    img.src = url;
  });
}

/* ---------------- Labelling ---------------- */
function Labeller({ img, onClose, onSaved }: { img: any; onClose: () => void; onSaved: () => void }) {
  const { L, lang, toast } = useApp();
  const base = useRef<HTMLCanvasElement>(null); const over = useRef<HTMLCanvasElement>(null);
  const mask = useRef<Uint8Array | null>(null); const pix = useRef<Uint8ClampedArray | null>(null);
  const [cls, setCls] = useState(2); const [size, setSize] = useState(8); const [busy, setBusy] = useState(false); const [ready, setReady] = useState(false);
  const w = img.width || 0, h = img.height || 0;
  const draw = () => {
    const c = over.current; if (!c || !mask.current) return; const ctx = c.getContext('2d')!; const d = ctx.createImageData(w, h);
    for (let i = 0; i < w * h; i++) { const k = mask.current[i]; if (k === 0) continue; const col = CLS[k].color; d.data[4 * i] = col[0]; d.data[4 * i + 1] = col[1]; d.data[4 * i + 2] = col[2]; d.data[4 * i + 3] = k === 1 ? 70 : 170; }
    ctx.putImageData(d, 0, 0);
  };
  useEffect(() => {
    const im = new Image();
    im.onload = () => {
      const c = base.current!; c.width = w || im.width; c.height = h || im.height; const ctx = c.getContext('2d')!; ctx.drawImage(im, 0, 0);
      pix.current = ctx.getImageData(0, 0, c.width, c.height).data; mask.current = new Uint8Array(c.width * c.height);
      if (img.label_mask) { const m = new Image(); m.onload = () => { const t = document.createElement('canvas'); t.width = c.width; t.height = c.height; const tc = t.getContext('2d')!; tc.drawImage(m, 0, 0); const md = tc.getImageData(0, 0, c.width, c.height).data; for (let i = 0; i < c.width * c.height; i++) mask.current![i] = Math.min(4, md[4 * i]); draw(); setReady(true); }; m.src = 'data:image/png;base64,' + img.label_mask; }
      else { setReady(true); draw(); }
    };
    im.src = 'data:' + img.mime + ';base64,' + img.data;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /** Healthy leaf wherever the pixel is clearly green (same test as the training data), symptoms kept. */
  const autoLeaf = () => {
    const p = pix.current, m = mask.current; if (!p || !m) return;
    for (let i = 0; i < w * h; i++) {
      const r = p[4 * i], g = p[4 * i + 1], b = p[4 * i + 2]; const v = Math.max(r, g, b), mn = Math.min(r, g, b), dd = v - mn; let hue = 0;
      if (dd) { hue = v === r ? 60 * (g - b) / dd : v === g ? 120 + 60 * (b - r) / dd : 240 + 60 * (r - g) / dd; if (hue < 0) hue += 360; }
      const green = hue / 2 >= 30 && hue / 2 <= 90 && (v ? 255 * dd / v : 0) >= 60 && v >= 40 && 2 * g - r - b > 20;
      if (m[i] <= 1) m[i] = green ? 1 : 0;
    }
    draw();
  };
  const paint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.buttons !== 1 || !mask.current) return; const r = e.currentTarget.getBoundingClientRect();
    const x = Math.round((e.clientX - r.left) * w / r.width), y = Math.round((e.clientY - r.top) * h / r.height); const s = size;
    for (let yy = Math.max(0, y - s); yy <= Math.min(h - 1, y + s); yy++) for (let xx = Math.max(0, x - s); xx <= Math.min(w - 1, x + s); xx++) if ((xx - x) * (xx - x) + (yy - y) * (yy - y) <= s * s) mask.current[yy * w + xx] = cls;
    draw();
  };
  const save = async () => {
    if (!mask.current) return; setBusy(true);
    try {
      const c = document.createElement('canvas'); c.width = w; c.height = h; const ctx = c.getContext('2d')!; const d = ctx.createImageData(w, h);
      for (let i = 0; i < w * h; i++) { d.data[4 * i] = mask.current[i]; d.data[4 * i + 3] = 255; }
      ctx.putImageData(d, 0, 0);
      await api('/vision/images/' + img.id + '/label', { method: 'PUT', body: { mask: c.toDataURL('image/png'), use_for_training: true } });
      toast(L('Label saved — used in the next training', '标注已保存 — 将用于下次训练')); onSaved();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  const scale = Math.min(3, 560 / Math.max(1, w));
  return <Modal wide title={L('Label image #', '标注图片 #') + img.id} onClose={onClose} footer={<><Btn onClick={onClose}>{L('Close', '关闭')}</Btn><Btn kind="primary" icon={<Save size={14} />} busy={busy} disabled={!ready} onClick={save}>{L('Save label', '保存标注')}</Btn></>}>
    <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
      {CLS.map((c) => <button key={c.id} className={'chip' + (cls === c.id ? ' on' : '')} onClick={() => setCls(c.id)} style={{ border: '1px solid var(--line)', borderRadius: 14, padding: '3px 10px', background: cls === c.id ? 'var(--accent-soft, #e6f4ea)' : 'transparent', cursor: 'pointer' }}><span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 5, marginRight: 6, background: 'rgb(' + c.color.join(',') + ')', border: '1px solid var(--line)' }} />{lang === 'zh' ? c.zh : c.en}</button>)}
      <span className="dim" style={{ marginLeft: 8 }}>{L('Brush', '笔刷')}</span><input type="range" min={2} max={30} value={size} onChange={(e) => setSize(Number(e.target.value))} />
      <Btn size="sm" onClick={autoLeaf}>{L('Auto: green = healthy leaf', '自动：绿色 = 健康叶片')}</Btn>
    </div>
    <div style={{ position: 'relative', width: w * scale, height: h * scale, touchAction: 'none' }}>
      <canvas ref={base} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', imageRendering: 'pixelated' }} />
      <canvas ref={over} width={w} height={h} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', cursor: 'crosshair', imageRendering: 'pixelated' }} onPointerDown={paint} onPointerMove={paint} />
    </div>
    <p className="dim" style={{ fontSize: 12.5 }}>{L('Paint each region with its class (start with the automatic leaf mask, then paint the symptoms). Unpainted pixels are background.', '用对应类别涂抹各区域（先用自动叶片掩膜，再涂症状）。未涂抹的像素为背景。')}</p>
  </Modal>;
}

/* ---------------- Detail ---------------- */
function Detail({ id, onClose, onChange }: { id: number; onClose: () => void; onChange: () => void }) {
  const { L, can, toast } = useApp();
  const q = useApi<any>('/vision/images/' + id);
  const [label, setLabel] = useState(false); const [busy, setBusy] = useState('');
  const analyse = async () => { setBusy('a'); try { await api('/vision/images/' + id + '/analyse', { method: 'POST', body: {} }); q.reload(true); onChange(); } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); } };
  const scout = async (s: any) => { setBusy('s'); try { const r = await api<any>('/vision/images/' + id + '/scouting', { method: 'POST', body: { pest_code: s.pest_code, severity: s.severity } }); toast(L('Scouting record #', '巡查记录 #') + r.id + L(' created', ' 已创建')); q.reload(true); onChange(); } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); } };
  return <Async q={q}>{(x) => {
    const a = x.analysis;
    return <Modal wide title={L('Image #', '图片 #') + x.id + (x.greenhouse_code ? ' · ' + x.greenhouse_code : '') + (x.source === 'synthetic' ? ' · ' + L('SYNTHETIC', '合成') : '')} onClose={onClose} footer={<><Btn onClick={onClose}>{L('Close', '关闭')}</Btn>{can('ai:write') && <><Btn icon={<Brush size={14} />} onClick={() => setLabel(true)}>{L('Label', '标注')}</Btn><Btn kind="primary" icon={<ScanLine size={14} />} busy={busy === 'a'} onClick={analyse}>{L('Analyse', '分析')}</Btn></>}</>}>
      <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <div><div className="dim" style={{ fontSize: 12.5 }}>{L('Photo', '照片')} · {dt(x.taken_at)}</div><img alt="" src={'data:' + x.mime + ';base64,' + x.data} style={{ width: '100%', imageRendering: 'auto', borderRadius: 6 }} /></div>
        <div><div className="dim" style={{ fontSize: 12.5 }}>{L('Detected symptoms', '检测到的症状')}</div>{a && a.overlay ? <img alt="" src={'data:image/png;base64,' + a.overlay} style={{ width: '100%', borderRadius: 6 }} /> : <Empty>{L('Not analysed', '未分析')}</Empty>}</div>
      </div>
      {a && <div style={{ marginTop: 10 }}>
        <div className="row" style={{ gap: 14, flexWrap: 'wrap' }}>
          <span>{L('Canopy cover', '冠层覆盖')} <b>{num(a.canopy_pct, 1)} %</b></span>
          {['healthy', 'chlorosis', 'necrosis', 'powdery'].map((k) => <span key={k}>{L(SYM[k][0], SYM[k][1])} <b>{num(a.class_pct[k], 1)} %</b>{a.lesions && a.lesions[k] !== undefined ? <span className="dim"> ({a.lesions[k]} {L('spots', '处')})</span> : null}</span>)}
          <span className="dim">{L('confidence', '置信度')} {num(a.confidence, 2)} · {L('model v', '模型 v')}{a.model_version}{a.synthetic_model ? ' (' + L('trained on synthetic images', '基于合成图像训练') + ')' : ''} · {a.engine}</span>
        </div>
        {a.suggestion && <div className="row" style={{ marginTop: 10, gap: 10, padding: 10, border: '1px solid var(--line)', borderRadius: 8, flexWrap: 'wrap' }}>
          <Pill status="warning" label={L(SYM[a.suggestion.symptom][0], SYM[a.suggestion.symptom][1]) + ' ' + num(a.symptom_pct, 1) + ' %'} />
          <span>{a.suggestion.note}</span>
          {x.scouting_id ? <Pill status="active" label={L('Scouting record #', '巡查记录 #') + x.scouting_id} /> : a.suggestion.pest_code && can('scouting:write') && x.greenhouse_id ? <Btn size="sm" kind="primary" icon={<ClipboardCheck size={14} />} busy={busy === 's'} onClick={() => scout(a.suggestion)}>{L('Record scouting: ', '记录巡查：') + a.suggestion.pest_code + L(' severity ', ' 严重度 ') + a.suggestion.severity}</Btn> : null}
        </div>}
      </div>}
      <InferenceHistory key={(a ? a.model_version : 0) + '-' + (x.diagnosis ? 'd' : '')} id={x.id} />
      {label && <Labeller img={x} onClose={() => setLabel(false)} onSaved={() => { setLabel(false); q.reload(true); onChange(); }} />}
    </Modal>;
  }}</Async>;
}

export default function Vision() {
  const { L, can, toast } = useApp();
  const ov = useApi<any>('/vision/overview', { refreshMs: 120000 });
  const ghs = useGreenhouses();
  const [filter, setFilter] = useState(''); const [gh, setGh] = useState('');
  const list = useApi<any>('/vision/images' + (filter === 'alerts' ? '?alerts=1' : filter ? '?source=' + filter : ''), { refreshMs: 120000 });
  const [open, setOpen] = useState<number | null>(null); const [busy, setBusy] = useState('');
  const router = useRouter();
  useEffect(() => { const im = Number(router.query.image); if (im > 0) setOpen(im); }, [router.query.image]); // /vision?image=<id> (e.g. from an IP camera's photos)
  const fileRef = useRef<HTMLInputElement>(null); const camRef = useRef<HTMLInputElement>(null);
  const reload = () => { ov.reload(true); list.reload(true); };
  const upload = async (files: FileList | null, source: string) => {
    if (!files || !files.length) return; setBusy('u');
    try { for (const f of Array.from(files).slice(0, 10)) { const data = await toPng(f); const r = await api<any>('/vision/images', { method: 'POST', body: { data: data, greenhouse_id: gh ? Number(gh) : null, source: source } }); if (r.analysis_error) toast(r.analysis_error, 'error'); } reload(); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); if (fileRef.current) fileRef.current.value = ''; if (camRef.current) camRef.current.value = ''; }
  };
  const synth = async () => { setBusy('s'); try { const r = await api<any>('/vision/synthesize', { method: 'POST', body: { n: 80 } }); toast(r.created + L(' synthetic training images created', ' 张合成训练图像已生成')); reload(); } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); } };
  const train = async () => { setBusy('t'); try { const r = await api<any>('/vision/train', { method: 'POST', body: {} }); toast(L('Vision model v', '视觉模型 v') + r.version + ': ' + (r.status === 'active' ? L('activated', '已启用') : L('not better than the active one', '不优于当前模型')) + ' (mIoU ' + r.metrics.miou + ')'); reload(); } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); } };
  const del = async (id: number) => { try { await api('/vision/images/' + id, { method: 'DELETE' }); reload(); } catch (e) { toast((e as Error).message, 'error'); } };
  return <>
    <div className="page-head"><h1 className="page-title">{L('Crop Vision', '作物视觉监测')}</h1></div>
    <DemoBanner />
    <Async q={ov}>{(o) => <Panel title={L('Disease detection model', '病害检测模型')} right={can('ai:write') && <div className="row" style={{ gap: 8 }}><Btn size="sm" icon={<Sparkles size={14} />} busy={busy === 's'} disabled={!o.python} onClick={synth}>{L('Generate synthetic training set', '生成合成训练集')}</Btn><Btn size="sm" kind="primary" icon={<GraduationCap size={14} />} busy={busy === 't'} disabled={!o.python} onClick={train}>{L('Train model', '训练模型')}</Btn></div>}>
      <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
        <span>{L('Active model', '当前模型')}: <b>{o.model ? 'v' + o.model.version : '—'}</b>{o.model && o.model.synthetic ? <span className="dim"> ({L('synthetic training data', '合成训练数据')})</span> : null}</span>
        {o.model && o.model.metrics && <span>mIoU <b>{num(o.model.metrics.miou, 3)}</b> · {L('pixel accuracy', '像素准确率')} {num(100 * o.model.metrics.pixel_acc, 1)} % <span className="dim">({L('held-out images', '留出图像')}: {o.model.metrics.n_val})</span></span>}
        <span>{L('Images', '图像')} {o.counts.images || 0} · {L('labelled', '已标注')} {o.counts.labelled || 0} · {L('synthetic', '合成')} {o.counts.synthetic || 0} · {L('alerts', '预警')} {o.counts.alerts || 0}</span>
        <span className="dim">{o.python ? 'OpenCV ' + o.python.opencv + ' · ONNX Runtime ' + o.python.onnxruntime : L('Python/OpenCV not found: analysis runs in Node (onnxruntime-node); training needs Python', '未找到 Python/OpenCV：分析在 Node（onnxruntime-node）中运行；训练需要 Python')}</span>
      </div>
      {o.model && o.model.metrics && o.model.metrics.iou && <div className="row dim" style={{ gap: 12, fontSize: 12.5, marginTop: 6, flexWrap: 'wrap' }}>IoU: {Object.keys(o.model.metrics.iou).map((k) => <span key={k}>{k} {num(o.model.metrics.iou[k], 2)}</span>)}</div>}
      <p className="dim" style={{ fontSize: 12.5, margin: '8px 0 0' }}>{L('Per-pixel classifier (ONNX): background, healthy leaf, chlorosis, necrosis, powdery mildew. The starter model is trained on SYNTHETIC images (drawn leaves with painted symptoms); label your own photos and retrain — a new version is activated only if it is at least as good on held-out images.', '逐像素分类器（ONNX）：背景、健康叶片、黄化、坏死斑、白粉。初始模型基于合成图像（绘制叶片与症状）训练；请标注自己的照片后重新训练 — 只有在留出图像上不差于当前模型时才启用新版本。')}</p>
    </Panel>}</Async>
    <HealthHistoryPanel />
    <Panel title={L('Photos', '照片')} style={{ marginTop: 14 }} right={<div className="row" style={{ gap: 8 }}>
      <Select value={filter} onChange={setFilter} options={[{ value: '', label: L('All', '全部') }, { value: 'alerts', label: L('Symptom alerts', '症状预警') }, { value: 'upload', label: L('Uploaded', '上传') }, { value: 'camera', label: L('Camera', '拍照') }, { value: 'synthetic', label: L('Synthetic', '合成') }]} />
      {can('ai:write') && <><Select value={gh} onChange={setGh} options={[{ value: '', label: L('Greenhouse…', '温室…') }].concat(ghs.list.map((g: any) => ({ value: String(g.id), label: g.code })))} />
        <input ref={fileRef} type="file" accept="image/*" multiple style={{ display: 'none' }} onChange={(e) => upload(e.target.files, 'upload')} />
        <input ref={camRef} type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={(e) => upload(e.target.files, 'camera')} />
        <Btn size="sm" icon={<Upload size={14} />} busy={busy === 'u'} onClick={() => fileRef.current && fileRef.current.click()}>{L('Upload', '上传')}</Btn>
        <Btn size="sm" icon={<Camera size={14} />} onClick={() => camRef.current && camRef.current.click()}>{L('Camera', '拍照')}</Btn></>}
    </div>}>
      <Async q={list}>{(x) => <Table rows={x.rows} onRowClick={(r: any) => setOpen(r.id)} columns={[
        { key: 'id', label: '#', render: (r: any) => r.id }, { key: 'at', label: L('Taken', '拍摄'), render: (r: any) => dt(r.taken_at) },
        { key: 'gh', label: L('Greenhouse', '温室'), render: (r: any) => r.greenhouse_code || <span className="muted">—</span> },
        { key: 'src', label: L('Source', '来源'), render: (r: any) => r.source === 'synthetic' ? <Pill status="warning" label={L('synthetic', '合成')} /> : r.source },
        { key: 'lab', label: L('Labelled', '已标注'), render: (r: any) => r.labelled ? '✓' : '' },
        { key: 'can', label: L('Canopy %', '冠层 %'), num: true, render: (r: any) => num(r.canopy_pct, 1) },
        { key: 'sym', label: L('Symptoms % of canopy', '症状占冠层 %'), num: true, render: (r: any) => r.symptom_pct === null ? '—' : <b>{num(r.symptom_pct, 1)}</b> },
        { key: 'top', label: L('Main finding', '主要发现'), render: (r: any) => r.top_class ? L((SYM[r.top_class] || [r.top_class, r.top_class])[0], (SYM[r.top_class] || [r.top_class, r.top_class])[1]) : '—' },
        { key: 'st', label: L('Status', '状态'), render: (r: any) => r.scouting_id ? <Pill status="active" label={L('scouted', '已记录')} /> : r.status },
        { key: 'x', label: '', render: (r: any) => can('ai:write') && <Btn size="sm" icon={<Trash2 size={13} />} onClick={(e: any) => { e.stopPropagation(); del(r.id); }} /> }
      ]} />}</Async>
    </Panel>
    <DiagnosisSection />
    {open !== null && <Detail id={open} onClose={() => setOpen(null)} onChange={reload} />}
  </>;
}
