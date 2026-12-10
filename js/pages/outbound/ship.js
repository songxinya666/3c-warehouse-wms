/**
 * 发运确认 — 唯一正式扣减库存的环节
 *
 * 发运后：台账在库量减、残余锁定释放、写 SHIP 流水、序列号 → 已出库、KPI 置脏。
 * 客户签收后订单结案。
 */

import { h, clear, num } from '../../core/utils.js?v=1.0.17';
import { db } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { statusTag, toneTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateStr, dateTime } from '../../core/format.js?v=1.0.17';
import { TONE } from '../../core/enums.js?v=1.0.17';
import { navigate } from '../../core/router.js?v=1.0.17';
import { openShipForm, openSignForm } from './shipForm.js?v=1.0.17';
import { consumableLabel } from '../../core/config.js?v=1.0.17';

const TABS = [
  { key: 'todo', label: '待发运', desc: '已打包、等待发运的订单' },
  { key: 'records', label: '发运记录', desc: '已发运单据与签收状态' },
];

export default {
  title: '发运确认',

  async mount(root) {
    let tab = 'todo';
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
      inst = createListPage(root, tab === 'todo' ? todoCfg() : recordsCfg());
      paintTabs();
    }

    /* ==================== 待发运 ==================== */
    function todoCfg() {
      return {
        title: '发运确认',
        desc: '录入运单号确认发运 · 发运是唯一正式扣减库存、写 SHIP 流水并刷新 KPI 的环节',
        pageSize: 20,
        rowKey: 'order_no',
        selectable: 'single',
        defaultSort: { field: 'created_at', dir: 'asc' },
        headExtra: tabBar,

        filters: [{ key: 'kw', label: '单号 / 客户', type: 'text', width: 180, placeholder: '输入出库单号或客户' }],

        columns: [
          {
            key: 'order_no', title: '出库单号', width: 142, fixed: 'left',
            render: r => h('span', { class: 'dt__link t-mono', on: { click: () => showOrderDetail(r.order_no) } }, r.order_no),
          },
          { key: 'customer_name', title: '客户', width: 152 },
          { key: 'status', title: '状态', width: 92, align: 'center', render: r => statusTag('SO', r.status) },
          {
            key: '_late', title: '时效', width: 82, align: 'center',
            render: r => {
              const p = r.promised_ship_at;
              if (!p) return h('span', { class: 't-muted' }, '-');
              const late = String(p) < dateStr(new Date());
              return toneTag(late ? '已超期' : '正常', late ? TONE.DANGER : TONE.SUCCESS, { sm: true, noDot: true });
            },
          },
          { key: 'total_qty', title: '需求', width: 62, align: 'right' },
          { key: 'picked_qty', title: '已拣', width: 62, align: 'right' },
          { key: 'checked_qty', title: '已复核', width: 76, align: 'right' },
          { key: 'promised_ship_at', title: '承诺发货', width: 96, render: r => dateStr(r.promised_ship_at) },
          {
            key: '_op', title: '操作', width: 132, fixed: 'right',
            render: row => {
              const box = h('div', { class: 'dt__ops' });
              const view = h('button', { class: 'btn btn--text btn--sm' }, '查看');
              view.addEventListener('click', e => { e.stopPropagation(); showOrderDetail(row.order_no); });
              box.appendChild(view);
              const b = h('button', { class: 'btn btn--text btn--sm' }, '发运');
              b.addEventListener('click', e => { e.stopPropagation(); doShip(row.order_no); });
              box.appendChild(b);
              return box;
            },
          },
        ],

        empty: { title: '没有待发运订单', hint: '订单需先完成打包（状态变为「待发运」）才会出现在这里' },

        async fetchAll(f) {
          let rows = await db.all('sales_order', { where: { status: 'PACKED' }, orderBy: [{ field: 'created_at', dir: 'asc' }] });
          const kw = (f.kw || '').trim().toLowerCase();
          if (kw) rows = rows.filter(r => `${r.order_no}${r.customer_name}`.toLowerCase().includes(kw));
          // 超期优先
          return rows.sort((a, b) => String(a.promised_ship_at || '').localeCompare(String(b.promised_ship_at || '')));
        },

        primaryActions: ctx => [
          {
            text: '发运选中订单', type: 'primary', perm: 'outbound.ship.write',
            disabled: c => c.selection.length === 0,
            disabledTitle: '请先勾选一张订单',
            onClick: c => doShip(c.selection[0]),
          },
          { text: '去打包', perm: 'outbound.check.view', onClick: () => navigate('/outbound/pack') },
          { text: '刷新', onClick: c => c.refresh() },
        ],

        hint: ctx => `共 ${ctx.rows.length} 张待发运订单 · 按承诺发货日排序，超期订单一律红色标注`,
        onRowClick: row => showOrderDetail(row.order_no),
      };
    }

    /* ==================== 发运记录 ==================== */
    function recordsCfg() {
      return {
        title: '发运确认',
        desc: '已发运单据、运单号与签收状态',
        pageSize: 20,
        rowKey: 'shipment_no',
        selectable: 'none',
        defaultSort: { field: 'shipped_at', dir: 'desc' },
        headExtra: tabBar,

        filters: [
          { key: 'kw', label: '发运单 / 订单 / 运单', type: 'text', width: 196, placeholder: '输入任意单号' },
          {
            key: 'status', label: '状态', type: 'select',
            options: [{ value: 'SHIPPED', label: '已发运' }, { value: 'SIGNED', label: '已签收' }],
          },
        ],

        columns: [
          {
            key: 'shipment_no', title: '发运单号', width: 150, fixed: 'left',
            render: r => h('span', { class: 'dt__link t-mono', on: { click: () => showShipmentDetail(r.shipment_no) } }, r.shipment_no),
          },
          { key: 'order_no', title: '出库订单', width: 142, render: r => h('span', { class: 't-mono t-xs' }, r.order_no) },
          { key: 'customer_name', title: '客户', width: 164 },
          { key: 'carrier_name', title: '承运商', width: 130, render: r => r.carrier_name || r.carrier_code || '-' },
          { key: 'waybill_no', title: '运单号', width: 148, render: r => h('span', { class: 't-mono' }, r.waybill_no || '-') },
          { key: 'total_qty', title: '出库数量', width: 86, align: 'right' },
          { key: 'carton_count', title: '箱数', width: 64, align: 'right' },
          { key: 'shipped_at', title: '发运时间', width: 140, render: r => dateTime(r.shipped_at) },
          { key: 'receiver', title: '签收人', width: 92, render: r => r.receiver || h('span', { class: 't-muted' }, '-') },
          { key: 'status', title: '状态', width: 92, align: 'center', render: r => statusTag('SHIPMENT', r.status) },
          {
            key: '_op', title: '操作', width: 128, fixed: 'right',
            render: row => {
              const box = h('div', { class: 'dt__ops' });
              const view = h('button', { class: 'btn btn--text btn--sm' }, '查看');
              view.addEventListener('click', e => { e.stopPropagation(); showShipmentDetail(row.shipment_no); });
              box.appendChild(view);
              if (row.status === 'SHIPPED') {
                const b = h('button', { class: 'btn btn--text btn--sm' }, '签收');
                b.addEventListener('click', e => { e.stopPropagation(); doSign(row.shipment_no); });
                box.appendChild(b);
              }
              return box;
            },
          },
        ],

        empty: { title: '还没有发运记录', hint: '到「待发运」页签确认发运' },

        async fetchAll(f) {
          const where = {};
          if (f.status) where.status = f.status;
          let rows = await db.all('shipment', { where });
          const kw = (f.kw || '').trim().toLowerCase();
          if (kw) rows = rows.filter(r => `${r.shipment_no}${r.order_no}${r.waybill_no}`.toLowerCase().includes(kw));
          return rows.sort((a, b) => String(b.shipped_at).localeCompare(String(a.shipped_at)));
        },

        primaryActions: () => [
          { text: '刷新', type: 'primary', onClick: c => c.refresh() },
        ],

        hint: ctx => `共 ${ctx.rows.length} 张发运单 · 签收后订单自动结案并计入准时交付 KPI`,
        onRowClick: row => showShipmentDetail(row.shipment_no),
      };
    }

    /* ==================== 动作 ==================== */

    async function doShip(orderNo) {
      try {
        const ret = await openShipForm(orderNo);
        inst.refresh();
        if (ret && ret.gotoRecords) switchTab('records');
      } catch (e) {
        toast.err(e && e.message ? e.message : '发运失败');
      }
    }

    async function doSign(shipmentNo) {
      try {
        const ret = await openSignForm(shipmentNo);
        inst.refresh();
      } catch (e) {
        toast.err(e && e.message ? e.message : '签收失败');
      }
    }

    /* ==================== 详情 ==================== */

    async function showOrderDetail(orderNo) {
      const so = await db.get('sales_order', orderNo);
      if (!so) return toast.err('订单不存在');
      const [lines, checks] = await Promise.all([
        db.all('sales_order_line', { where: { order_no: orderNo }, orderBy: [{ field: 'line_no', dir: 'asc' }] }),
        db.all('check_pack', { where: { order_no: orderNo } }),
      ]);
      const cur = checks.sort((a, b) => String(b.check_at).localeCompare(String(a.check_at)))[0];

      openDocDrawer({
        title: `出库订单 ${so.order_no}`,
        sub: `${so.customer_name} · 承诺发货 ${dateStr(so.promised_ship_at) || '-'}`,
        head: [
          { label: '客户', value: so.customer_name },
          { label: '波次', value: so.wave_no || '-' },
          { label: '需求', value: `${so.total_qty} 件` },
          { label: '已拣', value: `${so.picked_qty || 0} 件` },
          { label: '已复核', value: `${so.checked_qty || 0} 件` },
          { label: '箱数', value: cur ? `${cur.carton_count || 0} 箱` : '-' },
          { label: '耗材', value: consumableLabel(cur ? cur.pack_material : '') },
          { label: '状态', value: statusTag('SO', so.status) },
        ],
        columns: [
          { key: 'sku_code', title: 'SKU', width: 104 },
          { key: 'sku_name', title: '商品名称', width: 176 },
          { key: 'require_qty', title: '需求', width: 64, align: 'right' },
          { key: 'picked_qty', title: '已拣', width: 64, align: 'right' },
          { key: 'checked_qty', title: '已复核', width: 76, align: 'right' },
          { key: 'shipped_qty', title: '已发运', width: 76, align: 'right' },
        ],
        rows: lines,
        summary: rs => [
          { label: '需求', value: rs.reduce((a, r) => a + num(r.require_qty), 0) },
          { label: '已发运', value: rs.reduce((a, r) => a + num(r.shipped_qty), 0) },
        ],
        notes: ['确认发运后：台账在库量扣减、残余锁定释放、写入 SHIP 流水、序列号变为「已出库」。'],
      });
    }

    async function showShipmentDetail(shipmentNo) {
      const s = await db.get('shipment', shipmentNo);
      if (!s) return toast.err('发运单不存在');
      const allocs = await db.all('outbound_allocation', { where: { order_no: s.order_no } });
      const snList = allocs.flatMap(a => a.serial_sns || []);

      const snNode = snList.length
        ? h('div', {},
          h('div', { class: 'doc-editor__lines-title' }, `出库序列号（${snList.length} 台）`),
          h('div', { class: 'check-list' }, snList.slice(0, 12).map(sn => h('div', { class: 'check-item is-ok' },
            h('span', { class: 't-mono' }, sn)))))
        : null;

      openDocDrawer({
        title: `发运单 ${s.shipment_no}`,
        sub: `${s.customer_name || ''} · ${dateTime(s.shipped_at)} 由 ${s.operator} 发运`,
        head: [
          { label: '出库订单', value: s.order_no },
          { label: '承运商', value: s.carrier_name || s.carrier_code || '-' },
          { label: '运单号', value: s.waybill_no || '-' },
          { label: '出库数量', value: `${s.total_qty} 件` },
          { label: '箱数', value: `${s.carton_count || 0} 箱` },
          { label: '计划发运', value: dateStr(s.plan_ship_at) || '-' },
          { label: '实际发运', value: dateTime(s.shipped_at) },
          { label: '签收人', value: s.receiver || '未签收' },
          { label: '签收时间', value: s.sign_at ? dateTime(s.sign_at) : '-' },
          { label: '状态', value: statusTag('SHIPMENT', s.status) },
        ],
        columns: [
          { key: 'sku_code', title: 'SKU', width: 104 },
          { key: 'sku_name', title: '商品名称', width: 176 },
          { key: 'batch_no', title: '批次号', width: 120 },
          { key: 'location_code', title: '来源库位', width: 96 },
          { key: 'qty_picked', title: '出库数量', width: 86, align: 'right' },
          {
            key: 'serial_sns', title: 'IMEI 数', width: 76, align: 'right',
            display: r => ((r.serial_sns || []).length ? `${(r.serial_sns || []).length} 台` : '-'),
          },
        ],
        rows: allocs,
        summary: rs => [
          { label: '分配行', value: rs.length },
          { label: '出库合计', value: rs.reduce((a, r) => a + num(r.qty_picked), 0) },
          { label: '序列号', value: rs.reduce((a, r) => a + (r.serial_sns || []).length, 0) + ' 台' },
        ],
        extra: snNode,
        notes: ['发运单生成时已写入 SHIP 出库流水；签收仅改变单据状态，不再影响库存。'],
      });
    }

    build();
    return () => { if (inst) inst.destroy(); };
  },

  unmount() {},
};
