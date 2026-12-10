/**
 * shell.js — 应用外壳：左侧树状菜单、顶部交互、待办红点
 */

import { MENU } from '../core/routes.js?v=1.0.17';
import { can } from '../core/guard.js?v=1.0.17';
import { store, persist } from '../core/store.js?v=1.0.17';
import { h, clear, isTypingTarget } from '../core/utils.js?v=1.0.17';
import { navigate, render as rerender, setStatus } from '../core/router.js?v=1.0.17';

const ICONS = {
  home: '<path d="M2 7l6-4.4L14 7v6.2a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7z" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linejoin="round"/>',
  box: '<path d="M8 2l5.4 3v6L8 14l-5.4-3V5L8 2z" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linejoin="round"/><path d="M2.6 5L8 8l5.4-3M8 8v6" stroke="currentColor" stroke-width="1.4" fill="none"/>',
  in: '<path d="M9 3h3.2A1.8 1.8 0 0 1 14 4.8v6.4A1.8 1.8 0 0 1 12.2 13H9" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round"/><path d="M2.5 8h7M7 5.4L9.6 8 7 10.6" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
  out: '<path d="M7 3H3.8A1.8 1.8 0 0 0 2 4.8v6.4A1.8 1.8 0 0 0 3.8 13H7" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round"/><path d="M6.4 8h7M11 5.4L13.5 8 11 10.6" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
  stack: '<rect x="2.2" y="2.6" width="11.6" height="3.2" rx="1" stroke="currentColor" stroke-width="1.4" fill="none"/><rect x="2.2" y="6.8" width="11.6" height="3.2" rx="1" stroke="currentColor" stroke-width="1.4" fill="none"/><rect x="2.2" y="11" width="11.6" height="2.6" rx="1" stroke="currentColor" stroke-width="1.4" fill="none"/>',
  alert: '<path d="M8 2.4l6 11H2l6-11z" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linejoin="round"/><path d="M8 6.4v3.2M8 11.4v.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
  chart: '<path d="M2 13V3M2 13h12" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><rect x="4.4" y="8.4" width="2.2" height="4.2" fill="currentColor"/><rect x="8" y="5.6" width="2.2" height="7" fill="currentColor"/><rect x="11.6" y="7" width="2.2" height="5.6" fill="currentColor"/>',
  gear: '<circle cx="8" cy="8" r="2.2" stroke="currentColor" stroke-width="1.4" fill="none"/><path d="M8 1.6v1.8M8 12.6v1.8M1.6 8h1.8M12.6 8h1.8M3.5 3.5l1.3 1.3M11.2 11.2l1.3 1.3M12.5 3.5l-1.3 1.3M4.8 11.2l-1.3 1.3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
};

const icon = name => h('span', {
  class: 'menu-group__icon',
  html: `<svg viewBox="0 0 16 16" width="15" height="15">${ICONS[name] || ICONS.box}</svg>`,
});

const arrow = () => h('span', {
  class: 'menu-group__arrow',
  html: '<svg viewBox="0 0 12 12" width="9" height="9"><path d="M4.5 2.5L8 6l-3.5 3.5" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>',
});

let todoCounts = {};

export function setTodoCounts(counts) {
  todoCounts = counts || {};
  updateBadges();
}

function visibleItems(group) {
  return group.items.filter(it => !it.perm || can(it.perm));
}

export function renderMenu() {
  const nav = document.getElementById('app-menu');
  if (!nav) return;
  clear(nav);

  const openGroups = persist.get('openGroups', ['dashboard', 'base']);
  const currentPath = window.__WMS_CURRENT_PATH__ || '/dashboard';

  for (const group of MENU) {
    const items = visibleItems(group);
    if (!items.length) continue;

    const isCurrentGroup = items.some(it => it.path === currentPath);
    const isOpen = isCurrentGroup || openGroups.includes(group.key);

    const head = h('button', { class: 'menu-group__head' + (isOpen ? ' is-open' : ''), title: group.name },
      icon(group.icon),
      h('span', { class: 'menu-group__label' }, group.name),
      badgeFor(group.key),
      arrow(),
    );
    const itemsBox = h('div', { class: 'menu-items' });
    for (const it of items) {
      const mi = h('a', {
        class: 'menu-item' + (it.path === currentPath ? ' is-active' : ''),
        href: '#' + it.path,
        dataset: { path: it.path },
        title: it.title,
      },
      h('span', { class: 'menu-item__label' }, it.short || it.title),
      itemBadge(it.path));
      itemsBox.appendChild(mi);
    }

    head.addEventListener('click', () => {
      /* 折叠成图标条时，点图标 = 展开侧栏并打开这一组；
         只靠悬停弹子菜单的话，很多人不知道要点哪儿 */
      if (document.body.dataset.sidebar === 'collapsed' && !window.matchMedia('(max-width: 900px)').matches) {
        store.setSidebar(false);
        head.classList.add('is-open');
        const list = persist.get('openGroups', []);
        persist.set('openGroups', Array.from(new Set([...list, group.key])));
        return;
      }
      const opened = itemsBox.style.display === 'block' || head.classList.contains('is-open');
      head.classList.toggle('is-open', !opened);
      itemsBox.style.display = opened ? 'none' : 'block';
      const list = persist.get('openGroups', []);
      const next = opened ? list.filter(k => k !== group.key) : Array.from(new Set([...list, group.key]));
      persist.set('openGroups', next);
    });

    const box = h('div', { class: 'menu-group' }, head, itemsBox);
    nav.appendChild(box);
  }

  // 非手风琴模式下需保证被 JS 显式关闭的组保持关闭
  updateBadges();
}

