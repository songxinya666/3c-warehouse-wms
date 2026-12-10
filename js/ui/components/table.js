/**
 * table.js — 配置化数据表格（固定表头 / 固定首列 / 固定操作列 / 排序 / 选择 / 分页）
 */

import { h, clear } from '../../core/utils.js?v=1.0.17';

/**
 * @param {object} cfg
 *  columns: [{ key, title, width, align, sortable, fixed:'left'|'right', render(row,i), className }]
 *  rows, rowKey, selectable:'none'|'single'|'multi', selected:Set, page, pageSize
 *  sortField, sortDir, onSort(field,dir), onRowClick(row), onSelectChange(keys)
 *  empty: { title, hint }, loading
 */
export function dataTable(initialCfg = {}) {
  const state = {
    columns: [],
    rows: [],
    rowKey: 'id',
    selectable: 'none',
    selected: new Set(),
    page: 1,
    pageSize: 20,
    sortField: '',
    sortDir: 'asc',
    empty: {},
    showIndex: true,
    loading: false,
    onSort: null,
    onRowClick: null,
    onSelectChange: null,
    rowClass: null,
  };
  Object.assign(state, initialCfg);

  const wrap = h('div', { class: 'table-scroll' });
  const table = h('table', { class: 'dt' });
  wrap.appendChild(table);

  function colCount() {
    return state.columns.length + (state.showIndex ? 1 : 0) + (state.selectable !== 'none' ? 1 : 0);
  }

  function build() {
    clear(table);
    const { columns, rows, rowKey, selectable, selected, page, pageSize, sortField, sortDir, loading } = state;

    const colgroup = h('colgroup');
    let sumW = 0;
    let allFixedW = true;
    if (selectable !== 'none') { colgroup.appendChild(h('col', { style: { width: '36px' } })); sumW += 36; }
    if (state.showIndex) { colgroup.appendChild(h('col', { style: { width: '46px' } })); sumW += 46; }
    for (const c of columns) {
      colgroup.appendChild(h('col', {
        style: { width: typeof c.width === 'number' ? c.width + 'px' : (c.width || 'auto') },
      }));
      if (typeof c.width === 'number') sumW += c.width;
      else allFixedW = false;
    }
    table.appendChild(colgroup);

    /* 列宽总和 > 容器宽时横向滚动，避免固定操作列压住相邻列 */
    table.style.minWidth = allFixedW && sumW > 0 ? sumW + 2 + 'px' : '';

    /* ---------- 表头 ---------- */
    const thead = h('thead');
    const tr = h('tr');
    if (selectable !== 'none') {
      const allChecked = rows.length > 0 && rows.every(r => selected.has(r[rowKey]));
      const cb = h('input', { type: 'checkbox', checked: allChecked });
      cb.addEventListener('change', () => {
        rows.forEach(r => {
          if (cb.checked) selected.add(r[rowKey]);
          else selected.delete(r[rowKey]);
        });
        if (state.onSelectChange) state.onSelectChange(Array.from(selected));
        build();
      });
      tr.appendChild(h('th', { class: 'dt__check col-fixed-left' }, cb));
    }
    if (state.showIndex) tr.appendChild(h('th', { class: 'dt__idx' }, '#'));

    for (const c of columns) {
      const cls = [
        c.fixed === 'left' ? 'col-fixed-left' : '',
        c.fixed === 'right' ? 'col-fixed-right' : '',
        c.sortable ? 'is-sortable' : '',
        c.align === 'right' ? 't-right' : c.align === 'center' ? 't-center' : '',
        c.headerClass || '',
      ].filter(Boolean).join(' ');
      const th = h('th', { class: cls, title: c.tooltip || c.title || '', dataset: { dir: sortField === c.key ? sortDir : '' } });
      th.appendChild(document.createTextNode(c.title || ''));
      if (c.sortable) {
        th.appendChild(h('span', { class: 'dt__sort' }, h('i'), h('i')));
        th.addEventListener('click', () => {
          let dir = 'asc';
          if (sortField === c.key) dir = sortDir === 'asc' ? 'desc' : 'asc';
          if (state.onSort) state.onSort(c.key, dir);
        });
      }
      tr.appendChild(th);
    }
    thead.appendChild(tr);
    table.appendChild(thead);

    /* ---------- 表体 ---------- */
    const tbody = h('tbody');

    if (loading) {
      for (let i = 0; i < 8; i += 1) {
        const r = h('tr', { class: 'skel-row' });
        for (let j = 0; j < colCount(); j += 1) {
          r.appendChild(h('td', {}, h('div', { class: 'skel-bar', style: { width: (40 + ((i * 7 + j * 13) % 45)) + '%' } })));
        }
        tbody.appendChild(r);
      }
      table.appendChild(tbody);
      return;
    }

    if (!rows.length) {
      const td = h('td', { colspan: colCount(), style: { height: 'auto', borderBottom: 'none' } },
        h('div', { class: 'empty' },
          h('div', { class: 'empty__icon', html: '<svg viewBox="0 0 48 48" width="46" height="46"><rect x="8" y="12" width="32" height="24" rx="3" stroke="currentColor" stroke-width="1.6" fill="none"/><path d="M8 20h32M18 12v8M30 12v8" stroke="currentColor" stroke-width="1.6"/><path d="M16 28h8M16 32h14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>' }),
          h('div', { class: 'empty__title' }, state.empty?.title || '暂无数据'),
          state.empty?.hint ? h('div', { class: 'empty__hint' }, state.empty.hint) : null,
          state.empty?.action ? h('div', { class: 'empty__actions' }, state.empty.action) : null,
        ));
      tbody.appendChild(h('tr', {}, td));
      table.appendChild(tbody);
      return;
    }

    const start = (page - 1) * pageSize;
    rows.forEach((row, i) => {
      const tr2 = h('tr', {
        class: [
          state.rowClass ? state.rowClass(row) : '',
          selected.has(row[rowKey]) ? 'is-selected' : '',
          state.onRowClick ? 'is-clickable' : '',
        ].filter(Boolean).join(' '),
      });

      if (selectable !== 'none') {
        const cb = h('input', { type: 'checkbox', checked: selected.has(row[rowKey]) });
        cb.addEventListener('click', e => e.stopPropagation());
        cb.addEventListener('change', () => {
          if (selectable === 'single') {
            selected.clear();
            if (cb.checked) selected.add(row[rowKey]);
          } else if (cb.checked) selected.add(row[rowKey]);
          else selected.delete(row[rowKey]);
          if (state.onSelectChange) state.onSelectChange(Array.from(selected));
          build();
        });
        tr2.appendChild(h('td', { class: 'dt__check col-fixed-left' }, cb));
      }
      if (state.showIndex) tr2.appendChild(h('td', { class: 'dt__idx' }, String(start + i + 1)));

      for (const c of columns) {
        const cls = [
          c.fixed === 'left' ? 'col-fixed-left' : '',
          c.fixed === 'right' ? 'col-fixed-right' : '',
          c.align === 'right' ? 't-right' : c.align === 'center' ? 't-center' : '',
          c.className || '',
        ].filter(Boolean).join(' ');
        const td = h('td', { class: cls });
        let v;
        try {
          v = c.render ? c.render(row, start + i) : row[c.key];
        } catch (e) {
          console.error(`[table] 列 ${c.key} 渲染失败`, e);
          v = h('span', { class: 't-danger' }, 'ERR');
        }
        if (v === null || v === undefined) td.textContent = '';
        else if (v instanceof Node) td.appendChild(v);
        else td.textContent = String(v);
        tr2.appendChild(td);
      }

      if (state.onRowClick) tr2.addEventListener('click', () => state.onRowClick(row));
      tbody.appendChild(tr2);
    });
    table.appendChild(tbody);
  }

  build();

  return {
    el: wrap,
    root: table,
    state,
    update(next = {}) {
      Object.assign(state, next);
      build();
    },
    rebuild: build,
    getSelected() { return Array.from(state.selected); },
    clearSelection() { state.selected.clear(); build(); },
  };
}

