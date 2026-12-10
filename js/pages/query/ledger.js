/**
 * 出入库流水总报表 — 查询统计
 *
 * 库存流水是全系统的账本：任何一次数量变化都必须有一条流水，且带「变动后结存」。
 * 报表既要能按单据追溯（一笔单子动了哪些库位），也要能按 SKU 追溯（这个 SKU 的账怎么做出来的）。
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import { statusTag, toneTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateTime, dateStr } from '../../core/format.js?v=1.0.17';
import { BIZ_TYPES, TONE } from '../../core/enums.js?v=1.0.17';

/** 哪些异动类型算「入库」（正数） */
const IN_TYPES = ['RECEIVE', 'PUTAWAY', 'MOVE_IN', 'ADJUST_IN', 'STOCKTAKE_IN', 'UNFREEZE'];
/** 哪些算「出库」（负数） */
const OUT_TYPES = ['SHIP', 'PICK', 'MOVE_OUT', 'ADJUST_OUT', 'STOCKTAKE_OUT', 'REJECT', 'RETURN_OUT'];

function mount(root, ctx) {
  void ctx;

  const page = createListPage(root, {
    title: '出入库流水总报表',
    desc: '全量库存异动流水，含变动后结存；可按下单号、SKU、库位、异动类型与时间追溯',
    pageSize: 30,
    filters: [
      { key: 'kw', label: '单据号 / 序列号', type: 'text', width: 190, placeholder: '单据号或 IMEI' },
      { key: 'sku_code', label: 'SKU', type: 'text', width: 130, placeholder: 'SKU 编码' },
      { key: 'location', label: '库位', type: 'text', width: 120, placeholder: '库位编码' },
      {
        key: 'biz_type', label: '异动类型', type: 'select', width: 150,
        options: Object.entries(BIZ_TYPES).map(([code, name]) => ({ value: code, label: name })),
      },
      { key: 'range', label: '发生日期', type: 'daterange', startKey: 'range_from', endKey: 'range_to' },
    ],
    columns: [
      {
        key: 'created_at', title: '发生时间', width: 132, fixed: 'left',
        render: r => h('span', { class: 't-mono t-xs' }, dateTime(r.created_at)),
      },
      {
        key: 'biz_type', title: '异动类型', width: 96,
        render: r => {
          const inSide = IN_TYPES.includes(r.biz_type);
          const outSide = OUT_TYPES.includes(r.biz_type);
          const tone = inSide ? TONE.SUCCESS : outSide ? TONE.INFO : TONE.NEUTRAL;
          return toneTag(BIZ_TYPES[r.biz_type] || r.biz_type || '-', tone, { sm: true, noDot: true });
        },
      },
      {
        key: 'doc_no', title: '来源单据', width: 150,
        render: r => (r.doc_no
          ? h('span', {
            class: 'dt__link t-mono t-xs',
            title: `${r.doc_type || ''} ${r.doc_no}`,
            on: { click: () => showDocTrace(r.doc_no) },
          }, r.doc_no)
          : h('span', { class: 't-muted' }, '-')),
      },
      {
        key: 'sku_code', title: 'SKU / 品名', width: 168,
        render: r => h('div', {},
          h('div', { class: 't-mono t-xs' }, r.sku_code),
          h('div', { class: 't-xs t-muted', style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: r.sku_name || '' }, r.sku_name || '')),
      },
      { key: 'batch_no', title: '批次', width: 104, render: r => h('span', { class: 't-mono t-xs' }, r.batch_no || '-') },
      { key: 'location_code', title: '库位', width: 84, render: r => h('span', { class: 't-mono' }, r.location_code || '-') },
      {
        key: 'stock_status', title: '库存状态', width: 84, align: 'center',
        render: r => statusTag('STOCK', r.stock_status),
      },
      {
        key: 'qty_change', title: '变动量', width: 78, align: 'right',
        render: r => {
          const v = num(r.qty_change);
          if (!v) return h('span', { class: 't-muted t-xs' }, '0');
          return h('b', { style: { color: v > 0 ? 'var(--c-success)' : 'var(--c-danger)', fontVariantNumeric: 'tabular-nums' } },
            (v > 0 ? '+' : '') + v);
        },
      },
      {
        key: 'qty_after', title: '变动后结存', width: 96, align: 'right',
        render: r => h('span', { style: { fontVariantNumeric: 'tabular-nums', fontWeight: 500 } }, String(num(r.qty_after))),
      },
      {
        key: 'lock_freeze', title: '锁 / 冻变动', width: 96, align: 'right',
        render: r => {
          const l = num(r.locked_change);
          const f = num(r.frozen_change);
          if (!l && !f) return h('span', { class: 't-muted t-xs' }, '-');
          return h('span', { class: 't-xs', style: { fontVariantNumeric: 'tabular-nums' } },
            l ? `${l > 0 ? '+' : ''}${l} 锁` : '',
            l && f ? ' / ' : '',
            f ? `${f > 0 ? '+' : ''}${f} 冻` : '');
        },
      },
      { key: 'operator', title: '操作人', width: 76, render: r => r.operator || '-' },
    ],
    rowKey: 'id',
    defaultSort: { field: 'created_at', dir: 'desc' },
    empty: { title: '没有符合条件的库存流水', hint: '调整筛选条件；任何入库、锁定、拣货、移库、盘点过账都会在这里留痕' },
    async fetchAll(f) {
      let rows = await db.all('inventory_ledger');

      if (f.biz_type) rows = rows.filter(r => r.biz_type === f.biz_type);
      if (f.sku_code) {
        const kw = String(f.sku_code).trim().toLowerCase();
        rows = rows.filter(r => String(r.sku_code || '').toLowerCase().includes(kw));
      }
      if (f.location) {
        const kw = String(f.location).trim().toUpperCase();
        rows = rows.filter(r => String(r.location_code || '').toUpperCase().includes(kw));
      }
      if (f.kw) {
        const kw = String(f.kw).trim().toLowerCase();
        rows = rows.filter(r => String(r.doc_no || '').toLowerCase().includes(kw)
          || String(r.serial_sn || '').toLowerCase().includes(kw));
      }
      if (f.range_from || f.range_to) {
        rows = rows.filter(r => {
          const d = dateStr(r.created_at || '');
          if (f.range_from && d < f.range_from) return false;
          if (f.range_to && d > f.range_to) return false;
          return true;
        });
      }
      return rows.sort((a, b) => {
        const t = String(b.created_at || '').localeCompare(String(a.created_at || ''));
        return t !== 0 ? t : num(b.id) - num(a.id);
      });
    },
    hint: c => {
      if (!c.rows.length) return '暂无数据';
      let inQty = 0;
      let outQty = 0;
      for (const r of c.rows) {
        const v = num(r.qty_change);
        if (v > 0) inQty += v; else outQty += Math.abs(v);
      }
      return `本页 ${c.rows.length} 条流水，入库类异动 +${inQty} 件，出库类异动 -${outQty} 件，净变动 ${inQty - outQty >= 0 ? '+' : ''}${inQty - outQty} 件`;
    },
  });

  /* ---------- 单据追溯：同一单据下的全部流水 ---------- */
  async function showDocTrace(docNo) {
    const rows = (await db.all('inventory_ledger', { where: { doc_no: docNo } }))
      .sort((a, b) => num(a.id) - num(b.id));

    const inQty = rows.filter(r => num(r.qty_change) > 0).reduce((a, r) => a + num(r.qty_change), 0);
    const outQty = rows.filter(r => num(r.qty_change) < 0).reduce((a, r) => a + Math.abs(num(r.qty_change)), 0);
    const first = rows[0] || {};

    openDocDrawer({
      title: `单据流水追溯 ${docNo}`,
      sub: `${first.doc_type || '-'} · ${rows.length} 条流水 · 净变动 ${inQty - outQty >= 0 ? '+' : ''}${inQty - outQty} 件`,
      head: [
        { label: '来源单据', value: docNo },
        { label: '单据类型', value: first.doc_type || '-' },
        { label: '流水条数', value: String(rows.length) },
        { label: '入库类合计', value: h('span', { class: 't-success' }, `+${inQty} 件`) },
        { label: '出库类合计', value: h('span', { class: 't-danger' }, `-${outQty} 件`) },
        {
          label: '净变动',
          value: h('b', {}, `${inQty - outQty >= 0 ? '+' : ''}${inQty - outQty} 件`),
        },
      ],
      columns: [
        { key: 'created_at', title: '时间', width: 132, display: r => dateTime(r.created_at) },
        { key: 'biz_type', title: '异动类型', width: 96, display: r => BIZ_TYPES[r.biz_type] || r.biz_type },
        { key: 'sku_code', title: 'SKU', width: 100 },
        { key: 'batch_no', title: '批次', width: 104 },
        { key: 'location_code', title: '库位', width: 84 },
        { key: 'stock_status', title: '库存状态', width: 84, display: r => statusTag('STOCK', r.stock_status) },
        { key: 'qty_change', title: '变动量', width: 76, align: 'right', display: r => (num(r.qty_change) > 0 ? `+${num(r.qty_change)}` : String(num(r.qty_change))) },
        { key: 'qty_after', title: '变动后结存', width: 96, align: 'right' },
        { key: 'operator', title: '操作人', width: 76 },
        { key: 'remark', title: '备注', width: 150, display: r => r.remark || '-' },
      ],
      rows,
      notes: [
        '同一单据内的流水按发生顺序排列，每条都记录该库位该批次的结存，可逐行对账。',
        `本单涉及 ${new Set(rows.map(r => r.sku_code)).size} 个 SKU、${new Set(rows.map(r => r.location_code)).size} 个库位。`,
      ],
    });
  }

  return page;
}

export default {
  title: '出入库流水总报表',
  breadcrumb: ['查询统计', '出入库流水总报表'],
  mount,
  unmount() {},
};