function badgeFor(groupKey) {
  const map = { outbound: null, inbound: null, exception: 'exceptionOpen' };
  const key = map[groupKey];
  const n = key ? todoCounts[key] || 0 : 0;
  if (!n) return null;
  return h('span', { class: 'menu-group__badge' }, n > 99 ? '99+' : String(n));
}

function itemBadge(path) {
  const map = {
    '/inbound/arrival': 'receivingTodo',
    '/inbound/putaway': 'putawayPending',
    '/outbound/wave': 'soAllocated',
    '/outbound/picking': 'pickingPending',
    '/outbound/check': 'checkPending',
    '/outbound/ship': 'shipPending',
    '/inventory/stocktake-count': 'stocktakeCounting',
    '/exception/handle': 'exceptionOpen',
  };
  const k = map[path];
  const n = k ? todoCounts[k] || 0 : 0;
  if (!n) return null;
  return h('span', { class: 'menu-item__count' }, n > 99 ? '99+' : String(n));
}

function updateBadges() {
  // 重绘以刷新徽标
  const nav = document.getElementById('app-menu');
  if (!nav) return;
  const last = nav.dataset.todoSignature || '';
  const sig = JSON.stringify(todoCounts);
  if (sig === last) return;
  nav.dataset.todoSignature = sig;
  renderMenu();
}

/* ============================ 顶部交互 ============================ */
export function initShell() {
  /* 侧栏默认展开：折叠后只剩图标，容易误以为菜单没了。
     折叠只在本次会话内生效，刷新后回到展开态。 */
  document.body.dataset.sidebar = 'expanded';
  document.body.dataset.view = store.get('viewMode');

  /* 窄屏：侧栏收进抽屉，点顶部 ☰ 展开 */
  const isNarrow = () => window.matchMedia('(max-width: 900px)').matches;
  const setDrawer = open => { document.body.dataset.drawer = open ? 'open' : ''; };
  if (!document.querySelector('.sidebar-scrim')) {
    const scrim = h('div', { class: 'sidebar-scrim' });
    document.body.appendChild(scrim);
    scrim.addEventListener('click', () => setDrawer(false));
    window.addEventListener('hashchange', () => setDrawer(false));
    window.addEventListener('resize', () => { if (!isNarrow()) setDrawer(false); });
    document.addEventListener('click', e => {
      if (isNarrow() && e.target.closest('#app-menu a, #app-menu button')) setDrawer(false);
    });
  }

  document.getElementById('btn-sidebar-toggle')?.addEventListener('click', () => {
    if (isNarrow()) {
      setDrawer(document.body.dataset.drawer !== 'open');
      return;
    }
    const next = !(document.body.dataset.sidebar === 'collapsed');
    store.setSidebar(next);
  });
  const toggleBtn = document.getElementById('btn-sidebar-toggle');
  if (toggleBtn) toggleBtn.title = isNarrow() ? '打开菜单' : '折叠/展开菜单';

  document.getElementById('btn-pda')?.addEventListener('click', () => {
    const isPda = location.hash.startsWith('#/pda');
    if (isPda) {
      store.setViewMode('desktop');
      document.getElementById('btn-pda')?.classList.remove('is-active');
      navigate('/dashboard');
    } else {
      store.setViewMode('pda');
      document.getElementById('btn-pda')?.classList.add('is-active');
      navigate('/pda');
    }
  });

  document.getElementById('hdr-user')?.addEventListener('click', async () => {
    const { showRolePicker } = await import('./roleSwitch.js?v=1.0.17');
    showRolePicker();
  });

  const search = document.getElementById('global-search');
  search?.addEventListener('keydown', async e => {
    if (e.key === 'Enter') {
      const kw = search.value.trim();
      if (kw) await globalSearch(kw);
    }
  });
  document.addEventListener('keydown', e => {
    if (e.key === '/' && !isTypingTarget(document.activeElement)) {
      e.preventDefault();
      search?.focus();
    }
  });

  const ver = document.getElementById('sb-version');
  if (ver) ver.textContent = `数据版本 v${store.get('dataVersion')} · 44 张表`;
}

