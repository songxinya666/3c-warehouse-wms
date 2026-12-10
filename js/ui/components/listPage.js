/**
 * listPage.js — 列表页骨架（页头 / 筛选 / 工具栏 / 表格 / 分页 / 底部操作区）
 * 30 多个作业页与查询页都基于它，保证交互一致。
 */

import { h, clear, debounce } from '../../core/utils.js?v=1.0.17';
import { dataTable, renderPager } from './table.js?v=1.0.17';
import { filterPanel } from './filterPanel.js?v=1.0.17';
import { can } from '../../core/guard.js?v=1.0.17';
import { on } from '../../core/eventBus.js?v=1.0.17';
import { downloadText } from '../../core/utils.js?v=1.0.17';
import { dateTime } from '../../core/format.js?v=1.0.17';

/**
 * @param {HTMLElement} host
 * @param {object} cfg
 *  title, desc
 *  filters: []              filterPanel 配置
 *  columns: []              列定义
 *  fetchAll(filters) => Promise<Row[]>
 *  rowKey, selectable, defaultSort:{field,dir}, empty
 *  primaryActions: [{text, type, perm, onClick(ctx), disabled(ctx), title}]
 *  toolbarActions: [{...}]  工具栏右侧
 *  rowClass(row), onRowClick(row)
 *  hint(ctx) => string      底部提示
 *  headExtra: Node
 */
