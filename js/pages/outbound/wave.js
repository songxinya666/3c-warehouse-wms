/**
 * 生成拣货波次 — 把多张「待分配」订单合并成一个波次
 *
 * 波次 = 拣货批次。系统把所选订单已锁定的分配明细按库位拣货顺序（pick_seq）汇总，
 * 生成一个拣货任务 + N 行拣货明细，拣货员按顺序一次走完多个订单。
 */

import { h, clear, num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import { confirmDialog } from '../../ui/components/modal.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { statusTag, toneTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateStr, dateTime, pct } from '../../core/format.js?v=1.0.17';
import { TONE } from '../../core/enums.js?v=1.0.17';
import { navigate } from '../../core/router.js?v=1.0.17';

const TABS = [
  { key: 'orders', label: '待排波订单', desc: '已锁定库存、尚未加入波次的出库订单' },
  { key: 'waves', label: '波次任务', desc: '已生成的历史波次与拣货任务' },
];

export default {
  title: '生成拣货波次',

  async mount(root) {
    let tab = 'orders';
    let inst = null;

    const tabBar = h('div', { class: 'seg seg--page' });
    const tabBtns = new Map();
    for (const t of TABS) {
      const b = h('button', { class: 'seg__item', title: t.desc }, t.label);
      b.addEventListener('click', () => switchTab(t.key));
      tabBtns.set(t.key, b);
      tabBar.appendChild(b);
    }
    function paintTabs() {
      for (const [k, b] of tabBtns) b.classList.toggle('is-active', k === tab);
    }

    function switchTab(key) {
      if (key === tab) return;
      tab = key;
      if (inst) { inst.destroy(); inst = null; }
      build();
    }

    function build() {
      clear(root);
      paintTabs();
      inst = createListPage(root, tab === 'orders' ? ordersCfg() : wavesCfg());
      paintTabs();
    }

    /* ==================== 待排波订单 ==================== */
    function ordersCfg() {
      return {
        title: '生成拣货波次',
        desc: '勾选「待分配」订单合并成波次 · 系统按库位拣货顺序汇总，生成一趟拣货任务',
        pageSize: 20,
        rowKey: 'order_no',
        selectable: 'multi',
        defaultSort: { field: 'created_at', dir: 'asc' },
        headExtra: tabBar,

        filters: [
          { key: 'kw', label: '单号 / 客户', type: 'text', width: 176, placeholder: '输入出库单号或客户' },
          { key: 'priority', label: '优先级', type: 'select', options: [{ value: 'NORMAL', label: '普通' }, { value: 'HIGH', label: '加急' }, { value: 'URGENT', label: '特急' }] },
        ],

        columns: [
          {
            key: 'order_no', title: '出库单号', width: 142, fixed: 'left',
            render: r => h('span', { class: 'dt__link t-mono', on: { click: () => showOrderDetail(r.order_no) } }, r.order_no),
          },
          { key: 'customer_name', title: '客户', width: 140 },
          {
            key: 'priority', title: '优先级', width: 78, align: 'center',
            render: r => toneTag(r.priority === 'URGENT' ? '特急' : r.priority === 'HIGH' ? '加急' : '普通',
              r.priority === 'URGENT' ? TONE.DANGER : r.priority === 'HIGH' ? TONE.WARN : TONE.NEUTRAL, { sm: true, noDot: true }),
          },
          { key: 'promised_ship_at', title: '承诺发货', width: 92, render: r => dateStr(r.promised_ship_at) },
          { key: 'line_count', title: '行数', width: 48, align: 'right' },
          { key: 'total_qty', title: '需求', width: 72, align: 'right', sortable: true },
          { key: 'allocated_qty', title: '已锁定', width: 70, align: 'right', sortable: true },
          {
            key: '_ready', title: '可排波', width: 72, align: 'center',
            render: r => (num(r.allocated_qty) > 0 && r.allocated_qty >= r.total_qty)
              ? toneTag('整单', TONE.SUCCESS, { sm: true, noDot: true })
              : toneTag('部分', TONE.WARN, { sm: true, noDot: true }),
          },
          { key: 'status', title: '状态', width: 96, align: 'center', render: r => statusTag('SO', r.status) },
        ],

        empty: { title: '没有已锁定库存的订单', hint: '先在「新增出库订单」创建订单并锁定库存，再回来生成波次' },

        async fetchAll(f) {
          const where = { status: 'ALLOCATED' };
          if (f.priority) where.priority = f.priority;
          let rows = await db.all('sales_order', { where, orderBy: [{ field: 'created_at', dir: 'asc' }] });
          const kw = (f.kw || '').trim().toLowerCase();
          if (kw) rows = rows.filter(r => `${r.order_no}${r.customer_name}`.toLowerCase().includes(kw));
          return rows;
        },

        primaryActions: ctx => [
          {
            text: `生成波次${ctx.selection.length ? `（${ctx.selection.length} 单）` : ''}`,
            type: 'primary', perm: 'outbound.wave.write',
            disabled: ctx => ctx.selection.length === 0,
            disabledTitle: '请先勾选至少一张订单',
            onClick: ctx => createWave(ctx),
          },
          { text: '刷新', onClick: ctx => ctx.refresh() },
        ],

        hint: ctx => `共 ${ctx.rows.length} 张待排波订单 · 勾选后可合并成一个波次，按库位顺序一趟拣完`,
        onRowClick: row => showOrderDetail(row.order_no),
      };
    }

    /* ==================== 波次任务 ==================== */
    function wavesCfg() {
      return {
        title: '生成拣货波次',
        desc: '已下发的波次与对应拣货任务的执行进度',
        pageSize: 20,
        rowKey: 'wave_no',
        selectable: 'none',
        defaultSort: { field: 'created_at', dir: 'desc' },
        headExtra: tabBar,

        filters: [
          { key: 'kw', label: '波次号', type: 'text', width: 160, placeholder: '如 WAVE-' },
          {
            key: 'status', label: '状态', type: 'select',
            options: [
              { value: 'CREATED', label: '待拣货' },
              { value: 'RELEASED', label: '已下发' },
              { value: 'PICKING', label: '拣货中' },
              { value: 'PICKED', label: '已拣货' },
              { value: 'CHECKING', label: '复核中' },
              { value: 'COMPLETED', label: '已完成' },
            ],
          },
          { key: 'range', label: '波次日期', type: 'daterange', startKey: 'startDate', endKey: 'endDate' },
        ],

        columns: [
          {
            key: 'wave_no', title: '波次号', width: 140, fixed: 'left',
            render: r => h('span', { class: 'dt__link t-mono', on: { click: () => showWaveDetail(r.wave_no) } }, r.wave_no),
          },
          { key: 'wave_date', title: '波次日期', width: 100, sortable: true, render: r => dateStr(r.wave_date) },
          {
            key: 'wave_type', title: '类型', width: 76, align: 'center',
            render: r => toneTag(r.wave_type === 'AUTO' ? '系统合并' : '人工合并', TONE.INFO, { sm: true, noDot: true }),
          },
          { key: 'order_count', title: '订单数', width: 70, align: 'right', sortable: true },
          { key: 'line_count', title: '拣货行', width: 70, align: 'right' },
          { key: 'sku_count', title: 'SKU', width: 62, align: 'right' },
          { key: 'total_qty', title: '应拣', width: 70, align: 'right', sortable: true },
          { key: 'picked_qty', title: '已拣', width: 70, align: 'right' },
          {
            key: 'progress', title: '进度', width: 110, align: 'right',
            render: r => {
              const t = num(r.total_qty);
              if (!t) return h('span', { class: 't-muted' }, '-');
              const p = Math.min(100, Math.round((num(r.picked_qty) / t) * 100));
              return h('span', { class: p >= 100 ? 't-success' : '' }, pct(num(r.picked_qty) / t));
            },
          },
          { key: 'status', title: '状态', width: 96, align: 'center', render: r => statusTag('WAVE', r.status) },
        ],

        empty: { title: '还没有生成过波次', hint: '切到「待排波订单」页签，勾选订单后点击底部「生成波次」' },

        async fetchAll(f) {
          const where = {};
          if (f.status) where.status = f.status;
          if (f.startDate || f.endDate) {
            const cond = {};
            if (f.startDate) cond.gte = f.startDate;
            if (f.endDate) cond.lte = f.endDate;
            where.wave_date = cond;
          }
          if (f.kw) where.wave_no = { like: f.kw };
          return db.all('wave', { where, orderBy: [{ field: 'created_at', dir: 'desc' }] });
        },

        primaryActions: () => [
          { text: '去拣货确认', type: 'primary', perm: 'outbound.picking.view', onClick: () => navigate('/outbound/picking') },
          { text: '刷新', onClick: ctx => ctx.refresh() },
        ],

        hint: ctx => `共 ${ctx.rows.length} 个波次 · 波次内所有订单发运完成后波次自动完结`,
        onRowClick: row => showWaveDetail(row.wave_no),
      };
    }

    /* ==================== 动作 ==================== */

    async function createWave(ctx) {
      const orderNos = ctx.selection;
      if (!orderNos.length) return toast.warn('请先勾选至少一张订单');

      const totalQty = ctx.rows.filter(r => orderNos.includes(r.order_no)).reduce((a, r) => a + num(r.allocated_qty), 0);

      const ok = await confirmDialog({
        title: '生成拣货波次',
        message: `将 ${orderNos.length} 张订单合并为 1 个波次`,
        detail: `合计锁定数量 ${totalQty} 件。\n系统会按库位拣货顺序（pick_seq）汇总生成拣货任务，并把这些订单状态推进到「已排波」。\n同一张订单只能属于一个波次。`,
        okText: '确认生成',
        cancelText: '再想想',
        type: 'primary',
      });
      if (!ok) return;

      try {
        const res = await command('outbound.createWave', { order_nos: orderNos, wave_type: 'AUTO' });
        toast.ok(`波次 ${res.wave.wave_no} 已生成 · 拣货任务 ${res.picking.picking_no}（${res.wave.line_count} 行 / ${res.wave.total_qty} 件）`);
        switchTab('waves');
      } catch (e) {
        toast.err(e.message || '生成波次失败');
      }
    }

    /* ==================== 详情 ==================== */

    async function showOrderDetail(orderNo) {
      const so = await db.get('sales_order', orderNo);
      if (!so) return toast.err('订单不存在');
      const allocs = await db.all('outbound_allocation', { where: { order_no: orderNo }, orderBy: [{ field: 'alloc_seq', dir: 'asc' }] });
      openDocDrawer({
        title: `出库订单 ${so.order_no}`,
        sub: `${so.customer_name} · 锁定 ${so.allocated_qty} 件 / 需求 ${so.total_qty} 件`,
        head: [
          { label: '客户', value: so.customer_name },
          { label: '下单日期', value: dateStr(so.order_date) },
          { label: '承诺发货', value: dateStr(so.promised_ship_at) },
          { label: '需求数量', value: `${so.total_qty} 件` },
          { label: '已锁定', value: `${so.allocated_qty} 件` },
          { label: '状态', value: statusTag('SO', so.status) },
        ],
        columns: [
          { key: 'sku_code', title: 'SKU', width: 106 },
          { key: 'sku_name', title: '商品名称', width: 176 },
          { key: 'batch_no', title: '批次号', width: 126 },
          { key: 'location_code', title: '库位', width: 92 },
          { key: 'qty_alloc', title: '锁定数量', width: 84, align: 'right' },
          { key: 'status', title: '分配状态', width: 92, align: 'center', display: r => toneTag(r.status, TONE.INFO, { sm: true, noDot: true }) },
        ],
        rows: allocs,
        summary: rows => [
          { label: '分配行', value: rows.length },
          { label: '库位数', value: new Set(rows.map(r => r.location_code)).size },
          { label: '锁定合计', value: rows.reduce((a, r) => a + num(r.qty_alloc), 0) },
        ],
        notes: ['拣货时按库位 pick_seq 升序排列，减少往返走动。'],
      });
    }

    async function showWaveDetail(waveNo) {
      const wave = await db.get('wave', waveNo);
      if (!wave) return toast.err('波次不存在');
      const [links, tasks] = await Promise.all([
        db.all('wave_order', { where: { wave_no: waveNo }, orderBy: [{ field: 'seq', dir: 'asc' }] }),
        db.all('picking_task', { where: { wave_no: waveNo } }),
      ]);

      const orders = [];
      for (const l of links) {
        const so = await db.get('sales_order', l.order_no);
        if (so) orders.push({ ...so, _seq: l.seq });
      }

      const taskNodes = tasks.length
        ? h('div', {},
          h('div', { class: 'doc-editor__lines-title' }, `拣货任务（${tasks.length}）`),
          h('div', { class: 'check-list' }, tasks.map(t => h('div', { class: `check-item ${t.status === 'PICKED' ? 'is-ok' : ''}` },
            h('span', { class: 't-mono' }, t.picking_no),
            h('span', { style: { margin: '0 8px' } }, `${t.line_count} 行 / 应拣 ${t.total_qty} / 已拣 ${t.picked_qty}${t.diff_qty ? ` / 差异 ${t.diff_qty}` : ''}`),
            statusTag('PICKING', t.status)))))
        : null;

      openDocDrawer({
        title: `波次 ${wave.wave_no}`,
        sub: `${dateStr(wave.wave_date)} · 计划员 ${wave.planner} · ${wave.order_count} 单 / ${wave.line_count} 行`,
        head: [
          { label: '波次日期', value: dateStr(wave.wave_date) },
          { label: '订单数', value: `${wave.order_count} 单` },
          { label: '拣货行数', value: `${wave.line_count} 行` },
          { label: 'SKU 数', value: wave.sku_count },
          { label: '应拣总量', value: `${wave.total_qty} 件` },
          { label: '已拣', value: `${wave.picked_qty} 件` },
          { label: '涉及库区', value: wave.pick_zones || '-' },
          { label: '下发时间', value: wave.released_at ? dateTime(wave.released_at) : '-' },
          { label: '状态', value: statusTag('WAVE', wave.status) },
        ],
        columns: [
          { key: '_seq', title: '序', width: 42, align: 'center' },
          { key: 'order_no', title: '出库单号', width: 138 },
          { key: 'customer_name', title: '客户', width: 168 },
          { key: 'total_qty', title: '需求', width: 68, align: 'right' },
          { key: 'allocated_qty', title: '锁定', width: 68, align: 'right' },
          { key: 'picked_qty', title: '已拣', width: 68, align: 'right' },
          { key: 'status', title: '订单状态', width: 100, align: 'center', display: r => statusTag('SO', r.status) },
        ],
        rows: orders,
        summary: rows => [
          { label: '订单数', value: rows.length },
          { label: '应拣', value: rows.reduce((a, r) => a + num(r.total_qty), 0) },
          { label: '已拣', value: rows.reduce((a, r) => a + num(r.picked_qty), 0) },
        ],
        extra: taskNodes,
        notes: ['波次内所有订单完成发运后，波次自动推进到「已完成」。'],
      });
    }

    build();
    return () => { if (inst) inst.destroy(); };
  },

  unmount() {},
};
