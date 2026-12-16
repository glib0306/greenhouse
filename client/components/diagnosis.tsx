import React, { useState } from 'react';
import { Stethoscope, PackageOpen, ShieldCheck, ShieldAlert, FolderOutput, CheckCircle2, KeyRound, FlaskConical, Play, Archive } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi, authUrl } from '../lib/api';
import { num, dt } from '../lib/format';
import { Panel, Async, Pill, Btn, Table, Select, Modal, Empty } from './ui';

function pct(v: number | null | undefined) { return v === null || v === undefined ? '—' : num(100 * v, 1) + '%'; }

function ImportModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { L, toast } = useApp();
  const q = useApi<any>('/diagnosis/packages');
  const [p, setP] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const go = async (file: string) => {
    setBusy(true); setErr('');
    try { const r = await api<any>('/diagnosis/models/import', { method: 'POST', body: { path: file } }); toast(L('Imported as candidate v', '已导入为候选 v') + r.version + ' (' + r.signature + ')', 'success'); onDone(); onClose(); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Modal wide title={L('Import image model package', '导入图像模型包')} onClose={onClose}>
      <p className="dim" style={{ marginTop: 0 }}>{L('A package (.ghnmodel) holds the ONNX model, its card (crops, labels, reported validation) and the publisher\'s signature. Only packages signed by a trusted publisher are accepted. Put it on a USB stick or in the data/model-inbox folder of the server PC.', '模型包（.ghnmodel）包含 ONNX 模型、模型说明（作物、标签、发布方报告的验证结果）以及发布方签名。仅接受受信任发布方签名的模型包。请将其放在 U 盘或服务器的 data/model-inbox 文件夹中。')}</p>
      <h4 style={{ margin: '8px 0 6px' }}>{L('Packages found', '找到的模型包')}</h4>
      <Async q={q}>{(d) => <Table rows={d.rows} rowKey={(r: any) => r.path} empty={L('No .ghnmodel file on removable drives or in data/model-inbox', 'U 盘及 data/model-inbox 中未找到 .ghnmodel 文件')} columns={[
        { key: 'path', label: L('File', '文件'), render: (r: any) => <code style={{ fontSize: 12 }}>{r.path}</code> },
        { key: 'size_bytes', label: L('Size', '大小'), num: true, render: (r: any) => num(r.size_bytes / 1048576, 1) + ' MB' }, { key: 'modified', label: L('Modified', '修改时间'), render: (r: any) => dt(r.modified) },
        { key: 'a', label: '', render: (r: any) => <Btn size="sm" kind="primary" busy={busy} onClick={() => go(r.path)}>{L('Import', '导入')}</Btn> }
      ]} />}</Async>
      <div className="row mt"><input className="input" style={{ flex: 1 }} placeholder={L('…or full path on the server PC, e.g. E:\\models\\tomato-v2.ghnmodel', '……或服务器上的完整路径，如 E:\\models\\tomato-v2.ghnmodel')} value={p} onChange={(e) => setP(e.target.value)} />
        <Btn kind="primary" busy={busy} disabled={!p.trim()} onClick={() => go(p.trim())}>{L('Import', '导入')}</Btn></div>
      {err && <p className="err-text">{err}</p>}
    </Modal>
  );
}


