/**
 * 新增出库订单 — 出库链路源头单据
 *
 * 状态流转：草稿 → 待分配（已锁定库存）→ 已排波 → 拣货中 → 已拣货 → 已复核 → 待发运 → 已发运 → 已关闭
 * 本页只做「建单 / 锁定 / 取消 / 看进度」，拣货之后的操作在后续页面完成。
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import { confirmDialog } from '../../ui/components/modal.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { statusTag, toneTag } from '../../ui/components/tag.js?v=1.0.17';
import { money, dateStr, dateTime, pct } from '../../core/format.js?v=1.0.17';
import { TONE } from '../../core/enums.js?v=1.0.17';
import { navigate } from '../../core/router.js?v=1.0.17';
import { openOrderForm } from './orderForm.js?v=1.0.17';

const STATUS_OPTIONS = [
  { value: 'DRAFT', label: '草稿' },
  { value: 'ALLOCATED', label: '待分配' },
  { value: 'WAVED', label: '已排波' },
  { value: 'PICKING', label: '拣货中' },
  { value: 'PICKED', label: '已拣货' },
  { value: 'CHECKED', label: '已复核' },
  { value: 'PACKED', label: '待发运' },
  { value: 'SHIPPED', label: '已发运' },
  { value: 'CLOSED', label: '已关闭' },
  { value: 'EXCEPTION_HOLD', label: '异常锁定' },
  { value: 'CANCELLED', label: '已取消' },
];

const PRIORITY_MAP = {
  NORMAL: ['普通', TONE.NEUTRAL],
  HIGH: ['加急', TONE.WARN],
  URGENT: ['特急', TONE.DANGER],
};

/** 分配进度条（锁定 → 已拣） */
function progressCell(so) {
  const total = num(so.total_qty);
  if (!total) return h('span', { class: 't-muted' }, '-');
  const alloc = num(so.allocated_qty);
  const picked = num(so.picked_qty);
  const ap = Math.min(100, Math.round((alloc / total) * 100));
  const pp = Math.min(100, Math.round((picked / total) * 100));
  return h('div', { class: 'dt__progress', title: `锁定 ${alloc}/${total} · 已拣 ${picked}/${total}` },
    h('div', { class: 'dt__progress-bar' },
      h('i', { style: { width: ap + '%' } }),
      h('i', { class: 'is-putaway', style: { width: pp + '%' } })),
    h('div', { class: 'dt__progress-txt' }, `${picked}/${total}`));
}

