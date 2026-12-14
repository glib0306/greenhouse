import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import dynamic from 'next/dynamic';
import { Leaf, LogIn, KeyRound, ScanFace, LifeBuoy, ArrowLeft } from 'lucide-react';
import { useApp } from '../lib/app';
import { api } from '../lib/api';
import { BRAND } from '../lib/brand';
import { Btn } from '../components/ui';

// Camera + face-api.js run in the browser only.
const FaceCapture = dynamic(() => import('../components/FaceCapture'), { ssr: false });

export default function Login() {
  const { login, loginFace, recover, user, L, lang, setLang, toast } = useApp();
  const router = useRouter();
  const [u, setU] = useState(''); const [p, setP] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [method, setMethod] = useState<'password' | 'face' | 'recover'>('password');
  const [code, setCode] = useState(''); const [np, setNp] = useState(''); const [np2, setNp2] = useState('');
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
  const submitRecover = async (e: React.FormEvent) => {
    e.preventDefault(); setErr('');
    if (np !== np2) { setErr(L('The two new passwords do not match.', '两次输入的新密码不一致。')); return; }
    setBusy(true);
    try {
      const r = await recover(u.trim(), code, np);
      const left = Number(r.codes_left);
      toast(L('Password changed. ' + left + ' recovery codes left.', '密码已重置，剩余 ' + left + ' 个恢复码。') + (left <= 2 ? L(' Create new codes in Settings → Sign-in & Recovery.', ' 请在“系统设置 → 登录与恢复”中生成新的恢复码。') : ''), left <= 2 ? 'info' : 'success');
    } catch (ex) { setErr((ex as Error).message); } finally { setBusy(false); }
  };
  const onFace = async (descriptor: number[]) => {
    setErr(''); setBusy(true);
    try { after(await loginFace(descriptor)); }
    catch (ex) { setErr((ex as Error).message); setAttempt((n) => n + 1); } finally { setBusy(false); }
  };
  return (
    <div className="login-wrap">
      <form className="panel login-card" onSubmit={method === 'recover' ? submitRecover : submit} style={{ padding: 28 }}>
        <div className="row" style={{ marginBottom: 18 }}>
          <Leaf size={40} color="#1fca63" />
          <div><div style={{ fontSize: 22, fontWeight: 700 }}>{L(BRAND.short, BRAND.short_zh)}</div><div style={{ color: 'var(--accent)', fontWeight: 600, fontSize: 12.5 }}>{L(BRAND.full_en, BRAND.full_zh)}</div></div>
          <div className="spacer" />
          <div className="seg"><button type="button" className={lang === 'en' ? 'on' : ''} onClick={() => setLang('en')}>EN</button><button type="button" className={lang === 'zh' ? 'on' : ''} onClick={() => setLang('zh')}>中文</button></div>
        </div>
        {faceOn && method !== 'recover' && <div className="login-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={method === 'password'} className={method === 'password' ? 'on' : ''} onClick={() => { setMethod('password'); setErr(''); }}><KeyRound size={15} />{L('Password', '密码')}</button>
          <button type="button" role="tab" aria-selected={method === 'face'} className={method === 'face' ? 'on' : ''} onClick={() => { setMethod('face'); setErr(''); }}><ScanFace size={15} />{L('Face', '人脸')}</button>
        </div>}
        {method === 'password' ? <>
          <div className="field" style={{ marginBottom: 12 }}><label htmlFor="u">{L('Username', '用户名')}</label><input id="u" className="input" autoComplete="username" value={u} onChange={(e) => setU(e.target.value)} autoFocus required /></div>
          <div className="field" style={{ marginBottom: 16 }}><label htmlFor="p">{L('Password', '密码')}</label><input id="p" className="input" type="password" autoComplete="current-password" value={p} onChange={(e) => setP(e.target.value)} required /></div>
          {err && <p className="err-text" role="alert">{err}</p>}
          <Btn kind="primary" type="submit" busy={busy} icon={<LogIn size={16} />} style={{ width: '100%', padding: 11 }}>{L('Sign in', '登录')}</Btn>
          <div style={{ textAlign: 'center', marginTop: 12 }}><button type="button" className="link-btn" onClick={() => { setMethod('recover'); setErr(''); setP(''); }}><LifeBuoy size={14} />{L('Forgot password?', '忘记密码？')}</button></div>
        </> : method === 'recover' ? <>
          <div className="row" style={{ marginBottom: 10, gap: 8 }}><LifeBuoy size={18} color="var(--primary-2)" /><b>{L('Reset password with a recovery code', '使用恢复码重置密码')}</b></div>
          <div className="field" style={{ marginBottom: 10 }}><label htmlFor="ru">{L('Username', '用户名')}</label><input id="ru" className="input" autoComplete="username" value={u} onChange={(e) => setU(e.target.value)} autoFocus={!u} required /></div>
          <div className="field" style={{ marginBottom: 10 }}><label htmlFor="rc">{L('Recovery code', '恢复码')}</label><input id="rc" className="input" autoComplete="one-time-code" placeholder="XXXXX-XXXXX" spellCheck={false} style={{ fontFamily: 'monospace', letterSpacing: 1 }} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} autoFocus={!!u} required /></div>
          <div className="field" style={{ marginBottom: 10 }}><label htmlFor="rn">{L('New password', '新密码')}</label><input id="rn" className="input" type="password" autoComplete="new-password" value={np} onChange={(e) => setNp(e.target.value)} required /></div>
          <div className="field" style={{ marginBottom: 14 }}><label htmlFor="rn2">{L('Repeat new password', '再次输入新密码')}</label><input id="rn2" className="input" type="password" autoComplete="new-password" value={np2} onChange={(e) => setNp2(e.target.value)} required /></div>
          {err && <p className="err-text" role="alert">{err}</p>}
          <Btn kind="primary" type="submit" busy={busy} icon={<KeyRound size={16} />} style={{ width: '100%', padding: 11 }}>{L('Reset password and sign in', '重置密码并登录')}</Btn>
          <p className="dim" style={{ fontSize: 12, margin: '10px 0 0' }}>{L('Each code works once. At least 8 characters with letters and digits. No recovery code? Ask an administrator to set a new password under Settings → Users & Roles.', '每个恢复码只能使用一次。新密码至少8位，含字母与数字。没有恢复码？请管理员在“系统设置 → 用户与角色”中设置新密码。')}</p>
          <div style={{ textAlign: 'center', marginTop: 12 }}><button type="button" className="link-btn" onClick={() => { setMethod('password'); setErr(''); setCode(''); setNp(''); setNp2(''); }}><ArrowLeft size={14} />{L('Back to sign in', '返回登录')}</button></div>
        </> : <>
          <FaceCapture key={attempt} mode="login" busy={busy} onDone={onFace} />
          {err && <p className="err-text" role="alert" style={{ marginTop: 10 }}>{err}</p>}
          <p className="dim" style={{ fontSize: 12, margin: '8px 0 0' }}>{L('Face sign-in works after you have enrolled your face under Settings → Face Sign-in.', '需先在“系统设置 → 人脸登录”中录入人脸。')}</p>
        </>}
      </form>
    </div>
  );
}
