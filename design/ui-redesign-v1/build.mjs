import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.dirname(fileURLToPath(import.meta.url));
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const I = {
  logo: `<path d="M9.2 14.8l5.6-5.6"/><path d="M8 16l-1.4 1.4a3.2 3.2 0 01-4.5-4.5L3.5 11.5"/><path d="M16 8l1.4-1.4a3.2 3.2 0 014.5 4.5L20.5 12.5"/>`,
  overview: `<rect x="3" y="3" width="7" height="7" rx="1.6"/><rect x="14" y="3" width="7" height="7" rx="1.6"/><rect x="3" y="14" width="7" height="7" rx="1.6"/><rect x="14" y="14" width="7" height="7" rx="1.6"/>`,
  content: `<rect x="5" y="3" width="14" height="18" rx="2.4"/><path d="M9 8h6M9 12h6M9 16h4"/>`,
  folder: `<path d="M3 7.5A2.5 2.5 0 015.5 5h4l2 2h7A2.5 2.5 0 0121 9.5v7A2.5 2.5 0 0118.5 19h-13A2.5 2.5 0 013 16.5z"/>`,
  devices: `<rect x="2.5" y="4" width="13" height="10" rx="2"/><path d="M7 20h4M9 14v6"/><rect x="16" y="9" width="6" height="11" rx="1.5"/><path d="M19 17.5h.01"/>`,
  settings: `<path d="M4 7h8M16 7h4M4 17h4M12 17h8"/><circle cx="14" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>`,
  search: `<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>`,
  pause: `<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>`,
  refresh: `<path d="M20 11a8 8 0 10-2.3 5.7"/><path d="M20 4v7h-7"/>`,
  qr: `<path d="M3 3h6v6H3zM15 3h6v6h-6zM3 15h6v6H3z"/><path d="M15 15h2v2h-2zM19 15h2v6h-2zM15 19h2v2h-2z"/>`,
  monitor: `<rect x="2.5" y="3.5" width="19" height="13" rx="2"/><path d="M8 20h8M12 16.5V20"/>`,
  phone: `<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>`,
  chevronRight: `<path d="M9 5l7 7-7 7"/>`,
  chevronDown: `<path d="M6 9l6 6 6-6"/>`,
  more: `<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>`,
  shield: `<path d="M12 3l7 3v5c0 4.5-3 8.5-7 10-4-1.5-7-5.5-7-10V6z"/><path d="M9 12l2 2 5-5"/>`,
  globe: `<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.4 4 5.5 4 9s-1.4 6.6-4 9c-2.6-2.4-4-5.5-4-9s1.4-6.6 4-9z"/>`,
  check: `<path d="M5 12l4 4L19 6"/>`,
  clipboard: `<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 4.5V3h6v1.5M9 10h6M9 14h4"/>`,
  arrowRight: `<path d="M5 12h14M13 6l6 6-6 6"/>`,
  bolt: `<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>`,
  wifi: `<path d="M5 12.5a10 10 0 0114 0M8.5 16a5.5 5.5 0 017 0M12 19.5h.01"/>`,
  palette: `<path d="M12 3a9 9 0 100 18c1.4 0 2.2-.9 2.2-1.9 0-1.6-1.4-2-1.4-3.3 0-1 .8-1.8 1.8-1.8H17a4 4 0 004-4c0-4-4-7-9-7Z"/><circle cx="7.7" cy="11.3" r="1"/><circle cx="10.2" cy="7.6" r="1"/><circle cx="14.6" cy="7.4" r="1"/>`,
  clock: `<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>`,
  scan: `<path d="M4 9V5a1 1 0 011-1h4M20 9V5a1 1 0 00-1-1h-4M4 15v4a1 1 0 001 1h4M20 15v4a1 1 0 01-1 1h-4M4 12h16"/>`,
  sync: `<path d="M20 11a8 8 0 10-2.3 5.7"/><path d="M20 4v7h-7"/><path d="M4 13a8 8 0 002.3-5.7"/><path d="M4 20v-7h7"/>`,
  bell: `<path d="M6 17h12l-1.5-2.5V10a4.5 4.5 0 00-9 0v4.5zM10 20h4"/>`,
  info: `<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>`,
};

