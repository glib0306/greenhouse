import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { Calculator, LayoutGrid, Lock, Unlock, RotateCcw, Palette, Menu, Home, Factory, Warehouse, Thermometer, Droplets, ShieldCheck, Wrench, BarChart3, LayoutDashboard, ClipboardList, Sprout, FileText, Layers, Boxes, Cpu, Bell, Settings, Sun, Moon, LogOut, KeyRound, Ruler, ChevronDown, Leaf, Radio, Briefcase, ShoppingCart, Truck, Wallet, Users, Workflow, BrainCircuit, Zap, Microscope, CalendarRange, FlaskConical, Wheat, Bug, Map as MapIcon, Network, PackageCheck, Shovel } from 'lucide-react';
import { useApp } from '../lib/app';
import { BRAND } from '../lib/brand';
import { api, useApi, useLive, useLiveStatus } from '../lib/api';
import { Btn, Modal, Toasts } from './ui';
import { AppearanceModal } from './AppearancePanel';
import * as layout from '../lib/layout';

// perm 'erp': shown when the user can open any of the ERP pages, linking to the first one they can open.
const TOP: { href: string; en: string; zh: string; icon: any; match: string[]; perm?: 'erp' }[] = [
  { href: '/', en: 'Home', zh: '首页', icon: Home, match: ['/'] },
  { href: '/production', en: 'Production', zh: '生产', icon: Factory, match: ['/production', '/planning', '/production-orders', '/operations', '/crops', '/batches', '/harvest', '/logistics', '/pests', '/inventory'] },
  { href: '/greenhouse', en: 'Greenhouse', zh: '温室', icon: Warehouse, match: ['/greenhouse', '/site-map'] },
  { href: '/climate', en: 'Climate Control', zh: '环境控制', icon: Thermometer, match: ['/climate', '/equipment', '/energy', '/automation'] },
  { href: '/irrigation', en: 'Irrigation', zh: '灌溉', icon: Droplets, match: ['/irrigation', '/fertigation', '/substrate'] },
  { href: '/quality', en: 'Quality', zh: '质量', icon: ShieldCheck, match: ['/quality'] },
  { href: '/maintenance', en: 'Maintenance', zh: '维护', icon: Wrench, match: ['/maintenance'] },
  { href: '/sales', en: 'Business', zh: '经营', icon: Briefcase, match: ['/sales', '/purchasing', '/finance', '/hr', '/value-chain'], perm: 'erp' },
  { href: '/analytics', en: 'Analytics', zh: '分析', icon: BarChart3, match: ['/analytics', '/reports', '/ai', '/vision', '/engineering'] }
];
const SIDE: { href: string; en: string; zh: string; icon: any; perm?: string }[] = [
  { href: '/', en: 'Dashboard', zh: '仪表盘', icon: LayoutDashboard },
  { href: '/value-chain', en: 'Value Chain', zh: '价值链', icon: Workflow, perm: 'sales:read' },
  { href: '/ai', en: 'AI Insights', zh: '智能分析', icon: BrainCircuit, perm: 'ai:read' },
  { href: '/energy', en: 'Energy & Crop Models', zh: '能耗与作物模型', icon: Zap, perm: 'climate:read' },
  { href: '/vision', en: 'Crop Vision', zh: '作物视觉监测', icon: Microscope, perm: 'ai:read' },
  { href: '/site-map', en: 'Site Map', zh: '场区平面图', icon: MapIcon },
  { href: '/planning', en: 'Production Planning', zh: '生产计划', icon: CalendarRange },
  { href: '/operations', en: 'Operations', zh: '作业管理', icon: ClipboardList },
  { href: '/crops', en: 'Crops & Varieties', zh: '作物与品种', icon: Sprout },
  { href: '/production-orders', en: 'Production Orders', zh: '生产订单', icon: FileText },
  { href: '/batches', en: 'Batches & Traceability', zh: '批次与追溯', icon: Layers },
  { href: '/harvest', en: 'Harvest', zh: '采收管理', icon: Wheat },
  { href: '/logistics', en: 'Packing & Logistics', zh: '包装与物流', icon: PackageCheck, perm: 'production:read' },
  { href: '/pests', en: 'Pest & Disease', zh: '病虫害管理', icon: Bug, perm: 'scouting:read' },
  { href: '/fertigation', en: 'Fertigation', zh: '水肥一体化', icon: FlaskConical },
  { href: '/substrate', en: 'Substrate & Root Zone', zh: '基质与根区', icon: Shovel },
  { href: '/automation', en: 'Automation Studio', zh: '自动化工作室', icon: Network },
  { href: '/inventory', en: 'Inventory & Materials', zh: '库存与物料', icon: Boxes },
  { href: '/sales', en: 'Sales & Customers', zh: '销售与客户', icon: ShoppingCart, perm: 'sales:read' },
  { href: '/purchasing', en: 'Purchasing', zh: '采购', icon: Truck, perm: 'purchasing:read' },
  { href: '/finance', en: 'Finance', zh: '财务', icon: Wallet, perm: 'finance:read' },
  { href: '/hr', en: 'HR & Payroll', zh: '人事与薪资', icon: Users, perm: 'hr:read' },
  { href: '/equipment', en: 'Equipment & Devices', zh: '设备管理', icon: Cpu },
  { href: '/alarms', en: 'Alarms & Events', zh: '报警与事件', icon: Bell },
  { href: '/reports', en: 'Reports', zh: '报表', icon: FileText },
  { href: '/engineering', en: 'Engineering Calculations', zh: '工程计算', icon: Calculator, perm: 'reports:read' },
  { href: '/settings', en: 'Settings', zh: '系统设置', icon: Settings }
];

