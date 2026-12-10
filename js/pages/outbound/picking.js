/**
 * 拣货完成确认 — 拣货任务列表
 *
 * 一个拣货任务对应一个波次。任务行按库位拣货顺序排列，
 * 录入实拣数量后：库存出库位（在库-、锁定-），差异行自动开异常并锁单。
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { statusTag, toneTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateTime, pct } from '../../core/format.js?v=1.0.17';
import { TONE } from '../../core/enums.js?v=1.0.17';
import { navigate } from '../../core/router.js?v=1.0.17';
import { openPickingForm } from './pickingForm.js?v=1.0.17';

const STATUS_OPTIONS = [
  { value: 'CREATED', label: '待拣货' },
  { value: 'ASSIGNED', label: '已分配' },
  { value: 'PICKING', label: '拣货中' },
  { value: 'PICKED', label: '已拣货' },
  { value: 'SHORT_PICKED', label: '短拣异常' },
];

export default {
  title: '拣货完成确认',

  async mount(root) {
    let inst = null;

    inst = createListPage(root, {
      title: '拣货完成确认',
      desc: '按库位顺序拣货 · 实拣 ≠ 应拣自动开异常并锁定订单，禁止进入复核',
      pageSize: 20,
      rowKey: 'picking_no',
      selectable: 'none',
      defaultSort: { field: 'picking_no', dir: 'desc' },

      filters: [
        { key: 'kw', label: '拣货单 / 波次', type: 'text', width: 180, placeholder: '输入拣货单号或波次号' },
        { key: 'status', label: '状态', type: 'select', options: STATUS_OPTIONS },
        { key: 'scope', label: '处理范围', type: 'select', options: [{ value: 'todo', label: '仅未完成' }, { value: 'all', label: '全部' }] },
      ],

      columns: [
        {
          key: 'picking_no', title: '拣货单号', width: 140, fixed: 'left', sortable: true,
          render: r => h('span', { class: 'dt__link t-mono', on: { click: () => showDetail(r.picking_no) } }, r.picking_no),
        },
        { key: 'wave_no', title: '波次', width: 126, render: r => h('span', { class: 't-mono t-xs' }, r.wave_no || '-') },
        {
          key: 'pick_mode', title: '拣货方式', width: 84, align: 'center',
          render: r => toneTag(r.pick_mode === 'ORDER' ? '按单拣货' : '批量拣货', TONE.INFO, { sm: true, noDot: true }),
        },
        { key: 'line_count', title: '行数', width: 48, align: 'right' },
        { key: 'total_qty', title: '应拣', width: 60, align: 'right', sortable: true },
        { key: 'picked_qty', title: '已拣', width: 60, align: 'right' },
        {
          key: 'diff_qty', title: '差异', width: 62, align: 'right',
          render: r => num(r.diff_qty) ? h('span', { class: 't-danger' }, String(r.diff_qty)) : h('span', { class: 't-muted' }, '-'),
        },
        { key: 'status', title: '状态', width: 96, align: 'center', render: r => statusTag('PICKING', r.status) },
        {
          key: '_progress', title: '进度', width: 84, align: 'right',
          render: r => {
            const t = num(r.total_qty);
            if (!t) return h('span', { class: 't-muted' }, '-');
            const rate = num(r.picked_qty) / t;
            return h('span', { class: rate >= 1 ? 't-success' : '' }, pct(rate));
          },
        },
        { key: 'assignee', title: '拣货员', width: 78, render: r => r.assignee || h('span', { class: 't-muted' }, '未指派') },
        {
          key: '_op', title: '操作', width: 132, fixed: 'right',
          render: row => {
            const box = h('div', { class: 'dt__ops' });
            const view = h('button', { class: 'btn btn--text btn--sm' }, '明细');
            view.addEventListener('click', e => { e.stopPropagation(); showDetail(row.picking_no); });
            box.appendChild(view);

            if (['CREATED', 'ASSIGNED', 'PICKING', 'SHORT_PICKED'].includes(row.status)) {
              const b = h('button', { class: 'btn btn--text btn--sm' }, '确认拣货');
              b.addEventListener('click', e => { e.stopPropagation(); doPick(row.picking_no); });
              box.appendChild(b);
            } else {
              const b = h('button', { class: 'btn btn--text btn--sm' }, '去复核');
              b.addEventListener('click', e => { e.stopPropagation(); navigate('/outbound/check'); });
              box.appendChild(b);
            }
            return box;
          },
        },
      ],

      empty: { title: '没有拣货任务', hint: '拣货任务由波次自动生成：先到「生成拣货波次」勾选订单合并成波' },

      async fetchAll(f) {
        const where = {};
        if (f.status) where.status = f.status;
        else if (f.scope !== 'all') where.status = { in: ['CREATED', 'ASSIGNED', 'PICKING', 'SHORT_PICKED'] };

        let rows = await db.all('picking_task', { where });
        const kw = (f.kw || '').trim().toLowerCase();
        if (kw) rows = rows.filter(r => `${r.picking_no}${r.wave_no}`.toLowerCase().includes(kw));
        return rows.sort((a, b) => String(b.picking_no).localeCompare(String(a.picking_no)));
      },

      primaryActions: () => [
        { text: '生成拣货波次', type: 'primary', perm: 'outbound.wave.write', onClick: () => navigate('/outbound/wave') },
        { text: '去复核', perm: 'outbound.check.view', onClick: () => navigate('/outbound/check') },
        { text: '刷新', onClick: ctx => ctx.refresh() },
      ],

      hint: ctx => `共 ${ctx.rows.length} 个拣货任务 · 差异行会自动生成异常工单，需先闭环才能复核`,
      onRowClick: row => showDetail(row.picking_no),
    });

    /* ---------------- 动作 ---------------- */

    async function doPick(pickingNo) {
      try {
        const ret = await openPickingForm(pickingNo);
        inst.refresh();
        if (ret && ret.gotoException) navigate('/exception/handle');
      } catch (e) {
        toast.err(e && e.message ? e.message : '拣货失败');
      }
    }

    /* ---------------- 详情 ---------------- */

    async function showDetail(pickingNo) {
      const task = await db.get('picking_task', pickingNo);
      if (!task) return toast.err('拣货任务不存在');
      const lines = await db.all('picking_task_line', { where: { picking_no: pickingNo }, orderBy: [{ field: 'line_no', dir: 'asc' }] });

      const snCount = lines.reduce((a, l) => a + (l.serial_sns || []).length, 0);

      openDocDrawer({
        title: `拣货任务 ${task.picking_no}`,
        sub: `波次 ${task.wave_no} · ${task.line_count} 行 / 应拣 ${task.total_qty} 件${task.assignee ? ` · 拣货员 ${task.assignee}` : ''}`,
        head: [
          { label: '波次号', value: task.wave_no },
          { label: '拣货方式', value: task.pick_mode === 'ORDER' ? '按单拣货' : '批量拣货' },
          { label: '行数', value: `${task.line_count} 行` },
          { label: '应拣数量', value: `${task.total_qty} 件` },
          { label: '已拣数量', value: `${task.picked_qty || 0} 件` },
          { label: '差异数量', value: num(task.diff_qty) ? `${task.diff_qty} 件` : '无' },
          { label: '拣货员', value: task.assignee || '未指派' },
          { label: '开始时间', value: task.start_at ? dateTime(task.start_at) : '-' },
          { label: '完成时间', value: task.finish_at ? dateTime(task.finish_at) : '-' },
          { label: '状态', value: statusTag('PICKING', task.status) },
        ],
        columns: [
          { key: 'pick_seq', title: '拣货序', width: 62, align: 'center' },
          { key: 'location_code', title: '库位', width: 92 },
          { key: 'sku_code', title: 'SKU', width: 104 },
          { key: 'sku_name', title: '商品名称', width: 170 },
          { key: 'batch_no', title: '批次号', width: 118 },
          { key: 'order_no', title: '所属订单', width: 132 },
          { key: 'require_qty', title: '应拣', width: 64, align: 'right' },
          { key: 'actual_qty', title: '实拣', width: 64, align: 'right' },
          {
            key: 'diff_qty', title: '差异', width: 64, align: 'right',
            display: r => {
              const d = num(r.diff_qty);
              if (!d) return h('span', { class: 't-muted' }, '-');
              return h('span', { class: 't-danger' }, (d > 0 ? '+' : '') + d);
            },
          },
          {
            key: 'serial_sns', title: 'IMEI', width: 76, align: 'right',
            display: r => (r.serial_sns || []).length ? `${(r.serial_sns || []).length} 台` : '-',
          },
          { key: 'status', title: '行状态', width: 92, align: 'center', display: r => statusTag('PICKING', r.status) },
        ],
        rows: lines,
        summary: rows => [
          { label: '行数', value: rows.length },
          { label: '应拣', value: rows.reduce((a, r) => a + num(r.require_qty), 0) },
          { label: '实拣', value: rows.reduce((a, r) => a + num(r.actual_qty), 0) },
          { label: '差异', value: rows.reduce((a, r) => a + Math.abs(num(r.diff_qty)), 0) },
        ],
        notes: [
          `本次拣货采集序列号 ${snCount} 台，序列号状态由「在库」变为「已拣」。`,
          '拣货完成后货已在发货区，QTY 从货位台账扣除；短拣部分在发运时释放残余锁定。',
        ],
      });
    }

    return () => { if (inst) inst.destroy(); };
  },

  unmount() {},
};
