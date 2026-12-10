/**
 * 异常记录查询 — 查询统计
 *
 * 全量异常工单明细视图：谁在什么单据上发现了什么差异、谁处理、用了多久、怎么结案。
 * 与「异常工单处理」页的区别：那边是待办作业台，这边是历史留痕检索。
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import { statusTag, toneTag, diffTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateTime, dateStr, duration } from '../../core/format.js?v=1.0.17';
import { EXC_TYPE, TONE, HANDLE_NAMES, CAT_DICT, LEVEL_TONE, OPEN_STATUS } from './excDict.js?v=1.0.17';

function mount(root, ctx) {
  void ctx;

  const page = createListPage(root, {
    title: '异常记录查询',
    desc: '按异常单号、类型、单据、SKU、状态、时间检索异常工单明细',
    filters: [
      { key: 'kw', label: '异常单 / 关联单据', type: 'text', width: 180, placeholder: '异常单号或关联单号' },
      {
        key: 'exc_cat', label: '异常大类', type: 'select',
        options: [
          { value: 'INBOUND', label: '入库异常' },
          { value: 'OUTBOUND', label: '出库异常' },
          { value: 'INVENTORY', label: '库存异常' },
        ],
      },
      { key: 'sku_code', label: 'SKU', type: 'text', width: 130, placeholder: 'SKU 编码' },
      {
        key: 'status', label: '处理状态', type: 'select',
        options: [
          { value: 'OPEN', label: '待处理' },
          { value: 'CLAIMED', label: '已领取' },
          { value: 'PROCESSING', label: '处理中' },
          { value: 'PENDING_VERIFY', label: '待核查' },
          { value: 'CLOSED', label: '已关闭' },
        ],
      },
      { key: 'range', label: '登记日期', type: 'daterange', startKey: 'range_from', endKey: 'range_to' },
    ],
    columns: [
      {
        key: 'exception_no', title: '异常单号', width: 148, fixed: 'left',
        render: r => h('span', { class: 'dt__link t-mono', on: { click: () => showDetail(r.exception_no) } }, r.exception_no),
      },
      {
        key: 'exc_type', title: '异常类型', width: 122,
        render: r => h('span', { title: `${CAT_DICT[r.exc_cat] || ''} / ${r.exc_type}` },
          EXC_TYPE[r.exc_type]?.name || r.exc_type || '-'),
      },
      {
        key: 'level', title: '等级', width: 58, align: 'center',
        render: r => toneTag(r.level || 'L1', LEVEL_TONE[r.level || 'L1'] || TONE.NEUTRAL, { sm: true, noDot: true }),
      },
      {
        key: 'doc_no', title: '关联单据', width: 132,
        render: r => (r.doc_no ? h('span', { class: 't-mono t-xs', title: `${r.doc_type || ''} ${r.doc_no}` }, r.doc_no) : '-'),
      },
      { key: 'sku_code', title: 'SKU', width: 100, render: r => r.sku_code || h('span', { class: 't-muted' }, '-') },
      {
        key: 'diff_qty', title: '差异量', width: 70, align: 'right',
        render: r => (num(r.diff_qty) ? diffTag(num(r.diff_qty)) : h('span', { class: 't-muted t-xs' }, '-')),
      },
      {
        key: 'status', title: '状态', width: 84, align: 'center',
        render: r => statusTag('EXCEPTION', r.status),
      },
      { key: 'owner', title: '处理人', width: 78, render: r => r.owner || h('span', { class: 't-muted' }, '未领取') },
      {
        key: 'duration_min', title: '处理时长', width: 92, align: 'right',
        render: r => (r.duration_min ? h('span', {}, duration(r.duration_min)) : (r.status === 'CLOSED' ? '-' : h('span', { class: 't-warn t-xs' }, '进行中'))),
      },
      {
        key: 'created_at', title: '登记时间', width: 128,
        render: r => (r.created_at ? dateTime(r.created_at) : '-'),
      },
    ],
    rowKey: 'exception_no',
    defaultSort: { field: 'created_at', dir: 'desc' },
    empty: { title: '没有符合条件的异常记录', hint: '调整筛选条件；异常工单由业务差异自动开出或人工登记' },
    async fetchAll(f) {
      let rows = await db.all('exception_ticket');

      if (f.exc_cat) rows = rows.filter(r => r.exc_cat === f.exc_cat);
      if (f.status) rows = rows.filter(r => r.status === f.status);
      if (f.sku_code) {
        const kw = String(f.sku_code).trim().toLowerCase();
        rows = rows.filter(r => String(r.sku_code || '').toLowerCase().includes(kw));
      }
      if (f.kw) {
        const kw = String(f.kw).trim().toLowerCase();
        rows = rows.filter(r => String(r.exception_no).toLowerCase().includes(kw)
          || String(r.doc_no || '').toLowerCase().includes(kw));
      }
      if (f.range_from || f.range_to) {
        rows = rows.filter(r => {
          const d = dateStr(r.created_at || '');
          if (f.range_from && d < f.range_from) return false;
          if (f.range_to && d > f.range_to) return false;
          return true;
        });
      }
      return rows.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    },
    hint: c => {
      if (!c.rows.length) return '暂无数据';
      const open = c.rows.filter(r => OPEN_STATUS.includes(r.status)).length;
      const closed = c.rows.filter(r => r.status === 'CLOSED');
      const avg = closed.length
        ? Math.round(closed.reduce((a, r) => a + num(r.duration_min), 0) / closed.length)
        : 0;
      return `本页 ${c.rows.length} 条，未闭环 ${open} 条${closed.length ? `；已闭环 ${closed.length} 条，平均处理 ${duration(avg)}` : ''}`;
    },
  });

  async function showDetail(no) {
    const t = await db.get('exception_ticket', no);
    const actions = (await db.all('exception_action', { where: { exception_no: no } }))
      .sort((a, b) => num(a.seq) - num(b.seq));

    openDocDrawer({
      title: `异常工单 ${no}`,
      sub: `${CAT_DICT[t.exc_cat] || '-'} · ${EXC_TYPE[t.exc_type]?.name || t.exc_type} · ${t.doc_type || ''} ${t.doc_no || ''}`,
      head: [
        { label: '处理状态', value: statusTag('EXCEPTION', t.status) },
        { label: '异常等级', value: toneTag(t.level || 'L1', LEVEL_TONE[t.level || 'L1'] || TONE.NEUTRAL, { noDot: true }) },
        { label: '异常大类', value: CAT_DICT[t.exc_cat] || t.exc_cat || '-' },
        { label: '来源', value: t.source === 'MANUAL' ? '人工登记' : '系统自动' },
        { label: '关联单据', value: `${t.doc_type || '-'} ${t.doc_no || ''}` },
        { label: 'SKU', value: t.sku_code || '-' },
        { label: '品名', value: t.sku_name || '-' },
        { label: '库位', value: t.location_code || '-' },
        { label: '应处理量', value: num(t.expect_qty) ? `${num(t.expect_qty)} 件` : '-' },
        { label: '实际量', value: num(t.actual_qty) ? `${num(t.actual_qty)} 件` : '-' },
        { label: '差异量', value: num(t.diff_qty) ? diffTag(num(t.diff_qty)) : '-' },
        { label: '处理人', value: t.owner || '未领取' },
        { label: '登记人', value: t.creator || '-' },
        { label: '登记时间', value: t.created_at ? dateTime(t.created_at) : '-' },
        { label: '关闭时间', value: t.closed_at ? dateTime(t.closed_at) : '-' },
        { label: '处理时长', value: t.duration_min ? duration(t.duration_min) : '未闭环' },
        { label: '处理方式', value: t.handle_type ? (HANDLE_NAMES[t.handle_type] || t.handle_type) : '-' },
        t.description ? { label: '异常描述', value: t.description, span: 'full' } : null,
        t.handle_remark ? { label: '处理说明', value: t.handle_remark, span: 'full' } : null,
      ].filter(Boolean),
      columns: [
        { key: 'seq', title: '序', width: 44, align: 'center' },
        { key: 'created_at', title: '时间', width: 132, display: r => dateTime(r.created_at) },
        { key: 'action', title: '动作', width: 170 },
        { key: 'handle_type', title: '处理方式', width: 110, display: r => (r.handle_type ? (HANDLE_NAMES[r.handle_type] || r.handle_type) : '-') },
        { key: 'inventory_effect', title: '库存影响', width: 200, display: r => r.inventory_effect || '-' },
        { key: 'operator', title: '操作人', width: 78 },
        { key: 'remark', title: '备注', width: 140, display: r => r.remark || '-' },
      ],
      rows: actions,
      notes: ['未闭环的异常工单会锁定对应单据（禁止发运/过账），闭环后系统自动尝试放行。'],
    });
  }

  return page;
}

export default {
  title: '异常记录查询',
  breadcrumb: ['查询统计', '异常记录查询'],
  mount,
  unmount() {},
};