function icon(name, size = 16, extra = '') {
  return `<svg class="icon" ${extra} width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${I[name]}</svg>`;
}

const nav = [
  ['overview', '总览', 'overview'],
  ['content', '内容', 'content'],
  ['folders', '文件夹同步', 'folder'],
  ['devices', '设备与连接', 'devices'],
  ['settings', '设置', 'settings'],
];

function sidebar(active) {
  return `<aside class="sidebar">
    <div class="brand">
      <span class="brand-mark">${icon('logo', 23)}</span>
      <div><div class="brand-name">Necto</div><div class="brand-sub">结绳</div></div>
    </div>
    <div class="nav-label">工作区</div>
    <nav class="nav">
      ${nav
        .slice(0, 4)
        .map(
          ([key, label, ic]) =>
            `<div class="nav-item ${key === active ? 'active' : ''}"><span class="nav-icon">${icon(ic, 17)}</span>${label}${key === active ? '<span class="nav-indicator"></span>' : ''}</div>`,
        )
        .join('')}
    </nav>
    <div class="sidebar-spacer"></div>
    <div class="nav-item ${active === 'settings' ? 'active' : ''}"><span class="nav-icon">${icon('settings', 17)}</span>设置${active === 'settings' ? '<span class="nav-indicator"></span>' : ''}</div>
    <div class="sidebar-device">
      <span class="device-glyph">${icon('monitor', 17)}</span>
      <div><strong>MacBookPro</strong><span class="meta">v0.1.0-dev.1</span></div>
    </div>
  </aside>`;
}

function topbar() {
  return `<header class="topbar">
    <div class="top-device"><span class="top-device-icon">${icon('monitor', 14)}</span><span>MacBookPro</span><span class="top-status"><span class="dot good"></span>正在监听</span></div>
    <div class="command-bar">${icon('search', 15)}<span class="placeholder">搜索或运行命令…</span><kbd>⌘ K</kbd></div>
    <div class="top-actions"><button class="btn sm">${icon('pause', 12)}暂停同步</button><span class="round-btn">${icon('refresh', 15)}</span></div>
  </header>`;
}

function desktopPage(body) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="./mock.css"></head><body class="desktop-body">
  <div class="desktop-shell">
    ${sidebar(body.active)}
    <div class="main">
      ${topbar()}
      <div class="page"><div class="page-inner">${body.content}</div></div>
    </div>
  </div>
