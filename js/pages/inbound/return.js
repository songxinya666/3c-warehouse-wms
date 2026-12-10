/**
 * 退货单（RTV）— 入库管理
 *
 * 由「异常处理 → 退换（退货换新）」自动生成：
 *   - 生成时已完成不良品出库扣减（流水 RETURN_OUT）与采购单已到货量回冲
 *   - 供应商补发货到后走标准链路：新建 ASN 预约 → 入库预检 → 质检 → 上架
 *   - 本页只做退货单自身的收口：登记换新到货 / 结案
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import { openFormModal } from '../../ui/components/form.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { statusTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateTime, money } from '../../core/format.js?v=1.0.17';

const STATUS_OPTIONS = [
  { value: '', label: '全部' },
  { value: 'PENDING', label: '待取货/待补发' },
  { value: 'REPLACED', label: '已换新' },
  { value: 'CLOSED', label: '已结案' },
];

/** 汇总退货单 + 行明细，列表按单展示 */
async function loadOrders(filter = {}) {
  const orders = await db.all('return_order');
  const lines = await db.all('return_order_line');
  const byNo = new Map();
  for (const l of lines) {
    if (!byNo.has(l.return_no)) byNo.set(l.return_no, []);
    byNo.get(l.return_no).push(l);
  }
  let rows = orders.map(o => {
    const ls = (byNo.get(o.return_no) || []).sort((a, b) => num(a.line_no) - num(b.line_no));
    return {
      ...o,
      _lines: ls,
      _sku: ls.map(l => l.sku_code).join('、'),
      _skuName: ls.map(l => l.sku_name || l.sku_code).join('、'),
    };
  });
  if (filter.status) rows = rows.filter(r => r.status === filter.status);
  if (filter.kw) {
    const kw = String(filter.kw).trim().toLowerCase();
    rows = rows.filter(r => [r.return_no, r.supplier_name, r.po_no, r.receipt_no, r.exception_no, r._sku]
      .some(v => String(v || '').toLowerCase().includes(kw)));
  }
  return rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
}

/* ---------------- 登记换新到货 ---------------- */
async function doMarkReplaced(order) {
  const left = num(order.exchange_qty) - num(order.replaced_qty);
  const v = await openFormModal({
    title: `登记换新到货 ${order.return_no}`,
    sub: `${order.supplier_name || '-'} · 退货 ${order.total_qty} 件 · 还剩 ${left} 件未补发`,
    notice: '这里只登记供应商补发数量，不直接入账。补发货运到后请新建 ASN 预约单，走「入库预检 → 质检 → 上架」正常入账。',
    width: 620,
    okText: '确认登记',
    values: { qty: left, remark: '' },
    fields: [
      {
        key: 'qty', label: '本次补发数量', type: 'number', required: true, min: 1, span: 'full',
        hint: `待补发 ${left} 件，允许分批到货`,
      },
      { key: 'remark', label: '备注', type: 'textarea', rows: 2, span: 'full', placeholder: '如：顺丰 SF1234567，预计 11-03 到仓' },
    ],
  });
  if (!v) return;
  try {
    const r = await command('return.markReplaced', {
      return_no: order.return_no,
      qty: num(v.qty),
      remark: v.remark || '',
    });
    toast.ok(r.closed
      ? `换新已补齐，退货单 ${order.return_no} 转为已换新`
      : `已登记补发 ${r.incoming} 件，还剩 ${num(order.exchange_qty) - num(r.order.replaced_qty)} 件`);
  } catch (e) {
    toast.err(e.message);
  }
}

/* ---------------- 结案 ---------------- */
async function doClose(order) {
  const v = await openFormModal({
    title: `结案 ${order.return_no}`,
    sub: `${order.supplier_name || '-'} · 退货 ${order.total_qty} 件 · 已补发 ${num(order.replaced_qty)} 件`,
    notice: '供应商不再补发时使用（如转索赔、差价冲抵）。结案后不可再登记换新，原因会写入状态流水。',
    width: 600,
    okText: '确认结案',
    fields: [
      {
        key: 'reason', label: '结案原因', type: 'textarea', rows: 3, required: true, span: 'full',
        placeholder: '如：供应商已按差价冲抵货款，不再补发实物',
        hint: '不少于 4 个字',
      },
    ],
  });
  if (!v) return;
  try {
    await command('return.close', { return_no: order.return_no, reason: v.reason });
    toast.ok(`退货单 ${order.return_no} 已结案`);
  } catch (e) {
    toast.err(e.message);
  }
}