/**
 * 分页条
 */
export function renderPager({ total, page, pageSize, onPage, onSize }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const el = h('div', { class: 'pager' });

  el.appendChild(h('div', { class: 'pager__total' }, '共 ', h('b', {}, total.toLocaleString('zh-CN')), ' 条'));
  const sizeSel = h('select', { class: 'select pager__size' },
    [10, 20, 50, 100].map(n => h('option', { value: n, selected: n === pageSize }, `${n} 条/页`)));
  sizeSel.addEventListener('change', e => onSize(Number(e.target.value)));
  el.appendChild(sizeSel);

  const btn = (label, p, opts = {}) => {
    const b = h('button', { class: 'pager__btn' + (opts.active ? ' is-active' : ''), disabled: !!opts.disabled }, label);
    if (!opts.disabled && !opts.active) b.addEventListener('click', () => onPage(p));
    return b;
  };

  el.appendChild(h('div', { class: 'pager__spacer' }));
  el.appendChild(btn('‹', page - 1, { disabled: page <= 1 }));

  const nums = [];
  if (pages <= 7) {
    for (let i = 1; i <= pages; i += 1) nums.push(i);
  } else {
    nums.push(1);
    if (page > 3) nums.push('...');
    for (let i = Math.max(2, page - 1); i <= Math.min(pages - 1, page + 1); i += 1) nums.push(i);
    if (page < pages - 2) nums.push('...');
    nums.push(pages);
  }
  for (const n of nums) {
    if (n === '...') el.appendChild(h('span', { class: 'pager__dots' }, '···'));
    else el.appendChild(btn(String(n), n, { active: n === page }));
  }

  el.appendChild(btn('›', page + 1, { disabled: page >= pages }));

  const jump = h('input', { class: 'input', type: 'number', min: 1, max: pages, value: page, style: { width: '46px', height: '24px', textAlign: 'center' } });
  jump.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      const p = Math.min(pages, Math.max(1, Number(jump.value) || 1));
      onPage(p);
    }
  });
  el.appendChild(h('div', { class: 'pager__jump' }, '跳至', jump, '页'));

  return el;
}