</body></html>`;
}

function chip(label, tone = '') {
  return `<span class="chip ${tone}">${label}</span>`;
}

function deviceRow({ name, meta, chips = '', state = '', tone = 'on', glyph = 'phone', end = '' }) {
  return `<li class="device-row">
    <span class="device-glyph">${icon(glyph, 19)}</span>
    <div class="device-main">
      <div class="device-name-line"><span class="device-name">${name}</span>${chips}</div>
      <div class="device-meta">${meta}</div>
    </div>
    <div class="device-end">${state ? `<span class="state ${tone === 'on' ? 'on' : ''}"><span class="dot ${tone === 'on' ? 'good' : tone === 'warn' ? 'warn' : 'faint'}"></span>${state}</span>` : ''}${end}</div>
  </li>`;
}

/* ---------- desktop devices ----------- */
const devicesContent = `
  <div class="page-head">
    <div>
      <div class="eyebrow"><span class="eyebrow-mark"></span>DEVICES · 设备</div>
      <h1>设备与连接</h1>
    </div>
    <div class="head-actions"><button class="btn">${icon('qr', 15)}本机二维码</button></div>
  </div>

  <section class="local-card">
    <div class="local-ident">
      <span class="device-glyph lg dark">${icon('monitor', 22)}</span>
      <div>
        <div class="mini-label">本机</div>
        <div class="local-name">MacBookPro</div>
        <div class="meta-line">macOS · 桌面端 <span>·</span> <span class="mono">78a3bde3…cdfc</span></div>
      </div>
    </div>
    <div class="local-stats">
      <div class="stat"><span>本机状态</span><strong class="ok"><span class="dot good"></span>运行中</strong></div>
      <div class="stat"><span>本机历史</span><strong>19<small>条</small></strong></div>
      <div class="stat"><span>其他设备</span><strong>3<small>台</small></strong></div>
      <div class="stat"><span>最近收录</span><strong>2 小时前</strong></div>
    </div>
  </section>

  <div class="tab-row">
    <div class="tabs">
      <button class="tab active">${icon('devices', 15)}设备列表 <span class="tab-count">3</span></button>
      <button class="tab">${icon('globe', 15)}服务器接入 <span class="dot good"></span>已连接</button>
    </div>
    <div class="tab-row-note"><span class="dot good"></span>本机发现已开启</div>
  </div>

  <div class="content-grid">
    <section class="card devices-card">
      <header class="card-head">
        <div class="card-title"><h2>已配对设备</h2><span class="count-tag">3</span></div>
        <span class="checkline"><span class="checkbox"></span>隐藏离线</span>
      </header>
      <ul class="rows">
        ${deviceRow({ name: 'vivo V2509A', meta: 'Android · <span class="mono">35fc98e7…1628</span>', chips: chip('局域网') + chip('服务器'), state: '在线' })}
        ${deviceRow({ name: 'OnePlus GM1910', meta: 'Android · <span class="mono">252bc09d…b026</span>', chips: chip('局域网'), state: '离线', tone: 'faint' })}
        ${deviceRow({ name: '书房手机', meta: 'Android · <span class="mono">01020304…fc1a</span>', chips: chip('服务器'), state: '在线' })}
      </ul>
      <div class="card-foot"><span class="dot good"></span>2 台在线，最后同步于 2 分钟前</div>
    </section>

    <section class="card nearby-card">
      <header class="card-head">
        <div class="card-title"><h2>附近设备</h2><span class="count-tag">2</span></div>
        <button class="btn sm">${icon('refresh', 12)}重新扫描</button>
      </header>
      <ul class="rows">
        ${deviceRow({ name: 'Pixel 9', meta: 'Android · <span class="mono">cccccccc…58b2</span>', chips: chip('未配对', 'warn'), end: '<button class="btn primary sm">配对</button>' })}
        ${deviceRow({ name: '客厅手机', meta: 'Android · <span class="mono">eeeeeeee…9c1a</span>', chips: chip('已配对', 'good'), end: `<span class="round-btn sm ghost">${icon('chevronRight', 15)}</span>` })}
      </ul>
      <div class="card-foot"><span class="dot faint"></span>上次扫描 20:21</div>
    </section>
  </div>`;

/* ---------- desktop settings: files ----------- */
const settingsTabs = [
  ['general', '通用', 'settings'],
  ['appearance', '外观与语言', 'palette'],
  ['clipboard', '剪贴板', 'clipboard'],
  ['files', '文件与数据', 'folder'],
  ['sync', '同步与权限', 'shield'],
  ['connection', '网络与重连', 'globe'],
];

function settingsNav(active) {
  return `<aside class="settings-nav">
    ${settingsTabs.map(([key, label, ic]) => `<div class="settings-tab ${key === active ? 'active' : ''}"><span class="nav-icon">${icon(ic, 16)}</span>${label}</div>`).join('')}
  </aside>`;
}

function num(value, hint = '') {
  return `<div><div class="setting-title">${hint ? '' : ''}</div><div class="num"><span>${value}</span><span class="arrows">▴<br>▾</span></div></div>`;
}

const filesSettingsContent = `
  <div class="page-head">
    <div>
      <div class="eyebrow"><span class="eyebrow-mark"></span>SETTINGS · 设置</div>
      <h1>设置</h1>
    </div>
  </div>

  <div class="settings-layout">
    ${settingsNav('files')}
    <div class="settings-main">
      <section class="card settings-card">
        <div class="settings-card-head"><h2>文件接收与保存位置</h2></div>
        <div class="settings-card-body">
          <div class="setting-grid">
            <div class="setting-row full">
              <div><span class="setting-title">同时接收的文件数量</span><span class="setting-hint">0 表示不限制</span></div>
              <div class="num"><span>3</span><span class="arrows">▴<br>▾</span></div>
            </div>
            <div class="setting-row full">
              <div><span class="setting-title">接收文件大小上限（MiB）</span><span class="setting-hint">0 表示不限制</span></div>
              <div class="num"><span>128</span><span class="arrows">▴<br>▾</span></div>
            </div>
            <div class="setting-row">
              <div><span class="setting-title">同时发送的文件数量</span><span class="setting-hint">0 表示不限制</span></div>
              <div class="num"><span>3</span><span class="arrows">▴<br>▾</span></div>
            </div>
            <div class="setting-row">
              <div><span class="setting-title">文件发送重试次数</span><span class="setting-hint">0 表示不重试</span></div>
              <div class="num"><span>5</span><span class="arrows">▴<br>▾</span></div>
            </div>
            <div class="setting-row">
              <div><span class="setting-title">上传策略</span></div>
              <div class="segmented"><span class="on">Eager</span><span>Lazy</span></div>
            </div>
            <div class="setting-row">
              <div><span class="setting-title">自动接收文件</span></div>
              <span class="switch on"></span>
            </div>
          </div>
        </div>
      </section>

      <section class="card settings-card">
        <div class="settings-card-head"><h2>接收文件保存位置</h2><button class="btn ghost sm">恢复默认位置</button></div>
        <div class="settings-card-body">
          <div class="path-row"><div class="path-field">~/Downloads/Necto</div><button class="btn sm">${icon('folder', 13)}选择文件夹</button></div>
        </div>
      </section>

      <section class="card settings-card">
        <div class="settings-card-head"><h2>本机文件暂存</h2><button class="btn sm">${icon('refresh', 12)}立即清理</button></div>
        <div class="storage-stats">
          <div class="storage-stat"><span>已用 / 上限</span><strong>128 MiB <small>/ 1024 MiB</small></strong></div>
          <div class="storage-stat"><span>可回收空间</span><strong>42 MiB</strong></div>
          <div class="storage-stat"><span>最近一次清理</span><strong>2 天前</strong></div>
        </div>
      </section>

      <div class="save-bar">
        <span class="save-state"><span class="dot good"></span>所有设置已保存</span>
        <div class="save-actions"><button class="btn">重置</button><button class="btn primary" disabled>保存更改</button></div>
      </div>
    </div>
  </div>`;

const generalSettingsContent = `
  <div class="page-head">
    <div>
      <div class="eyebrow"><span class="eyebrow-mark"></span>SETTINGS · 设置</div>
      <h1>设置</h1>
    </div>
  </div>

  <div class="settings-layout">
    ${settingsNav('general')}
    <div class="settings-main">
      <div class="settings-grid-2">
        <section class="card settings-card">
          <div class="settings-card-head"><h2>这台设备</h2></div>
          <div class="settings-card-body">
            <div class="profile-line">
              <span class="device-glyph lg dark">${icon('monitor', 22)}</span>
              <div class="profile-copy"><div class="profile-name">MacBookPro</div><div class="profile-meta">macOS · 桌面端</div></div>
              <span class="chip good">本机</span>
            </div>
            <div class="setting-row">
              <div><span class="setting-title">设备名称</span></div>
              <div class="text-field">MacBookPro</div>
            </div>
            <div class="profile-id"><span class="mini-label">设备 ID</span><span class="mono">78a3bde3…cdfc</span></div>
          </div>
        </section>

        <section class="card settings-card">
          <div class="settings-card-head"><h2>启动与后台</h2></div>
          <div class="settings-card-body">
            <div class="setting-row full">
              <div><span class="setting-title">登录后自动启动</span></div>
              <span class="switch on"></span>
            </div>
            <div class="status-line"><span class="dot good"></span>系统托盘可用</div>
          </div>
        </section>
      </div>

      <div class="spacer"></div>
      <div class="save-bar">
        <span class="save-state"><span class="dot good"></span>所有设置已保存</span>
        <div class="save-actions"><button class="btn">重置</button><button class="btn primary" disabled>保存更改</button></div>
      </div>
    </div>
  </div>`;

/* ---------- mobile helpers ----------- */
function mobileStatusBar() {
  return `<div class="statusbar"><span>9:41</span><span class="right"><span class="signal"><i></i><i></i><i></i><i></i></span><span>5G</span><span>100%</span></span></div>`;
}

function mobileTabbar(active) {
  const tabs = [
    ['overview', '总览', 'overview'],
    ['content', '内容', 'content'],
    ['devices', '设备', 'devices'],
    ['settings', '设置', 'settings'],
  ];
  return `<nav class="tabbar">${tabs.map(([key, label, ic]) => `<div class="tabbar-item ${key === active ? 'active' : ''}"><span class="tab-icon">${icon(ic, 23)}</span>${label}</div>`).join('')}</nav>`;
}

function mobilePage(body) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="./mock.css"></head><body class="mobile-body">
  <div class="mobile-shell">${mobileStatusBar()}<div class="mobile-scroll">${body}</div>${mobileTabbar(body.includes('mobile-settings') ? 'settings' : 'devices')}</div>
</body></html>`;
}

