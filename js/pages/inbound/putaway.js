/**
 * 上架作业 — 生成上架任务、推荐存储库位、确认上架后正式入账
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { statusTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateTime, pct } from '../../core/format.js?v=1.0.17';
import { navigate } from '../../core/router.js?v=1.0.17';
import { openPutawayForm } from './putawayForm.js?v=1.0.17';

const STATUS_OPTIONS = [
  { value: 'CREATED', label: '待上架' },
  { value: 'IN_PROGRESS', label: '上架中' },
  { value: 'COMPLETED', label: '已上架' },
  { value: 'SUSPENDED', label: '异常挂起' },
  { value: 'CANCELLED', label: '已取消' },
];

function progressCell(task) {
  const total = num(task.total_qty);
  const done = num(task.done_qty);
  if (!total) return h('span', { class: 't-muted' }, '-');
  const p = Math.min(100, Math.round((done / total) * 100));
  return h('div', { class: 'dt__progress', title: `${done}/${total}` },
    h('div', { class: 'dt__progress-bar' }, h('i', { style: { width: p + '%' } })),
    h('div', { class: 'dt__progress-txt' }, `${done}/${total}`));
}

export default {
  title: '上架作业',

  async mount(root) {
    let inst = null;

    inst = createListPage(root, {
      title: '上架作业',
      desc: '良品正式入账的动作 · 确认上架才生成 PUTAWAY 流水并计入可分配库存',
      pageSize: 20,
      rowKey: 'putaway_no',
      selectable: 'single',
      defaultSort: { field: 'created_at', dir: 'desc' },

      filters: [
        { key: 'kw', label: '上架单 / 收货单', type: 'text', width: 180, placeholder: '输入上架单号或收货单号' },
        { key: 'status', label: '状态', type: 'select', options: STATUS_OPTIONS },
        { key: 'range', label: '创建日期', type: 'daterange', startKey: 'startDate', endKey: 'endDate' },
      ],

      columns: [
        {
          key: 'putaway_no', title: '上架单号', width: 142, fixed: 'left',
          render: r => h('span', { class: 'dt__link t-mono', on: { click: () => showDetail(r.putaway_no) } }, r.putaway_no),
        },
        { key: 'receipt_no', title: '收货单', width: 138, render: r => h('span', { class: 't-mono t-xs' }, r.receipt_no) },
        { key: 'asn_no', title: 'ASN', width: 138, render: r => h('span', { class: 't-mono t-xs' }, r.asn_no || '-') },
        { key: 'line_count', title: '行数', width: 58, align: 'right' },
        { key: 'total_qty', title: '待上架', width: 82, align: 'right', sortable: true },
        { key: 'done_qty', title: '已上架', width: 82, align: 'right', sortable: true },
        { key: 'progress', title: '进度', width: 120, render: r => progressCell(r) },
        {
          key: 'assignee', title: '作业员', width: 90,
          render: r => r.assignee || h('span', { class: 't-muted' }, '未分配'),
        },
        { key: 'created_at', title: '创建时间', width: 130, render: r => dateTime(r.created_at) },
        {
          key: 'finish_at', title: '完成时间', width: 130,
          render: r => (r.finish_at ? dateTime(r.finish_at) : h('span', { class: 't-muted' }, '-')),
        },
        { key: 'status', title: '状态', width: 100, align: 'center', render: r => statusTag('PUTAWAY', r.status) },
        {
          key: '_op', title: '操作', width: 132, fixed: 'right',
          render: row => {
            const box = h('div', { class: 'dt__ops' });
            const view = h('button', { class: 'btn btn--text btn--sm' }, '详情');
            view.addEventListener('click', e => { e.stopPropagation(); showDetail(row.putaway_no); });
            box.appendChild(view);
            if (['CREATED', 'IN_PROGRESS'].includes(row.status)) {
              const b = h('button', { class: 'btn btn--text btn--sm' }, '上架');
              b.addEventListener('click', e => { e.stopPropagation(); doPutaway(row.putaway_no); });
              box.appendChild(b);
            }
            return box;
          },
        },
      ],

      empty: {
        title: '暂无上架任务',
        hint: '上架任务在「入库预检 → 质检完成」时自动生成，无需手工创建',
      },

      async fetchAll(f) {
        const where = {};
        if (f.status) where.status = f.status;
        if (f.startDate) where.created_at = { ...(where.created_at || {}), gte: f.startDate };
        if (f.endDate) where.created_at = { ...(where.created_at || {}), lte: f.endDate + 'T23:59' };
        if (f.kw) {
          where.$or = [
            { putaway_no: { like: f.kw } },
            { receipt_no: { like: f.kw } },
            { asn_no: { like: f.kw } },
          ];
        }
        return db.all('putaway_task', { where, orderBy: [{ field: 'created_at', dir: 'desc' }] });
      },

      primaryActions: ctx => [
        {
          text: '确认上架', type: 'primary', perm: 'inbound.putaway.write',
          onClick: c => {
            const no = c.selection[0];
            if (!no) return toast.warn('请先勾选一条上架任务');
            const row = c.rows.find(r => r.putaway_no === no);
            if (!['CREATED', 'IN_PROGRESS'].includes(row.status)) {
              return toast.warn(`任务状态「${row.status}」不可上架`);
            }
            doPutaway(no);
          },
        },
        {
          text: '查看明细', perm: 'inbound.putaway.view',
          onClick: c => {
            const no = c.selection[0];
            if (!no) return toast.warn('请先勾选一条上架任务');
            showDetail(no);
          },
        },
        { text: '入库预检', perm: 'inbound.arrival.view', onClick: () => navigate('/inbound/arrival') },
      ],

      hint: ctx => {
        const pending = ctx.rows.filter(r => ['CREATED', 'IN_PROGRESS'].includes(r.status));
        const qty = pending.reduce((a, r) => a + num(r.total_qty) - num(r.done_qty), 0);
        return `共 ${ctx.rows.length} 个上架任务 · ${pending.length} 个未完成，待上架 ${qty} 件（未上架前库存挂在收货暂存位）`;
      },

      onRowClick: row => showDetail(row.putaway_no),
    });

    async function doPutaway(putawayNo) {
      try {
        const ret = await openPutawayForm(putawayNo);
        inst.refresh();
        if (ret) {
          toast.ok(`本次上架 ${ret.doneQty} 件`);
        }
      } catch (e) { toast.err(e.message || '上架失败'); }
    }

    async function showDetail(putawayNo) {
      const task = await db.get('putaway_task', putawayNo);
      if (!task) return toast.err('任务不存在');
      const lines = await db.all('putaway_task_line', { where: { putaway_no: putawayNo }, orderBy: [{ field: 'line_no', dir: 'asc' }] });
      const receipt = await db.get('receipt', task.receipt_no);

      openDocDrawer({
        title: `上架任务 ${task.putaway_no}`,
        sub: `收货单 ${task.receipt_no} · 生成于 ${dateTime(task.created_at)}`,
        head: [
          { label: '收货单', value: task.receipt_no },
          { label: 'ASN', value: task.asn_no || '-' },
          { label: '供应商', value: receipt ? receipt.supplier_name : '-' },
          { label: '源库位', value: (lines[0] && lines[0].from_location) || '-' },
          { label: '行数', value: `${task.line_count} 行` },
          { label: '待上架数量', value: `${task.total_qty} 件` },
          { label: '已上架数量', value: `${task.done_qty} 件` },
          { label: '完成度', value: num(task.total_qty) ? pct(num(task.done_qty) / num(task.total_qty)) : '-' },
          { label: '作业员', value: task.assignee || '未分配' },
          { label: '状态', value: statusTag('PUTAWAY', task.status) },
        ],
        columns: [
          { key: 'sku_code', title: 'SKU', width: 108 },
          { key: 'sku_name', title: '商品名称', width: 176 },
          { key: 'batch_no', title: '批次号', width: 120 },
          { key: 'qty', title: '待上架', width: 76, align: 'right' },
          { key: 'from_location', title: '源库位', width: 100 },
          { key: 'suggest_location', title: '推荐库位', width: 100 },
          { key: 'target_location', title: '目标库位', width: 100 },
          { key: 'actual_qty', title: '实上数量', width: 84, align: 'right' },
          { key: 'serial_count', title: 'IMEI', width: 64, align: 'right' },
          { key: 'remark', title: '推荐理由', width: 220 },
        ],
        rows: lines,
        summary: rows => [
          { label: '待上架', value: rows.reduce((a, r) => a + num(r.qty), 0) },
          { label: '实上架', value: rows.reduce((a, r) => a + num(r.actual_qty), 0) },
        ],
        notes: [
          '推荐库位规则：同类就近合并（+100）→ 重下轻上（层数越低分数越高）→ 巷道靠前（rack 越小越靠前）。',
          '目标库位必须满足容量、混放规则与库位状态校验，否则提交会被拒绝。',
        ],
      });
    }

    return () => { if (inst) inst.destroy(); };
  },

  unmount() {},
};
