import React from 'react';
import { Moon, Sun, Monitor, PanelLeft, PanelRight, PanelLeftClose, Menu, RotateCcw } from 'lucide-react';
import { useApp } from '../lib/app';
import { PALETTES, Appearance } from '../lib/appearance';
import { Btn, Modal } from './ui';

type Opt<K extends keyof Appearance> = { value: Appearance[K]; en: string; zh: string; icon?: React.ReactNode };

/** Colour theme, mode and layout controls; every change applies at once and is remembered on this device. */
export function AppearanceControls() {
  const { L, lang, theme, appearance: a, setAppearance, resetAppearance } = useApp();
  function choice<K extends keyof Appearance>(k: K, title: string, opts: Opt<K>[]) {
    const p = { k: k, title: title, opts: opts };
    return <><h4>{p.title}</h4><div className="opt-row" role="radiogroup" aria-label={p.title}>
      {p.opts.map((o) => <button key={String(o.value)} type="button" role="radio" aria-checked={a[p.k] === o.value} className={'opt' + (a[p.k] === o.value ? ' on' : '')} onClick={() => setAppearance({ [p.k]: o.value } as Partial<Appearance>)}>{o.icon}{L(o.en, o.zh)}</button>)}
    </div></>;
  }
  return <div className="appearance">
    {choice('mode', L('Mode', '模式'), [{ value: 'dark', en: 'Dark', zh: '深色', icon: <Moon size={14} /> }, { value: 'light', en: 'Light', zh: '浅色', icon: <Sun size={14} /> }, { value: 'system', en: 'Follow system', zh: '跟随系统', icon: <Monitor size={14} /> }])}
    <h4>{L('Colour theme', '配色主题')}</h4>
    <div className="swatches" role="radiogroup" aria-label={L('Colour theme', '配色主题')}>
      {PALETTES.map((p) => { const c = theme === 'light' ? p.light : p.dark; return <button key={p.key} type="button" role="radio" aria-checked={a.palette === p.key} className={'swatch' + (a.palette === p.key ? ' on' : '')} onClick={() => setAppearance({ palette: p.key })}>
        <span className="chips">{c.map((x, i) => <span key={i} style={{ background: x, flex: i < 2 ? 1 : 1.4 }} />)}</span><b>{lang === 'zh' ? p.zh : p.en}</b>
      </button>; })}
    </div>
    {choice('nav', L('Side navigation', '侧边导航'), [{ value: 'left', en: 'Left', zh: '左侧', icon: <PanelLeft size={14} /> }, { value: 'right', en: 'Right', zh: '右侧', icon: <PanelRight size={14} /> }, { value: 'icons', en: 'Icons only', zh: '仅图标', icon: <PanelLeftClose size={14} /> }, { value: 'drawer', en: 'Hidden (menu button)', zh: '隐藏（菜单按钮）', icon: <Menu size={14} /> }])}
    {choice('topnav', L('Module bar', '模块栏'), [{ value: 'both', en: 'Icons and labels', zh: '图标和文字' }, { value: 'labels', en: 'Labels only', zh: '仅文字' }, { value: 'icons', en: 'Icons only', zh: '仅图标' }])}
    {choice('density', L('Density', '密度'), [{ value: 'compact', en: 'Compact', zh: '紧凑' }, { value: 'comfortable', en: 'Comfortable', zh: '标准' }, { value: 'spacious', en: 'Spacious', zh: '宽松' }])}
    {choice('width', L('Content width', '内容宽度'), [{ value: 'full', en: 'Full width', zh: '全宽' }, { value: 'wide', en: 'Wide (1680 px)', zh: '宽（1680 px）' }, { value: 'centered', en: 'Centered (1320 px)', zh: '居中（1320 px）' }])}
    {choice('corners', L('Corners', '圆角'), [{ value: 'sharp', en: 'Sharp', zh: '直角' }, { value: 'rounded', en: 'Rounded', zh: '圆角' }, { value: 'round', en: 'Extra round', zh: '大圆角' }])}
    {choice('text', L('Text size', '文字大小'), [{ value: 'sm', en: 'Small', zh: '小' }, { value: 'md', en: 'Normal', zh: '标准' }, { value: 'lg', en: 'Large', zh: '大' }, { value: 'xl', en: 'Extra large', zh: '特大' }])}
    <div className="row mt"><Btn size="sm" icon={<RotateCcw size={14} />} onClick={resetAppearance}>{L('Reset layout and colours', '恢复默认布局与配色')}</Btn><span className="dim" style={{ fontSize: 12 }}>{L('Saved on this computer.', '保存在本机。')}</span></div>
  </div>;
}

export function AppearanceModal({ onClose }: { onClose: () => void }) {
  const { L } = useApp();
  return <Modal title={L('Appearance', '外观')} onClose={onClose} footer={<Btn kind="primary" onClick={onClose}>{L('Done', '完成')}</Btn>}><AppearanceControls /></Modal>;
}
