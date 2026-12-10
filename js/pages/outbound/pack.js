/**
 * 打包确认 — 复核通过的订单装箱打包
 *
 * 打包只更新包裹信息（箱数 / 重量 / 体积 / 耗材），不改变库存数量；
 * 库存扣减发生在「发运确认」。
 */

import { h, clear, num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import { openFormModal } from '../../ui/components/form.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { statusTag, toneTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateStr, dateTime } from '../../core/format.js?v=1.0.17';
import { TONE } from '../../core/enums.js?v=1.0.17';
import { CONSUMABLES, DEFAULT_CONSUMABLE, consumableLabel } from '../../core/config.js?v=1.0.17';
import { navigate } from '../../core/router.js?v=1.0.17';
import { assertPerm } from '../../core/guard.js?v=1.0.17';

const TABS = [
  { key: 'todo', label: '待打包', desc: '已复核、等待装箱的订单' },
  { key: 'done', label: '打包记录', desc: '已完成打包的包裹信息' },
];

export default {
  title: '打包确认',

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
      inst = createListPage(root, tab === 'todo' ? todoCfg() : doneCfg());
      paintTabs();
    }

    /* ==================== 待打包 ==================== */
    function todoCfg() {
      return {
        title: '打包确认',
        desc: '录入箱数、重量与耗材，生成包裹信息 · 打包不改变库存，发运才扣减',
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
          { key: 'wave_no', title: '波次', width: 128, render: r => h('span', { class: 't-mono t-xs' }, r.wave_no || '-') },
          { key: 'total_qty', title: '需求', width: 62, align: 'right' },
          { key: 'checked_qty', title: '已复核', width: 76, align: 'right' },
          { key: 'promised_ship_at', title: '承诺发货', width: 96, render: r => dateStr(r.promised_ship_at) },
          {
            key: '_op', title: '操作', width: 132, fixed: 'right',
            render: row => {
              const box = h('div', { class: 'dt__ops' });
              const view = h('button', { class: 'btn btn--text btn--sm' }, '查看');
              view.addEventListener('click', e => { e.stopPropagation(); showOrderDetail(row.order_no); });
              box.appendChild(view);
              const b = h('button', { class: 'btn btn--text btn--sm' }, '打包');
              b.addEventListener('click', e => { e.stopPropagation(); doPack(row.order_no); });
              box.appendChild(b);
              return box;
            },
          },
        ],

        empty: { title: '没有待打包订单', hint: '订单需先复核通过（状态变为「已复核」）才会出现在这里' },

        async fetchAll(f) {
          let rows = await db.all('sales_order', { where: { status: 'CHECKED' }, orderBy: [{ field: 'created_at', dir: 'asc' }] });
          const kw = (f.kw || '').trim().toLowerCase();
          if (kw) rows = rows.filter(r => `${r.order_no}${r.customer_name}`.toLowerCase().includes(kw));
          return rows;
        },

        primaryActions: ctx => [
          {
            text: '打包选中订单', type: 'primary', perm: 'outbound.check.write',
            disabled: c => c.selection.length === 0,
            disabledTitle: '请先勾选一张订单',
            onClick: c => doPack(c.selection[0]),
          },
          { text: '去复核', perm: 'outbound.check.view', onClick: () => navigate('/outbound/check') },
          { text: '刷新', onClick: c => c.refresh() },
        ],

        hint: ctx => `共 ${ctx.rows.length} 张待打包订单 · 打包后状态变为「待发运」`,
        onRowClick: row => showOrderDetail(row.order_no),
      };
    }

    /* ==================== 打包记录 ==================== */
    function doneCfg() {
      return {
        title: '打包确认',
        desc: '已完成打包的包裹信息',
        pageSize: 20,
        rowKey: 'check_no',
        selectable: 'none',
        defaultSort: { field: 'pack_at', dir: 'desc' },
        headExtra: tabBar,

        filters: [{ key: 'kw', label: '复核单 / 订单', type: 'text', width: 180, placeholder: '输入复核单号或订单号' }],

        columns: [
          { key: 'check_no', title: '复核单号', width: 146, fixed: 'left' },
          { key: 'order_no', title: '出库订单', width: 142, render: r => h('span', { class: 't-mono t-xs' }, r.order_no) },
          { key: 'customer_name', title: '客户', width: 170 },
          { key: 'checked_qty', title: '复核数量', width: 86, align: 'right' },
          { key: 'carton_count', title: '箱数', width: 68, align: 'right' },
          { key: 'weight', title: '重量(kg)', width: 82, align: 'right' },
          { key: 'volume', title: '体积(m³)', width: 86, align: 'right', render: r => num(r.volume) || '-' },
          { key: 'pack_material', title: '耗材', width: 140, render: r => consumableLabel(r.pack_material) },
          { key: 'pack_at', title: '打包时间', width: 140, render: r => (r.pack_at ? dateTime(r.pack_at) : '-') },
          {
            key: 'result', title: '结论', width: 84, align: 'center',
            render: r => toneTag(r.result === 'PASS' ? '通过' : '不符', r.result === 'PASS' ? TONE.SUCCESS : TONE.DANGER, { sm: true, noDot: true }),
          },
          { key: 'status', title: '状态', width: 92, align: 'center', render: r => statusTag('CHECK', r.status) },
        ],

        empty: { title: '还没有打包记录', hint: '到「待打包」页签处理已复核订单' },

        async fetchAll(f) {
          let rows = await db.all('check_pack', { where: { status: 'PACKED' } });
          const kw = (f.kw || '').trim().toLowerCase();
          if (kw) rows = rows.filter(r => `${r.check_no}${r.order_no}`.toLowerCase().includes(kw));
          return rows.sort((a, b) => String(b.pack_at).localeCompare(String(a.pack_at)));
        },

        primaryActions: () => [
          { text: '去发运确认', type: 'primary', perm: 'outbound.ship.view', onClick: () => navigate('/outbound/ship') },
          { text: '刷新', onClick: c => c.refresh() },
        ],

        hint: ctx => `共 ${ctx.rows.length} 条打包记录`,
      };
    }

    /* ==================== 动作 ==================== */

    async function doPack(orderNo) {
      assertPerm('outbound.check.write');
      const so = await db.get('sales_order', orderNo);
      if (!so) return toast.err('订单不存在');
      if (so.status !== 'CHECKED') return toast.warn(`订单状态「${so.status}」，只有已复核才能打包`);

      const checks = await db.all('check_pack', { where: { order_no: orderNo } });
      const cur = checks.sort((a, b) => String(b.check_at).localeCompare(String(a.check_at)))[0];
      const qty = so.checked_qty || (cur ? cur.checked_qty : 0);

      const v = await openFormModal({
        title: `打包确认 · ${orderNo}`,
        sub: `${so.customer_name} · 已复核 ${qty} 件`,
        notice: '打包只记录包裹信息（箱数 / 重量 / 体积 / 耗材），不改变库存数量。库存扣减发生在「发运确认」。',
        okText: '确认打包',
        width: 720,
        values: {
          carton_count: cur ? cur.carton_count || 1 : 1,
          weight: cur ? cur.weight || 0 : 0,
          volume: cur ? cur.volume || 0 : 0,
          pack_material: cur && CONSUMABLES.some(c => c.value === cur.pack_material) ? cur.pack_material : DEFAULT_CONSUMABLE,
          remark: '',
        },
        fields: [
          { key: 'carton_count', label: '箱数', type: 'number', required: true, min: 1, step: 1, hint: `复核数量 ${qty} 件` },
          { key: 'weight', label: '总重量(kg)', type: 'number', min: 0, step: 0.01 },
          { key: 'volume', label: '总体积(m³)', type: 'number', min: 0, step: 0.001 },
          { key: 'pack_material', label: '耗材', type: 'select', options: CONSUMABLES, required: true, hint: '2/3/5/6 号防水袋或箱' },
          { key: 'remark', label: '备注', type: 'textarea', span: 'full', rows: 2, placeholder: '选填' },
        ],
      });
      if (!v) return;

      try {
        await command('outbound.pack', {
          order_no: orderNo,
          carton_count: num(v.carton_count),
          weight: num(v.weight),
          volume: num(v.volume),
          pack_material: v.pack_material,
          remark: v.remark,
        });
        toast.ok(`订单 ${orderNo} 打包完成，${v.carton_count} 箱`);
        inst.refresh();
      } catch (e) { toast.err(e.message || '打包失败'); }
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
        sub: `${so.customer_name} · 已复核 ${so.checked_qty || 0} / 需求 ${so.total_qty}`,
        head: [
          { label: '客户', value: so.customer_name },
          { label: '波次', value: so.wave_no || '-' },
          { label: '需求', value: `${so.total_qty} 件` },
          { label: '已复核', value: `${so.checked_qty || 0} 件` },
          { label: '承诺发货', value: dateStr(so.promised_ship_at) },
          { label: '耗材', value: consumableLabel(cur ? cur.pack_material : '') },
          { label: '箱数', value: cur ? `${cur.carton_count || 0} 箱` : '-' },
          { label: '状态', value: statusTag('SO', so.status) },
        ],
        columns: [
          { key: 'sku_code', title: 'SKU', width: 104 },
          { key: 'sku_name', title: '商品名称', width: 176 },
          { key: 'require_qty', title: '需求', width: 64, align: 'right' },
          { key: 'picked_qty', title: '已拣', width: 64, align: 'right' },
          { key: 'checked_qty', title: '已复核', width: 76, align: 'right' },
        ],
        rows: lines,
        summary: rs => [
          { label: '需求', value: rs.reduce((a, r) => a + num(r.require_qty), 0) },
          { label: '已复核', value: rs.reduce((a, r) => a + num(r.checked_qty), 0) },
        ],
        notes: ['打包完成后进入「待发运」，可在发运确认页录入运单号并正式出库。'],
      });
    }

    build();
    return () => { if (inst) inst.destroy(); };
  },

  unmount() {},
};