const mobileDevices = `<div class="mobile-devices">
  <div class="mobile-head">
    <div><div class="eyebrow"><span class="eyebrow-mark"></span>DEVICES · 设备</div><h1>设备</h1></div>
    <div class="mobile-actions"><span class="icon-button">${icon('scan', 21)}</span></div>
  </div>

  <section class="mobile-card local-mobile">
    <div class="local-mobile-head">
      <span class="device-glyph">${icon('phone', 21)}</span>
      <div><div class="device-name">OnePlus GM1910</div><div class="device-meta">Android · OnePlus</div></div>
      <span class="qr-button icon-button">${icon('qr', 18)}</span>
    </div>
    <div class="local-mobile-status"><span class="dot accent"></span><span class="status-label">本机运行中</span><span class="status-hint">已就绪，无需联网</span></div>
    <div class="device-id-line"><span class="label">设备 ID</span><span class="id">252bc09d6893fa1d4c303934bcc8b026</span></div>
  </section>

  <section class="mobile-card mobile-section">
    <header class="mobile-card-head"><h2>设备列表 <span class="count-tag">1</span></h2><span class="link-btn">隐藏离线</span></header>
    <ul class="mobile-rows">
      <li class="mobile-row"><span class="device-glyph">${icon('monitor', 18)}</span><div class="device-main"><div class="device-name">MacBookPro</div><div class="device-meta">macOS · 78a3bde3…</div></div><div class="row-end"><span class="state"><span class="dot faint"></span>离线</span><span class="round-btn sm ghost">${icon('chevronRight', 15)}</span></div></li>
    </ul>
  </section>

  <section class="mobile-card mobile-section">
    <header class="mobile-card-head"><h2>附近设备 <span class="count-tag">2</span></h2><button class="btn sm">重新扫描</button></header>
    <ul class="mobile-rows">
      <li class="mobile-row"><span class="device-glyph">${icon('phone', 18)}</span><div class="device-main"><div class="device-name">Pixel 9</div><div class="device-meta">Android · cccccccc…</div></div><div class="row-end"><button class="btn primary sm pair-btn">配对</button></div></li>
      <li class="mobile-row"><span class="device-glyph">${icon('phone', 18)}</span><div class="device-main"><div class="device-name">客厅手机</div><div class="device-meta">Android · eeeeeeee…</div></div><div class="row-end"><span class="chip good">已配对</span></div></li>
    </ul>
  </section>

  <section class="mobile-card mobile-section">
    <div class="mobile-server-row"><div class="server-main"><span class="device-glyph">${icon('globe', 18)}</span><div class="server-text"><div class="server-title">服务器连接 <span class="dot good"></span><span class="state on">已连接</span></div><div class="server-meta">远程接入已开启 · 2 台设备</div></div></div><button class="btn sm">设置</button></div>
  </section>
</div>`;

