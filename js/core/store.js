/**
 * store.js — 轻量全局状态 + localStorage 持久化
 * 只放跨页面共享的应用级状态；业务数据一律实时查 DataStore，不在此缓存。
 */

const PREFIX = 'wms:';

export const persist = {
  get(key, def = null) {
    try {
      const raw = localStorage.getItem(PREFIX + key);
      if (raw === null) return def;
      return JSON.parse(raw);
    } catch {
      return def;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(PREFIX + key, JSON.stringify(value));
    } catch (e) {
      console.warn('[store] 写入 localStorage 失败', e);
    }
  },
  del(key) {
    try { localStorage.removeItem(PREFIX + key); } catch { /* noop */ }
  },
};

const session = {
  get(key, def = null) {
    try {
      const raw = sessionStorage.getItem(PREFIX + key);
      return raw === null ? def : JSON.parse(raw);
    } catch { return def; }
  },
  set(key, value) {
    try { sessionStorage.setItem(PREFIX + key, JSON.stringify(value)); } catch { /* noop */ }
  },
  del(key) {
    try { sessionStorage.removeItem(PREFIX + key); } catch { /* noop */ }
  },
};
export { session };

/** 应用级状态（内存） */
const state = {
  user: null,           // 当前用户对象
  role: null,           // 当前角色对象
  perms: [],            // 权限点数组
  sidebarCollapsed: persist.get('sidebarCollapsed', false),
  viewMode: persist.get('viewMode', 'desktop'), // desktop | pda
  dataVersion: persist.get('dataVersion', 0),
  lastRefresh: null,
};

const subs = new Set();

export const store = {
  get(key) { return state[key]; },
  all() { return state; },
  set(patch) {
    Object.assign(state, patch);
    for (const fn of subs) {
      try { fn(state, patch); } catch (e) { console.error(e); }
    }
  },
  subscribe(fn) {
    subs.add(fn);
    return () => subs.delete(fn);
  },
  bumpDataVersion() {
    state.dataVersion += 1;
    persist.set('dataVersion', state.dataVersion);
  },
  setSidebar(collapsed) {
    state.sidebarCollapsed = collapsed;
    persist.set('sidebarCollapsed', collapsed);
    document.body.dataset.sidebar = collapsed ? 'collapsed' : 'expanded';
  },
  setViewMode(mode) {
    state.viewMode = mode;
    persist.set('viewMode', mode);
    document.body.dataset.view = mode;
  },
  setRefreshTime(t) {
    state.lastRefresh = t || new Date();
  },
};

document.body.dataset.sidebar = state.sidebarCollapsed ? 'collapsed' : 'expanded';
document.body.dataset.view = state.viewMode;
