/**
 * 拣货结果查询 — 查询统计
 *
 * 以拣货任务为主视图，可下钻到行级（库位、批次、应拣/实拣/差异、采集的 IMEI）。
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import { statusTag, toneTag, diffTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateTime, dateStr, pct } from '../../core/format.js?v=1.0.17';
import { TONE } from '../../core/enums.js?v=1.0.17';

function mount(root, ctx) {
  void ctx;

  const page = createListPage(root, {
    title: '拣货结果查询',
    desc: '按波次号、订单号、SKU、时间、作业状态筛选拣货结果',
    filters: [
      { key: 'kw', label: '拣货单 / 波次', type: 'text', width: 180, placeholder: '输入拣货单号或波次号' },
      { key: 'order_no', label: '订单号', type: 'text', width: 160, placeholder: '输入出库订单号' },
      { key: 'sku_code', label: 'SKU', type: 'text', width: 130, placeholder: 'SKU 编码' },
      {
        key: 'status', label: '作业状态', type: 'select',
        options: [
          { value: 'CREATED', label: '待拣货' },
          { value: 'PICKING', label: '拣货中' },
          { value: 'PICKED', label: '已拣货' },
          { value: 'SHORT_PICKED', label: '短拣异常' },
        ],
      },
      { key: 'range', label: '作业日期', type: 'daterange', startKey: 'range_from', endKey: 'range_to' },
    ],
    columns: [
      {
        key: 'picking_no', title: '拣货单号', width: 138, fixed: 'left',
        render: r => h('span', { class: 'dt__link t-mono', on: { click: () => showDetail(r.picking_no) } }, r.picking_no),
      },
      { key: 'wave_no', title: '波次', width: 126, render: r => h('span', { class: 't-mono t-xs' }, r.wave_no || '-') },
      {
        key: 'order_count', title: '订单数', width: 66, align: 'right',
        render: r => (r.order_count > 1 ? h('b', { class: 't-primary' }, String(r.order_count)) : String(r.order_count)),
      },
      { key: 'line_count', title: '行数', width: 54, align: 'right' },
      { key: 'require_qty', title: '应拣', width: 64, align: 'right' },
      { key: 'actual_qty', title: '实拣', width: 64, align: 'right' },
      {
        key: 'diff_qty', title: '差异', width: 66, align: 'right',
        render: r => (num(r.diff_qty) ? diffTag(-num(r.diff_qty)) : h('span', { class: 't-success' }, '无差异')),
      },
      {
        key: '_rate', title: '拣货准确率', width: 92, align: 'right',
        render: r => {
          const req = num(r.require_qty);
          if (!req) return h('span', { class: 't-muted' }, '-');
          const rate = 1 - Math.abs(num(r.diff_qty)) / req;
          return toneTag(pct(rate), rate >= 0.99 ? TONE.SUCCESS : TONE.WARN, { sm: true, noDot: true });
        },
      },
      { key: 'assignee', title: '拣货员', width: 80, render: r => r.assignee || h('span', { class: 't-muted' }, '-') },
      { key: 'status', title: '状态', width: 88, align: 'center', render: r => statusTag('PICKING', r.status) },
      {
        key: 'finished_at', title: '完成时间', width: 128,
        render: r => (r.finished_at ? dateTime(r.finished_at) : h('span', { class: 't-muted' }, '进行中')),
      },
    ],
    rowKey: 'picking_no',
    defaultSort: { field: 'finished_at', dir: 'desc' },
    empty: { title: '没有符合条件的拣货记录', hint: '调整筛选条件，或先在出库模块生成波次并拣货' },
    async fetchAll(f) {
      const tasks = await db.all('picking_task');
      const lines = await db.all('picking_task_line');

      const byTask = new Map();
      for (const l of lines) {
        if (!byTask.has(l.picking_no)) byTask.set(l.picking_no, []);
        byTask.get(l.picking_no).push(l);
      }

      let rows = tasks.map(t => {
        const ls = byTask.get(t.picking_no) || [];
        const orderSet = new Set(ls.map(l => l.order_no));
        const requireQty = ls.reduce((a, l) => a + num(l.require_qty), 0);
        const actualQty = ls.reduce((a, l) => a + num(l.actual_qty), 0);
        return {
          ...t,
          line_count: ls.length,
          order_count: orderSet.size,
          require_qty: requireQty,
          actual_qty: actualQty,
          diff_qty: actualQty - requireQty,
        };
      });

      if (f.status) rows = rows.filter(r => r.status === f.status);
      if (f.kw) {
        const kw = String(f.kw).trim().toLowerCase();
        rows = rows.filter(r => String(r.picking_no).toLowerCase().includes(kw)
          || String(r.wave_no).toLowerCase().includes(kw));
      }
      if (f.sku_code) {
        const kw = String(f.sku_code).trim().toLowerCase();
        const hit = new Set(lines.filter(l => String(l.sku_code).toLowerCase().includes(kw)).map(l => l.picking_no));
        rows = rows.filter(r => hit.has(r.picking_no));
      }
      if (f.order_no) {
        const kw = String(f.order_no).trim().toLowerCase();
        const hit = new Set(lines.filter(l => String(l.order_no).toLowerCase().includes(kw)).map(l => l.picking_no));
        rows = rows.filter(r => hit.has(r.picking_no));
      }
      if (f.range_from || f.range_to) {
        rows = rows.filter(r => {
          const d = dateStr(r.start_at || r.finished_at || '');
          if (f.range_from && d < f.range_from) return false;
          if (f.range_to && d > f.range_to) return false;
          return true;
        });
      }
      return rows.sort((a, b) => String(b.finished_at || b.picking_no).localeCompare(String(a.finished_at || a.picking_no)));
    },
    hint: c => {
      const total = c.rows.reduce((a, r) => a + num(r.actual_qty), 0);
      const diff = c.rows.reduce((a, r) => a + Math.abs(num(r.diff_qty)), 0);
      return c.rows.length
        ? `本页 ${c.rows.length} 张拣货单，实拣合计 ${total} 件，绝对差异 ${diff} 件`
        : '暂无数据';
    },
  });

  async function showDetail(pickingNo) {
    const t = await db.get('picking_task', pickingNo);
    const lines = (await db.all('picking_task_line')).filter(l => l.picking_no === pickingNo)
      .sort((a, b) => num(a.pick_seq || a.line_no) - num(b.pick_seq || b.line_no));
    openDocDrawer({
      title: `拣货单 ${pickingNo}`,
      sub: `波次 ${t.wave_no || '-'} · ${lines.length} 行 · ${t.assignee || '未指派'}`,
      head: [
        { label: '状态', value: statusTag('PICKING', t.status) },
        { label: '波次', value: t.wave_no || '-' },
        { label: '拣货员', value: t.assignee || '-' },
        { label: '开始时间', value: t.start_at ? dateTime(t.start_at) : '-' },
        { label: '完成时间', value: t.finished_at ? dateTime(t.finished_at) : '-' },
        { label: '行数', value: String(lines.length) },
      ],
      columns: [
        { key: 'pick_seq', title: '序', width: 44, align: 'center' },
        { key: 'order_no', title: '订单号', width: 138 },
        { key: 'location_code', title: '库位', width: 90 },
        { key: 'sku_code', title: 'SKU', width: 100 },
        { key: 'batch_no', title: '批次', width: 108 },
        { key: 'require_qty', title: '应拣', width: 62, align: 'right' },
        { key: 'actual_qty', title: '实拣', width: 62, align: 'right' },
        {
          key: 'diff_qty', title: '差异', width: 64, align: 'right',
          display: r => (num(r.diff_qty) ? diffTag(num(r.diff_qty)) : '-'),
        },
        {
          key: 'serial_sns', title: '采集 IMEI', width: 200,
          display: r => (Array.isArray(r.serial_sns) && r.serial_sns.length
            ? h('span', { class: 't-mono t-xs', title: r.serial_sns.join('\n') }, `${r.serial_sns.length} 台`)
            : '-'),
        },
      ],
      rows: lines,
      notes: ['拣货即扣减库位在库量并生成 PICK 流水；短拣会同时锁定订单并开拣货差异异常单。'],
    });
  }

  return page;
}

export default {
  title: '拣货结果查询',
  breadcrumb: ['查询统计', '拣货结果查询'],
  mount,
  unmount() {},
};
