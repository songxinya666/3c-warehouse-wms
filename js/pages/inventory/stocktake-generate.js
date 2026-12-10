/**
 * 循环盘点任务生成 — 在库管理
 *
 * 按「库区 / 品类 / ABC 分类」任意组合圈定范围，生成盘点任务时冻结账面快照（book_qty），
 * 之后库存再变动也不影响本次盘点的比对基准。
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import { confirmDialog } from '../../ui/components/modal.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { statusTag, toneTag, abcTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateStr, dateTime, pct } from '../../core/format.js?v=1.0.17';
import { TONE } from '../../core/enums.js?v=1.0.17';
import { navigate } from '../../core/router.js?v=1.0.17';

const TAKE_TYPE = {
  CYCLE: '循环盘点',
  FULL: '全盘',
  SAMPLE: '抽盘',
};

/* 筛选候选值惰性加载（首次进入页面时取一次并缓存）。
   不用顶层 await：IIFE 打包（单文件离线版）不支持 top-level await。 */
let ZONE_OPTIONS = null;
let CATEGORY_OPTIONS = null;
async function ensureOptions() {
  if (ZONE_OPTIONS) return;
  const [ZONE_ROWS, SKU_ROWS] = await Promise.all([db.all('zone'), db.all('sku')]);
  ZONE_OPTIONS = [
    { value: '', label: '全部库区' },
    ...ZONE_ROWS.filter(z => z.is_active !== false)
      .map(z => ({ value: z.zone_code, label: `${z.zone_name}(${z.zone_code})` })),
  ];
  CATEGORY_OPTIONS = [
    { value: '', label: '全部品类' },
    ...Array.from(new Set(SKU_ROWS.map(x => x.category).filter(Boolean))).map(c => ({ value: c, label: c })),
  ];
}