function ChangePassword({ onClose, forced }: { onClose: () => void; forced?: boolean }) {
  const { L, toast } = useApp();
  const [cur, setCur] = useState(''); const [nw, setNw] = useState(''); const [cf, setCf] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const save = async () => {
    setErr('');
    if (nw !== cf) { setErr(L('Passwords do not match', '两次输入的密码不一致')); return; }
    setBusy(true);
    try { const r = await api<any>('/auth/change-password', { method: 'POST', body: { current_password: cur, new_password: nw } }); window.localStorage.setItem('ghn_token', r.token); window.sessionStorage.removeItem('ghn_must_change'); toast(L('Password changed', '密码已修改'), 'success'); onClose(); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Modal title={L('Change Password', '修改密码')} onClose={onClose} footer={<><Btn onClick={onClose}>{forced ? L('Later', '稍后') : L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy} onClick={save}>{L('Save', '保存')}</Btn></>}>
      {forced && <p className="dim" style={{ marginTop: 0 }}>{L('You are using the initial password. Please set a personal password now.', '您正在使用初始密码，请立即设置个人密码。')}</p>}
      <div className="form-grid">
        <div className="field full"><label>{L('Current password', '当前密码')}</label><input className="input" type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} /></div>
        <div className="field"><label>{L('New password', '新密码')}</label><input className="input" type="password" autoComplete="new-password" value={nw} onChange={(e) => setNw(e.target.value)} /><span className="hint">{L('At least 8 characters with letters and digits', '至少 8 位，包含字母和数字')}</span></div>
        <div className="field"><label>{L('Confirm password', '确认密码')}</label><input className="input" type="password" autoComplete="new-password" value={cf} onChange={(e) => setCf(e.target.value)} /></div>
      </div>
      {err && <p className="err-text">{err}</p>}
    </Modal>
  );
}

