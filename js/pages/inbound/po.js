/**
 * 采购订单录入 — 入库链路的源头单据
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import { confirmDialog } from '../../ui/components/modal.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { statusTag, diffTag } from '../../ui/components/tag.js?v=1.0.17';
import { money, dateStr, dateTime, pct } from '../../core/format.js?v=1.0.17';
import { openPoForm } from './poForm.js?v=1.0.17';
import { openAsnForm } from './asnForm.js?v=1.0.17';

const STATUS_OPTIONS = [
  { value: 'DRAFT', label: '草稿' },
  { value: 'RELEASED', label: '待到货' },
  { value: 'PARTIALLY_RECEIVED', label: '部分到货' },
  { value: 'RECEIVED', label: '已到货' },
  { value: 'CLOSED', label: '已关闭' },
  { value: 'CANCELLED', label: '已取消' },
];

/** 到货进度条 */
function progressCell(po) {
  const total = num(po.total_qty);
  const recv = num(po.received_qty);
  const done = num(po.putaway_qty);
  if (!total) return h('span', { class: 't-muted' }, '-');
  const rp = Math.min(100, Math.round((recv / total) * 100));
  const dp = Math.min(100, Math.round((done / total) * 100));
  return h('div', { class: 'dt__progress', title: `到货 ${recv}/${total} · 上架 ${done}/${total}` },
    h('div', { class: 'dt__progress-bar' },
      h('i', { style: { width: rp + '%' } }),
      h('i', { class: 'is-putaway', style: { width: dp + '%' } })),
    h('div', { class: 'dt__progress-txt' }, `${recv}/${total}`));
}

