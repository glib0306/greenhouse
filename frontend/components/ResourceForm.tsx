import React, { useEffect, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { useApp } from '../lib/app';
import { Btn, Modal, Toggle } from './ui';

export type FieldDef = {
  name: string; label: string; type?: 'text' | 'number' | 'date' | 'datetime' | 'time' | 'select' | 'textarea' | 'bool';
  required?: boolean; options?: { value: any; label: string }[]; optionsFrom?: { path: string; value?: string; label: (r: any) => string };
  full?: boolean; hint?: React.ReactNode | ((v: any) => React.ReactNode); step?: string; showIf?: (v: any) => boolean; rows?: number;
};

/** Generic create/edit form for a backend resource. Validation errors from the API are shown inline. */
export function ResourceForm(p: { title: string; path: string; fields: FieldDef[]; initial?: any; id?: any; onClose: () => void; onSaved: (res: any) => void; method?: string; transform?: (v: any) => any }) {
  const { L, toast } = useApp();
  const [v, setV] = useState<any>(() => Object.assign({}, p.initial || {}));
  const [opts, setOpts] = useState<Record<string, { value: any; label: string }[]>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ msg: string; field?: string } | null>(null);

  useEffect(() => {
    p.fields.forEach((f) => {
      if (!f.optionsFrom) return;
      api<any>(f.optionsFrom.path).then((d) => {
        const rows = Array.isArray(d) ? d : d.rows || [];
        setOpts((o) => Object.assign({}, o, { [f.name]: rows.map((r: any) => ({ value: r[f.optionsFrom!.value || 'id'], label: f.optionsFrom!.label(r) })) }));
      }).catch(() => {});
    });
  }, []);

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const body: any = {};
      p.fields.forEach((f) => { if (f.showIf && !f.showIf(v)) return; let x = v[f.name]; if (x === undefined) return; if (f.type === 'datetime' && x) x = String(x).replace('T', ' '); body[f.name] = x === '' ? null : x; });
      const res = await api(p.id ? p.path + '/' + p.id : p.path, { method: p.method || (p.id ? 'PUT' : 'POST'), body: p.transform ? p.transform(body) : body });
      toast(L('Saved', '已保存'), 'success');
      p.onSaved(res);
      p.onClose();
    } catch (e) {
      const ae = e as ApiError;
      setErr({ msg: ae.message, field: ae.details && ae.details.field });
    } finally { setBusy(false); }
  };

  const input = (f: FieldDef) => {
    const val = v[f.name] === null || v[f.name] === undefined ? '' : v[f.name];
    const set = (x: any) => setV((o: any) => Object.assign({}, o, { [f.name]: x }));
    const style = err && err.field === f.name ? { borderColor: 'var(--critical)' } : undefined;
    switch (f.type) {
      case 'select': {
        const options = f.options || opts[f.name] || [];
        return <select className="input" style={style} value={val} onChange={(e) => set(e.target.value)}><option value="">{f.required ? L('— select —', '— 请选择 —') : L('— none —', '— 无 —')}</option>{options.map((o) => <option key={String(o.value)} value={o.value}>{o.label}</option>)}</select>;
      }
      case 'textarea': return <textarea className="input" style={Object.assign({ fontFamily: f.rows ? 'var(--mono, monospace)' : undefined }, style)} rows={f.rows || 3} value={val} onChange={(e) => set(e.target.value)} />;
      case 'bool': return <Toggle on={val === 1 || val === true || val === '1'} onChange={(x) => set(x ? 1 : 0)} label={f.label} />;
      case 'datetime': return <input className="input" style={style} type="datetime-local" value={String(val).replace(' ', 'T').slice(0, 16)} onChange={(e) => set(e.target.value)} />;
      default: return <input className="input" style={style} type={f.type === 'number' ? 'number' : f.type || 'text'} step={f.step || (f.type === 'number' ? 'any' : undefined)} value={f.type === 'date' ? String(val).slice(0, 10) : f.type === 'time' ? String(val).slice(0, 5) : val} onChange={(e) => set(e.target.value)} />;
    }
  };

  return (
    <Modal title={p.title} onClose={p.onClose} footer={<><Btn onClick={p.onClose}>{L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy} onClick={save}>{L('Save', '保存')}</Btn></>}>
      <div className="form-grid">
        {p.fields.filter((f) => !f.showIf || f.showIf(v)).map((f) => (
          <div key={f.name} className={'field' + (f.full || f.type === 'textarea' ? ' full' : '')}>
            <label>{f.label}{f.required && <span style={{ color: 'var(--critical)' }}> *</span>}</label>
            {input(f)}
            {f.hint && <span className="hint">{typeof f.hint === 'function' ? f.hint(v) : f.hint}</span>}
          </div>
        ))}
      </div>
      {err && <p className="err-text" role="alert">{err.msg}</p>}
    </Modal>
  );
}
