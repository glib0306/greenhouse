import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api, closeStream, setToken, getToken, setUnauthorizedHandler } from './api';
import { setBaseCurrency } from './format';
import { Appearance, DEFAULT_APPEARANCE, loadAppearance, saveAppearance, applyAppearance, systemTheme } from './appearance';

/** The UI has exactly two languages: English and Simplified Chinese. Anything else falls back to English. */
export type Lang = 'en' | 'zh';
export const LANGS: { value: Lang; label: string }[] = [{ value: 'en', label: 'English' }, { value: 'zh', label: '简体中文' }];
export function toLang(v: any): Lang { return /^zh/i.test(String(v || '')) ? 'zh' : 'en'; }
export type User = { id: number; username: string; display_name: string; role: string; language: Lang; theme: 'dark' | 'light'; unit_system: 'metric' | 'imperial'; permissions: string[]; base_currency?: string };

type Ctx = {
  user: User | null; ready: boolean; lang: Lang; theme: 'dark' | 'light'; units: 'metric' | 'imperial';
  L: (en: string, zh: string) => string;
  can: (perm: string) => boolean;
  login: (u: string, p: string) => Promise<any>; loginFace: (descriptor: number[]) => Promise<any>; recover: (username: string, code: string, newPassword: string) => Promise<any>; logout: () => Promise<void>;
  appearance: Appearance; setAppearance: (p: Partial<Appearance>) => void; resetAppearance: () => void;
  setLang: (l: Lang) => void; setTheme: (t: 'dark' | 'light') => void; setUnits: (u: 'metric' | 'imperial') => void;
  toast: (msg: string, kind?: 'success' | 'error' | 'info') => void;
  toasts: { id: number; msg: string; kind: string }[];
  refreshUser: () => Promise<void>;
};
const AppCtx = createContext<Ctx>(null as any);
export const useApp = () => useContext(AppCtx);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const [lang, setLangState] = useState<Lang>('en');
  const [theme, setThemeState] = useState<'dark' | 'light'>('dark');
  const [units, setUnitsState] = useState<'metric' | 'imperial'>('metric');
  const [appearance, setAppearanceState] = useState<Appearance>(DEFAULT_APPEARANCE);
  const appRef = React.useRef<Appearance>(DEFAULT_APPEARANCE);
  const [toasts, setToasts] = useState<{ id: number; msg: string; kind: string }[]>([]);

  const toast = useCallback((msg: string, kind: 'success' | 'error' | 'info' = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => t.concat([{ id, msg, kind }]));
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 7000 : 3500);
  }, []);

  const applyPrefs = (u: Partial<User>) => {
    if (u.language) setLangState(toLang(u.language));
    if (u.theme && appRef.current.mode !== 'system') { setThemeState(u.theme); if (appRef.current.mode !== u.theme) { const a = Object.assign({}, appRef.current, { mode: u.theme }); appRef.current = a; setAppearanceState(a); saveAppearance(a); } }
    if (u.unit_system) setUnitsState(u.unit_system);
  };
  const refreshUser = useCallback(async () => {
    if (!getToken()) { setUser(null); return; }
    try { const me = await api<User>('/auth/me'); setBaseCurrency(me.base_currency); setUser(me); applyPrefs(me); } catch (e) { setUser(null); }
  }, []);

  useEffect(() => {
    const l = window.localStorage.getItem('ghn_lang'); if (l) setLangState(toLang(l));
    const a = loadAppearance(); appRef.current = a; setAppearanceState(a); setThemeState(a.mode === 'system' ? systemTheme() : a.mode);
    setUnauthorizedHandler(() => { setToken(null); closeStream(); setUser(null); });
    refreshUser().finally(() => setReady(true));
  }, [refreshUser]);
  useEffect(() => { applyAppearance(appearance, theme); }, [appearance, theme]);
  useEffect(() => {
    if (appearance.mode !== 'system' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: light)'); const on = () => setThemeState(mq.matches ? 'light' : 'dark');
    on(); mq.addEventListener ? mq.addEventListener('change', on) : mq.addListener(on);
    return () => { mq.removeEventListener ? mq.removeEventListener('change', on) : mq.removeListener(on); };
  }, [appearance.mode]);
  useEffect(() => { document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en'; }, [theme, lang]);

  const savePref = (body: any) => { if (getToken()) api('/auth/me/preferences', { method: 'PUT', body }).catch(() => {}); };
  // A language picked on the login screen (no session yet) is kept at login and saved to the account.
  const pickedBeforeLogin = React.useRef<Lang | null>(null);
  const setLang = (v: Lang) => { const l = toLang(v); setLangState(l); window.localStorage.setItem('ghn_lang', l); if (getToken()) savePref({ language: l }); else pickedBeforeLogin.current = l; };
  const setAppearance = (p: Partial<Appearance>) => {
    const a = Object.assign({}, appRef.current, p); appRef.current = a; setAppearanceState(a); saveAppearance(a);
    if (p.mode) { const t = p.mode === 'system' ? systemTheme() : p.mode; setThemeState(t); if (p.mode !== 'system') savePref({ theme: p.mode }); }
  };
  const resetAppearance = () => setAppearance(Object.assign({}, DEFAULT_APPEARANCE, { mode: appRef.current.mode }));
  const setTheme = (t: 'dark' | 'light') => setAppearance({ mode: t });
  const setUnits = (u: 'metric' | 'imperial') => { setUnitsState(u); savePref({ unit_system: u }); };

  const login = async (username: string, password: string) => startSession(await api<any>('/auth/login', { method: 'POST', body: { username, password } }));
  const loginFace = async (descriptor: number[]) => startSession(await api<any>('/auth/face/login', { method: 'POST', body: { descriptor } }));
  const recover = async (username: string, code: string, new_password: string) => startSession(await api<any>('/auth/recover', { method: 'POST', body: { username, code, new_password } }));
  const startSession = async (r: any) => {
    setToken(r.token);
    const picked = pickedBeforeLogin.current; pickedBeforeLogin.current = null;
    if (picked && toLang(r.user && r.user.language) !== picked) await api('/auth/me/preferences', { method: 'PUT', body: { language: picked } }).catch(() => {});
    await refreshUser();
    return r;
  };
  const logout = async () => {
    try { await api('/auth/logout', { method: 'POST' }); } catch (e) { /* ignore */ }
    setToken(null); closeStream(); setUser(null);
  };
  const L = useCallback((en: string, zh: string) => (lang === 'zh' ? zh : en), [lang]);
  const can = useCallback((perm: string) => {
    if (!user) return false;
    const p = user.permissions || [];
    return p.indexOf('*') >= 0 || p.indexOf(perm) >= 0 || p.indexOf(perm.split(':')[0] + ':*') >= 0;
  }, [user]);

  return <AppCtx.Provider value={{ user, ready, lang, theme, units, appearance, setAppearance, resetAppearance, L, can, login, loginFace, recover, logout, setLang, setTheme, setUnits, toast, toasts, refreshUser }}>{children}</AppCtx.Provider>;
}