function mount(root, ctx) {
  void ctx;

  async function showDetail(order) {
    const lines = (await db.all('return_order_line'))
      .filter(l => l.return_no === order.return_no)
      .sort((a, b) => num(a.line_no) - num(b.line_no));

    const footer = h('div', { style: 'display:flex;gap:8px' });
    if (order.status === 'PENDING' || order.status === 'REPLACED') {
      const bClose = h('button', { class: 'btn btn--ghost' }, '结案');
      bClose.addEventListener('click', async () => {
        await doClose(order);
        page.refresh();
      });
      footer.appendChild(bClose);
    }
    if (order.status === 'PENDING') {
      const bRep = h('button', { class: 'btn btn--primary' }, '登记换新到货');
      bRep.addEventListener('click', async () => {
        await doMarkReplaced(order);
        page.refresh();
      });
      footer.appendChild(bRep);
    }

    openDocDrawer({
      title: `退货单 ${order.return_no}`,
      sub: `${order.supplier_name || '-'} · ${order.return_type === 'EXCHANGE' ? '退货换新' : '退货'}`,
      head: [
        { label: '状态', value: statusTag('RETURN', order.status) },
        { label: '供应商', value: order.supplier_name || '-' },
        { label: '退货库位', value: lines.length ? lines[0].location_code : '-' },
        { label: '原库存状态', value: lines.length ? statusTag('STOCK', lines[0].stock_status) : '-' },
        { label: '关联采购单', value: order.po_no || '-' },
        { label: '关联收货单', value: order.receipt_no || '-' },
        { label: '关联异常单', value: order.exception_no || '-' },
        { label: '退货数量', value: `${order.total_qty} 件` },
        { label: '退货金额', value: money(order.total_amount) },
        { label: '已换新 / 待补发', value: `${num(order.replaced_qty)} / ${num(order.exchange_qty) - num(order.replaced_qty)} 件` },
        { label: '创建人', value: order.created_by || '-' },
        { label: '创建时间', value: dateTime(order.created_at) },
        { label: '最近补发', value: order.replaced_at ? dateTime(order.replaced_at) : '-' },
        { label: '结案时间', value: order.closed_at ? dateTime(order.closed_at) : '-' },
        { label: '退货原因', value: order.reason || '-', span: 'full' },
      ],
      columns: [
        { key: 'sku_code', title: 'SKU', width: 150 },
        { key: 'sku_name', title: '商品名称', width: 160 },
        { key: 'batch_no', title: '批次', width: 110 },
        { key: 'qty', title: '数量', width: 60, align: 'right' },
        { key: 'unit_cost', title: '单价', width: 80, align: 'right', render: r => money(r.unit_cost) },
        { key: 'amount', title: '金额', width: 90, align: 'right', render: r => money(r.amount) },
      ],
      rows: lines,
      summary: [{ label: '合计', value: `${order.total_qty} 件 · ${money(order.total_amount)}` }],
      notes: [
        '退货单生成时已完成：不良品出库扣减（流水「退货出库」）、采购单按净到货计量（换新到货后补回）。',
        '换新货到仓后请新建 ASN 预约单（数量 = 待补发数量），走入库预检 → 质检 → 上架。',
      ],
      footer,
    });
  }

  const page = createListPage(root, {
    title: '退货单',
    desc: '退货换新生成的 RTV 单据，跟踪供应商待补发数量；换新货到仓走 ASN 正常入库',
    filters: [
      { key: 'kw', label: '退货单 / 供应商 / 单据', type: 'text', width: 220, placeholder: '单号、供应商、PO / 收货单 / 异常单' },
      { key: 'status', label: '状态', type: 'select', options: STATUS_OPTIONS },
    ],
    columns: [
      {
        key: 'return_no', title: '退货单号', width: 150, fixed: 'left',
        render: r => h('span', { class: 'dt__link t-mono', on: { click: () => showDetail(r) } }, r.return_no),
      },
      { key: 'status', title: '状态', width: 110, align: 'center', render: r => statusTag('RETURN', r.status) },
      { key: 'supplier_name', title: '供应商', width: 170 },
      { key: 'sku_name', title: '退货商品', width: 176, render: r => r._skuName || '-' },
      { key: 'total_qty', title: '退货数', width: 72, align: 'right' },
      { key: 'total_amount', title: '退货金额', width: 100, align: 'right', render: r => money(r.total_amount) },
      {
        key: '_left', title: '待补发', width: 76, align: 'right',
        render: (r) => {
          const left = num(r.exchange_qty) - num(r.replaced_qty);
          return left > 0 ? h('span', { class: 't-danger' }, String(left)) : h('span', { class: 't-muted' }, '0');
        },
      },
      { key: 'po_no', title: '采购单', width: 140, render: r => r.po_no || '-' },
      { key: 'exception_no', title: '异常单', width: 140, render: r => r.exception_no || '-' },
      { key: 'created_at', title: '创建时间', width: 132, render: r => dateTime(r.created_at) },
      {
        key: '_op', title: '操作', width: 152, fixed: 'right',
        render: (r) => {
          const box = h('div', { class: 'dt__ops' });
          const bView = h('button', { class: 'btn btn--text btn--sm' }, '详情');
          bView.addEventListener('click', e => { e.stopPropagation(); showDetail(r); });
          box.appendChild(bView);
          if (r.status === 'PENDING') {
            const bRep = h('button', { class: 'btn btn--text btn--sm' }, '换新到货');
            bRep.addEventListener('click', async e => {
              e.stopPropagation();
              await doMarkReplaced(r);
              page.refresh();
            });
            box.appendChild(bRep);
          }
          return box;
        },
      },
    ],
    rowKey: 'return_no',
    defaultSort: { field: 'created_at', dir: 'desc' },
    empty: {
      title: '暂无退货单',
      hint: '在「异常处理执行」里对入库类异常选择「退换（退货换新）」，会自动生成退货单',
    },
    async fetchAll(f) {
      return loadOrders(f);
    },
    primaryActions: c => [
      {
        text: '登记换新到货', type: 'primary',
        disabled: () => !c.selection.size,
        disabledTitle: '请先勾选一张待补发的退货单',
        onClick: async () => {
          const pick = c.rows.find(r => c.selected.has(r.return_no) && r.status === 'PENDING');
          if (!pick) { toast.warn('所选退货单不是「待取货/待补发」状态'); return; }
          await doMarkReplaced(pick);
          c.selected.clear();
          c.refresh();
        },
      },
    ],
    hint: () => '退货单只做退货与补发跟踪；换新货入账仍走 ASN → 入库预检 → 质检 → 上架',
  });

  return page;
}

export default {
  title: '退货单',
  breadcrumb: ['入库管理', '退货单'],
  mount,
  unmount() {},
};
