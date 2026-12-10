/**
 * 新增 ASN 预约单 — 到货预约管理
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import { confirmDialog } from '../../ui/components/modal.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { statusTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateTime, pct } from '../../core/format.js?v=1.0.17';
import { navigate } from '../../core/router.js?v=1.0.17';
import { openAsnForm } from './asnForm.js?v=1.0.17';
import { openArrivalForm } from './arrivalForm.js?v=1.0.17';

const STATUS_OPTIONS = [
  { value: 'DRAFT', label: '草稿' },
  { value: 'SUBMITTED', label: '已预约' },
  { value: 'ARRIVED', label: '已到货' },
  { value: 'RECEIVING', label: '收货中' },
  { value: 'RECEIVED', label: '已收货' },
  { value: 'EXCEPTION_HOLD', label: '异常挂起' },
  { value: 'CLOSED', label: '已关闭' },
  { value: 'CANCELLED', label: '已取消' },
];

export default {
  title: '新增 ASN 预约单',

  async mount(root) {
    const suppliers = await db.all('supplier', { orderBy: [{ field: 'supplier_code', dir: 'asc' }] });
    let inst = null;

    inst = createListPage(root, {
      title: '新增 ASN 预约单',
      desc: '供应商到货预约 · 提交后自动预分配收货区暂存位，车辆到达后在「入库预检」登记实到数量',
      pageSize: 20,
      rowKey: 'asn_no',
      selectable: 'single',
      defaultSort: { field: 'created_at', dir: 'desc' },

      filters: [
        { key: 'kw', label: 'ASN / 采购单 / 供应商', type: 'text', width: 180, placeholder: '输入单号或供应商' },
        {
          key: 'supplier', label: '供应商', type: 'select',
          options: suppliers.map(s => ({ value: s.supplier_code, label: s.supplier_name })),
        },
        { key: 'status', label: '状态', type: 'select', options: STATUS_OPTIONS },
        { key: 'range', label: '预计到货', type: 'daterange', startKey: 'startDate', endKey: 'endDate' },
      ],

      columns: [
        {
          key: 'asn_no', title: 'ASN 单号', width: 142, fixed: 'left',
          render: r => h('span', { class: 'dt__link t-mono', on: { click: () => showDetail(r.asn_no) } }, r.asn_no),
        },
        { key: 'po_no', title: '采购订单', width: 138, render: r => h('span', { class: 't-mono t-xs' }, r.po_no) },
        { key: 'supplier_name', title: '供应商', width: 160 },
        { key: 'expected_arrival_at', title: '预计到货', width: 130, render: r => dateTime(r.expected_arrival_at) },
        { key: 'carton_qty', title: '箱数', width: 64, align: 'right' },
        { key: 'total_qty', title: '预约数量', width: 86, align: 'right', sortable: true },
        { key: 'received_qty', title: '实到', width: 76, align: 'right' },
        {
          key: 'staging_location', title: '暂存位', width: 100,
          render: r => r.staging_location ? h('span', { class: 't-mono' }, r.staging_location) : h('span', { class: 't-muted' }, '待分配'),
        },
        {
          key: 'vehicle', title: '车辆', width: 150,
          render: r => (r.plate_no || r.driver)
            ? h('span', { class: 't-xs' }, [r.plate_no, r.driver].filter(Boolean).join(' / '))
            : h('span', { class: 't-muted' }, '-'),
        },
        { key: 'status', title: '状态', width: 104, align: 'center', render: r => statusTag('ASN', r.status) },
        {
          key: '_op', title: '操作', width: 132, fixed: 'right',
          render: row => {
            const box = h('div', { class: 'dt__ops' });
            const view = h('button', { class: 'btn btn--text btn--sm' }, '查看');
            view.addEventListener('click', e => { e.stopPropagation(); showDetail(row.asn_no); });
            box.appendChild(view);
            if (row.status === 'SUBMITTED') {
              const btn = h('button', { class: 'btn btn--text btn--sm' }, '登记到货');
              btn.addEventListener('click', e => { e.stopPropagation(); doArrive(row.asn_no); });
              box.appendChild(btn);
            }
            return box;
          },
        },
      ],

      empty: { title: '暂无 ASN 预约单', hint: '点击「新增预约」为待到货的采购订单创建到货预约' },

      async fetchAll(f) {
        const where = {};
        if (f.supplier) where.supplier_code = f.supplier;
        if (f.status) where.status = f.status;
        if (f.startDate) where.expected_arrival_at = { ...(where.expected_arrival_at || {}), gte: f.startDate };
        if (f.endDate) where.expected_arrival_at = { ...(where.expected_arrival_at || {}), lte: f.endDate + ' 23:59' };
        if (f.kw) {
          where.$or = [
            { asn_no: { like: f.kw } },
            { po_no: { like: f.kw } },
            { supplier_name: { like: f.kw } },
          ];
        }
        return db.all('asn', { where, orderBy: [{ field: 'created_at', dir: 'desc' }] });
      },

      primaryActions: ctx => [
        { text: '新增预约', type: 'primary', perm: 'inbound.asn.write', onClick: () => createAsn() },
        {
          text: '登记到货', type: 'success', perm: 'inbound.arrival.write',
          onClick: c => {
            const no = c.selection[0];
            if (!no) return toast.warn('请先勾选一张 ASN');
            const row = c.rows.find(r => r.asn_no === no);
            if (row.status !== 'SUBMITTED') return toast.warn(`当前状态「${row.status}」不能登记到货`);
            doArrive(no);
          },
        },
        {
          text: '取消预约', type: 'danger', perm: 'inbound.asn.write',
          onClick: c => cancelAsn(c),
        },
      ],

      hint: ctx => `共 ${ctx.rows.length} 张 ASN · 状态为「已预约」的才能登记到货`,

      onRowClick: row => showDetail(row.asn_no),
    });

    async function createAsn() {
      try {
        const ret = await openAsnForm({});
        if (ret) {
          inst.refresh();
          if (ret.gotoArrival) navigate('/inbound/arrival');
        }
      } catch (e) { toast.err(e.message || '预约失败'); }
    }

    async function doArrive(asnNo) {
      try {
        const ret = await openArrivalForm(asnNo);
        inst.refresh();
        if (ret && ret.gotoQc) navigate('/inbound/arrival');
      } catch (e) { toast.err(e.message || '登记失败'); }
    }

    async function cancelAsn(ctx) {
      const no = ctx.selection[0];
      if (!no) return toast.warn('请先勾选一张 ASN');
      const row = ctx.rows.find(r => r.asn_no === no);
      if (['RECEIVED', 'CLOSED', 'CANCELLED'].includes(row.status)) {
        return toast.warn(`状态「${row.status}」不可取消`);
      }
      const ok = await confirmDialog({
        title: '取消 ASN 预约',
        message: `确认取消 ${no}？`,
        detail: '取消后该预约单不再参与入库预检，其占用的暂存位预分配会释放。',
        okText: '确认取消', okType: 'danger', type: 'danger',
      });
      if (!ok) return;
      try {
        await command('inbound.cancelAsn', { asn_no: no, reason: '人工取消' });
        toast.ok('已取消预约');
        inst.refresh();
      } catch (e) { toast.err(e.message); }
    }

    async function showDetail(asnNo) {
      const asn = await db.get('asn', asnNo);
      if (!asn) return toast.err('单据不存在');
      const lines = await db.all('asn_line', { where: { asn_no: asnNo }, orderBy: [{ field: 'line_no', dir: 'asc' }] });
      const receipts = await db.all('receipt', { where: { asn_no: asnNo } });

      const receiptBox = receipts.length
        ? h('div', {},
          h('div', { class: 'doc-editor__lines-title' }, '关联收货单'),
          h('div', { class: 'check-list' }, receipts.map(r => h('div', { class: 'check-item' },
            h('span', { class: 't-mono' }, r.receipt_no),
            h('span', { style: { margin: '0 8px' } },
              `应到 ${r.expected_qty} / 实到 ${r.actual_qty} · 差异 ${pct(r.diff_rate)}`),
            statusTag('RECEIPT', r.status)))))
        : null;

      openDocDrawer({
        title: `ASN ${asn.asn_no}`,
        sub: `${asn.supplier_name} · 预计到货 ${asn.expected_arrival_at}`,
        head: [
          { label: '采购订单', value: asn.po_no },
          { label: '供应商', value: asn.supplier_name },
          { label: '预计到货', value: asn.expected_arrival_at },
          { label: '暂存库位', value: asn.staging_location || '待分配' },
          { label: '卸货月台', value: asn.dock_no || '-' },
          { label: '箱数', value: `${asn.carton_qty} 箱` },
          { label: '预约数量', value: `${asn.total_qty} 件` },
          { label: '实到数量', value: `${asn.received_qty} 件` },
          { label: '车牌 / 司机', value: [asn.plate_no, asn.driver].filter(Boolean).join(' / ') || '-' },
          { label: '承运商', value: asn.carrier_code || '-' },
          { label: '状态', value: statusTag('ASN', asn.status) },
          { label: '创建', value: `${dateTime(asn.created_at)} · ${asn.created_by}` },
        ],
        columns: [
          { key: 'sku_code', title: 'SKU', width: 110 },
          { key: 'sku_name', title: '商品名称', width: 200 },
          { key: 'batch_no', title: '批次号', width: 130 },
          { key: 'expected_qty', title: '预约数量', width: 90, align: 'right' },
          { key: 'carton_qty', title: '箱数', width: 70, align: 'right' },
        ],
        rows: lines,
        summary: rows => [
          { label: '行数', value: rows.length },
          { label: '预约合计', value: rows.reduce((a, r) => a + num(r.expected_qty), 0) },
          { label: '箱数合计', value: rows.reduce((a, r) => a + num(r.carton_qty), 0) },
        ],
        extra: receiptBox,
        notes: [
          'ASN 只做预约，不产生库存流水；库存在「入库预检」时进入收货暂存位（待上架状态）。',
          asn.status === 'EXCEPTION_HOLD'
            ? '当前 ASN 因到货差异超阈值被挂起，需在「异常处理执行」闭环后才能继续上架。'
            : '车辆到达后请到「入库预检」录入实到数量。',
        ],
      });
    }

    return () => { if (inst) inst.destroy(); };
  },

  unmount() {},
};
