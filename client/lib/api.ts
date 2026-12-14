import { useCallback, useEffect, useRef, useState } from 'react';

// 'same-origin': the UI is served by the API itself (desktop build), so requests use relative URLs.
export const API_URL = process.env.NEXT_PUBLIC_API_URL === 'same-origin' ? '' : (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000');
const TOKEN_KEY = 'ghn_token';

export function getToken(): string | null { return typeof window === 'undefined' ? null : window.localStorage.getItem(TOKEN_KEY); }
export function setToken(t: string | null) { if (t) window.localStorage.setItem(TOKEN_KEY, t); else window.localStorage.removeItem(TOKEN_KEY); }

export class ApiError extends Error {
  status: number; code: string; details?: any;
  constructor(status: number, code: string, message: string, details?: any) { super(message); this.status = status; this.code = code; this.details = details; }
}

let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(fn: () => void) { onUnauthorized = fn; }

export async function api<T = any>(path: string, opts: { method?: string; body?: any } = {}): Promise<T> {
  const token = getToken();
  let res: Response;
  try {
    res = await fetch(API_URL + '/api' + path, {
      method: opts.method || 'GET',
      headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
  } catch (e) {
    throw new ApiError(0, 'network', 'Cannot reach the Greenhouse IIMS server (' + (API_URL || window.location.origin) + ')');
  }
  if (res.status === 204) return null as any;
  let data: any = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (!res.ok) {
    if (res.status === 401 && path !== '/auth/login' && path !== '/auth/face/login') onUnauthorized();
    throw new ApiError(res.status, (data && data.error) || 'error', (data && data.message) || res.statusText, data && data.details);
  }
  return data as T;
}

/** URL for downloads / images that need the token (served with ?token=). */
export function authUrl(path: string) { return API_URL + '/api' + path + (path.indexOf('?') >= 0 ? '&' : '?') + 'token=' + encodeURIComponent(getToken() || ''); }

/** Fetch hook with reload and optional polling. `path` null = skip. */
export function useApi<T = any>(path: string | null, opts: { refreshMs?: number; deps?: any[] } = {}) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState<boolean>(!!path);
  const seq = useRef(0);
  const load = useCallback(async (silent?: boolean) => {
    if (!path) return;
    const n = ++seq.current;
    if (!silent) setLoading(true);
    try { const d = await api<T>(path); if (n === seq.current) { setData(d); setError(null); } }
    catch (e) { if (n === seq.current) setError(e as ApiError); }
    finally { if (n === seq.current) setLoading(false); }
  }, [path]);
  useEffect(() => { load(); }, [load].concat(opts.deps || []));
  useEffect(() => {
    if (!opts.refreshMs || !path) return;
    const t = setInterval(() => load(true), opts.refreshMs);
    return () => clearInterval(t);
  }, [load, opts.refreshMs, path]);
  return { data, error, loading, reload: load, setData };
}

/** Server-Sent Events subscription to the live CPS stream. */
type Listener = (type: string, data: any) => void;
let es: EventSource | null = null; const listeners = new Set<Listener>(); let liveStatus = 'idle';
const statusListeners = new Set<(s: string) => void>();
function setLive(s: string) { liveStatus = s; statusListeners.forEach((f) => f(s)); }
function ensureStream() {
  if (es || typeof window === 'undefined' || !getToken()) return;
  es = new EventSource(authUrl('/stream'));
  setLive('connecting');
  es.onopen = () => setLive('open');
  es.onerror = () => { setLive('error'); if (es && es.readyState === 2) { es = null; setTimeout(ensureStream, 5000); } };
  ['tick', 'alarm', 'event', 'device', 'irrigation'].forEach((type) => es!.addEventListener(type, (ev: any) => { let d = null; try { d = JSON.parse(ev.data); } catch (e) { /* ignore */ } listeners.forEach((l) => l(type, d)); }));
}
export function closeStream() { if (es) { es.close(); es = null; } setLive('idle'); }
export function useLive(fn: Listener) {
  const ref = useRef(fn); ref.current = fn;
  useEffect(() => { ensureStream(); const l: Listener = (t, d) => ref.current(t, d); listeners.add(l); return () => { listeners.delete(l); }; }, []);
}
export function useLiveStatus() {
  const [s, setS] = useState(liveStatus);
  useEffect(() => { statusListeners.add(setS); return () => { statusListeners.delete(setS); }; }, []);
  return s;
}