function ModelDetail({ m, onClose, onDone }: { m: any; onClose: () => void; onDone: () => void }) {
  const { L, lang, toast } = useApp();
  const [busy, setBusy] = useState(''); const [over, setOver] = useState(false); const [reason, setReason] = useState('');
  const loc = m.metrics && m.metrics.local; const rep = (m.card && m.card.validation) || {};
  const isCount = !m.card.labels; const unit = m.card.unit ? ' ' + m.card.unit : '';
  const act = async (what: string, body?: any) => {
    setBusy(what);
    try { await api('/diagnosis/models/' + m.id + '/' + what, { method: 'POST', body: body || {} }); toast(L('Done', '完成'), 'success'); onDone(); if (what !== 'validate') onClose(); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); }
  };
  return (
    <Modal wide title={m.card.name + ' ' + m.card.version + ' · v' + m.version} onClose={onClose}>
      <div className="row wrap" style={{ gap: 8, marginBottom: 10 }}>
        <Pill status={m.status === 'active' ? 'good' : m.status === 'candidate' ? 'info' : 'neutral'} label={m.status} />
        {m.signature === 'verified' ? <Pill status="good" label={L('Signature verified: ', '签名已验证：') + m.publisher} /> : <Pill status="critical" label={L('Unsigned', '未签名')} />}
        {m.card.test_only && <Pill status="critical" label={L('TEST ONLY: not a real model', '仅供测试：并非真实模型')} />}
        {m.validated ? <Pill status="good" label={L('Validated on this site', '已在本场验证')} /> : m.override ? <Pill status="warning" label={L('Active without local validation', '未经本场验证即启用')} /> : null}
      </div>
      {m.card.description && <p style={{ marginTop: 0 }}>{m.card.description}</p>}
      {m.override && <p className="down" style={{ marginTop: 0 }}>{L('Override reason: ', '强制启用原因：')}{m.override.reason} ({dt(m.override.at)})</p>}
      <dl className="kv">
        <dt>{L('Crops', '适用作物')}</dt><dd>{m.card.crops.join(', ')}</dd>
        <dt>{isCount ? L('Output', '输出') : L('Labels', '标签')}</dt><dd>{isCount ? (m.card.output === 'value' ? L('one value in', '单个数值，单位') + unit + (m.card.capture ? ' · ' + L('photos: ', '拍摄要求：') + m.card.capture : '') : m.card.output === 'density' ? L('density map (sum = count)', '密度图（求和即计数）') : L('one count', '单个计数值')) : m.card.labels.map((l: any) => (lang === 'zh' && l.name_zh ? l.name_zh : l.name_en || l.code)).join(', ')}</dd>
        <dt>{L('Input', '输入')}</dt><dd>{m.card.input.size} × {m.card.input.size} RGB</dd>
        <dt>{L('Training (publisher)', '训练（发布方）')}</dt><dd>{(m.card.training && m.card.training.images) || 0} {L('photos', '张照片')} · {(m.card.training && m.card.training.source) || '—'}</dd>
        <dt>{L('Validation (publisher)', '验证（发布方）')}</dt><dd>{rep.images || 0} {L('photos', '张照片')} · {isCount ? L('mean error ', '平均误差 ') + (rep.mae === null || rep.mae === undefined ? '—' : rep.mae) : L('accuracy ', '准确率 ') + pct(rep.accuracy)} · {rep.dataset || '—'}</dd>
        <dt>{L('Validation (this site)', '验证（本场）')}</dt><dd>{loc ? <span className={loc.passed ? 'up' : 'down'}>{loc.n} {L('confirmed photos', '张已确认照片')} · {isCount
          ? L('mean error ', '平均误差 ') + loc.mae + unit + ' (' + pct(loc.mape) + L(', bias ', '，偏差 ') + loc.bias + ') (' + L('needed: ', '要求：') + loc.min_n + ' / ≤ ' + pct(loc.max_mape) + ')'
          : L('accuracy ', '准确率 ') + pct(loc.accuracy) + ' (' + L('needed: ', '要求：') + loc.min_n + ' / ' + pct(loc.min_accuracy) + ')' + (loc.outside_labels ? ' · ' + loc.outside_labels + L(' photos with labels the model does not know', ' 张照片的标签不在模型范围内') : '')} · {dt(loc.at)}</span> : L('not run yet', '尚未进行')}</dd>
        <dt>{L('Imported', '导入')}</dt><dd>{dt(m.trained_at)} · {m.imported_by || '—'} · {m.source_file}</dd>
      </dl>
      {loc && loc.n > 0 && !isCount && <><h4 style={{ margin: '12px 0 6px' }}>{L('Per label (this site)', '各标签（本场）')}</h4>
        <Table rows={loc.per_label} rowKey={(r: any) => r.code} columns={[{ key: 'code', label: L('Label', '标签'), render: (r: any) => <b>{r.code}</b> }, { key: 'n', label: L('Photos', '照片'), num: true },
          { key: 'precision', label: L('Precision', '精确率'), num: true, render: (r: any) => pct(r.precision) }, { key: 'recall', label: L('Recall', '召回率'), num: true, render: (r: any) => pct(r.recall) }]} />
        <h4 style={{ margin: '12px 0 6px' }}>{L('Confusion (rows: confirmed, columns: model)', '混淆矩阵（行：确认结果，列：模型结果）')}</h4>
        <div className="table-wrap"><table className="tbl"><thead><tr><th />{loc.labels.map((c: string) => <th key={c} className="num">{c}</th>)}</tr></thead>
          <tbody>{loc.confusion.map((row: number[], i: number) => <tr key={i}><td><b>{loc.labels[i]}</b></td>{row.map((v, j) => <td key={j} className="num" style={{ fontWeight: i === j ? 700 : 400, color: i !== j && v ? 'var(--critical)' : undefined }}>{v}</td>)}</tr>)}</tbody></table></div></>}
      {loc && loc.n > 0 && isCount && <><h4 style={{ margin: '12px 0 6px' }}>{m.card.output === 'value' ? L('Measured by hand against model (this site)', '人工测量与模型对比（本场）') + unit : L('Confirmed count against model count (this site)', '确认计数与模型计数对比（本场）')}</h4>
        <div className="table-wrap" style={{ maxHeight: 220, overflow: 'auto' }}><Table rows={loc.pairs.map((p: number[], i: number) => ({ i: i, t: p[0], c: p[1] }))} rowKey={(r: any) => r.i} columns={[
          { key: 't', label: L('Confirmed', '确认'), num: true }, { key: 'c', label: L('Model', '模型'), num: true }, { key: 'd', label: L('Difference', '差值'), num: true, render: (r: any) => <span className={Math.abs(r.c - r.t) > Math.max(1, 0.2 * r.t) ? 'down' : ''}>{num(r.c - r.t, 1)}</span> }]} /></div></>}
      <div className="row mt wrap" style={{ gap: 8, justifyContent: 'flex-end' }}>
        <Btn icon={<FlaskConical size={15} />} busy={busy === 'validate'} onClick={() => act('validate')}>{L('Validate on confirmed photos', '用已确认照片验证')}</Btn>
        {m.status !== 'active' && <Btn kind="primary" icon={<Play size={15} />} busy={busy === 'activate'} disabled={!(loc && loc.passed) && !(over && reason.trim().length >= 10)} onClick={() => act('activate', { override: over, reason })}>{L('Activate', '启用')}</Btn>}
        {m.status === 'active' && <Btn icon={<Archive size={15} />} busy={busy === 'retire'} onClick={() => act('retire')}>{L('Retire', '停用')}</Btn>}
      </div>
      {m.status !== 'active' && !(loc && loc.passed) && <div className="tile mt">
        <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={over} onChange={(e) => setOver(e.target.checked)} />{L('Activate without passing local validation (recorded and shown with every result)', '未通过本场验证仍启用（会被记录并随每个结果显示）')}</label>
        {over && <input className="input mt" style={{ width: '100%' }} placeholder={L('Reason (at least 10 characters)', '原因（至少 10 个字符）')} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </div>}
    </Modal>
  );
}

