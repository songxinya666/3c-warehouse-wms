/**
 * lineEditor.js — 单据行编辑器（表头表体的"表体"部分）
 *
 * 所有带明细行的单据（采购订单 / ASN / 出库订单 / 移库单 / 调整单）共用，
 * 保证"增行、删行、数值联动、合计校验"的交互完全一致。
 *
 * 列配置：
 *   { key, title, width, type:'text'|'number'|'select'|'date'|'calc',
 *     options: [] | (row, rows) => [], align, placeholder, readonly, disabled,
 *     min, max, step, required, suffix,
 *     calc(row, rows) => string|Node      // type === 'calc' 时使用，只读联动列（display 为等价别名）
 *   }
 *
 * 行对象是普通 JS 对象，编辑时原地更新，父组件通过 rows() 取快照。
 */

import { h, clear } from '../../core/utils.js?v=1.0.17';

export function lineEditor(cfg = {}) {
  const columns = cfg.columns || [];
  const rows = (cfg.rows || []).map(r => ({ ...r }));
  const readonly = !!cfg.readonly;
  const minRows = cfg.minRows ?? 1;
  const maxRows = cfg.maxRows ?? 200;

  const table = h('table', { class: 'dt' });
  const tbody = h('tbody');
  table.appendChild(tbody);
  const scroll = h('div', { class: 'line-editor__scroll' }, table);
  const foot = h('div', { class: 'line-editor__foot' });
  const el = h('div', { class: 'line-editor' }, scroll, foot);

  /** cells[i] = Map<colKey, HTMLElement> */
  let cells = [];

  /* ---------------- 表头 ---------------- */
  function buildHead() {
    const colgroup = h('colgroup');
    colgroup.appendChild(h('col', { style: { width: '34px' } }));
    for (const c of columns) {
      colgroup.appendChild(h('col', { style: { width: (c.width || 100) + 'px' } }));
    }
    if (!readonly) colgroup.appendChild(h('col', { style: { width: '36px' } }));
    table.appendChild(colgroup);

    const thead = h('thead');
    const tr = h('tr');
    tr.appendChild(h('th', { class: 'line-editor__idx' }, '#'));
    for (const c of columns) {
      tr.appendChild(h('th', {
        class: c.align === 'right' ? 't-right' : c.align === 'center' ? 't-center' : '',
        title: c.tooltip || c.title,
      }, c.title));
    }
    if (!readonly) tr.appendChild(h('th', { class: 't-center' }, ''));
    thead.appendChild(tr);
    table.appendChild(thead);
  }

  /* ---------------- 单元格 ---------------- */
  function makeCtrl(c, row, idx) {
    const v = row[c.key];
    if (c.type === 'select') {
      const opts = typeof c.options === 'function' ? c.options(row, rows) : (c.options || []);
      const sel = h('select', { class: 'select', disabled: readonly || !!c.disabled },
        c.placeholder !== false ? h('option', { value: '' }, c.placeholder || '请选择') : null,
        opts.map(o => h('option', { value: o.value, selected: String(v ?? '') === String(o.value) }, o.label)));
      sel.addEventListener('change', () => {
        row[c.key] = sel.value;
        const opt = opts.find(o => String(o.value) === String(sel.value));
        if (opt && opt.data) Object.assign(row, opt.data);
        if (c.onPick) c.onPick(sel.value, row, rows, api);
        syncRowInputs(idx);
        recompute();
        notify();
      });
      return sel;
    }

    if (c.type === 'number') {
      const inp = h('input', {
        class: 'input', type: 'number', value: v ?? '',
        placeholder: c.placeholder || '', disabled: readonly || !!c.disabled,
        min: c.min, max: c.max, step: c.step ?? 1,
        style: c.align === 'right' ? { textAlign: 'right' } : null,
      });
      inp.addEventListener('input', () => {
        row[c.key] = inp.value === '' ? '' : Number(inp.value);
        if (c.onInput) c.onInput(row[c.key], row, rows, api);
        recompute();
        notify();
      });
      return inp;
    }

    if (c.type === 'date') {
      const inp = h('input', {
        class: 'input', type: 'date', value: v || '',
        disabled: readonly || !!c.disabled,
      });
      inp.addEventListener('change', () => { row[c.key] = inp.value; recompute(); notify(); });
      return inp;
    }

    if (c.type === 'calc') {
      const box = h('div', { class: 'line-editor__calc' });
      return box;
    }

    const inp = h('input', {
      class: 'input', type: 'text', value: v ?? '',
      placeholder: c.placeholder || '', disabled: readonly || !!c.disabled,
    });
    inp.addEventListener('input', () => {
      row[c.key] = inp.value;
      if (c.onInput) c.onInput(inp.value, row, rows, api);
      recompute();
      notify();
    });
    return inp;
  }

  /** 下拉选中后把同行输入框的值同步到行数据（用于"选 SKU 自动带出名称/单价"这类联动） */
  function syncRowInputs(i) {
    const map = cells[i];
    if (!map) return;
    for (const c of columns) {
      if (c.type !== 'number' && c.type !== 'text') continue;
      const td = map.get(c.key);
      const inp = td && td.querySelector('input');
      if (!inp) continue;
      const v = rows[i][c.key];
      inp.value = v === null || v === undefined ? '' : String(v);
    }
  }

  /* ---------------- 表体 ---------------- */
  function buildBody() {
    clear(tbody);
    cells = [];
    rows.forEach((row, idx) => {
      const tr = h('tr');
      tr.appendChild(h('td', { class: 'line-editor__idx' }, String(idx + 1)));
      const map = new Map();
      for (const c of columns) {
        const td = h('td', {
          class: c.align === 'right' ? 't-right' : c.align === 'center' ? 't-center' : '',
        });
        td.appendChild(makeCtrl(c, row, idx));
        map.set(c.key, td);
        tr.appendChild(td);
      }
      if (!readonly) {
        const del = h('button', { class: 'line-editor__del', title: '删除该行', type: 'button' },
          h('span', { html: '<svg viewBox="0 0 16 16" width="12" height="12"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>' }));
        del.addEventListener('click', () => removeRow(idx));
        tr.appendChild(h('td', { class: 't-center' }, del));
      }
      cells.push(map);
      tbody.appendChild(tr);
    });

  }

  /* ---------------- 只刷新联动列 + 合计 ---------------- */
  function recompute() {
    for (let i = 0; i < rows.length; i += 1) {
      const map = cells[i];
      if (!map) continue;
      for (const c of columns) {
        if (c.type !== 'calc') continue;
        const td = map.get(c.key);
        if (!td) continue;
        clear(td);
        const fn = c.calc || c.display;            // display 为 docView 的写法，这里做兼容
        const v = typeof fn === 'function' ? fn(rows[i], rows) : '';
        if (v instanceof Node) td.appendChild(v);
        else td.textContent = v === null || v === undefined ? '' : String(v);
      }
    }
    renderFoot();
  }

  /* ---------------- 底部合计 ---------------- */
  function renderFoot() {
    clear(foot);
    const summary = typeof cfg.summary === 'function' ? cfg.summary(rows) : (cfg.summary || []);
    for (const item of summary) {
      if (item instanceof Node) { foot.appendChild(item); continue; }
      const span = h('span', {});
      if (item.label) span.appendChild(document.createTextNode(item.label + ' '));
      span.appendChild(h('b', {}, item.value === null || item.value === undefined ? '-' : String(item.value)));
      foot.appendChild(span);
    }
    if (!readonly) {
      const add = h('button', { class: 'btn btn--text btn--sm', type: 'button' }, cfg.addText || '+ 添加一行');
      add.addEventListener('click', () => addRow());
      foot.appendChild(h('div', { style: { marginLeft: 'auto' } }, add));
    }
    if (!foot.childNodes.length) {
      foot.appendChild(h('span', { class: 't-muted' }, readonly ? '无明细' : ''));
    }
  }

  /* ---------------- 增删行 ---------------- */
  function makeBlank() {
    const r = {};
    for (const c of columns) {
      if (c.type === 'calc') continue;
      r[c.key] = c.default !== undefined ? c.default : '';
    }
    return r;
  }

  function addRow(preset) {
    if (rows.length >= maxRows) return;
    rows.push(preset ? { ...makeBlank(), ...preset } : makeBlank());
    buildBody();
    recompute();
    notify();
  }

  function removeRow(idx) {
    if (rows.length <= minRows) {
      // 至少保留一行：清空而不是删除
      const blank = makeBlank();
      Object.keys(rows[idx]).forEach(k => { rows[idx][k] = blank[k] !== undefined ? blank[k] : ''; });
      buildBody();
      recompute();
      notify();
      return;
    }
    rows.splice(idx, 1);
    buildBody();
    recompute();
    notify();
  }

  function notify() {
    if (typeof cfg.onChange === 'function') cfg.onChange(rows.slice(), api);
  }

  /* ---------------- 校验 ---------------- */
  function validate() {
    const errors = [];
    if (!rows.length) errors.push('至少需要一行明细');
    rows.forEach((row, i) => {
      for (const c of columns) {
        if (c.type === 'calc' || !c.required) continue;
        const v = row[c.key];
        if (v === '' || v === null || v === undefined) {
          errors.push(`第 ${i + 1} 行：${c.title}不能为空`);
        }
      }
      if (typeof cfg.validateRow === 'function') {
        const msg = cfg.validateRow(row, i, rows);
        if (msg) errors.push(`第 ${i + 1} 行：${msg}`);
      }
    });
    // 标记错误单元格
    rows.forEach((row, i) => {
      const map = cells[i];
      if (!map) return;
      for (const c of columns) {
        const td = map.get(c.key);
        if (!td) continue;
        const ctrl = td.querySelector('.input, .select');
        if (!ctrl) continue;
        const v = row[c.key];
        const bad = c.required && (v === '' || v === null || v === undefined);
        ctrl.classList.toggle('is-error', !!bad);
      }
    });
    return errors;
  }

  const api = {
    el,
    rows: () => rows.map(r => ({ ...r })),
    raw: rows,
    addRow,
    removeRow,
    setRows(next) {
      rows.length = 0;
      (next || []).forEach(r => rows.push({ ...r }));
      buildBody();
      recompute();
    },
    recompute,
    validate,
    get length() { return rows.length; },
  };

  buildHead();
  buildBody();
  recompute();

  return api;
}

/**
 * 行编辑器常用的"合计"辅助：把若干列求和后拼成底部文案
 * sumOf(rows, ['order_qty','amount']) => { order_qty: 120, amount: 320000 }
 */
export function sumOf(rows, keys) {
  const out = {};
  for (const k of keys) out[k] = rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  return out;
}