const mobileSettings = `<div class="mobile-settings">
  <div class="mobile-head">
    <div><div class="eyebrow"><span class="eyebrow-mark"></span>SETTINGS · 设置</div><h1>设置</h1></div>
  </div>

  <div class="mobile-group">
    <div class="mobile-group-label">本机与连接</div>
    <div class="mobile-menu">
      <div class="mobile-menu-row"><span class="mobile-menu-icon">${icon('phone', 19)}</span><div class="mobile-menu-main"><div class="mobile-menu-title">这台手机</div><div class="mobile-menu-summary">OnePlus GM1910</div></div><span class="mobile-menu-chevron">${icon('chevronRight', 17)}</span></div>
      <div class="mobile-menu-row"><span class="mobile-menu-icon moss">${icon('sync', 19)}</span><div class="mobile-menu-main"><div class="mobile-menu-title">同步与局域网</div></div><span class="mobile-menu-extra"><span class="mobile-menu-status">同步中</span></span><span class="mobile-menu-chevron">${icon('chevronRight', 17)}</span></div>
      <div class="mobile-menu-row"><span class="mobile-menu-icon gold">${icon('bolt', 19)}</span><div class="mobile-menu-main"><div class="mobile-menu-title">后台运行</div></div><span class="mobile-menu-extra"><span class="mobile-menu-status warn">可能休眠</span></span><span class="mobile-menu-chevron">${icon('chevronRight', 17)}</span></div>
    </div>
  </div>

  <div class="mobile-group">
    <div class="mobile-group-label">内容与权限</div>
    <div class="mobile-menu">
      <div class="mobile-menu-row"><span class="mobile-menu-icon">${icon('folder', 19)}</span><div class="mobile-menu-main"><div class="mobile-menu-title">文件与剪贴板</div><div class="mobile-menu-summary">同时接收 3 个文件</div></div><span class="mobile-menu-chevron">${icon('chevronRight', 17)}</span></div>
      <div class="mobile-menu-row"><span class="mobile-menu-icon moss">${icon('shield', 19)}</span><div class="mobile-menu-main"><div class="mobile-menu-title">同步权限</div><div class="mobile-menu-summary">发送 7/7 · 接收 7/7</div></div><span class="mobile-menu-chevron">${icon('chevronRight', 17)}</span></div>
      <div class="mobile-menu-row"><span class="mobile-menu-icon gold">${icon('bell', 19)}</span><div class="mobile-menu-main"><div class="mobile-menu-title">通知同步</div></div><span class="mobile-menu-extra"><span class="mobile-menu-status muted">未开启</span></span><span class="mobile-menu-chevron">${icon('chevronRight', 17)}</span></div>
    </div>
  </div>

  <div class="mobile-group">
    <div class="mobile-group-label">其他</div>
    <div class="mobile-menu">
      <div class="mobile-menu-row"><span class="mobile-menu-icon blue">${icon('palette', 19)}</span><div class="mobile-menu-main"><div class="mobile-menu-title">外观与语言</div><div class="mobile-menu-summary">晨光 · 简体中文</div></div><span class="mobile-menu-chevron">${icon('chevronRight', 17)}</span></div>
      <div class="mobile-menu-row"><span class="mobile-menu-icon">${icon('info', 19)}</span><div class="mobile-menu-main"><div class="mobile-menu-title">关于 Necto</div></div><span class="mobile-menu-chevron">${icon('chevronRight', 17)}</span></div>
    </div>
  </div>
</div>`;

const files = {
  'desktop-devices.html': desktopPage({ active: 'devices', content: devicesContent }),
  'desktop-settings-files.html': desktopPage({ active: 'settings', content: filesSettingsContent }),
  'mobile-devices.html': mobilePage(mobileDevices),
  'mobile-settings.html': mobilePage(mobileSettings),
};

for (const [name, html] of Object.entries(files)) writeFileSync(path.join(root, name), html);

function shot(name, width, height, scale = 2) {
  const file = path.join(root, name);
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--hide-scrollbars',
    `--force-device-scale-factor=${scale}`,
    `--window-size=${width},${height}`,
    `--screenshot=${file}`,
    path.join(root, name.replace('.png', '.html')),
  ];
  execFileSync(chrome, args, { stdio: 'ignore' });
}

shot('desktop-devices.png', 1440, 820);
shot('desktop-settings-files.png', 1440, 820);
shot('mobile-devices.png', 390, 844);
shot('mobile-settings.png', 390, 844);