export default {
  title: '新增出库订单',

  async mount(root) {
    const customers = await db.all('customer', { where: { status: 'ACTIVE' }, orderBy: [{ field: 'customer_code', dir: 'asc' }] });
    let inst = null;

    inst = createListPage(root, {
      title: '新增出库订单',
      desc: '提交即锁定库存并绑定库位 · 锁定时可用量减少、在库量不变，拣货才真正出库位',
      pageSize: 20,
      rowKey: 'order_no',
      selectable: 'single',
      defaultSort: { field: 'created_at', dir: 'desc' },

      filters: [
        { key: 'kw', label: '单号 / 客户 / 运单', type: 'text', width: 186, placeholder: '输入单号或客户名' },
        {
          key: 'customer', label: '客户', type: 'select',
          options: customers.map(c => ({ value: c.customer_code, label: c.customer_name })),
        },
        { key: 'status', label: '状态', type: 'select', options: STATUS_OPTIONS },
        { key: 'priority', label: '优先级', type: 'select', options: [{ value: 'NORMAL', label: '普通' }, { value: 'HIGH', label: '加急' }, { value: 'URGENT', label: '特急' }] },
        { key: 'range', label: '下单日期', type: 'daterange', startKey: 'startDate', endKey: 'endDate' },
      ],

      columns: [
        {
          key: 'order_no', title: '出库单号', width: 142, fixed: 'left', sortable: true,
          render: r => h('span', { class: 'dt__link t-mono', on: { click: () => showDetail(r.order_no) } }, r.order_no),
        },
        { key: 'customer_name', title: '客户', width: 132 },
        {
          key: 'priority', title: '优先级', width: 64, align: 'center',
          render: r => {
            const p = PRIORITY_MAP[r.priority] || PRIORITY_MAP.NORMAL;
            return toneTag(p[0], p[1], { sm: true, noDot: true });
          },
        },
        { key: 'status', title: '状态', width: 92, align: 'center', render: r => statusTag('SO', r.status) },
        { key: 'total_qty', title: '需求', width: 62, align: 'right', sortable: true },
        { key: 'allocated_qty', title: '已锁定', width: 74, align: 'right', sortable: true },
        { key: 'picked_qty', title: '已拣', width: 62, align: 'right' },
        { key: 'progress', title: '进度', width: 100, render: r => progressCell(r) },
        { key: 'promised_ship_at', title: '承诺发货', width: 72, render: r => { const d = dateStr(r.promised_ship_at); return h('span', { class: 't-mono t-xs', title: d }, d ? d.slice(5) : '-'); } },
        {
          key: '_op', title: '操作', width: 152, fixed: 'right',
          render: row => {
            const box = h('div', { class: 'dt__ops' });
            const view = h('button', { class: 'btn btn--text btn--sm' }, '查看');
            view.addEventListener('click', e => { e.stopPropagation(); showDetail(row.order_no); });
            box.appendChild(view);

            if (row.status === 'DRAFT') {
              const b = h('button', { class: 'btn btn--text btn--sm' }, '锁定库存');
              b.addEventListener('click', e => { e.stopPropagation(); doSubmit(row.order_no); });
              box.appendChild(b);
            }
            if (row.status === 'ALLOCATED') {
              const b = h('button', { class: 'btn btn--text btn--sm' }, '排波');
              b.addEventListener('click', e => { e.stopPropagation(); navigate('/outbound/wave'); });
              box.appendChild(b);
            }
            if (['PICKED'].includes(row.status)) {
              const b = h('button', { class: 'btn btn--text btn--sm' }, '复核');
              b.addEventListener('click', e => { e.stopPropagation(); navigate('/outbound/check'); });
              box.appendChild(b);
            }
            if (row.status === 'PACKED') {
              const b = h('button', { class: 'btn btn--text btn--sm' }, '发运');
              b.addEventListener('click', e => { e.stopPropagation(); navigate('/outbound/ship'); });
              box.appendChild(b);
            }
            return box;
          },
        },
      ],

      empty: { title: '暂无出库订单', hint: '点击底部「新增出库订单」创建；没有库存时请先到入库模块完成到货上架' },

      async fetchAll(f) {
        const where = {};
        if (f.customer) where.customer_code = f.customer;
        if (f.status) where.status = f.status;
        if (f.priority) where.priority = f.priority;
        if (f.startDate || f.endDate) {
          const cond = {};
          if (f.startDate) cond.gte = f.startDate;
          if (f.endDate) cond.lte = f.endDate;
          where.order_date = cond;
        }
        if (f.kw) {
          where.$or = [
            { order_no: { like: f.kw } },
            { customer_name: { like: f.kw } },
            { wave_no: { like: f.kw } },
            { waybill_no: { like: f.kw } },
          ];
        }
        return db.all('sales_order', { where, orderBy: [{ field: 'created_at', dir: 'desc' }] });
      },

      primaryActions: () => [
        { text: '新增出库订单', type: 'primary', perm: 'outbound.order.write', onClick: () => createOrder() },
        { text: '锁定库存', perm: 'outbound.order.write', onClick: ctx => submitSelected(ctx) },
        { text: '生成波次', perm: 'outbound.wave.write', onClick: () => navigate('/outbound/wave') },
        { text: '取消订单', type: 'danger', perm: 'outbound.order.write', onClick: ctx => cancelSelected(ctx) },
      ],

      hint: ctx => `共 ${ctx.rows.length} 张出库订单 · 「待分配」表示库存已锁定，取消订单会自动释放锁定`,
      onRowClick: row => showDetail(row.order_no),
    });

    /* ---------------- 业务动作 ---------------- */

    async function createOrder() {
      try {
        const ret = await openOrderForm();
        if (ret && ret.wantWave) navigate('/outbound/wave');
        inst.refresh();
      } catch (e) {
        toast.err(e && e.message ? e.message : '创建失败');
      }
    }

    async function doSubmit(orderNo) {
      const so = await db.get('sales_order', orderNo);
      if (!so) return toast.err('订单不存在');
      try {
        const res = await command('outbound.allocateOrder', { order_no: orderNo });
        toast.ok(`已锁定 ${res.allocated} 件库存（${res.parts} 个库位）`);
        inst.refresh();
      } catch (e) { toast.err(e.message); }
    }

    async function submitSelected(ctx) {
      const no = ctx.selection[0];
      if (!no) return toast.warn('请先勾选一张出库订单');
      const so = ctx.rows.find(r => r.order_no === no);
      if (!so) return;
      if (so.status !== 'DRAFT') return toast.warn(`当前状态「${so.status}」不需要锁定，只有草稿可锁定`);
      await doSubmit(no);
    }

    async function cancelSelected(ctx) {
      const no = ctx.selection[0];
      if (!no) return toast.warn('请先勾选一张出库订单');
      const so = ctx.rows.find(r => r.order_no === no);
      if (!so) return;

      const lockable = ['DRAFT', 'ALLOCATED', 'WAVED', 'EXCEPTION_HOLD'].includes(so.status);
      if (!lockable) {
        return toast.warn(`订单状态「${so.status}」，已进入拣货后的环节，不能取消`);
      }

      const ok = await confirmDialog({
        title: '取消出库订单',
        message: `确认取消 ${no}？`,
        detail: so.allocated_qty
          ? `该订单锁定了 ${so.allocated_qty} 件库存，取消后会自动解锁并回补可用量（写 UNLOCK 流水）。`
          : '该订单尚未锁定库存，取消不会产生库存流水。',
        okText: '确认取消', okType: 'danger', type: 'danger',
      });
      if (!ok) return;
      try {
        const res = await command('outbound.cancelOrder', { order_no: no, reason: '人工取消' });
        toast.ok(`已取消，释放 ${res.released} 条锁定`);
        inst.refresh();
      } catch (e) { toast.err(e.message); }
    }

    /* ---------------- 详情 ---------------- */

    async function showDetail(orderNo) {
      const so = await db.get('sales_order', orderNo);
      if (!so) return toast.err('订单不存在');

      const [lines, allocs, excs, checks] = await Promise.all([
        db.all('sales_order_line', { where: { order_no: orderNo }, orderBy: [{ field: 'line_no', dir: 'asc' }] }),
        db.all('outbound_allocation', { where: { order_no: orderNo }, orderBy: [{ field: 'alloc_seq', dir: 'asc' }] }),
        db.all('exception_ticket', { where: { doc_no: orderNo } }),
        db.all('check_pack', { where: { order_no: orderNo } }),
      ]);

      const allocLines = allocs.map(a => ({
        ...a,
        _progress: `${num(a.qty_picked)} / ${num(a.qty_alloc)}`,
        _sn: (a.serial_sns || []).length ? `${(a.serial_sns || []).length} 台` : '-',
      }));

      const extraNodes = [];

      if (allocs.length) {
        extraNodes.push(h('div', {},
          h('div', { class: 'doc-editor__lines-title' }, `库存分配明细（锁定 ${allocs.reduce((x, a) => x + num(a.qty_alloc), 0)} 件 · ${new Set(allocs.map(a => a.location_code)).size} 个库位）`),
          h('div', { class: 'check-list' },
            allocs.slice(0, 8).map(a => h('div', { class: 'check-item' },
              h('span', { class: 't-mono' }, a.location_code),
              h('span', { style: { margin: '0 8px' } }, `${a.sku_name} · 批次 ${a.batch_no || '-'} · 锁定 ${a.qty_alloc} 已拣 ${a.qty_picked || 0}`),
              toneTag(a.status, a.status === 'LOCKED' ? TONE.INFO : a.status === 'PICKED' ? TONE.SUCCESS : TONE.NEUTRAL, { sm: true, noDot: true }))),
            allocs.length > 8 ? h('div', { class: 't-xs t-muted' }, `… 另有 ${allocs.length - 8} 条分配记录`) : null)));
      }

      if (excs.length) {
        extraNodes.push(h('div', {},
          h('div', { class: 'doc-editor__lines-title' }, `关联异常工单（${excs.length}）`),
          h('div', { class: 'check-list' }, excs.map(e => h('div', { class: `check-item ${e.status === 'CLOSED' ? 'is-ok' : 'is-bad'}` },
            `${e.exception_no} · ${e.sku_name || ''} · ${e.description}`)))));
      }

      if (checks.length) {
        extraNodes.push(h('div', {},
          h('div', { class: 'doc-editor__lines-title' }, `复核 / 打包记录（${checks.length}）`),
          h('div', { class: 'check-list' }, checks.map(c => h('div', { class: `check-item ${c.result === 'PASS' ? 'is-ok' : 'is-bad'}` },
            `${c.check_no} · 应 ${c.expected_qty} 实 ${c.checked_qty} · ${c.result === 'PASS' ? '复核通过' : '复核不符'} · ${c.carton_count || 0} 箱`)))));
      }

      openDocDrawer({
        title: `出库订单 ${so.order_no}`,
        sub: `${so.customer_name} · ${dateTime(so.created_at)} 由 ${so.created_by} 创建`,
        head: [
          { label: '客户', value: so.customer_name },
          { label: '订单类型', value: so.order_type },
          { label: '优先级', value: (PRIORITY_MAP[so.priority] || PRIORITY_MAP.NORMAL)[0] },
          { label: '下单日期', value: dateStr(so.order_date) },
          { label: '承诺发货', value: dateStr(so.promised_ship_at) },
          { label: '需求数量', value: `${so.total_qty} 件` },
          { label: '已锁定', value: `${so.allocated_qty} 件` },
          { label: '已拣 / 已发', value: `${so.picked_qty || 0} / ${so.shipped_qty || 0} 件` },
          { label: '订单金额', value: money(so.amount) },
          { label: '波次', value: so.wave_no || '-' },
          { label: '运单号', value: so.waybill_no || '-' },
          { label: '单据状态', value: statusTag('SO', so.status) },
        ],
        columns: [
          { key: 'sku_code', title: 'SKU', width: 108 },
          { key: 'sku_name', title: '商品名称', width: 178 },
          { key: 'require_qty', title: '需求', width: 66, align: 'right' },
          { key: 'allocated_qty', title: '锁定', width: 66, align: 'right' },
          { key: 'picked_qty', title: '已拣', width: 66, align: 'right' },
          { key: 'checked_qty', title: '复核', width: 66, align: 'right' },
          { key: 'shipped_qty', title: '已发', width: 66, align: 'right' },
          { key: 'unit_price', title: '单价', width: 84, align: 'right', display: r => money(r.unit_price) },
          { key: 'amount', title: '金额', width: 96, align: 'right', display: r => money(r.amount) },
        ],
        rows: lines,
        summary: rows => [
          { label: '行数', value: rows.length },
          { label: '需求', value: rows.reduce((a, r) => a + num(r.require_qty), 0) },
          { label: '锁定', value: rows.reduce((a, r) => a + num(r.allocated_qty), 0) },
          { label: '已拣', value: rows.reduce((a, r) => a + num(r.picked_qty), 0) },
        ],
        extra: extraNodes.length ? h('div', {}, extraNodes) : null,
        notes: [
          '锁定阶段：qty_locked 增加、qty_available 减少，qty_on_hand 不变 —— 货还在货架上。',
          '拣货阶段：qty_on_hand 减少、qty_locked 减少 —— 货已离开货位进入发货区。',
          `完成进度：锁定 ${num(so.total_qty) ? pct(num(so.allocated_qty) / num(so.total_qty)) : '-'} · 拣货 ${num(so.total_qty) ? pct(num(so.picked_qty) / num(so.total_qty)) : '-'}`,
        ],
      });
    }

    return () => { if (inst) inst.destroy(); };
  },

  unmount() {},
};