async function mount(root, ctx) {
  void ctx;
  await ensureOptions();

  const abcOptions = [{ value: '', label: '全部 ABC' }, { value: 'A', label: 'A 类' }, { value: 'B', label: 'B 类' }, { value: 'C', label: 'C 类' }];

  const page = createListPage(root, {
    title: '循环盘点任务生成',
    desc: '按库区 / 品类 / ABC 分类组合圈定范围，生成时冻结账面快照作为比对基准',
    filters: [
      { key: 'zone_code', label: '库区', type: 'select', options: ZONE_OPTIONS },
      { key: 'category', label: '品类', type: 'select', options: CATEGORY_OPTIONS },
      { key: 'abc_class', label: 'ABC 分类', type: 'select', options: abcOptions },
      {
        key: 'take_type', label: '盘点类型', type: 'select',
        options: [{ value: 'CYCLE', label: '循环盘点' }, { value: 'FULL', label: '全盘' }, { value: 'SAMPLE', label: '抽盘' }],
      },
      { key: 'plan_date', label: '计划日期', type: 'date' },
      { key: 'kw', label: '任务号', type: 'text', width: 160, placeholder: '盘点任务号' },
    ],
    columns: [
      {
        key: 'stocktake_no', title: '盘点单号', width: 140, fixed: 'left',
        render: r => h('span', { class: 'dt__link t-mono', on: { click: () => showDetail(r.stocktake_no) } }, r.stocktake_no),
      },
      {
        key: 'take_type', title: '类型', width: 88, align: 'center',
        render: r => toneTag(TAKE_TYPE[r.take_type] || r.take_type, TONE.INFO, { sm: true, noDot: true }),
      },
      { key: 'scope_value', title: '盘点范围', width: 150, render: r => r.scope_value || '全部库存' },
      { key: 'line_count', title: '行数', width: 48, align: 'right' },
      {
        key: 'counted_count', title: '已盘', width: 64, align: 'right',
        render: r => {
          const c = num(r.counted_count);
          const t = num(r.line_count);
          return h('span', { class: c >= t && t > 0 ? 't-success' : 't-muted' }, `${c}/${t}`);
        },
      },
      {
        key: 'diff_count', title: '差异行', width: 74, align: 'right',
        render: r => (num(r.diff_count) ? h('span', { class: 't-danger' }, String(r.diff_count)) : h('span', { class: 't-muted' }, '0')),
      },
      {
        key: 'diff_rate', title: '差异率', width: 76, align: 'right',
        render: r => (num(r.diff_rate) ? h('span', { class: 't-danger' }, pct(r.diff_rate)) : h('span', { class: 't-muted' }, '-')),
      },
      { key: 'plan_date', title: '计划日期', width: 96, render: r => dateStr(r.plan_date) },
      { key: 'status', title: '状态', width: 96, align: 'center', render: r => statusTag('STOCKTAKE', r.status) },
      {
        key: '_op', title: '操作', width: 148, fixed: 'right',
        render: row => {
          const box = h('div', { class: 'dt__ops' });
          const v = h('button', { class: 'btn btn--text btn--sm' }, '查看');
          v.addEventListener('click', e => { e.stopPropagation(); showDetail(row.stocktake_no); });
          box.appendChild(v);
          if (['CREATED', 'COUNTING', 'ASSIGNED'].includes(row.status)) {
            const b = h('button', { class: 'btn btn--text btn--sm' }, '去录入');
            b.addEventListener('click', e => { e.stopPropagation(); navigate('/inventory/stocktake-count'); });
            box.appendChild(b);
          }
          return box;
        },
      },
    ],
    rowKey: 'stocktake_no',
    defaultSort: { field: 'created_at', dir: 'desc' },
    empty: { title: '还没有盘点任务', hint: '选择下方的库区 / 品类 / ABC 条件后点击「生成盘点任务」' },
    async fetchAll(f) {
      let rows = await db.all('stocktake_task');
      if (f.kw) rows = rows.filter(r => String(r.stocktake_no).toLowerCase().includes(String(f.kw).toLowerCase()));
      return rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    },
    primaryActions: c => [
      {
        text: '生成盘点任务', type: 'primary',
        onClick: async () => {
          const f = c.filters || {};
          const zone = f.zone_code || '';
          const cat = f.category || '';
          const abc = f.abc_class || '';
          const scopeText = [zone, cat, abc ? `${abc} 类` : ''].filter(Boolean).join(' / ') || '全部库存';

          const ok = await confirmDialog({
            title: '生成盘点任务',
            message: `将按【${scopeText}】生成盘点任务，账面数量在此刻快照。`,
            okText: '生成',
          });
          if (!ok) return;
          try {
            const r = await command('inventory.generateStocktake', {
              take_type: f.take_type || 'CYCLE',
              plan_date: f.plan_date || dateStr(new Date()),
              zone_code: zone,
              category: cat,
              abc_class: abc,
            });
            toast.ok(`盘点任务 ${r.stocktake_no} 已生成（${r.line_count} 行）`);
            c.refresh();
          } catch (e) { toast.err(e.message); }
        },
      },
      {
        text: '重置条件', type: 'default',
        onClick: () => c.resetFilters(),
      },
    ],
    hint: c => {
      const f = c.filters || {};
      const parts = [f.zone_code, f.category, f.abc_class ? `${f.abc_class} 类` : ''].filter(Boolean);
      return parts.length
        ? `当前范围：${parts.join(' / ')}，生成后请在「盘点单录入」录实盘数量`
        : '未选条件时将对全部在库库存生成盘点任务（全盘）';
    },
  });

  async function showDetail(no) {
    const head = await db.get('stocktake_task', no);
    const lines = (await db.all('stocktake_line')).filter(l => l.stocktake_no === no)
      .sort((a, b) => num(a.line_no) - num(b.line_no));
    openDocDrawer({
      title: `盘点任务 ${no}`,
      subtitle: `${TAKE_TYPE[head.take_type] || head.take_type} · ${head.scope_value || '全部'} · ${lines.length} 行`,
      head: [
        { label: '状态', value: statusTag('STOCKTAKE', head.status) },
        { label: '计划日期', value: dateStr(head.plan_date) },
        { label: '差异行数', value: String(head.diff_count || 0) },
        { label: '盘盈', value: `+${head.gain_qty || 0}` },
        { label: '盘亏', value: `-${head.loss_qty || 0}` },
        { label: '整体差异率', value: num(head.diff_rate) ? pct(head.diff_rate) : '-' },
        { label: '创建人', value: head.creator || '-' },
        { label: '创建时间', value: dateTime(head.created_at) },
      ],
      columns: [
        { key: 'location_code', title: '库位', width: 92 },
        { key: 'sku_code', title: 'SKU', width: 104 },
        { key: 'sku_name', title: '商品名称', width: 160 },
        { key: 'batch_no', title: '批次', width: 112 },
        { key: 'abc_class', title: 'ABC', width: 56, align: 'center', display: r => abcTag(r.abc_class) },
        { key: 'book_qty', title: '账存', width: 62, align: 'right' },
        { key: 'count_qty', title: '实盘', width: 62, align: 'right', display: r => (r.count_qty === null ? '-' : String(r.count_qty)) },
        {
          key: 'diff_qty', title: '差异', width: 64, align: 'right',
          display: r => (num(r.diff_qty)
            ? toneTag(`${num(r.diff_qty) > 0 ? '+' : ''}${r.diff_qty}`, TONE.DANGER, { sm: true, noDot: true })
            : '-'),
        },
      ],
      rows: lines,
      notes: ['账存数量是生成盘点任务那一刻的快照；实盘差异按 ABC 容差判定 MINOR / MAJOR，MAJOR 会自动开异常工单。'],
    });
  }

  return page;
}

export default {
  title: '循环盘点任务生成',
  breadcrumb: ['在库管理', '循环盘点任务生成'],
  mount,
  unmount() {},
};