export function createListPage(host, cfg) {
  const state = {
    filters: {},
    page: 1,
    pageSize: cfg.pageSize || 20,
    sortField: cfg.defaultSort?.field || '',
    sortDir: cfg.defaultSort?.dir || 'asc',
    selected: new Set(),
    rows: [],
    total: 0,
    loading: true,
  };

  /* ---------------- 页头 ---------------- */
  const head = h('div', { class: 'page-head' },
    h('div', { class: 'page-head__title' }, cfg.title),
    cfg.desc ? h('div', { class: 'page-head__desc' }, cfg.desc) : null,
    h('div', { class: 'page-head__right' }, cfg.headExtra || null),
  );

  /* ---------------- 筛选 ---------------- */
  let fp = null;
  if (cfg.filters && cfg.filters.length) {
    fp = filterPanel({
      fields: cfg.filters,
      values: cfg.filterValues || {},
      onChange: v => {
        state.filters = v;
        state.page = 1;
        state.selected.clear();
        load();
      },
    });
    state.filters = fp.getValues();
  }

  /* ---------------- 工具栏 ---------------- */
  const toolbarLeft = h('div', { class: 'toolbar__left' });
  const toolbarRight = h('div', { class: 'toolbar__right' });
  const toolbar = h('div', { class: 'toolbar' }, toolbarLeft, toolbarRight);

  const refreshBtn = h('button', { class: 'btn btn--sm' }, '刷新');
  refreshBtn.addEventListener('click', () => load({ silent: false }));
  toolbarRight.appendChild(refreshBtn);

  if (cfg.exportable !== false) {
    const expBtn = h('button', { class: 'btn btn--sm' }, '导出当前结果');
    expBtn.addEventListener('click', () => exportCsv());
    toolbarRight.appendChild(expBtn);
  }

  /* ---------------- 表格 ---------------- */
  const tbl = dataTable({
    columns: buildColumns(),
    rows: [],
    rowKey: cfg.rowKey || 'id',
    selectable: cfg.selectable || 'none',
    selected: state.selected,
    page: 1,
    pageSize: state.pageSize,
    sortField: state.sortField,
    sortDir: state.sortDir,
    empty: cfg.empty || {},
    loading: true,
    rowClass: cfg.rowClass,
    onRowClick: cfg.onRowClick ? row => cfg.onRowClick(row, pageCtx()) : null,
    onSort: (field, dir) => {
      state.sortField = field;
      state.sortDir = dir;
      state.page = 1;
      renderRows();
    },
    onSelectChange: () => {
      renderFooter();
      renderToolbarLeft();
    },
  });

  const bodyWrap = h('div', { class: 'body-wrap' }, tbl.el);
  const pagerHost = h('div', {});
  bodyWrap.appendChild(pagerHost);

  /* ---------------- 底部操作区 ---------------- */
  const footerLeft = h('div', { class: 'toolbar__left' });
  const footerHint = h('div', { class: 'footer-bar__hint' });
  const footerRight = h('div', { class: 'footer-bar__right' });
  const footer = h('div', { class: 'footer-bar' }, footerLeft, footerHint, footerRight);

  /* ---------------- 组装 ---------------- */
  const page = h('div', { class: 'page-frag', style: { display: 'contents' } });
  host.appendChild(head);
  if (fp) host.appendChild(fp.el);
  host.appendChild(toolbar);
  host.appendChild(bodyWrap);
  host.appendChild(footer);

  /* ---------------- 列构建 ---------------- */
  function buildColumns() {
    return (cfg.columns || []).map(c => ({ ...c }));
  }

  /* ---------------- 数据加载 ---------------- */
  let loadToken = 0;
  async function load({ silent = true } = {}) {
    const token = ++loadToken;
    if (!silent) {
      state.loading = true;
      tbl.update({ loading: true });
    }
    try {
      const rows = await cfg.fetchAll({ ...state.filters }, pageCtx());
      if (token !== loadToken) return;
      state.rows = Array.isArray(rows) ? rows : (rows?.rows || []);
      state.total = state.rows.length;
      state.loading = false;
      renderRows();
    } catch (e) {
      if (token !== loadToken) return;
      console.error('[listPage] 数据加载失败', e);
      state.rows = [];
      state.total = 0;
      state.loading = false;
      tbl.update({ rows: [], loading: false, empty: { title: '数据加载失败', hint: String(e && e.message || e) } });
      renderFooter();
    }
  }

  function sortRows(rows) {
    if (!state.sortField) return rows;
    const f = state.sortField;
    const sign = state.sortDir === 'desc' ? -1 : 1;
    return [...rows].sort((a, b) => {
      const va = a[f], vb = b[f];
      if (va === vb) return 0;
      if (va === null || va === undefined) return 1;
      if (vb === null || vb === undefined) return -1;
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * sign;
      return String(va).localeCompare(String(vb), 'zh-CN') * sign;
    });
  }

  function renderRows() {
    const sorted = sortRows(state.rows);
    state.total = sorted.length;
    const maxPage = Math.max(1, Math.ceil(sorted.length / state.pageSize));
    if (state.page > maxPage) state.page = maxPage;
    tbl.update({
      rows: sorted,
      page: state.page,
      pageSize: state.pageSize,
      sortField: state.sortField,
      sortDir: state.sortDir,
      loading: false,
      selected: state.selected,
      empty: cfg.empty || {},
    });
    clear(pagerHost);
    pagerHost.appendChild(renderPager({
      total: sorted.length,
      page: state.page,
      pageSize: state.pageSize,
      onPage: p => { state.page = p; renderRows(); },
      onSize: s => { state.pageSize = s; state.page = 1; renderRows(); },
    }));
    renderFooter();
    renderToolbarLeft();
  }

  /* ---------------- 按钮渲染 ---------------- */
  function btnNode(def) {
    const allowed = !def.perm || can(def.perm);
    const disabledByFn = typeof def.disabled === 'function' ? def.disabled(pageCtx()) : !!def.disabled;
    const b = h('button', {
      class: `btn ${def.type === 'primary' ? 'btn--primary' : def.type === 'danger' ? 'btn--danger' : def.type === 'success' ? 'btn--success' : ''} ${def.size === 'sm' ? 'btn--sm' : ''}`,
      disabled: !allowed || disabledByFn,
      title: !allowed ? '当前角色无此权限' : (def.title || (disabledByFn ? (def.disabledTitle || '当前不可操作') : '')),
    }, def.text);
    if (allowed && !disabledByFn) {
      b.addEventListener('click', () => def.onClick(pageCtx()));
    }
    return b;
  }

  function renderFooter() {
    clear(footerLeft);
    const acts = typeof cfg.primaryActions === 'function' ? cfg.primaryActions(pageCtx()) : (cfg.primaryActions || []);
    if (!acts.length) {
      footerLeft.appendChild(h('div', { class: 't-xs t-muted' }, '本页暂无操作按钮'));
    }
    acts.forEach(a => footerLeft.appendChild(btnNode(a)));

    const n = state.selected.size;
    if (n > 0) {
      footerHint.innerHTML = `已选 <b>${n}</b> 条记录`;
    } else if (cfg.hint) {
      footerHint.textContent = cfg.hint(pageCtx()) || '';
    } else {
      footerHint.textContent = '';
    }

    clear(footerRight);
    const rightActs = typeof cfg.footerActions === 'function' ? cfg.footerActions(pageCtx()) : (cfg.footerActions || []);
    rightActs.forEach(a => footerRight.appendChild(btnNode(a)));
  }

  function renderToolbarLeft() {
    clear(toolbarLeft);
    const n = state.selected.size;
    if (n > 0) {
      toolbarLeft.appendChild(h('div', { class: 'toolbar__info' }, `已勾选 ${n} 条`));
      const clr = h('button', { class: 'btn btn--sm' }, '取消勾选');
      clr.addEventListener('click', () => { state.selected.clear(); tbl.update({ selected: state.selected }); renderFooter(); renderToolbarLeft(); });
      toolbarLeft.appendChild(clr);
    }
    const acts = typeof cfg.toolbarActions === 'function' ? cfg.toolbarActions(pageCtx()) : (cfg.toolbarActions || []);
    acts.forEach(a => toolbarLeft.appendChild(btnNode(a)));
    if (!toolbarLeft.childNodes.length) {
      toolbarLeft.appendChild(h('div', { class: 'toolbar__info' }, cfg.toolbarInfo ? cfg.toolbarInfo(pageCtx()) : ''));
    }
    const info = toolbarRight.querySelector('.js-info');
    if (info) info.textContent = '';
  }

  /* ---------------- 导出 ---------------- */
  function exportCsv() {
    const cols = cfg.exportColumns || (cfg.columns || []).filter(c => c.exportable !== false && c.key);
    const header = cols.map(c => c.title || c.key);
    const lines = [header.join(',')];
    for (const row of state.rows) {
      lines.push(cols.map(c => {
        let v = c.exportValue ? c.exportValue(row) : row[c.key];
        if (v === null || v === undefined) v = '';
        v = String(v).replace(/"/g, '""');
        return /[",\n]/.test(v) ? `"${v}"` : v;
      }).join(','));
    }
    const name = `${cfg.title}_${dateTime(new Date()).replace(/[-: ]/g, '')}.csv`;
    downloadText(name, lines.join('\r\n'), 'text/csv;charset=utf-8');
    import('./toast.js?v=1.0.17').then(t => t.ok(`已导出 ${state.rows.length} 行`));
  }

  /* ---------------- 对外 ctx ---------------- */
  function pageCtx() {
    return {
      state,
      filters: state.filters,
      rows: state.rows,
      selected: state.selected,
      selection: Array.from(state.selected),
      refresh: () => load({ silent: false }),
      reload: () => load({ silent: true }),
      setFilters: v => { if (fp) { fp.setValues(v); state.filters = fp.getValues(); } load({ silent: false }); },
      resetFilters: () => { if (fp) fp.reset(); },
      table: tbl,
      cfg,
      host,
    };
  }

  /* ---------------- 自动刷新 ---------------- */
  const autoReload = debounce(() => load({ silent: true }), 350);
  const offs = [];
  if (cfg.autoRefresh !== false) {
    offs.push(on('inventory:changed', autoReload));
    offs.push(on('doc:changed', autoReload));
  }

  renderFooter();
  renderToolbarLeft();
  load({ silent: false });

  return {
    ctx: pageCtx(),
    refresh: () => load({ silent: false }),
    reload: () => load({ silent: true }),
    destroy() {
      offs.forEach(fn => fn());
      autoReload.cancel();
    },
  };
}