export default {
  title: '采购订单录入',

  async mount(root) {
    const suppliers = await db.all('supplier', { orderBy: [{ field: 'supplier_code', dir: 'asc' }] });

    let inst = null;

    inst = createListPage(root, {
      title: '采购订单录入',
      desc: '入库源头单据 · 下达后状态为「待到货」，不产生任何库存流水',
      pageSize: 20,
      rowKey: 'po_no',
      selectable: 'single',
      defaultSort: { field: 'created_at', dir: 'desc' },

      filters: [
        { key: 'kw', label: '单号 / 供应商', type: 'text', width: 170, placeholder: '输入采购单号或供应商' },
        {
          key: 'supplier', label: '供应商', type: 'select',
          options: suppliers.map(s => ({ value: s.supplier_code, label: s.supplier_name })),
        },
        { key: 'status', label: '状态', type: 'select', options: STATUS_OPTIONS },
        { key: 'range', label: '下单日期', type: 'daterange', startKey: 'startDate', endKey: 'endDate' },
      ],

      columns: [
        {
          key: 'po_no', title: '采购单号', width: 140, fixed: 'left', sortable: true,
          render: r => h('span', { class: 'dt__link t-mono', on: { click: () => showDetail(r.po_no) } }, r.po_no),
        },
        { key: 'supplier_name', title: '供应商', width: 170 },
        { key: 'order_date', title: '下单日期', width: 100, sortable: true, render: r => dateStr(r.order_date) },
        { key: 'expected_arrival_date', title: '预计到货', width: 100, render: r => dateStr(r.expected_arrival_date) },
        { key: 'line_count', title: '行数', width: 58, align: 'right', sortable: true },
        { key: 'total_qty', title: '订购数量', width: 84, align: 'right', sortable: true },
        { key: 'received_qty', title: '已到货', width: 96, align: 'right', sortable: true,
          render: r => (r._rtvQty
            ? h('span', {},
              h('span', {}, String(num(r.received_qty))),
              h('span', { class: 't-muted', style: { fontSize: '11px', marginLeft: '4px' } }, `实收${num(r.received_qty) + r._rtvQty}`))
            : h('span', {}, String(num(r.received_qty)))) },
        { key: 'putaway_qty', title: '已上架', width: 82, align: 'right' },
        { key: 'progress', title: '到货进度', width: 120, render: r => progressCell(r) },
        { key: 'amount', title: '金额', width: 108, align: 'right', sortable: true, render: r => money(r.amount) },
        { key: 'buyer', title: '采购员', width: 84 },
        { key: 'status', title: '状态', width: 100, align: 'center', render: r => statusTag('PO', r.status) },
        {
          key: '_op', title: '操作', width: 132, fixed: 'right',
          render: row => {
            const box = h('div', { class: 'dt__ops' });
            const view = h('button', { class: 'btn btn--text btn--sm' }, '查看');
            view.addEventListener('click', e => { e.stopPropagation(); showDetail(row.po_no); });
            box.appendChild(view);
            if (row.status === 'RELEASED' || row.status === 'PARTIALLY_RECEIVED') {
              const asn = h('button', { class: 'btn btn--text btn--sm' }, '预约');
              asn.addEventListener('click', e => { e.stopPropagation(); createAsn(row.po_no); });
              box.appendChild(asn);
            }
            return box;
          },
        },
      ],

      empty: { title: '暂无采购订单', hint: '点击底部「新增采购订单」创建，或到「数据工具」生成整套演示数据' },

      async fetchAll(f) {
        const where = {};
        if (f.supplier) where.supplier_code = f.supplier;
        if (f.status) where.status = f.status;
        if (f.startDate || f.endDate) {
          const cond = {};
          if (f.startDate) cond.gte = f.startDate;
          if (f.endDate) cond.lte = f.endDate;
          where.order_date = cond;
        }
        if (f.kw) {
          where.$or = [
            { po_no: { like: f.kw } },
            { supplier_name: { like: f.kw } },
            { supplier_code: { like: f.kw } },
          ];
        }
        const rows = await db.all('purchase_order', { where, orderBy: [{ field: 'created_at', dir: 'desc' }] });
        // 挂上退换信息：让“已到货”能区分净到货与实收，避免误读成供应商少发
        const rtvs = await db.all('return_order');
        if (rtvs.length) {
          const byPo = {};
          rtvs.forEach(r => {
            if (!r.po_no) return;
            const x = byPo[r.po_no] || (byPo[r.po_no] = { qty: 0, wait: 0 });
            x.qty += num(r.total_qty);
            if (r.status === 'PENDING') x.wait += num(r.exchange_qty) - num(r.replaced_qty);
          });
          rows.forEach(r => {
            const x = byPo[r.po_no];
            if (x) { r._rtvQty = x.qty; r._waitReplace = x.wait; }
          });
        }
        return rows;
      },

      primaryActions: () => [
        { text: '新增采购订单', type: 'primary', perm: 'inbound.po.write', onClick: () => createPo() },
        { text: '下达选中', perm: 'inbound.po.write', onClick: ctx => releaseSelected(ctx) },
        { text: '预约到货', perm: 'inbound.asn.write', onClick: ctx => asnSelected(ctx) },
        {
          text: '取消订单', type: 'danger', perm: 'inbound.po.write',
          onClick: ctx => cancelSelected(ctx),
        },
      ],

      hint: ctx => `共 ${ctx.rows.length} 张采购订单 · 只有「待到货 / 部分到货」的订单可以预约 ASN`,

      onRowClick: row => showDetail(row.po_no),
    });

    /* ---------------- 业务动作 ---------------- */

    async function createPo() {
      try {
        const ret = await openPoForm();
        if (ret && ret.wantAsn) {
          await createAsn(ret.po.po_no);
        }
        inst.refresh();
      } catch (e) {
        toast.err(e && e.message ? e.message : '创建失败');
      }
    }

    async function createAsn(poNo) {
      try {
        const ret = await openAsnForm({ presetPoNo: poNo });
        if (ret) inst.refresh();
      } catch (e) {
        toast.err(e && e.message ? e.message : '预约失败');
      }
    }

    async function releaseSelected(ctx) {
      const poNo = ctx.selection[0];
      if (!poNo) return toast.warn('请先勾选一张采购订单');
      const po = ctx.rows.find(r => r.po_no === poNo);
      if (po.status !== 'DRAFT') return toast.warn(`只有草稿状态可以下达，当前为「${po.status}」`);
      try {
        await command('inbound.releasePo', { poNo });
        toast.ok(`采购订单 ${poNo} 已下达`);
        inst.refresh();
      } catch (e) { toast.err(e.message); }
    }

    async function asnSelected(ctx) {
      const poNo = ctx.selection[0];
      if (!poNo) return toast.warn('请先勾选一张采购订单');
      const po = ctx.rows.find(r => r.po_no === poNo);
      if (!['RELEASED', 'PARTIALLY_RECEIVED'].includes(po.status)) {
        return toast.warn(`当前状态「${po.status}」不能预约到货，需先下达或等待到货`);
      }
      await createAsn(poNo);
    }

    async function cancelSelected(ctx) {
      const poNo = ctx.selection[0];
      if (!poNo) return toast.warn('请先勾选一张采购订单');
      const ok = await confirmDialog({
        title: '取消采购订单',
        message: `确认取消采购订单 ${poNo}？`,
        detail: '取消后该订单不能再预约到货。若已存在未关闭的 ASN，系统会拒绝取消。',
        okText: '确认取消', okType: 'danger', type: 'danger',
      });
      if (!ok) return;
      try {
        await command('inbound.cancelPo', { po_no: poNo, reason: '人工取消' });
        toast.ok('已取消');
        inst.refresh();
      } catch (e) { toast.err(e.message); }
    }

    /* ---------------- 详情 ---------------- */
    async function showDetail(poNo) {
      const po = await db.get('purchase_order', poNo);
      if (!po) return toast.err('单据不存在');
      const lines = await db.all('purchase_order_line', { where: { po_no: poNo }, orderBy: [{ field: 'line_no', dir: 'asc' }] });
      const asns = await db.all('asn', { where: { po_no: poNo }, orderBy: [{ field: 'created_at', dir: 'desc' }] });
      const rtvs = await db.all('return_order', { where: { po_no: poNo }, orderBy: [{ field: 'created_at', dir: 'desc' }] });

      // 到货口径：received_qty 是“净到货”= 实收 − 退换退回，避免把实收说少
      const rtvQty = rtvs.reduce((a, r) => a + num(r.total_qty), 0);
      const waitReplace = rtvs.reduce((a, r) => a + (r.status === 'PENDING' ? num(r.exchange_qty) - num(r.replaced_qty) : 0), 0);
      const grossIn = num(po.received_qty) + rtvQty;

      const asnBox = asns.length
        ? h('div', {},
          h('div', { class: 'doc-editor__lines-title' }, '关联 ASN 预约单'),
          h('div', { class: 'check-list' }, asns.map(a => h('div', { class: 'check-item' },
            h('span', { class: 't-mono' }, a.asn_no),
            h('span', { style: { margin: '0 8px' } }, `${a.expected_arrival_at} · ${a.total_qty} 件`),
            statusTag('ASN', a.status)))))
        : null;

      const rtvBox = rtvs.length
        ? h('div', {},
          h('div', { class: 'doc-editor__lines-title' }, '关联退换单（不良品退回供应商换新）'),
          h('div', { class: 'check-list' }, rtvs.map(r => h('div', { class: 'check-item' },
            h('span', { class: 't-mono' }, r.return_no),
            h('span', { style: { margin: '0 8px' } }, `${r.total_qty} 件 · 已换新 ${num(r.replaced_qty)} 件`),
            statusTag('RETURN', r.status)))))
        : null;

      openDocDrawer({
        title: `采购订单 ${po.po_no}`,
        sub: `${po.supplier_name} · ${dateTime(po.created_at)} 由 ${po.created_by} 创建`,
        head: [
          { label: '供应商', value: po.supplier_name },
          { label: '下单日期', value: dateStr(po.order_date) },
          { label: '预计到货', value: dateStr(po.expected_arrival_date) },
          { label: '采购员', value: po.buyer },
          { label: '订购数量', value: `${po.total_qty} 件` },
          {
            label: '已到货',
            value: `${po.received_qty} 件`,
          },
          ...(rtvQty ? [{ label: '实收（含退换）', value: `${grossIn} 件` }] : []),
          ...(waitReplace > 0 ? [{ label: '退换待补', value: `${waitReplace} 件` }] : []),
          { label: '已上架', value: `${po.putaway_qty} 件` },
          { label: '订单金额', value: money(po.amount) },
          { label: '单据状态', value: statusTag('PO', po.status) },
          { label: '备注', value: po.remark || '-' },
        ],
        columns: [
          { key: 'sku_code', title: 'SKU', width: 110 },
          { key: 'sku_name', title: '商品名称', width: 190 },
          { key: 'batch_no', title: '批次号', width: 120 },
          { key: 'order_qty', title: '订购', width: 76, align: 'right' },
          { key: 'received_qty', title: '到货', width: 76, align: 'right' },
          { key: 'putaway_qty', title: '上架', width: 76, align: 'right' },
          {
            key: '_diff', title: '未到', width: 76, align: 'right',
            display: r => diffTag(num(r.order_qty) - num(r.received_qty)),
          },
          { key: 'unit_cost', title: '单价', width: 90, align: 'right', display: r => money(r.unit_cost) },
          { key: 'expected_date', title: '要求到货', width: 110, display: r => dateStr(r.expected_date) },
        ],
        rows: lines,
        summary: rows => [
          { label: '行数', value: rows.length },
          { label: '订购', value: rows.reduce((a, r) => a + num(r.order_qty), 0) },
          { label: '到货', value: rows.reduce((a, r) => a + num(r.received_qty), 0) },
          { label: '上架', value: rows.reduce((a, r) => a + num(r.putaway_qty), 0) },
        ],
        extra: (asns.length || rtvs.length)
          ? h('div', { style: { display: 'grid', gap: '14px' } }, asnBox, rtvBox)
          : null,
        notes: [
          '采购订单本身不产生库存流水；库存在「上架确认」时才正式计入良品库存。',
          rtvQty
            ? `到货口径：本单实收 ${grossIn} 件（订购 ${po.total_qty} 件），其中 ${rtvQty} 件验收时包装破损、已办理退换退回供应商，因此“已到货”按净到货 ${po.received_qty} 件计；供应商换新到货登记后，该数量会自动补回。`
            : null,
          `到货进度 ${num(po.total_qty) ? pct(num(po.received_qty) / num(po.total_qty)) : '-'} · 上架进度 ${num(po.total_qty) ? pct(num(po.putaway_qty) / num(po.total_qty)) : '-'}`,
        ].filter(Boolean),
      });
    }

    return () => { if (inst) inst.destroy(); };
  },

  unmount() {},
};
