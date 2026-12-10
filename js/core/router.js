/**
 * router.js — hash 路由（按页懒加载 + 权限守卫 + 生命周期）
 */

import { findRoute, HOME_PATH } from './routes.js?v=1.0.17';
import { store } from './store.js?v=1.0.17';
import { can } from './guard.js?v=1.0.17';
import { h, clear } from './utils.js?v=1.0.17';
import { dateTime } from './format.js?v=1.0.17';

let current = null;      // { route, mod, bodyEl }
let unmounting = false;

const $root = () => document.getElementById('page-root');
const $status = () => document.getElementById('sb-status');
const $dot = () => document.getElementById('sb-dot');
const $refresh = () => document.getElementById('sb-refresh');

export function setStatus(text, kind = 'ok') {
  const s = $status();
  const d = $dot();
  if (s) s.textContent = text;
  if (d) d.className = 'statusbar__dot' + (kind === 'busy' ? ' is-busy' : kind === 'error' ? ' is-error' : '');
}

export function markRefreshed() {
  store.setRefreshTime(new Date());
  const el = $refresh();
  if (el) el.textContent = '最后刷新 ' + dateTime(new Date()).slice(11);
}

function showLoading(on) {
  const bar = document.getElementById('loading-bar');
  if (bar) bar.hidden = !on;
}

