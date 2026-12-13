import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import dynamic from 'next/dynamic';
import { Leaf, LogIn, KeyRound, ScanFace } from 'lucide-react';
import { useApp } from '../lib/app';
import { api } from '../lib/api';
import { BRAND } from '../lib/brand';
import { Btn } from '../components/ui';

// Camera + face-api.js run in the browser only.
const FaceCapture = dynamic(() => import('../components/FaceCapture'), { ssr: false });

export default function Login() {
  const { login, loginFace, user, L, lang, setLang } = useApp();
  const router = useRouter();
  const [u, setU] = useState(''); const [p, setP] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [method, setMethod] = useState<'password' | 'face'>('password');
  const [faceOn, setFaceOn] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const next = typeof router.query.next === 'string' && router.query.next.indexOf('/') === 0 && router.query.next.indexOf('//') !== 0 ? router.query.next : '/';
  useEffect(() => { if (user) router.replace(next); }, [user]);
  useEffect(() => { api<any>('/auth/face/status').then((s) => setFaceOn(!!(s && s.enabled))).catch(() => setFaceOn(false)); }, []);
  const after = (r: any) => { if (r.user && r.user.must_change_password) window.sessionStorage.setItem('ghn_must_change', '1'); };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try { after(await login(u.trim(), p)); }
    catch (ex) { setErr((ex as Error).message); } finally { setBusy(false); }
  };
  const onFace = async (descriptor: number[]) => {
    setErr(''); setBusy(true);
    try { after(await loginFace(descriptor)); }
    catch (ex) { setErr((ex as Error).message); setAttempt((n) => n + 1); } finally { setBusy(false); }
  };
  return (
    <div className="login-wrap">
      <form className="panel login-card" onSubmit={submit} style={{ padding: 28 }}>
        <div className="row" style={{ marginBottom: 18 }}>
          <Leaf size={40} color="#1fca63" />
          <div><div style={{ fontSize: 22, fontWeight: 700 }}>{L(BRAND.short, BRAND.short_zh)}</div><div style={{ color: 'var(--accent)', fontWeight: 600, fontSize: 12.5 }}>{L(BRAND.full_en, BRAND.full_zh)}</div></div>
          <div className="spacer" />
          <div className="seg"><button type="button" className={lang === 'en' ? 'on' : ''} onClick={() => setLang('en')}>EN</button><button type="button" className={lang === 'zh' ? 'on' : ''} onClick={() => setLang('zh')}>中文</button></div>
        </div>
        {faceOn && <div className="login-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={method === 'password'} className={method === 'password' ? 'on' : ''} onClick={() => { setMethod('password'); setErr(''); }}><KeyRound size={15} />{L('Password', '密码')}</button>
          <button type="button" role="tab" aria-selected={method === 'face'} className={method === 'face' ? 'on' : ''} onClick={() => { setMethod('face'); setErr(''); }}><ScanFace size={15} />{L('Face', '人脸')}</button>
        </div>}
        {method === 'password' ? <>
          <div className="field" style={{ marginBottom: 12 }}><label htmlFor="u">{L('Username', '用户名')}</label><input id="u" className="input" autoComplete="username" value={u} onChange={(e) => setU(e.target.value)} autoFocus required /></div>
          <div className="field" style={{ marginBottom: 16 }}><label htmlFor="p">{L('Password', '密码')}</label><input id="p" className="input" type="password" autoComplete="current-password" value={p} onChange={(e) => setP(e.target.value)} required /></div>
          {err && <p className="err-text" role="alert">{err}</p>}
          <Btn kind="primary" type="submit" busy={busy} icon={<LogIn size={16} />} style={{ width: '100%', padding: 11 }}>{L('Sign in', '登录')}</Btn>
        </> : <>
          <FaceCapture key={attempt} mode="login" busy={busy} onDone={onFace} />
          {err && <p className="err-text" role="alert" style={{ marginTop: 10 }}>{err}</p>}
          <p className="dim" style={{ fontSize: 12, margin: '8px 0 0' }}>{L('Face sign-in works after you have enrolled your face under Settings → Face Sign-in.', '需先在“系统设置 → 人脸登录”中录入人脸。')}</p>
        </>}
        <p className="muted" style={{ fontSize: 12, marginBottom: 0, textAlign: 'center' }}>{L(BRAND.tagline_en, BRAND.tagline_zh)}<br />{L('Local deployment · no internet connection required', '本地部署 · 无需互联网连接')}</p>
      </form>
    </div>
  );
}
