/**
 * docView.js — 单据详情展示（只读）
 *
 * 所有单据的"查看"弹窗/抽屉共用：表头键值区 + 明细只读表 + 底部补充说明。
 */

import { h } from '../../core/utils.js?v=1.0.17';
import { openDrawer, openModal } from './modal.js?v=1.0.17';
import { lineEditor } from './lineEditor.js?v=1.0.17';

/**
 * @param {object} cfg
 *  head: [{ label, value, span }]
 *  columns / rows / summary    明细只读表
 *  extra: Node                 追加区块
 *  notes: string[]             底部提示
 */
export function renderDocView(cfg = {}) {
  const wrap = h('div', { class: 'doc-view' });

  if (cfg.head && cfg.head.length) {
    const grid = h('div', { class: 'doc-view__head' });
    for (const item of cfg.head) {
      grid.appendChild(h('div', { class: 'desc-item' + (item.span === 'full' ? ' desc-item--full' : '') },
        h('div', { class: 'desc-item__k' }, item.label),
        h('div', { class: 'desc-item__v' }, item.value instanceof Node ? item.value : (item.value ?? '-'))));
    }
    wrap.appendChild(grid);
  }

  if (cfg.columns && cfg.columns.length) {
    // 详情视图统一转成只读文本列：避免一片灰色 disabled 输入框
    const cols = cfg.columns.map(c => {
      if (c.type === 'calc') return c;
      const display = typeof c.display === 'function'
        ? c.display
        : (c.render && c.rawRender !== false
          ? row => c.render(row)
          : row => (row[c.key] === null || row[c.key] === undefined || row[c.key] === '' ? '-' : String(row[c.key])));
      return { ...c, type: 'calc', calc: display };
    });
    const editor = lineEditor({
      columns: cols, rows: cfg.rows || [], readonly: true, minRows: 0,
      summary: cfg.summary || [],
    });
    wrap.appendChild(editor.el);
  }

  if (cfg.extra) wrap.appendChild(cfg.extra);

  if (cfg.notes && cfg.notes.length) {
    const box = h('div', { class: 'alert-box alert-box--info', style: { flexDirection: 'column', gap: '4px' } });
    cfg.notes.forEach(n => box.appendChild(h('div', {}, n)));
    wrap.appendChild(box);
  }

  return wrap;
}

/** 抽屉形式打开单据详情 */
export function openDocDrawer(cfg = {}) {
  return openDrawer({
    title: cfg.title || '单据详情',
    sub: cfg.sub || '',
    body: renderDocView(cfg),
    wide: cfg.wide !== false,
    footer: cfg.footer || null,
  });
}

/** 弹窗形式打开单据详情 */
export function openDocModal(cfg = {}) {
  return openModal({
    title: cfg.title || '单据详情',
    sub: cfg.sub || '',
    body: renderDocView(cfg),
    width: cfg.width || 960,
    wide: cfg.wide !== false,
    footer: cfg.footer || null,
  });
}