function Result({ d }: { d: any }) {
  const { L, lang } = useApp();
  return <div>
    <div className="row wrap" style={{ gap: 6, marginBottom: 4 }}>
      {d.test_only && <Pill status="critical" label={L('TEST MODEL', '测试模型')} />}
      {d.top ? (d.uncertain ? <Pill status="warning" label={L('Uncertain', '不确定')} /> : <Pill status="info" label={L('Model suggestion', '模型建议')} />) : <Pill status="info" label={d.unit ? L('Model measurement', '模型测量') : L('Model count', '模型计数')} />}
      {d.batch_mismatch && <Pill status="critical" label={L('Does not match the batch crop', '与批次作物不符')} />}
      {d.out_of_range && <Pill status="critical" label={L('Implausible value', '数值不合理')} />}
      {d.harvest_ready && <Pill status="good" label={L('Ready to harvest', '可采收')} />}
      {!d.in_scope && <Pill status="warning" label={L('Crop outside model', '作物超出模型范围')} />}
      {!d.validated && <Pill status="warning" label={L('Model not validated here', '模型未经本场验证')} />}
    </div>
    {d.top ? d.top.map((t: any, i: number) => <div key={t.code} className="row" style={{ gap: 8, fontSize: i ? 12.5 : 13.5, fontWeight: i ? 400 : 600 }}>
      <span style={{ width: 170, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{lang === 'zh' ? t.name_zh : t.name_en}</span>
      <div className="bar-track"><div className="bar-fill" style={{ width: Math.round(100 * t.p) + '%', background: i ? 'var(--text-3)' : d.uncertain ? 'var(--warning)' : 'var(--primary)' }} /></div>
      <span style={{ width: 44, textAlign: 'right' }}>{num(100 * t.p, 0)}%</span>
    </div>) : <div style={{ fontSize: 22, fontWeight: 700 }}>{num(d.unit ? d.value : d.count, 1)}{d.unit ? <span style={{ fontSize: 14, fontWeight: 500 }}> {d.unit}</span> : null}{d.mae !== null && d.mae !== undefined ? <span className="dim" style={{ fontSize: 12.5, fontWeight: 400 }}> ± {d.mae}{d.unit ? ' ' + d.unit : ''}</span> : null}</div>}
    <div className="dim" style={{ fontSize: 12, marginTop: 4 }}>{lang === 'zh' ? d.verify_zh : d.verify_en}</div>
  </div>;
}

function PhotoRow({ x, task, isCount, unit, labels, canWrite, onDone }: { x: any; task: string; isCount: boolean; unit?: string | null; labels: any[]; canWrite: boolean; onDone: () => void }) {
  const { L, lang, toast } = useApp();
  const [val, setVal] = useState<string>(x.truth !== null && x.truth !== undefined ? String(x.truth) : (!isCount && x.result && !x.result.test_only && x.result.top ? x.result.top[0].code : ''));
  const [busy, setBusy] = useState('');
  const run = async (what: string) => {
    setBusy(what);
    try {
      if (what === 'run') await api('/image-models/' + task + '/images/' + x.id + '/run', { method: 'POST' });
      else await api('/image-models/' + task + '/images/' + x.id + '/confirm', { method: 'PUT', body: { value: isCount ? Number(val) : val } });
      onDone();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); }
  };
  const label = (c: string) => { const l = labels.find((y: any) => y.code === c); return l ? (lang === 'zh' && l.name_zh ? l.name_zh : l.name_en) : c; };
  return <div className="tile" style={{ display: 'grid', gridTemplateColumns: '110px minmax(0,1fr) minmax(220px, 0.8fr)', gap: 12, alignItems: 'start', marginBottom: 8 }}>
    <img alt="" src={authUrl('/diagnosis/images/' + x.id + '/thumb')} style={{ width: 110, height: 82, objectFit: 'cover', borderRadius: 8, background: '#000' }} />
    <div>
      <div style={{ fontSize: 12.5 }} className="dim">#{x.id} · {dt(x.taken_at)} · {[x.greenhouse_code, x.batch_no, lang === 'zh' && x.crop_name_zh ? x.crop_name_zh : x.crop_name].filter(Boolean).join(' · ') || L('no greenhouse/batch', '未指定温室/批次')}</div>
      {x.result ? <Result d={x.result} /> : <span className="muted" style={{ fontSize: 12.5 }}>{task === 'diagnosis' ? L('Not diagnosed', '未诊断') : L('Not analysed', '未分析')}</span>}
    </div>
    <div>
      {x.truth !== null && x.truth !== undefined ? <div style={{ marginBottom: 6 }}><Pill status="good" label={L('Confirmed: ', '已确认：') + (isCount ? x.truth + (unit ? ' ' + unit : '') : label(x.truth))} /></div> : null}
      {canWrite && <>
        {isCount ? <input className="input" type="number" min="0" step={unit ? '0.1' : '1'} style={{ width: '100%' }} placeholder={unit ? L('Measure it yourself (' + unit + ')', '请人工测量（' + unit + '）') : L('Count it yourself: how many?', '请人工计数：共多少？')} value={val} onChange={(e) => setVal(e.target.value)} />
          : <Select value={val} onChange={setVal} style={{ width: '100%' }} options={[{ value: '', label: task === 'diagnosis' ? L('What is on the plant?', '植株上实际是什么？') : L('What do you see?', '实际情况？') }].concat(labels.map((l: any) => ({ value: l.code, label: (lang === 'zh' && l.name_zh ? l.name_zh : l.name_en) + ' (' + l.code + ')' })))} />}
        <div className="row mt" style={{ gap: 6 }}>
          <Btn size="sm" icon={<Stethoscope size={14} />} busy={busy === 'run'} onClick={() => run('run')}>{task === 'diagnosis' ? L('Diagnose', '诊断') : L('Analyse', '分析')}</Btn>
          <Btn size="sm" kind="primary" icon={<CheckCircle2 size={14} />} busy={busy === 'ok'} disabled={val === '' || (isCount && !(Number(val) >= 0))} onClick={() => run('ok')}>{x.truth !== null && x.truth !== undefined ? L('Update', '更新') : L('Confirm', '确认')}</Btn>
        </div>
      </>}
    </div>
  </div>;
}

/** Image models (SRS 3.7, 3.8): diagnosis, maturity, grade, counts, weed cover, plant identification, fruit size and plant height; signed import, local validation, confirmation. */
export function DiagnosisSection() {
  const { L, lang, can, toast } = useApp();
  const [tick, setTick] = useState(0); const [state, setState] = useState('to_confirm'); const [task, setTask] = useState('diagnosis');
  const [imp, setImp] = useState(false); const [sel, setSel] = useState<any>(null); const [busy, setBusy] = useState(false);
  const [pubName, setPubName] = useState(''); const [pubKey, setPubKey] = useState('');
  const base = useApi<any>('/diagnosis/overview', { deps: [tick] });
  const tasks = useApi<any>('/image-models/tasks', { deps: [tick] });
  const ov = useApi<any>('/image-models/' + task + '/overview', { deps: [tick, task] });
  const imgs = useApi<any>('/image-models/' + task + '/images?state=' + state, { deps: [tick, task] });
  const w = can('ai:write');
  const changed = () => setTick((x) => x + 1);
  const tname = (t: any) => (lang === 'zh' ? t.zh : t.en);
  return (
    <Async q={base}>{(b) => <Async q={ov}>{(o) => { const a = o.active; const isCount = o.type === 'count' || o.type === 'measure'; const unit: string | null = o.unit || null; return <>
      <Panel style={{ marginTop: 14 }} title={<span className="row"><Stethoscope size={17} />{L('Image models: diagnosis, maturity, grade, counts, weeds, plant identification and sizes', '图像模型：诊断、成熟度、等级、计数、杂草、植物识别与尺寸')}</span>} right={w && <>
        <Btn size="sm" icon={<FolderOutput size={14} />} busy={busy} onClick={async () => { setBusy(true); try { const r = await api<any>('/image-models/' + task + '/export', { method: 'POST' }); toast(r.images + L(' photos exported to ', ' 张照片已导出到 ') + r.dir, 'success'); } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); } }}>{L('Export training set', '导出训练集')}</Btn>
        <Btn size="sm" kind="primary" icon={<PackageOpen size={14} />} onClick={() => setImp(true)}>{L('Import model', '导入模型')}</Btn></>}>
        <div className="tabs" role="tablist" style={{ marginBottom: 10 }}>{(tasks.data ? tasks.data.rows : []).map((t: any) => <button key={t.task} role="tab" aria-selected={task === t.task} className={task === t.task ? 'on' : ''} onClick={() => { setTask(t.task); setState('to_confirm'); }}>{tname(t)}{t.active ? ' ●' : ''}</button>)}</div>
        {!a ? <div className="tile" style={{ borderStyle: 'dashed' }}>
          <b>{L('No model is active for this task.', '此任务尚未启用模型。')}</b>
          <p className="dim" style={{ margin: '6px 0 0', fontSize: 13, lineHeight: 1.6 }}>{L('None is shipped: a model is only useful when it was trained on real photos of your crops and checked on photos confirmed here. 1) Take photos (above) and confirm below what each one really shows' + (unit ? ' (measure by hand in ' + unit + ')' : isCount ? ' (count by hand)' : '') + '. 2) Export the training set and train a model elsewhere, or obtain one from a supplier. 3) Import the signed package and validate it on the confirmed photos. 4) Activate it when it passes.', '系统不附带模型：模型只有用本场作物的真实照片训练、并经本场确认的照片检验后才有意义。1）拍摄照片（见上方），并在下方确认每张照片的实际情况' + (unit ? '（人工测量，单位 ' + unit + '）' : isCount ? '（人工计数）' : '') + '。2）导出训练集在其他电脑训练模型，或向供应商获取。3）导入已签名的模型包并用已确认照片验证。4）验证通过后启用。')}</p>
        </div> : <div className="row wrap" style={{ gap: 10 }}>
          <b>{a.card.name} {a.card.version}</b><span className="dim">v{a.version}</span>
          {a.signature === 'verified' ? <Pill status="good" label={L('Signed: ', '已签名：') + a.publisher} /> : <Pill status="critical" label={L('Unsigned', '未签名')} />}
          {a.card.test_only && <Pill status="critical" label={L('TEST ONLY', '仅供测试')} />}
          {a.validated ? <Pill status="good" label={L('Validated here: ', '本场验证：') + (isCount ? L('error ', '误差 ') + pct(a.metrics.local && a.metrics.local.mape) : pct(a.metrics.local && a.metrics.local.accuracy)) + ' / ' + (a.metrics.local ? a.metrics.local.n : 0)} /> : <Pill status="warning" label={L('Not validated here', '未经本场验证')} />}
          <span className="dim">{isCount ? '' : a.card.labels.length + L(' labels · ', ' 个标签 · ')}{L('crops ', '作物 ')}{a.card.crops.join(', ')}</span>
        </div>}
        {o.models.length > 0 && <div className="table-wrap mt"><Table rows={o.models} onRowClick={(m: any) => setSel(m)} columns={[
          { key: 'version', label: 'v', render: (m: any) => <b>v{m.version}</b> }, { key: 'name', label: L('Model', '模型'), render: (m: any) => m.card.name + ' ' + m.card.version + (m.card.test_only ? ' · TEST' : '') },
          { key: 'publisher', label: L('Publisher', '发布方'), render: (m: any) => <span className="row" style={{ gap: 4 }}>{m.signature === 'verified' ? <ShieldCheck size={14} color="var(--good)" /> : <ShieldAlert size={14} color="var(--critical)" />}{m.publisher}</span> },
          { key: 'local', label: L('This site', '本场验证'), render: (m: any) => m.metrics.local ? <span className={m.metrics.local.passed ? 'up' : 'down'}>{isCount ? L('error ', '误差 ') + pct(m.metrics.local.mape) : pct(m.metrics.local.accuracy)} / {m.metrics.local.n}</span> : '—' },
          { key: 'status', label: L('Status', '状态'), render: (m: any) => <Pill status={m.status === 'active' ? 'good' : m.status === 'candidate' ? 'info' : 'neutral'} label={m.status} /> },
          { key: 'trained_at', label: L('Imported', '导入时间'), render: (m: any) => dt(m.trained_at) }
        ]} /></div>}
      </Panel>
      <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,2fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={L('Photos: analyse and confirm', '照片：分析与确认')} right={<Select value={state} onChange={setState} options={[{ value: 'to_confirm', label: L('Not confirmed', '未确认') }, { value: 'confirmed', label: L('Confirmed', '已确认') }, { value: 'all', label: L('All', '全部') }]} />}>
          <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('The model only suggests. Confirm what the photo really shows: confirmed photos are the ground truth for validating models and for the training set.', '模型仅作建议。请确认照片的实际情况：已确认的照片是验证模型和训练集的依据。')}</p>
          <Async q={imgs}>{(d) => d.rows.length ? d.rows.map((x: any) => <PhotoRow key={task + ':' + x.id + ':' + (x.result ? x.result.at : '') + ':' + x.truth} x={x} task={task} isCount={isCount} unit={unit} labels={o.labels} canWrite={w} onDone={changed} />) : <Empty>{L('No photos here. Add photos above.', '此处没有照片，请在上方添加。')}</Empty>}</Async>
        </Panel>
        <div style={{ display: 'grid', gap: 14 }}>
          <Panel title={unit ? L('Confirmed measurements', '已确认测量值') : isCount ? L('Confirmed counts', '已确认计数') : L('Confirmed photos per label', '各标签已确认照片')}>
            <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{o.dataset.confirmed} {L('of', '/')} {o.dataset.images} {L('photos confirmed. ', '张照片已确认。')}{isCount
              ? L('Aim for at least ', '建议至少 ') + o.dataset.recommended_total + (unit ? L(' measured photos; activation needs ', ' 张已测量照片；启用需要 ') : L(' counted photos; activation needs ', ' 张已计数照片；启用需要 ')) + b.settings.min_validation + L(' and a mean error ≤ ', ' 张且平均误差 ≤ ') + pct(o.max_error) + '.'
              : L('Aim for at least ', '建议每个标签至少 ') + o.dataset.recommended_per_label + L(' per label; activation needs ', ' 张；启用需要 ') + b.settings.min_validation + L(' confirmed photos and ', ' 张已确认照片且准确率 ≥ ') + pct(b.settings.min_accuracy) + L(' accuracy.', '。')}</p>
            {isCount ? <dl className="kv"><dt>{unit ? L('Mean', '平均值') : L('Mean count', '平均计数')}</dt><dd>{o.dataset.mean === null ? '—' : o.dataset.mean + (unit ? ' ' + unit : '')}</dd><dt>{L('Range', '范围')}</dt><dd>{o.dataset.min === null ? '—' : o.dataset.min + ' – ' + o.dataset.max + (unit ? ' ' + unit : '')}</dd></dl>
              : <Table rows={o.dataset.rows} rowKey={(r: any) => r.code + r.crop} empty={L('Nothing confirmed yet', '尚无确认')} columns={[{ key: 'code', label: L('Label', '标签'), render: (r: any) => { const l = o.labels.find((x: any) => x.code === r.code); return <b>{l ? (lang === 'zh' && l.name_zh ? l.name_zh : l.name_en) : r.code}</b>; } }, { key: 'crop', label: L('Crop', '作物') },
                { key: 'n', label: L('Photos', '照片'), num: true, render: (r: any) => <span className={Number(r.n) < o.dataset.recommended_per_label ? 'down' : 'up'}>{r.n}</span> }]} />}
          </Panel>
          <Panel title={<span className="row"><KeyRound size={16} />{L('Trusted publishers', '受信任的发布方')}</span>}>
            <Table rows={b.publishers} empty={L('None yet: no package can be imported', '暂无：无法导入任何模型包')} columns={[{ key: 'name', label: L('Name', '名称'), render: (p: any) => <b>{p.name}</b> }, { key: 'key_id', label: L('Key id', '密钥 ID'), render: (p: any) => <code style={{ fontSize: 11.5 }}>{p.key_id}</code> },
              { key: 'status', label: L('Status', '状态'), render: (p: any) => <Pill status={p.status === 'trusted' ? 'good' : 'neutral'} label={p.status} /> },
              { key: 'a', label: '', render: (p: any) => can('settings:write') && p.status === 'trusted' && <Btn size="sm" kind="danger" onClick={async () => { try { await api('/diagnosis/publishers/' + p.id + '/revoke', { method: 'POST' }); changed(); } catch (e) { toast((e as Error).message, 'error'); } }}>{L('Revoke', '吊销')}</Btn> }]} />
            {can('settings:write') && <div className="mt">
              <input className="input" style={{ width: '100%' }} placeholder={L('Publisher name', '发布方名称')} value={pubName} onChange={(e) => setPubName(e.target.value)} />
              <textarea className="input mt" rows={4} style={{ width: '100%', fontFamily: 'monospace', fontSize: 11.5 }} placeholder="-----BEGIN PUBLIC KEY-----" value={pubKey} onChange={(e) => setPubKey(e.target.value)} />
              <Btn size="sm" kind="primary" disabled={!pubName.trim() || !pubKey.trim()} onClick={async () => { try { const r = await api<any>('/diagnosis/publishers', { method: 'POST', body: { name: pubName, public_key_pem: pubKey } }); toast(L('Publisher trusted, key id ', '已信任发布方，密钥 ID ') + r.key_id, 'success'); setPubName(''); setPubKey(''); changed(); } catch (e) { toast((e as Error).message, 'error'); } }}>{L('Trust this key', '信任此密钥')}</Btn>
              <p className="dim" style={{ fontSize: 12 }}>{L('Ed25519 public key from the model publisher (server/tools/model-package.js keygen). Check the key id with the publisher by phone or in person.', '来自模型发布方的 Ed25519 公钥（server/tools/model-package.js keygen）。请通过电话或当面向发布方核对密钥 ID。')}</p>
            </div>}
          </Panel>
        </div>
      </div>
      {imp && <ImportModal onClose={() => setImp(false)} onDone={changed} />}
      {sel && <ModelDetail m={sel} onClose={() => setSel(null)} onDone={changed} />}
    </>; }}</Async>}</Async>
  );
}
