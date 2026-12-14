/**
 * User-adjustable page layout, kept in this browser (localStorage) per user and page:
 *  - panel height (drag the grip at the bottom edge of any panel; double-click it to reset),
 *  - panel collapse (chevron in the panel header),
 *  - column widths of side-by-side panels (drag the splitter between two columns; double-click it to reset).
 * Nothing is sent to the server. "Reset this page" in the layout menu clears the page's entries.
 */

export type PanelRec = { dh?: number; h?: number; collapsed?: boolean };
type PageRec = { panels: Record<string, PanelRec>; grids: Record<string, number[]> };
type Store = { v: 1; locked?: boolean; pages: Record<string, PageRec> };

const KEY = 'ghn_layout_v1';
let cache: Store | null = null;
const subs = new Set<() => void>();

function load(): Store {
  if (cache) return cache;
  let s: Store = { v: 1, pages: {} };
  try { const raw = window.localStorage.getItem(KEY); if (raw) { const j = JSON.parse(raw); if (j && j.v === 1 && j.pages) s = j; } } catch (e) { /* ignore a damaged entry */ }
  cache = s;
  return s;
}
function save() { try { window.localStorage.setItem(KEY, JSON.stringify(load())); } catch (e) { /* storage full or blocked */ } subs.forEach((f) => f()); }
function page(path: string): PageRec { const s = load(); if (!s.pages[path]) s.pages[path] = { panels: {}, grids: {} }; return s.pages[path]; }

export function subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; }
export function isLocked() { return typeof window !== 'undefined' && !!load().locked; }
export function setLocked(v: boolean) { load().locked = v; document.documentElement.setAttribute('data-layout-lock', v ? '1' : '0'); save(); }

export function getPanel(path: string, key: string): PanelRec { if (typeof window === 'undefined') return {}; const p = load().pages[path]; return (p && p.panels[key]) || {}; }
export function setPanel(path: string, key: string, rec: PanelRec) {
  const p = page(path);
  const clean: PanelRec = {};
  if (rec.dh) clean.dh = Math.round(rec.dh);
  if (rec.h) clean.h = Math.round(rec.h);
  if (rec.collapsed) clean.collapsed = true;
  if (Object.keys(clean).length) p.panels[key] = clean; else delete p.panels[key];
  save();
}
export function getGrid(path: string, key: string): number[] | null { const p = load().pages[path]; return (p && p.grids[key]) || null; }
export function setGrid(path: string, key: string, fr: number[] | null) { const p = page(path); if (fr) p.grids[key] = fr; else delete p.grids[key]; save(); }
export function hasCustom(path: string) { const p = load().pages[path]; return !!p && (Object.keys(p.panels).length > 0 || Object.keys(p.grids).length > 0); }
export function resetPage(path: string) { delete load().pages[path]; save(); }
export function resetAll() { load().pages = {}; save(); }

/** Position of an element below the page content, e.g. "0.2.1", used to recognise the same panel or grid next time. */
export function domPath(el: Element, root: Element): string {
  const parts: number[] = [];
  let n: Element | null = el;
  while (n && n !== root) { const par: Element | null = n.parentElement; if (!par) break; parts.unshift(Array.prototype.indexOf.call(par.children, n)); n = par; }
  return parts.join('.');
}

/* ---------- Column splitters ---------- */

const MIN_COL = 240; // px, narrowest column a drag may leave

/** Grids whose columns may be resized: an explicit multi-column template (not auto-fit card lists) holding panels. */
function eligible(g: HTMLElement): boolean {
  const tpl = g.dataset.ghnTpl != null ? g.dataset.ghnTpl : g.style.gridTemplateColumns;
  if (!tpl || /auto-(fit|fill)/.test(tpl)) return false;
  let panels = 0;
  for (let i = 0; i < g.children.length; i++) { const c = g.children[i] as HTMLElement; if (c.classList.contains('col-split')) continue; if (c.classList.contains('panel') || c.querySelector(':scope > .panel')) panels++; }
  return panels >= 2;
}
function tracks(g: HTMLElement): number[] {
  const t = getComputedStyle(g).gridTemplateColumns;
  if (!t || t === 'none') return [];
  return t.split(/\s+/).map(parseFloat).filter((x) => isFinite(x));
}
function gapPx(g: HTMLElement) { const v = parseFloat(getComputedStyle(g).columnGap); return isFinite(v) ? v : 14; }
function frTemplate(fr: number[]) { return fr.map((f) => 'minmax(0,' + f.toFixed(3) + 'fr)').join(' '); }

/**
 * Keeps splitters on every eligible grid below `root` and applies the saved column widths.
 * Returns a cleanup function. Safe to call again after navigation (it rescans on DOM changes).
 */