export default function Layout({ children }: { children: React.ReactNode }) {
  const { user, L, lang, setLang, theme, setTheme, units, setUnits, logout, can, appearance } = useApp();
  const [look, setLook] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const router = useRouter();
  const [menu, setMenu] = useState(false);
  const [pw, setPw] = useState(false);
  const [lay, setLay] = useState(false);
  const [, bump] = useState(0);
  const mainRef = useRef<HTMLElement>(null);
  const pathRef = useRef(router.pathname);
  pathRef.current = router.pathname;
  useEffect(() => { document.documentElement.setAttribute('data-layout-lock', layout.isLocked() ? '1' : '0'); return layout.subscribe(() => bump((n) => n + 1)); }, []);
  useEffect(() => { if (!mainRef.current) return; return layout.attachGridTuner(mainRef.current, () => pathRef.current, L); }, [L]);
  const alarms = useApi<any>(can('alarms:read') ? '/alarms/stats' : null, { refreshMs: 30000 });
  const live = useLiveStatus();
  useLive((type) => { if (type === 'alarm') alarms.reload(true); });
  useEffect(() => { if (window.sessionStorage.getItem('ghn_must_change') === '1') setPw(true); }, []);
  useEffect(() => { const c = () => setMenu(false); router.events.on('routeChangeStart', c); const d = () => setDrawer(false); router.events.on('routeChangeComplete', d); return () => { router.events.off('routeChangeStart', c); router.events.off('routeChangeComplete', d); }; }, [router]);
  const path = router.pathname;
  const erpHome = (SIDE.find((x) => !!x.perm && can(x.perm)) || { href: null }).href;
  const openAlarms = alarms.data ? alarms.data.open.critical + alarms.data.open.major + alarms.data.open.minor : 0;

  return (
    <>
      <header className="topbar">
        <button className="iconbtn nav-toggle" onClick={() => setDrawer(!drawer)} aria-expanded={drawer} aria-label={L('Menu', '菜单')} title={L('Menu', '菜单')}><Menu size={18} /></button>
        <Link href="/"><a className="brand" aria-label={L(BRAND.full_en, BRAND.full_zh)} title={L(BRAND.full_en, BRAND.full_zh)}>
          <Leaf size={34} color="#1fca63" style={{ filter: 'drop-shadow(0 0 8px rgba(31,202,99,.5))' }} />
          <div><div className="brand-title" style={{ color: 'var(--text)' }}>{L(BRAND.short, BRAND.short_zh)}</div><div className="brand-sub">{L('Intelligent Integrated Management', '智能综合管理系统')}</div></div>
        </a></Link>
        <nav className="topnav" aria-label="modules">
          {TOP.map((t) => ({ t, href: t.perm ? erpHome : t.href })).filter((x) => x.href).map(({ t, href }) => { const I = t.icon; const active = t.href === '/' ? path === '/' : t.match.indexOf(path) >= 0; return <Link key={t.href} href={href as string}><a className={active ? 'active' : ''} title={L(t.en, t.zh)}><I size={16} /><span className="nav-lbl">{L(t.en, t.zh)}</span></a></Link>; })}
        </nav>
        <div className="top-actions">
          <span title={L('Live data stream', '实时数据流') + ': ' + live} style={{ display: 'inline-flex', color: live === 'open' ? 'var(--good)' : live === 'error' ? 'var(--critical)' : 'var(--text-3)' }}><Radio size={17} /></span>
          {can('alarms:read') && <Link href="/alarms"><a className="iconbtn" style={{ position: 'relative' }} aria-label={L('Active alarms', '活动报警')}><Bell size={17} />{openAlarms > 0 && <span style={{ position: 'absolute', top: -6, right: -6, background: 'var(--critical)', color: '#fff', borderRadius: 9, fontSize: 10.5, padding: '1px 5px', fontWeight: 700 }}>{openAlarms}</span>}</a></Link>}
          <div className="seg" role="group" aria-label="language"><button className={lang === 'en' ? 'on' : ''} onClick={() => setLang('en')}>EN</button><button className={lang === 'zh' ? 'on' : ''} onClick={() => setLang('zh')}>中文</button></div>
          <button className="iconbtn" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} aria-label={L('Toggle theme', '切换主题')} title={L('Toggle light/dark theme', '切换浅色/深色主题')}>{theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}</button>
          <div className="usermenu">
            <button className={'iconbtn' + (layout.hasCustom(path) ? ' has-dot' : '')} onClick={() => setLay(!lay)} aria-expanded={lay} aria-label={L('Page layout', '页面布局')} title={L('Page layout: resize, collapse, reset', '页面布局：调整大小、折叠、恢复')}><LayoutGrid size={17} /></button>
            {lay && <div className="dropdown" style={{ minWidth: 270 }} onMouseLeave={() => setLay(false)}>
              <div className="meta">{L('Drag a panel’s bottom edge to change its height, the bar between two columns to change their widths; double-click either to reset. Double-click a panel title to collapse it.', '拖动面板底边调整高度，拖动两列之间的竖条调整列宽；双击可恢复。双击面板标题可折叠。')}</div>
              <button className="item" onClick={() => { layout.setLocked(!layout.isLocked()); setLay(false); }}>{layout.isLocked() ? <Unlock size={15} /> : <Lock size={15} />}{layout.isLocked() ? L('Unlock layout (allow resizing)', '解锁布局（允许调整）') : L('Lock layout', '锁定布局')}</button>
              <button className="item" disabled={!layout.hasCustom(path)} onClick={() => { layout.resetPage(path); setLay(false); window.dispatchEvent(new Event('resize')); }}><RotateCcw size={15} />{L('Reset this page', '恢复本页默认布局')}</button>
              <button className="item" onClick={() => { layout.resetAll(); setLay(false); window.dispatchEvent(new Event('resize')); }}><RotateCcw size={15} />{L('Reset all pages', '恢复全部页面默认布局')}</button>
            </div>}
          </div>
          <button className="iconbtn" onClick={() => setLook(true)} aria-label={L('Appearance', '外观')} title={L('Colour theme and layout', '配色与布局')}><Palette size={17} /></button>
          <div className="usermenu">
            <button className="userbtn" onClick={() => setMenu(!menu)} aria-expanded={menu}><span className="avatar">{(user ? user.display_name : '?').slice(0, 1).toUpperCase()}</span><span>{user ? user.display_name : ''}</span><ChevronDown size={15} /></button>
            {menu && <div className="dropdown" onMouseLeave={() => setMenu(false)}>
              <div className="meta">{user && user.username} · {user && user.role}</div>
              <button className="item" onClick={() => { setUnits(units === 'metric' ? 'imperial' : 'metric'); setMenu(false); }}><Ruler size={15} />{L('Units', '单位')}: {units === 'metric' ? L('Metric', '公制') : L('Imperial', '英制')} → {units === 'metric' ? L('Imperial', '英制') : L('Metric', '公制')}</button>
              <button className="item" onClick={() => { setLook(true); setMenu(false); }}><Palette size={15} />{L('Appearance', '外观')}</button>
              <button className="item" onClick={() => { setPw(true); setMenu(false); }}><KeyRound size={15} />{L('Change password', '修改密码')}</button>
              <button className="item" onClick={async () => { await logout(); router.push('/login'); }}><LogOut size={15} />{L('Sign out', '退出登录')}</button>
            </div>}
          </div>
        </div>
      </header>
      <div className="shell">
        {drawer && <div className="nav-scrim" onClick={() => setDrawer(false)} />}
        <aside className={'sidebar' + (drawer ? ' open' : '')} aria-label="navigation">
          {SIDE.filter((s) => !s.perm || can(s.perm)).map((s) => { const I = s.icon; return <Link key={s.href} href={s.href}><a className={path === s.href ? 'active' : ''} title={appearance.nav === 'icons' ? L(s.en, s.zh) : undefined}><I size={19} /><span className="nav-lbl">{L(s.en, s.zh)}</span></a></Link>; })}
          <div className="foot">{L(BRAND.full_en, BRAND.full_zh)}<br />{L(BRAND.tagline_en, BRAND.tagline_zh)}<br />{L('Version', '版本')} {BRAND.version} · {L('Runs fully offline', '完全离线运行')}</div>
        </aside>
        <main className="content" ref={mainRef}>{children}</main>
      </div>
      {pw && <ChangePassword onClose={() => { setPw(false); window.sessionStorage.removeItem('ghn_must_change'); }} forced={window.sessionStorage.getItem('ghn_must_change') === '1'} />}
      {look && <AppearanceModal onClose={() => setLook(false)} />}
      <Toasts />
    </>
  );
}
