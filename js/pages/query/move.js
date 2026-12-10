/**
 * 移库历史查询 — 查询统计
 *
 * 以移库单为主视图，聚合明细得到「从哪个库区到哪个库区、搬了多少件」。
 * 下钻可看行级：源库位、目标库位、批次、库存状态、执行结果与失败原因。
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import { statusTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateTime, dateStr } from '../../core/format.js?v=1.0.17';

const MOVE_TYPE_DICT = {
  NORMAL: '普通移库',
  ADJUST: '整理移库',
  MERGE: '合并移库',
};

function mount(root, ctx) {
  void ctx;

  const page = createListPage(root, {
    title: '移库历史查询',
    desc: '按移库单号、SKU、源/目标库区、状态、时间筛选移库执行历史',
    filters: [
      { key: 'kw', label: '移库单号', type: 'text', width: 160, placeholder: '输入移库单号' },
      { key: 'sku_code', label: 'SKU', type: 'text', width: 130, placeholder: 'SKU 编码' },
      { key: 'location', label: '库位', type: 'text', width: 130, placeholder: '源或目标库位' },
      {
        key: 'status', label: '状态', type: 'select',
        options: [
          { value: 'SUBMITTED', label: '待执行' },
          { value: 'EXECUTED', label: '已执行' },
          { value: 'CANCELLED', label: '已取消' },
        ],
      },
      { key: 'range', label: '申请日期', type: 'daterange', startKey: 'range_from', endKey: 'range_to' },
    ],
    columns: [
      {
        key: 'move_no', title: '移库单号', width: 148, fixed: 'left',
        render: r => h('span', { class: 'dt__link t-mono', on: { click: () => showDetail(r.move_no) } }, r.move_no),
      },
      {
        key: 'move_type', title: '类型', width: 92,
        render: r => h('span', {}, MOVE_TYPE_DICT[r.move_type] || r.move_type || '-'),
      },
      {
        key: 'routeText', title: '移库路径', width: 196,
        render: r => h('span', { class: 't-mono t-xs', title: r.routeText }, r.routeText || '-'),
      },
      { key: 'line_count', title: '行数', width: 56, align: 'right' },
      { key: 'total_qty', title: '移库件数', width: 80, align: 'right' },
      {
        key: 'actual_qty', title: '实移件数', width: 84, align: 'right',
        render: r => (num(r.actualSum) === num(r.total_qty)
          ? h('span', {}, String(num(r.actualSum)))
          : h('span', { class: 't-warn' }, `${num(r.actualSum)} / ${num(r.total_qty)}`)),
      },
      { key: 'applicant', title: '申请人', width: 78, render: r => r.applicant || '-' },
      { key: 'status', title: '状态', width: 86, align: 'center', render: r => statusTag('MOVE', r.status) },
      {
        key: 'execute_at', title: '执行时间', width: 128,
        render: r => (r.execute_at ? dateTime(r.execute_at) : h('span', { class: 't-muted' }, '未执行')),
      },
    ],
    rowKey: 'move_no',
    defaultSort: { field: 'execute_at', dir: 'desc' },
    empty: { title: '没有符合条件的移库记录', hint: '调整筛选条件，或先在在库管理模块提交移库单' },
    async fetchAll(f) {
      const orders = await db.all('move_order');
      const lines = await db.all('move_order_line');

      const byNo = new Map();
      for (const l of lines) {
        if (!byNo.has(l.move_no)) byNo.set(l.move_no, []);
        byNo.get(l.move_no).push(l);
      }

      let rows = orders.map(o => {
        const ls = byNo.get(o.move_no) || [];
        const fromZones = new Set(ls.map(l => l.from_zone).filter(Boolean));
        const toZones = new Set(ls.map(l => l.to_zone).filter(Boolean));
        const actualSum = ls.reduce((a, l) => a + num(l.actual_qty), 0);
        // 单行移库直接给库位级路径，多行才退化成库区级，避免出现「Z-STO → Z-STO」这种没信息量的显示
        const routeText = ls.length === 1
          ? `${ls[0].from_location || '-'} → ${ls[0].to_location || '-'}`
          : `${Array.from(fromZones).join('/') || '-'} → ${Array.from(toZones).join('/') || '-'}`;
        return { ...o, fromZones, toZones, actualSum, routeText, _lines: ls };
      });

      if (f.status) rows = rows.filter(r => r.status === f.status);
      if (f.kw) {
        const kw = String(f.kw).trim().toLowerCase();
        rows = rows.filter(r => String(r.move_no).toLowerCase().includes(kw));
      }
      if (f.sku_code) {
        const kw = String(f.sku_code).trim().toLowerCase();
        rows = rows.filter(r => r._lines.some(l => String(l.sku_code).toLowerCase().includes(kw)));
      }
      if (f.location) {
        const kw = String(f.location).trim().toUpperCase();
        rows = rows.filter(r => r._lines.some(l =>
          String(l.from_location).toUpperCase().includes(kw) || String(l.to_location).toUpperCase().includes(kw)));
      }
      if (f.range_from || f.range_to) {
        rows = rows.filter(r => {
          const d = dateStr(r.apply_at || r.execute_at || '');
          if (f.range_from && d < f.range_from) return false;
          if (f.range_to && d > f.range_to) return false;
          return true;
        });
      }
      return rows.sort((a, b) => String(b.execute_at || b.apply_at || '').localeCompare(String(a.execute_at || a.apply_at || '')));
    },
    hint: c => {
      const qty = c.rows.reduce((a, r) => a + num(r.actualSum), 0);
      return c.rows.length
        ? `本页 ${c.rows.length} 张移库单，实际搬运合计 ${qty} 件`
        : '暂无数据';
    },
  });

  async function showDetail(moveNo) {
    const o = await db.get('move_order', moveNo);
    const lines = (await db.all('move_order_line', { where: { move_no: moveNo } }))
      .sort((a, b) => num(a.line_no) - num(b.line_no));

    openDocDrawer({
      title: `移库单 ${moveNo}`,
      sub: `${MOVE_TYPE_DICT[o.move_type] || o.move_type || '-'} · ${lines.length} 行 · 申请人 ${o.applicant || '-'}`,
      head: [
        { label: '状态', value: statusTag('MOVE', o.status) },
        { label: '移库类型', value: MOVE_TYPE_DICT[o.move_type] || o.move_type || '-' },
        { label: '行数', value: String(lines.length) },
        { label: '移库件数', value: `${num(o.total_qty)} 件` },
        { label: '申请人', value: o.applicant || '-' },
        { label: '申请时间', value: o.apply_at ? dateTime(o.apply_at) : '-' },
        { label: '执行时间', value: o.execute_at ? dateTime(o.execute_at) : '未执行' },
        { label: '备注', value: o.remark || '-', span: 'full' },
      ],
      columns: [
        { key: 'line_no', title: '行', width: 44, align: 'center' },
        { key: 'sku_code', title: 'SKU', width: 100 },
        { key: 'batch_no', title: '批次', width: 106 },
        { key: 'stock_status', title: '库存状态', width: 84, align: 'center', display: r => statusTag('STOCK', r.stock_status) },
        { key: 'from_location', title: '源库位', width: 90 },
        { key: 'to_location', title: '目标库位', width: 90 },
        { key: 'qty', title: '计划', width: 58, align: 'right' },
        { key: 'actual_qty', title: '实移', width: 58, align: 'right' },
        { key: 'status', title: '行状态', width: 80, align: 'center', display: r => statusTag('MOVE', r.status) },
        {
          key: 'fail_reason', title: '失败原因', width: 140,
          display: r => r.fail_reason || '-',
        },
      ],
      rows: lines,
      notes: [
        '移库执行为「源库位减、目标库位加」的同事务双写，任一边失败则整单回滚，不会出现半搬状态。',
        '冻结库存禁止移库；序列号商品随移时会成对写 MOVE_OUT / MOVE_IN 事件，保证 IMEI 轨迹连续。',
      ],
    });
  }

  return page;
}

export default {
  title: '移库历史查询',
  breadcrumb: ['查询统计', '移库历史查询'],
  mount,
  unmount() {},
};