export function attachGridTuner(root: HTMLElement, getPath: () => string, L: (en: string, zh: string) => string) {
  let raf = 0;
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => schedule()) : null;
  const watched = new Set<HTMLElement>();

  function place(g: HTMLElement) {
    const tr = tracks(g);
    const gap = gapPx(g);
    let handles = Array.prototype.filter.call(g.children, (c: Element) => c.classList.contains('col-split')) as HTMLElement[];
    const need = tr.length >= 2 && !isLocked() ? tr.length - 1 : 0;
    while (handles.length > need) { const h = handles.pop() as HTMLElement; h.remove(); }
    while (handles.length < need) { const h = makeHandle(g); g.appendChild(h); handles.push(h); }
    const padL = parseFloat(getComputedStyle(g).paddingLeft) || 0;
    let x = padL;
    for (let i = 0; i < need; i++) {
      x += tr[i];
      const h = handles[i];
      h.dataset.i = String(i);
      h.style.left = (x + gap / 2 - 6) + 'px';
      x += gap;
    }
  }

  function makeHandle(g: HTMLElement) {
    const h = document.createElement('div');
    h.className = 'col-split';
    h.setAttribute('role', 'separator');
    h.setAttribute('aria-orientation', 'vertical');
    h.title = L('Drag to resize columns · double-click to reset', '拖动调整列宽 · 双击恢复');
    h.innerHTML = '<span></span>';
    h.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const i = Number(h.dataset.i);
      const start = tracks(g);
      if (start.length < 2) return;
      const x0 = e.clientX;
      h.setPointerCapture(e.pointerId);
      g.classList.add('col-dragging');
      document.body.classList.add('ghn-resizing-x');
      let last: number[] = start;
      const move = (ev: PointerEvent) => {
        const pair = start[i] + start[i + 1];
        let a = start[i] + (ev.clientX - x0);
        a = Math.max(MIN_COL, Math.min(pair - MIN_COL, a));
        const next = start.slice(); next[i] = a; next[i + 1] = pair - a;
        const tot = next.reduce((s, v) => s + v, 0);
        last = next.map((v) => (v / tot) * next.length);
        g.style.gridTemplateColumns = frTemplate(last);
        place(g);
      };
      const up = () => {
        h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up);
        g.classList.remove('col-dragging');
        document.body.classList.remove('ghn-resizing-x');
        setGrid(getPath(), g.dataset.ghnKey || '', last.map((v) => Math.round(v * 1000) / 1000));
        window.dispatchEvent(new Event('resize')); // charts measure their width on resize
      };
      h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
    });
    h.addEventListener('dblclick', () => {
      setGrid(getPath(), g.dataset.ghnKey || '', null);
      g.style.gridTemplateColumns = g.dataset.ghnTpl || '';
      schedule();
      window.dispatchEvent(new Event('resize'));
    });
    return h;
  }

  function scan() {
    raf = 0;
    const path = getPath();
    const grids = Array.prototype.slice.call(root.querySelectorAll('.grid')) as HTMLElement[];
    const seen = new Set<HTMLElement>();
    for (const g of grids) {
      if (g.closest('.modal, .is-full')) continue;
      if (!eligible(g)) { clear(g); continue; }
      seen.add(g);
      if (g.dataset.ghnTpl == null) g.dataset.ghnTpl = g.style.gridTemplateColumns;
      const key = domPath(g, root);
      g.dataset.ghnKey = key;
      g.classList.add('grid-tunable');
      const fr = getGrid(path, key);
      const n = g.dataset.ghnTpl ? tracks(g).length : 0;
      const want = fr && fr.length === n ? frTemplate(fr) : g.dataset.ghnTpl;
      if (want != null && g.style.gridTemplateColumns !== want && !g.classList.contains('col-dragging')) {
        // React may have rewritten the template; keep the original it set as the reset value
        if (!fr) g.dataset.ghnTpl = g.style.gridTemplateColumns || want; else g.style.gridTemplateColumns = want;
      }
      if (ro && !watched.has(g)) { ro.observe(g); watched.add(g); }
      place(g);
    }
    watched.forEach((g) => { if (!seen.has(g)) { if (ro) ro.unobserve(g); watched.delete(g); clear(g); } });
  }
  function clear(g: HTMLElement) {
    Array.prototype.slice.call(g.querySelectorAll(':scope > .col-split')).forEach((h: Element) => h.remove());
    g.classList.remove('grid-tunable');
  }
  function schedule() { if (!raf) raf = window.requestAnimationFrame(scan); }

  const mo = new MutationObserver((list) => {
    for (const m of list) {
      const t = m.target as HTMLElement;
      // ignore our own splitter moves
      if (m.type === 'attributes' && t.classList && t.classList.contains('col-split')) continue;
      if (m.type === 'childList' && Array.prototype.every.call(m.addedNodes, (n: Node) => (n as HTMLElement).classList && (n as HTMLElement).classList.contains('col-split'))
        && Array.prototype.every.call(m.removedNodes, (n: Node) => (n as HTMLElement).classList && (n as HTMLElement).classList.contains('col-split'))) continue;
      schedule();
      return;
    }
  });
  mo.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
  const unsub = subscribe(() => {
    // a reset cleared saved widths: restore the original templates
    root.querySelectorAll('.grid-tunable').forEach((el) => { const g = el as HTMLElement; if (!getGrid(getPath(), g.dataset.ghnKey || '') && g.dataset.ghnTpl != null) g.style.gridTemplateColumns = g.dataset.ghnTpl; });
    schedule();
  });
  window.addEventListener('resize', schedule);
  schedule();
  return () => { mo.disconnect(); if (ro) ro.disconnect(); unsub(); window.removeEventListener('resize', schedule); if (raf) cancelAnimationFrame(raf); };
}
