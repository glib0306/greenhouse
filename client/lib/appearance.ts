/** Appearance preferences: colour theme, light/dark mode and layout. Kept per device in localStorage and applied as data-* attributes on <html>. */
export type Mode = 'dark' | 'light' | 'system';
export type Appearance = {
  mode: Mode;
  palette: string;
  nav: 'left' | 'right' | 'icons' | 'drawer';
  topnav: 'both' | 'labels' | 'icons';
  density: 'compact' | 'comfortable' | 'spacious';
  width: 'full' | 'wide' | 'centered';
  corners: 'sharp' | 'rounded' | 'round';
  text: 'sm' | 'md' | 'lg' | 'xl';
};

export const DEFAULT_APPEARANCE: Appearance = { mode: 'dark', palette: 'ocean', nav: 'left', topnav: 'both', density: 'comfortable', width: 'full', corners: 'rounded', text: 'md' };

/** Each palette: key, English and Chinese name, and preview chips [background, panel, primary, accent] for dark and light. */
export const PALETTES: { key: string; en: string; zh: string; dark: string[]; light: string[] }[] = [
  { key: 'ocean', en: 'Ocean', zh: '海洋蓝', dark: ['#061224', '#0f2546', '#1f7cff', '#19b85a'], light: ['#eef3f9', '#ffffff', '#1f6fe5', '#10994a'] },
  { key: 'forest', en: 'Forest', zh: '森林绿', dark: ['#06130c', '#112d1e', '#1f9d55', '#e0a91f'], light: ['#edf5ef', '#ffffff', '#138a47', '#b7840b'] },
  { key: 'teal', en: 'Lagoon', zh: '湖水青', dark: ['#041519', '#0b3037', '#0f9fae', '#f08a4b'], light: ['#ebf5f6', '#ffffff', '#0b8794', '#d4692a'] },
  { key: 'violet', en: 'Violet', zh: '紫罗兰', dark: ['#0c0a1d', '#1d1843', '#7657f5', '#17b89f'], light: ['#f3f1fb', '#ffffff', '#6243e6', '#0f9c86'] },
  { key: 'harvest', en: 'Harvest', zh: '丰收橙', dark: ['#14100a', '#2b2215', '#d97f16', '#4caf50'], light: ['#f8f3ea', '#ffffff', '#bf6c08', '#3d8f40'] },
  { key: 'crimson', en: 'Ruby', zh: '宝石红', dark: ['#160a0e', '#2e1520', '#c92c52', '#19b85a'], light: ['#f9f0f2', '#ffffff', '#b5234a', '#10994a'] },
  { key: 'graphite', en: 'Graphite', zh: '石墨灰', dark: ['#0e1012', '#20252a', '#4f83e8', '#19b85a'], light: ['#f1f2f4', '#ffffff', '#3f6fd8', '#10994a'] },
  { key: 'sakura', en: 'Sakura', zh: '樱花粉', dark: ['#150b13', '#2d182a', '#d44d92', '#27b59c'], light: ['#fbf1f6', '#ffffff', '#c23a7e', '#138f7b'] }
];

const KEY = 'ghn_appearance';
const pick = <T extends string>(v: any, allowed: readonly T[], d: T): T => (allowed.indexOf(v) >= 0 ? v : d);

export function loadAppearance(): Appearance {
  let raw: any = {};
  try { raw = JSON.parse(window.localStorage.getItem(KEY) || '{}') || {}; } catch (e) { raw = {}; }
  const legacy = window.localStorage.getItem('ghn_theme');
  const d = DEFAULT_APPEARANCE;
  return {
    mode: pick(raw.mode || legacy, ['dark', 'light', 'system'] as const, d.mode),
    palette: PALETTES.some((p) => p.key === raw.palette) ? raw.palette : d.palette,
    nav: pick(raw.nav, ['left', 'right', 'icons', 'drawer'] as const, d.nav),
    topnav: pick(raw.topnav, ['both', 'labels', 'icons'] as const, d.topnav),
    density: pick(raw.density, ['compact', 'comfortable', 'spacious'] as const, d.density),
    width: pick(raw.width, ['full', 'wide', 'centered'] as const, d.width),
    corners: pick(raw.corners, ['sharp', 'rounded', 'round'] as const, d.corners),
    text: pick(raw.text, ['sm', 'md', 'lg', 'xl'] as const, d.text)
  };
}

export function saveAppearance(a: Appearance) {
  window.localStorage.setItem(KEY, JSON.stringify(a));
  if (a.mode !== 'system') window.localStorage.setItem('ghn_theme', a.mode);
}

export function systemTheme(): 'dark' | 'light' {
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

/** Write the preferences onto <html> (theme is the resolved dark/light). */
export function applyAppearance(a: Appearance, theme: 'dark' | 'light') {
  const h = document.documentElement;
  h.setAttribute('data-theme', theme);
  h.setAttribute('data-palette', a.palette);
  h.setAttribute('data-nav', a.nav);
  h.setAttribute('data-topnav', a.topnav);
  h.setAttribute('data-density', a.density);
  h.setAttribute('data-width', a.width);
  h.setAttribute('data-corners', a.corners);
  h.setAttribute('data-text', a.text);
}
