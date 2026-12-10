/**
 * 出库复核 — 发货前的数量与序列号关卡
 *
 * 待复核订单 = 状态「已拣货」；复核通过 → 「已复核」；复核不符 → 开异常 + 锁单。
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
import { openCheckForm } from './checkForm.js?v=1.0.17';
import { consumableLabel } from '../../core/config.js?v=1.0.17';

const TABS = [
  { key: 'todo', label: '待复核', desc: '已拣货、等待复核的出库订单' },
  { key: 'records', label: '复核记录', desc: '历史复核 / 打包记录' },
];

export default {
  title: '出库复核',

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

    /* ==================== 待复核 ==================== */
    function todoCfg() {
      return {
        title: '出库复核',
        desc: '比对订单、拣货与实物数量，序列号逐台校验通过后才可打包发运',
        pageSize: 20,
        rowKey: 'order_no',
        selectable: 'single',
        defaultSort: { field: 'created_at', dir: 'asc' },
        headExtra: tabBar,

        filters: [
          { key: 'kw', label: '单号 / 客户', type: 'text', width: 180, placeholder: '输入出库单号或客户' },
        ],

        columns: [
          {
            key: 'order_no', title: '出库单号', width: 142, fixed: 'left',
            render: r => h('span', { class: 'dt__link t-mono', on: { click: () => showOrderDetail(r.order_no) } }, r.order_no),
          },
          { key: 'customer_name', title: '客户', width: 152 },
          { key: 'status', title: '状态', width: 92, align: 'center', render: r => statusTag('SO', r.status) },
          { key: 'wave_no', title: '波次', width: 128, render: r => h('span', { class: 't-mono t-xs' }, r.wave_no || '-') },
          { key: 'total_qty', title: '需求', width: 62, align: 'right' },
          { key: 'picked_qty', title: '已拣', width: 62, align: 'right' },
          {
            key: '_diff', title: '拣货差异', width: 84, align: 'right',
            render: r => {
              const d = num(r.picked_qty) - num(r.total_qty);
              return d ? h('span', { class: 't-danger' }, (d > 0 ? '+' : '') + d) : h('span', { class: 't-success' }, '无差异');
            },
          },
          { key: 'promised_ship_at', title: '承诺发货', width: 96, render: r => dateStr(r.promised_ship_at) },
          {
            key: '_op', title: '操作', width: 132, fixed: 'right',
            render: row => {
              const box = h('div', { class: 'dt__ops' });
              const view = h('button', { class: 'btn btn--text btn--sm' }, '查看');
              view.addEventListener('click', e => { e.stopPropagation(); showOrderDetail(row.order_no); });
              box.appendChild(view);
              const b = h('button', { class: 'btn btn--text btn--sm' }, '复核');
              b.addEventListener('click', e => { e.stopPropagation(); doCheck(row.order_no); });
              box.appendChild(b);
              return box;
            },
          },
        ],

        empty: { title: '没有待复核订单', hint: '订单需先完成拣货（状态变为「已拣货」）才会出现在这里' },

        async fetchAll(f) {
          let rows = await db.all('sales_order', { where: { status: 'PICKED' }, orderBy: [{ field: 'created_at', dir: 'asc' }] });
          const kw = (f.kw || '').trim().toLowerCase();
          if (kw) rows = rows.filter(r => `${r.order_no}${r.customer_name}`.toLowerCase().includes(kw));
          return rows;
        },

        primaryActions: ctx => [
          {
            text: '复核选中订单', type: 'primary', perm: 'outbound.check.write',
            disabled: c => c.selection.length === 0,
            disabledTitle: '请先勾选一张订单',
            onClick: c => doCheck(c.selection[0]),
          },
          { text: '去拣货确认', perm: 'outbound.picking.view', onClick: () => navigate('/outbound/picking') },
          { text: '刷新', onClick: c => c.refresh() },
        ],

        hint: ctx => `共 ${ctx.rows.length} 张待复核订单 · 复核不符会锁单并生成异常工单`,
        onRowClick: row => showOrderDetail(row.order_no),
      };
    }

    /* ==================== 复核记录 ==================== */
    function recordsCfg() {
      return {
        title: '出库复核',
        desc: '历史复核与打包记录',
        pageSize: 20,
        rowKey: 'check_no',
        selectable: 'none',
        defaultSort: { field: 'check_at', dir: 'desc' },
        headExtra: tabBar,

        filters: [
          { key: 'kw', label: '复核单 / 订单', type: 'text', width: 180, placeholder: '输入复核单号或订单号' },
          {
            key: 'result', label: '结论', type: 'select',
            options: [{ value: 'PASS', label: '复核通过' }, { value: 'FAIL', label: '复核不符' }],
          },
        ],

        columns: [
          { key: 'check_no', title: '复核单号', width: 146, fixed: 'left' },
          { key: 'order_no', title: '出库订单', width: 142, render: r => h('span', { class: 't-mono t-xs' }, r.order_no) },
          { key: 'customer_name', title: '客户', width: 170 },
          { key: 'expected_qty', title: '应复核', width: 80, align: 'right' },
          { key: 'checked_qty', title: '实复核', width: 80, align: 'right' },
          {
            key: 'diff_qty', title: '差异', width: 70, align: 'right',
            render: r => num(r.diff_qty) ? h('span', { class: 't-danger' }, String(r.diff_qty)) : h('span', { class: 't-muted' }, '-'),
          },
          { key: 'serial_check', title: '序列号', width: 76, align: 'right', render: r => num(r.serial_check) ? `${r.serial_check} 台` : '-' },
          { key: 'carton_count', title: '箱数', width: 64, align: 'right' },
          { key: 'checker', title: '复核人', width: 82 },
          { key: 'check_at', title: '复核时间', width: 140, render: r => dateTime(r.check_at) },
          {
            key: 'result', title: '结论', width: 88, align: 'center',
            render: r => toneTag(r.result === 'PASS' ? '通过' : '不符', r.result === 'PASS' ? TONE.SUCCESS : TONE.DANGER, { sm: true, noDot: true }),
          },
          { key: 'status', title: '状态', width: 92, align: 'center', render: r => statusTag('CHECK', r.status) },
        ],

        empty: { title: '还没有复核记录', hint: '到「待复核」页签处理已拣货订单' },

        async fetchAll(f) {
          const where = {};
          if (f.result) where.result = f.result;
          let rows = await db.all('check_pack', { where });
          const kw = (f.kw || '').trim().toLowerCase();
          if (kw) rows = rows.filter(r => `${r.check_no}${r.order_no}`.toLowerCase().includes(kw));
          return rows.sort((a, b) => String(b.check_at).localeCompare(String(a.check_at)));
        },

        primaryActions: () => [
          { text: '去打包确认', type: 'primary', perm: 'outbound.check.view', onClick: () => navigate('/outbound/pack') },
          { text: '刷新', onClick: c => c.refresh() },
        ],

        hint: ctx => `共 ${ctx.rows.length} 条复核记录 · 通过后可打包，不符需先处理异常`,
        onRowClick: row => showCheckDetail(row),
      };
    }

    /* ==================== 动作 ==================== */

    async function doCheck(orderNo) {
      try {
        const ret = await openCheckForm(orderNo);
        inst.refresh();
        if (ret && ret.gotoPack) navigate('/outbound/pack');
        if (ret && ret.gotoException) navigate('/exception/handle');
      } catch (e) {
        toast.err(e && e.message ? e.message : '复核失败');
      }
    }

    /* ==================== 详情 ==================== */

    async function showOrderDetail(orderNo) {
      const so = await db.get('sales_order', orderNo);
      if (!so) return toast.err('订单不存在');
      const [lines, allocs] = await Promise.all([
        db.all('sales_order_line', { where: { order_no: orderNo }, orderBy: [{ field: 'line_no', dir: 'asc' }] }),
        db.all('outbound_allocation', { where: { order_no: orderNo } }),
      ]);

      const rows = lines.map(l => {
        const mine = allocs.filter(a => a.line_no === l.line_no);
        return {
          ...l,
          picked_qty: mine.reduce((x, a) => x + num(a.qty_picked), 0),
          sn_count: mine.reduce((x, a) => x + (a.serial_sns || []).length, 0),
          locs: Array.from(new Set(mine.map(a => a.location_code))).join(', '),
        };
      });

      openDocDrawer({
        title: `出库订单 ${so.order_no}`,
        sub: `${so.customer_name} · 已拣 ${so.picked_qty || 0} / 需求 ${so.total_qty}`,
        head: [
          { label: '客户', value: so.customer_name },
          { label: '波次', value: so.wave_no || '-' },
          { label: '需求', value: `${so.total_qty} 件` },
          { label: '已锁定', value: `${so.allocated_qty} 件` },
          { label: '已拣', value: `${so.picked_qty || 0} 件` },
          { label: '承诺发货', value: dateStr(so.promised_ship_at) },
          { label: '状态', value: statusTag('SO', so.status) },
        ],
        columns: [
          { key: 'sku_code', title: 'SKU', width: 104 },
          { key: 'sku_name', title: '商品名称', width: 174 },
          { key: 'require_qty', title: '需求', width: 64, align: 'right' },
          { key: 'allocated_qty', title: '锁定', width: 64, align: 'right' },
          { key: 'picked_qty', title: '已拣', width: 64, align: 'right' },
          { key: 'sn_count', title: 'IMEI', width: 70, align: 'right', display: r => (num(r.sn_count) ? `${r.sn_count} 台` : '-') },
          { key: 'locs', title: '来源库位', width: 130 },
        ],
        rows,
        summary: rs => [
          { label: '需求', value: rs.reduce((a, r) => a + num(r.require_qty), 0) },
          { label: '已拣', value: rs.reduce((a, r) => a + num(r.picked_qty), 0) },
          { label: 'IMEI', value: rs.reduce((a, r) => a + num(r.sn_count), 0) + ' 台' },
        ],
        notes: ['复核通过后订单状态变为「已复核」，可进入打包；复核不符会被锁单。'],
      });
    }

    function showCheckDetail(row) {
      openDocDrawer({
        title: `复核单 ${row.check_no}`,
        sub: `${row.customer_name || ''} · ${dateTime(row.check_at)} 由 ${row.checker} 复核`,
        head: [
          { label: '出库订单', value: row.order_no },
          { label: '应复核', value: `${row.expected_qty} 件` },
          { label: '实复核', value: `${row.checked_qty} 件` },
          { label: '差异', value: String(row.diff_qty || 0) },
          { label: '序列号核对', value: `${row.serial_check || 0} 台` },
          { label: '箱数', value: `${row.carton_count || 0} 箱` },
          { label: '重量', value: `${row.weight || 0} kg` },
          { label: '体积', value: `${row.volume || 0} m³` },
          { label: '耗材', value: consumableLabel(row.pack_material) },
          { label: '结论', value: row.result === 'PASS' ? '复核通过' : '复核不符' },
          { label: '状态', value: statusTag('CHECK', row.status) },
        ],
        columns: [],
        rows: [],
        notes: row.fail_reason ? [`不符原因：${row.fail_reason}`] : ['复核通过，无异常。'],
      });
    }

    build();
    return () => { if (inst) inst.destroy(); };
  },

  unmount() {},
};