function updateUserChip() {
  const u = store.get('user');
  const r = store.get('role');
  const nameEl = document.getElementById('hdr-username');
  const roleEl = document.getElementById('hdr-role');
  const avatar = document.getElementById('hdr-avatar');
  if (nameEl) nameEl.textContent = u ? u.user_name : '未登录';
  if (roleEl) roleEl.textContent = r ? r.role_name : '';
  if (avatar) avatar.textContent = u ? u.user_name.slice(-2, -1) || u.user_name[0] : '?';
}
export { updateUserChip };

/* ============================ 全局搜索 ============================ */
const SEARCH_TABLES = [
  ['purchase_order', 'po_no', '采购订单'],
  ['asn', 'asn_no', 'ASN 预约单'],
  ['receipt', 'receipt_no', '收货单'],
  ['putaway_task', 'putaway_no', '上架任务'],
  ['sales_order', 'order_no', '出库订单'],
  ['wave', 'wave_no', '拣货波次'],
  ['picking_task', 'picking_no', '拣货任务'],
  ['check_pack', 'check_no', '复核单'],
  ['shipment', 'shipment_no', '发运单'],
  ['move_order', 'move_no', '移库单'],
  ['adjust_order', 'adjust_no', '库存调整单'],
  ['stocktake_task', 'stocktake_no', '盘点任务'],
  ['exception_ticket', 'exception_no', '异常工单'],
];

async function globalSearch(keyword) {
  const kw = keyword.trim();
  // IMEI / 15 位数字 → 序列号追溯
  if (/^\d{15}$/.test(kw)) {
    navigate('/query/sn', { query: { sn: kw } });
    return;
  }
  if (/^[A-Za-z0-9-]{6,}$/.test(kw)) {
    const { db } = await import('../data/datastore.js?v=1.0.17');
    const { openModal } = await import('./components/modal.js?v=1.0.17');
    const results = [];
    for (const [table, key, cn] of SEARCH_TABLES) {
      try {
        const rows = await db.all(table, { where: { [key]: { like: kw } }, limit: 8 });
        for (const r of rows) results.push({ table, key, cn, no: r[key], status: r.status, extra: r.sku_code || r.supplier_name || r.customer_name || '' });
      } catch { /* 表可能为空 */ }
    }
    // SKU 也搜
    try {
      const skus = await db.all('sku', { where: { $or: [{ sku_code: { like: kw } }, { sku_name: { like: kw } }] }, limit: 8 });
      for (const s of skus) results.push({ table: 'sku', key: 'sku_code', cn: '商品档案', no: s.sku_code, status: s.status, extra: s.sku_name });
    } catch { /* ignore */ }

    const body = results.length
      ? h('div', { class: 'check-list' }, results.map(r => h('div', { class: 'check-item', style: { cursor: 'pointer' } },
        h('div', { class: 'check-item__icon t-muted', html: '<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="7" cy="7" r="4.5" stroke="currentColor" stroke-width="1.4" fill="none"/><path d="M10.5 10.5L14 14" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>' }),
        h('div', { class: 'flex-1' },
          h('div', { class: 'check-item__name' }, `${r.cn} · ${r.no}`),
          h('div', { class: 'check-item__detail' }, `${r.extra || ''} ${r.status ? '· ' + r.status : ''}`),
        ))))
      : h('div', { class: 't-sm t-muted', style: { padding: '20px', textAlign: 'center' } }, `未找到与「${kw}」匹配的记录`);

    openModal({
      title: `全局查询：${kw}`,
      sub: results.length ? `共 ${results.length} 条匹配（最多显示前 100 条）` : '',
      body,
      narrow: false,
      width: 620,
    });
    return;
  }
  setStatus('请输入至少 6 位单号或 15 位 IMEI', 'error');
  setTimeout(() => setStatus('就绪'), 1600);
}

export { rerender };
