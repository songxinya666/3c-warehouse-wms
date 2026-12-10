/**
 * 客户订单复核结果查询 — 查询统计
 *
 * 复核打包是出库质量闸门：数量复核 + IMEI 逐台校验。
 * 这里以 check_pack 为主视图，可下钻到该订单的订单行（复核后回写 checked_qty）。
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import { statusTag, toneTag, diffTag, boolTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateTime, dateStr, pct } from '../../core/format.js?v=1.0.17';
import { TONE } from '../../core/enums.js?v=1.0.17';
import { consumableLabel } from '../../core/config.js?v=1.0.17';

const RESULT_DICT = {
  PASS: { name: '复核通过', tone: TONE.SUCCESS },
  FAIL: { name: '复核不符', tone: TONE.DANGER },
};

function mount(root, ctx) {
  void ctx;

  const page = createListPage(root, {
    title: '客户订单复核结果查询',
    desc: '按订单号、客户、复核结果、时间筛选复核打包记录',
    filters: [
      { key: 'kw', label: '复核单 / 订单', type: 'text', width: 180, placeholder: '输入复核单号或订单号' },
      { key: 'customer', label: '客户', type: 'text', width: 150, placeholder: '客户编码或名称' },
      {
        key: 'result', label: '复核结果', type: 'select',
        options: [
          { value: 'PASS', label: '复核通过' },
          { value: 'FAIL', label: '复核不符' },
        ],
      },
      {
        key: 'status', label: '单据状态', type: 'select',
        options: [
          { value: 'CHECKED', label: '复核通过' },
          { value: 'PACKED', label: '已打包' },
          { value: 'REJECTED', label: '复核不符' },
        ],
      },
      { key: 'range', label: '复核日期', type: 'daterange', startKey: 'range_from', endKey: 'range_to' },
    ],
    columns: [
      {
        key: 'check_no', title: '复核单号', width: 138, fixed: 'left',
        render: r => h('span', { class: 'dt__link t-mono', on: { click: () => showDetail(r.check_no) } }, r.check_no),
      },
      { key: 'order_no', title: '订单号', width: 126, render: r => h('span', { class: 't-mono t-xs' }, r.order_no || '-') },
      {
        key: 'customer_name', title: '客户', width: 130,
        render: r => h('span', { title: r.customer_name || '' }, r.customer_name || '-'),
      },
      { key: 'expected_qty', title: '应复核', width: 72, align: 'right' },
      { key: 'checked_qty', title: '实复核', width: 72, align: 'right' },
      {
        key: 'diff_qty', title: '差异', width: 64, align: 'right',
        render: r => (num(r.diff_qty) ? diffTag(num(r.diff_qty)) : h('span', { class: 't-success t-xs' }, '一致')),
      },
      {
        key: 'serial_check', title: 'IMEI 校验', width: 92, align: 'right',
        render: r => (num(r.serial_check)
          ? toneTag(`${num(r.serial_check)} 台`, TONE.INFO, { sm: true, noDot: true })
          : h('span', { class: 't-muted t-xs' }, '未扫')),
      },
      { key: 'carton_count', title: '箱数', width: 58, align: 'right' },
      {
        key: 'result', title: '复核结果', width: 92, align: 'center',
        render: r => {
          const d = RESULT_DICT[r.result];
          return d ? toneTag(d.name, d.tone, { sm: true }) : h('span', { class: 't-muted' }, '-');
        },
      },
      { key: 'checker', title: '复核员', width: 78, render: r => r.checker || h('span', { class: 't-muted' }, '-') },
      { key: 'status', title: '状态', width: 88, align: 'center', render: r => statusTag('CHECK', r.status) },
      {
        key: 'check_at', title: '复核时间', width: 128,
        render: r => (r.check_at ? dateTime(r.check_at) : h('span', { class: 't-muted' }, '-')),
      },
    ],
    rowKey: 'check_no',
    defaultSort: { field: 'check_at', dir: 'desc' },
    empty: { title: '没有符合条件的复核记录', hint: '调整筛选条件，或先在出库模块完成复核打包' },
    async fetchAll(f) {
      let rows = await db.all('check_pack');

      if (f.result) rows = rows.filter(r => r.result === f.result);
      if (f.status) rows = rows.filter(r => r.status === f.status);
      if (f.kw) {
        const kw = String(f.kw).trim().toLowerCase();
        rows = rows.filter(r => String(r.check_no).toLowerCase().includes(kw)
          || String(r.order_no).toLowerCase().includes(kw));
      }
      if (f.customer) {
        const kw = String(f.customer).trim().toLowerCase();
        rows = rows.filter(r => String(r.customer_name || '').toLowerCase().includes(kw));
      }
      if (f.range_from || f.range_to) {
        rows = rows.filter(r => {
          const d = dateStr(r.check_at || r.pack_at || '');
          if (f.range_from && d < f.range_from) return false;
          if (f.range_to && d > f.range_to) return false;
          return true;
        });
      }
      return rows.sort((a, b) => String(b.check_at || '').localeCompare(String(a.check_at || '')));
    },
    hint: c => {
      const pass = c.rows.filter(r => r.result === 'PASS').length;
      const total = c.rows.reduce((a, r) => a + num(r.checked_qty), 0);
      if (!c.rows.length) return '暂无数据';
      return `本页 ${c.rows.length} 条复核记录，通过 ${pass} 条（一次通过率 ${pct(c.rows.length ? pass / c.rows.length : 0)}），复核件数合计 ${total} 件`;
    },
  });

  async function showDetail(checkNo) {
    const cp = await db.get('check_pack', checkNo);
    const lines = (await db.all('sales_order_line', { where: { order_no: cp.order_no } }))
      .sort((a, b) => num(a.line_no) - num(b.line_no));

    openDocDrawer({
      title: `复核单 ${checkNo}`,
      sub: `订单 ${cp.order_no} · ${cp.customer_name || '-'} · 复核员 ${cp.checker || '-'}`,
      head: [
        {
          label: '复核结果',
          value: RESULT_DICT[cp.result]
            ? toneTag(RESULT_DICT[cp.result].name, RESULT_DICT[cp.result].tone)
            : '-',
        },
        { label: '单据状态', value: statusTag('CHECK', cp.status) },
        { label: '复核方式', value: cp.check_type === 'FULL' ? '全量复核' : (cp.check_type || '-') },
        { label: '应复核 / 实复核', value: `${num(cp.expected_qty)} / ${num(cp.checked_qty)} 件` },
        { label: '差异', value: num(cp.diff_qty) ? diffTag(num(cp.diff_qty)) : '0 件（一致）' },
        { label: 'IMEI 逐台校验', value: boolTag(num(cp.serial_check) > 0, `${num(cp.serial_check)} 台已扫`, '未扫', TONE.SUCCESS) },
        { label: '箱数', value: `${num(cp.carton_count)} 箱` },
        { label: '复核时间', value: cp.check_at ? dateTime(cp.check_at) : '-' },
        { label: '打包时间', value: cp.pack_at ? dateTime(cp.pack_at) : '-' },
        { label: '耗材', value: consumableLabel(cp.pack_material) },
        cp.fail_reason ? { label: '不符原因', value: cp.fail_reason, span: 'full' } : null,
      ].filter(Boolean),
      columns: [
        { key: 'line_no', title: '行', width: 44, align: 'center' },
        { key: 'sku_code', title: 'SKU', width: 110 },
        { key: 'sku_name', title: '品名', width: 160 },
        { key: 'batch_no', title: '批次', width: 108 },
        { key: 'require_qty', title: '订单量', width: 68, align: 'right' },
        { key: 'picked_qty', title: '已拣', width: 62, align: 'right' },
        { key: 'checked_qty', title: '已复核', width: 70, align: 'right' },
        { key: 'status', title: '行状态', width: 86, align: 'center', display: r => statusTag('SO', r.status) },
      ],
      rows: lines,
      notes: ['逐台 IMEI 校验不通过时，整单判为复核不符并自动开异常工单，禁止进入打包发运。'],
    });
  }

  return page;
}

export default {
  title: '客户订单复核结果查询',
  breadcrumb: ['查询统计', '客户订单复核结果查询'],
  mount,
  unmount() {},
};
