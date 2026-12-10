/**
 * 盘点单录入 — 在库管理
 *
 * 录实盘数量并按 ABC 容差判定差异等级：
 *   OK    无差异
 *   MINOR 在容差内（A 类 0%、B 类 1%、C 类 2%）
 *   MAJOR 超容差 → 提交时自动开异常工单，须先闭环才能过账
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openModal } from '../../ui/components/modal.js?v=1.0.17';
import { lineEditor } from '../../ui/components/lineEditor.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { statusTag, toneTag, abcTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateStr, pct } from '../../core/format.js?v=1.0.17';
import { TONE } from '../../core/enums.js?v=1.0.17';
import { navigate } from '../../core/router.js?v=1.0.17';
import { THRESHOLDS } from '../../core/config.js?v=1.0.17';

const EDITABLE = ['CREATED', 'ASSIGNED', 'COUNTING', 'COUNTED'];

const TAKE_TYPE = { CYCLE: '循环盘点', FULL: '全盘', SAMPLE: '抽盘' };

/* ============================ 录入弹窗 ============================ */

export async function openStocktakeCount(stocktakeNo, { onDone } = {}) {
  const head = await db.get('stocktake_task', stocktakeNo);
  if (!head) { toast.err(`盘点单 ${stocktakeNo} 不存在`); return null; }
  const lines = (await db.all('stocktake_line')).filter(l => l.stocktake_no === stocktakeNo)
    .sort((a, b) => num(a.line_no) - num(b.line_no));
  if (!lines.length) { toast.err('该盘点单没有明细行'); return null; }

  const initial = lines.map(l => ({
    ...l,
    count_qty: l.count_qty === null || l.count_qty === undefined ? num(l.book_qty) : num(l.count_qty),
  }));

  const summaryBar = h('div', { class: 'kpi-strip' });
  const tipBox = h('div', { class: 'alert-box alert-box--info' },
    h('div', {},
      h('b', {}, '怎么填：'),
      '默认按账面数量预填，实际盘到多少就改成多少。A 类零容差，B 类 1%，C 类 2%；超出容差的差异会判定为重大差异并自动开异常工单。',
      h('br'),
      h('b', {}, '看数说明：'),
      '「差异行数」是本单账实不符的行数，全部行填完也不会归零，只有账实一致才会是 0；它统计的是结果，不是还没录的行。'));

  let editor = null;

  function renderSummary() {
    const rows = editor ? editor.rows() : initial;
    let diffRows = 0;
    let gain = 0;
    let loss = 0;
    let book = 0;
    let absDiff = 0;
    let major = 0;
    for (const r of rows) {
      const b = num(r.book_qty);
      const c = num(r.count_qty);
      const d = c - b;
      book += b;
      absDiff += Math.abs(d);
      if (d !== 0) {
        diffRows += 1;
        if (d > 0) gain += d; else loss += Math.abs(d);
        const tol = THRESHOLDS.stocktakeTolerance[r.abc_class] ?? 0.01;
        const rate = b > 0 ? Math.abs(d) / b : 1;
        if (Math.abs(rate) > tol) major += 1;
      }
    }
    const rate = book ? absDiff / book : 0;
    summaryBar.innerHTML = '';
    const cells = [
      ['本单行数', String(rows.length), ''],
      ['差异行数', String(diffRows), diffRows ? 'is-danger' : ''],
      ['盘盈', `+${gain}`, gain ? 'is-success' : ''],
      ['盘亏', `-${loss}`, loss ? 'is-danger' : ''],
      ['整体差异率', pct(rate), rate > 0.02 ? 'is-danger' : ''],
      ['重大差异行', String(major), major ? 'is-danger' : ''],
    ];
    for (const [k, v, cls] of cells) {
      summaryBar.appendChild(h('div', { class: 'kpi-strip__item' },
        h('div', { class: 'kpi-strip__label' }, k),
        h('div', { class: `kpi-strip__value ${cls}` }, v)));
    }
  }

  editor = lineEditor({
    columns: [
      { key: 'location_code', title: '库位', width: 92, type: 'calc', display: r => r.location_code },
      { key: 'sku_code', title: 'SKU', width: 104, type: 'calc', display: r => r.sku_code },
      { key: 'sku_name', title: '商品名称', width: 168, type: 'calc', display: r => r.sku_name },
      { key: 'batch_no', title: '批次', width: 112, type: 'calc', display: r => r.batch_no },
      {
        key: 'abc_class', title: 'ABC', width: 54, type: 'calc', align: 'center',
        display: r => abcTag(r.abc_class),
      },
      { key: 'book_qty', title: '账存', width: 66, type: 'calc', align: 'right', display: r => String(r.book_qty) },
      {
        key: 'count_qty', title: '实盘数量', width: 104, type: 'number', min: 0, align: 'right', required: true,
      },
      {
        key: '_diff', title: '差异', width: 72, type: 'calc', align: 'right',
        display: r => {
          const d = num(r.count_qty) - num(r.book_qty);
          if (d === 0) return h('span', { class: 't-muted' }, '0');
          return toneTag(`${d > 0 ? '+' : ''}${d}`, TONE.DANGER, { sm: true, noDot: true });
        },
      },
      {
        key: '_level', title: '等级', width: 76, type: 'calc', align: 'center',
        display: r => {
          const b = num(r.book_qty);
          const d = num(r.count_qty) - b;
          if (d === 0) return toneTag('无差异', TONE.SUCCESS, { sm: true, noDot: true });
          const tol = THRESHOLDS.stocktakeTolerance[r.abc_class] ?? 0.01;
          const rate = b > 0 ? Math.abs(d) / b : 1;
          return Math.abs(rate) > tol
            ? toneTag('重大', TONE.DANGER, { sm: true, noDot: true })
            : toneTag('容差内', TONE.WARN, { sm: true, noDot: true });
        },
      },
      { key: 'remark', title: '备注', width: 150, type: 'text', placeholder: '差异说明' },
    ],
    rows: initial,
    minRows: 0,
    readonly: !EDITABLE.includes(head.status),
    onChange: () => renderSummary(),
  });

  const body = h('div', {},
    h('div', { class: 'doc-head-strip' },
      h('div', { class: 'doc-head-strip__item' }, h('span', {}, '盘点单'), h('b', { class: 't-mono' }, head.stocktake_no)),
      h('div', { class: 'doc-head-strip__item' }, h('span', {}, '范围'), h('b', {}, head.scope_value || '全部库存')),
      h('div', { class: 'doc-head-strip__item' }, h('span', {}, '类型'), h('b', {}, TAKE_TYPE[head.take_type] || head.take_type)),
      h('div', { class: 'doc-head-strip__item' }, h('span', {}, '状态'), statusTag('STOCKTAKE', head.status)),
    ),
    tipBox,
    summaryBar,
    editor.el,
  );

  const btnReset = h('button', { class: 'btn' }, '全部按账面填入');
  const btnCancel = h('button', { class: 'btn' }, '关闭');
  const btnSubmit = h('button', { class: 'btn btn--primary' }, '提交实盘');

  const footer = h('div', { class: 'flex items-center gap-2', style: { width: '100%' } },
    h('div', { style: { marginRight: 'auto' } }, btnReset),
    h('div', { class: 'modal__foot-right' }, btnCancel, btnSubmit));

  const modal = openModal({
    title: `盘点单录入 · ${stocktakeNo}`,
    sub: '按实际盘到的数量填写，差异按 ABC 容差自动分级',
    body, footer, width: 1180,
  });

  renderSummary();

  btnReset.addEventListener('click', () => {
    const rows = editor.rows().map(r => ({ ...r, count_qty: num(r.book_qty) }));
    editor.setRows(rows);
    renderSummary();
  });
  btnCancel.addEventListener('click', () => modal.close());

  btnSubmit.addEventListener('click', async () => {
    if (!EDITABLE.includes(head.status)) { toast.warn('当前状态不可录入'); return; }
    const rows = editor.rows();
    const bad = rows.filter(r => r.count_qty === '' || r.count_qty === null || num(r.count_qty) < 0);
    if (bad.length) { toast.err(`有 ${bad.length} 行实盘数量未填`); return; }

    const counts = rows.map(r => ({
      line_no: r.line_no,
      count_qty: num(r.count_qty),
      remark: r.remark || '',
    }));

    btnSubmit.disabled = true;
    try {
      const res = await command('inventory.submitStocktakeCount', { stocktake_no: stocktakeNo, counts });
      modal.close();
      if (res.tickets && res.tickets.length) {
        toast.warn(`已提交：差异 ${res.diff_count} 行，其中 ${res.tickets.length} 行属重大差异，已自动开异常工单（${res.tickets.join('、')}）`);
      } else {
        toast.ok(`已提交：差异 ${res.diff_count} 行，差异率 ${(res.diff_rate * 100).toFixed(2)}%`);
      }
      if (onDone) onDone(res);
    } catch (e) {
      toast.err(e.message);
    } finally {
      btnSubmit.disabled = false;
    }
  });

  return modal;
}