export function parseHash() {
  const raw = (location.hash || '').replace(/^#/, '');
  const [pathPart, queryPart = ''] = raw.split('?');
  const path = pathPart || HOME_PATH;
  const query = Object.fromEntries(new URLSearchParams(queryPart));
  return { path, query, raw };
}

/** 导航 */
export function navigate(path, { replace = false, query = null } = {}) {
  let hash = '#' + path;
  if (query && Object.keys(query).length) {
    hash += '?' + new URLSearchParams(query).toString();
  }
  if (location.hash === hash) {
    render();
    return;
  }
  if (replace) {
    history.replaceState(null, '', hash);
    render();
  } else {
    location.hash = hash;
  }
}

/** 重新渲染当前页 */
export function refresh() {
  render();
}

function buildBreadcrumb(route) {
  const parts = route.breadcrumb || [route.title];
  const nodes = [];
  parts.forEach((t, i) => {
    if (i > 0) nodes.push(h('span', { class: 'page-breadcrumb__sep' }, '/'));
    nodes.push(h('span', { class: i === parts.length - 1 ? 'page-breadcrumb__cur' : '' }, t));
  });
  return h('div', { class: 'page-breadcrumb' }, nodes);
}

function render403(bodyEl, route) {
  bodyEl.appendChild(h('div', { class: 'forbidden' },
    h('div', { class: 'forbidden__code' }, '403'),
    h('div', { class: 'forbidden__title' }, '当前角色无访问权限'),
    h('div', { class: 'forbidden__desc' },
      `页面「${route.title}」需要权限点 `,
      h('code', {}, route.perm),
      `。当前登录角色为「${store.get('role')?.role_name || '未登录'}」，可在右上角切换角色后再试。`),
    h('div', { class: 'flex gap-2 mt-3' },
      h('button', { class: 'btn', on: { click: () => navigate(HOME_PATH) } }, '返回工作台'),
      h('button', { class: 'btn btn--primary', on: { click: () => openRoleSwitch() } }, '切换角色'),
    ),
  ));
}

async function openRoleSwitch() {
  const { showRolePicker } = await import('../ui/roleSwitch.js?v=1.0.17');
  showRolePicker();
}

export async function render() {
  if (unmounting) return;
  const { path, query } = parseHash();
  const route = findRoute(path);

  // 未登录 → 登录页
  if (!store.get('user') && path !== '/login') {
    navigate('/login', { replace: true });
    return;
  }

  const expected = route ? '#' + path : '#/404';

  // 卸载上一页
  if (current?.mod?.unmount) {
    try { current.mod.unmount(); } catch (e) { console.error('[router] unmount 失败', e); }
  }
  current = null;
  clear($root());

  if (!route) {
    renderNotFound($root(), path);
    setStatus('页面不存在', 'error');
    return;
  }

  document.title = `${route.title} · 3C 成品仓 WMS`;
  window.__WMS_CURRENT_PATH__ = path;

  // 登录页 / PDA 页：不套外壳头
  const isBare = path === '/login';
  const isPda = route.group === 'pda';

  // 登录页把侧边栏也收起来，否则会出现"左边一列菜单点不动"的尴尬
  document.body.dataset.bare = isBare ? '1' : '0';

  let bodyEl;
  let pageEl;

  if (isBare) {
    pageEl = h('div', { class: 'login-wrap' });
    bodyEl = pageEl;
    $root().appendChild(pageEl);
  } else if (isPda) {
    pageEl = h('div', { class: 'pda-root' });
    bodyEl = pageEl;
    $root().appendChild(pageEl);
  } else {
    bodyEl = h('div', { class: 'page-body' });
    pageEl = h('section', { class: 'page' }, buildBreadcrumb(route), bodyEl);
    $root().appendChild(pageEl);
  }

  // 权限守卫
  if (!isBare && route.perm && !can(route.perm)) {
    render403(bodyEl, route);
    setStatus('无访问权限', 'error');
    updateActiveMenu(path);
    return;
  }

  setStatus('加载中…', 'busy');
  showLoading(true);

  let mod = null;
  if (route.load) {
    try {
      mod = await route.load();
      mod = mod?.default || mod;
    } catch (e) {
      if (!/Failed to fetch|Cannot find module|404/i.test(String(e && e.message))) {
        console.error(`[router] 页面模块加载失败：${path}`, e);
      }
      mod = null;
    }
  }

  showLoading(false);

  if (!mod || typeof mod.mount !== 'function') {
    const { renderPlaceholder } = await import('../ui/placeholder.js?v=1.0.17');
    renderPlaceholder(bodyEl, route);
    setStatus('页面建设中');
  } else {
    try {
      await mod.mount(bodyEl, {
        route,
        path,
        query,
        navigate,
        refresh,
      });
      setStatus('就绪');
      markRefreshed();
    } catch (e) {
      console.error('[router] 页面挂载失败', e);
      bodyEl.appendChild(h('div', { class: 'alert-box alert-box--danger', style: { margin: '16px' } },
        h('div', {},
          h('div', { style: { fontWeight: 600 } }, '页面渲染出错'),
          h('div', { style: { fontFamily: 'var(--font-mono)', fontSize: '11px', marginTop: '4px' } }, String(e && e.message || e)),
          h('div', { style: { fontSize: '11px', marginTop: '4px', opacity: .8 } }, '打开浏览器控制台可查看完整堆栈'),
        )));
      setStatus('渲染出错', 'error');
    }
  }

  current = { route, mod, bodyEl };
  updateActiveMenu(path);
  updatePermHint();
}

function renderNotFound(rootEl, path) {
  rootEl.appendChild(h('div', { class: 'forbidden' },
    h('div', { class: 'forbidden__code' }, '404'),
    h('div', { class: 'forbidden__title' }, '页面不存在'),
    h('div', { class: 'forbidden__desc' }, `路径 ${path} 未在菜单中定义。`),
    h('button', { class: 'btn btn--primary mt-3', on: { click: () => navigate(HOME_PATH) } }, '返回工作台'),
  ));
}

function updateActiveMenu(path) {
  document.querySelectorAll('.menu-item').forEach(el => {
    el.classList.toggle('is-active', el.dataset.path === path);
  });
  const active = document.querySelector(`.menu-item[data-path="${path}"]`);
  if (active) {
    active.scrollIntoView({ block: 'nearest' });
  }
  window.dispatchEvent(new CustomEvent('wms:route-change', { detail: { path } }));
}

function updatePermHint() {
  const el = document.getElementById('sb-user');
  const u = store.get('user');
  const r = store.get('role');
  const perms = store.get('perms') || [];
  // 主管角色是通配符 '*'，直接显示「1 个权限点」会让人以为权限被砍了
  const permText = perms.includes('*') ? '全部权限' : `${perms.length} 个权限点`;
  if (el) el.textContent = u ? `${u.user_name} · ${r ? r.role_name : ''} · ${permText}` : '未登录';
}

export function startRouter() {
  window.addEventListener('hashchange', () => { render(); });
  if (!location.hash) {
    location.replace('#' + (store.get('user') ? HOME_PATH : '/login'));
  }
  return render();
}

export const getCurrentRoute = () => current?.route || null;