/* ============================ 列表页 ============================ */

function mount(root, ctx) {
  void ctx;
  const page = createListPage(root, {
    title: '盘点单录入',
    desc: '录入实盘数量，自动计算账实差异与差异率，重大差异提交时即开异常工单',
    filters: [
      { key: 'kw', label: '盘点单号', type: 'text', width: 180, placeholder: '输入盘点单号' },
      {
        key: 'scope', label: '范围', type: 'select', width: 160,
        placeholder: '待录入 / 进行中',
        options: [{ value: 'all', label: '全部（含已过账）' }],
      },
    ],
    columns: [
      {
        key: 'stocktake_no', title: '盘点单号', width: 140, fixed: 'left',
        render: r => h('span', { class: 'dt__link t-mono', on: { click: () => openAndRefresh(r.stocktake_no) } }, r.stocktake_no),
      },
      {
        key: 'take_type', title: '类型', width: 88, align: 'center',
        render: r => toneTag(TAKE_TYPE[r.take_type] || r.take_type, TONE.INFO, { sm: true, noDot: true }),
      },
      { key: 'scope_value', title: '范围', width: 168, render: r => r.scope_value || '全部库存' },
      { key: 'line_count', title: '行数', width: 56, align: 'right' },
      {
        key: 'counted_count', title: '已录', width: 72, align: 'right',
        render: r => {
          const c = num(r.counted_count);
          const t = num(r.line_count);
          return h('span', { class: c >= t && t > 0 ? 't-success' : '' }, `${c}/${t}`);
        },
      },
      {
        key: 'diff_count', title: '差异行', width: 76, align: 'right',
        tooltip: '本单账实不符的行数（结果，不是待办）；过账后仍保留作为历史记录',
        render: r => (num(r.diff_count) ? h('span', { class: 't-danger' }, String(r.diff_count)) : h('span', { class: 't-muted' }, '0')),
      },
      { key: 'plan_date', title: '计划日期', width: 96, render: r => dateStr(r.plan_date) },
      { key: 'status', title: '状态', width: 96, align: 'center', render: r => statusTag('STOCKTAKE', r.status) },
      {
        key: '_op', title: '操作', width: 148, fixed: 'right',
        render: row => {
          const box = h('div', { class: 'dt__ops' });
          if (EDITABLE.includes(row.status)) {
            const b = h('button', { class: 'btn btn--text btn--sm' }, row.status === 'COUNTED' ? '查看录入' : '录入实盘');
            b.addEventListener('click', e => { e.stopPropagation(); openAndRefresh(row.stocktake_no); });
            box.appendChild(b);
          }
          if (['COUNTED', 'REVIEWED'].includes(row.status)) {
            const b = h('button', { class: 'btn btn--text btn--sm' }, '去过账');
            b.addEventListener('click', e => { e.stopPropagation(); navigate('/inventory/stocktake-exec'); });
            box.appendChild(b);
          }
          if (!box.childNodes.length) box.appendChild(h('span', { class: 't-muted t-xs' }, '-'));
          return box;
        },
      },
    ],
    rowKey: 'stocktake_no',
    defaultSort: { field: 'created_at', dir: 'desc' },
    empty: { title: '没有待录入的盘点单', hint: '先到「循环盘点任务生成」按范围生成盘点任务' },
    async fetchAll(f) {
      let rows = await db.all('stocktake_task');
      if (f.scope !== 'all') rows = rows.filter(r => ['CREATED', 'ASSIGNED', 'COUNTING', 'COUNTED'].includes(r.status));
      if (f.kw) rows = rows.filter(r => String(r.stocktake_no).toLowerCase().includes(String(f.kw).toLowerCase()));
      return rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    },
    primaryActions: c => [
      {
        text: '录入选中盘点单', type: 'primary',
        disabled: () => c.selection.length === 0,
        disabledTitle: '请先勾选一张盘点单',
        onClick: async () => {
          const pick = c.rows.find(r => c.selected.has(r.stocktake_no));
          if (pick) await openAndRefresh(pick.stocktake_no);
        },
      },
      {
        text: '去生成盘点任务', type: 'default',
        onClick: () => navigate('/inventory/stocktake-generate'),
      },
    ],
    hint: () => '实盘录入只是记录，不改库存；过账才真正按差异调整台账。默认只列待录入的单据，已过账的切「全部（含已过账）」查。',
  });

  async function openAndRefresh(no) {
    await openStocktakeCount(no, { onDone: () => page.refresh() });
  }

  return page;
}

export default {
  title: '盘点单录入',
  breadcrumb: ['在库管理', '盘点单录入'],
  mount,
  unmount() {},
};
