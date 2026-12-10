/**
 * asnForm.js — ASN 到货预约单表单
 *
 * 选定采购订单 → 自动带出未到货行 → 可调整本次预约量 → 提交后预分配收货区暂存位
 */

import { num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { openDocEditor } from '../../ui/components/docEditor.js?v=1.0.17';
import { confirmDialog } from '../../ui/components/modal.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { dateStr, addDays } from '../../core/format.js?v=1.0.17';
import { assertPerm } from '../../core/guard.js?v=1.0.17';

const STATUSES = ['RELEASED', 'PARTIALLY_RECEIVED'];

function toLocalInput(d) {
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 可选采购订单（待到货 / 部分到货） */
export async function loadOpenPos() {
  const all = await db.all('purchase_order', { orderBy: [{ field: 'created_at', dir: 'desc' }] });
  return all.filter(p => STATUSES.includes(p.status));
}

/**
 * @param {object} opts { presetPoNo }
 * @returns {Promise<object|null>} 创建成功的 ASN 单
 */
export async function openAsnForm({ presetPoNo = '' } = {}) {
  assertPerm('inbound.asn.write');

  const [pos, carriers] = await Promise.all([
    loadOpenPos(),
    db.all('carrier', { where: { status: 'ACTIVE' } }),
  ]);

  if (!pos.length) {
    toast.warn('当前没有「待到货 / 部分到货」的采购订单', { detail: '请先在「采购订单录入」创建并下达采购订单' });
    return null;
  }

  let linesApi = null;
  let currentPo = null;

  async function loadLines(poNo) {
    const po = pos.find(p => p.po_no === poNo);
    currentPo = po || null;
    if (!po) { if (linesApi) linesApi.setRows([]); return; }

    const poLines = await db.all('purchase_order_line', {
      where: { po_no: poNo }, orderBy: [{ field: 'line_no', dir: 'asc' }],
    });
    const skuMap = new Map((await db.all('sku')).map(s => [s.sku_code, s]));
    const today8 = (dateStr(new Date())).replace(/-/g, '');

    const rows = poLines
      .map(pl => {
        const remain = num(pl.order_qty) - num(pl.received_qty);
        const sku = skuMap.get(pl.sku_code);
        return {
          po_line_no: pl.line_no,
          sku_code: pl.sku_code,
          sku_name: pl.sku_name,
          batch_no: pl.batch_no || `B${today8}${String(pl.line_no).padStart(2, '0')}`,
          pack_qty: num(sku?.pack_qty) || 1,
          order_qty: num(pl.order_qty),
          received_qty: num(pl.received_qty),
          remain_qty: remain,
          expected_qty: remain > 0 ? remain : 0,
        };
      })
      .filter(r => r.remain_qty > 0);

    if (linesApi) linesApi.setRows(rows);
    if (!rows.length) toast.warn('该采购订单已全部到货，没有可预约的数量');
  }

  const header = [
    {
      key: 'po_no', label: '采购订单', type: 'select', required: true,
      options: pos.map(p => ({ value: p.po_no, label: `${p.po_no} · ${p.supplier_name} · 待到 ${num(p.total_qty) - num(p.received_qty)}` })),
      onChange: v => { loadLines(v); },
      hint: '仅显示待到货 / 部分到货的采购订单',
    },
    {
      key: 'expected_arrival_at', label: '预计到货时间', type: 'datetime', required: true,
      default: toLocalInput(addDays(new Date(), 1)),
    },
    {
      key: 'dock_no', label: '卸货月台', type: 'text',
      placeholder: '如 DK-01',
      hint: '选填，作业时也可现场指定',
    },
    {
      key: 'carrier_code', label: '承运商', type: 'select',
      options: carriers.map(c => ({ value: c.carrier_code, label: c.carrier_name })),
    },
    { key: 'driver', label: '司机', placeholder: '姓名' },
    { key: 'plate_no', label: '车牌号', placeholder: '如 苏E·A1234' },
    { key: 'remark', label: '备注', type: 'textarea', span: 'full', rows: 2, placeholder: '选填，如：冷链 / 需拆托' },
  ];

  const linesCfg = {
    columns: [
      { key: 'sku_code', title: 'SKU', width: 110, type: 'text', disabled: true },
      { key: 'sku_name', title: '商品名称', width: 190, type: 'text', disabled: true },
      { key: 'batch_no', title: '批次号', width: 130, type: 'text', required: true },
      { key: 'order_qty', title: '订单量', width: 80, type: 'calc', align: 'right', calc: r => String(num(r.order_qty)) },
      { key: 'received_qty', title: '已到货', width: 80, type: 'calc', align: 'right', calc: r => String(num(r.received_qty)) },
      {
        key: 'expected_qty', title: '本次预约', width: 100, type: 'number', required: true, min: 0, align: 'right',
      },
      {
        key: '_carton', title: '折箱数', width: 80, type: 'calc', align: 'right',
        calc: r => String(Math.ceil(num(r.expected_qty) / Math.max(1, num(r.pack_qty)))),
      },
    ],
    rows: [],
    minRows: 0,
    maxRows: 200,
    addText: '+ 添加一行',
    summary: rows => [
      { label: '行数', value: rows.filter(r => num(r.expected_qty) > 0).length },
      { label: '预约总数量', value: rows.reduce((a, r) => a + num(r.expected_qty), 0) },
      { label: '折合箱数', value: rows.reduce((a, r) => a + Math.ceil(num(r.expected_qty) / Math.max(1, num(r.pack_qty))), 0) },
    ],
    validateRow(row) {      if (num(row.expected_qty) > num(row.remain_qty)) {
        return `本次预约 ${row.expected_qty} 超过未到货数量 ${row.remain_qty}`;
      }
      return null;
    },
  };

  const ret = await openDocEditor({
    title: '新增 ASN 到货预约单',
    sub: '供应商发货前预约 · 提交后预分配收货区暂存库位，不影响正式库存',
    okText: '提交预约',
    width: 1020,
    notice: '提交后 ASN 状态变为「已预约」，收货区会自动预分配一个暂存位；到货时在「入库预检」页面登记实到数量。',
    header,
    headerValues: { po_no: presetPoNo },
    lines: linesCfg,
    linesTitle: '预约明细（可调整本次到货量）',
    onReady({ headerForm, lines }) {
      linesApi = lines;
      if (presetPoNo) loadLines(presetPoNo);
    },
    validate({ header: hd, lines }) {
      const errs = [];
      if (!hd.po_no) errs.push('请选择采购订单');
      const total = lines.reduce((a, r) => a + num(r.expected_qty), 0);
      if (total <= 0) errs.push('本次预约总数量必须大于 0');
      if (lines.some(r => !r.batch_no)) errs.push('每一行都必须填写批次号（用于后续批次追溯）');
      return errs;
    },
    async onSubmit({ header: hd, lines }) {
      const qtyMap = {};
      const batchMap = {};
      for (const r of lines) {
        if (num(r.expected_qty) <= 0) continue;
        qtyMap[r.sku_code] = num(r.expected_qty);
        batchMap[r.sku_code] = r.batch_no;
      }
      const res = await command('inbound.createAsn', {
        po_no: hd.po_no,
        expected_arrival_at: (hd.expected_arrival_at || '').replace('T', ' '),
        dock_no: hd.dock_no || '',
        carrier_code: hd.carrier_code || '',
        driver: hd.driver || '',
        plate_no: hd.plate_no || '',
        remark: hd.remark || '',
        qty_map: qtyMap,
        batch_map: batchMap,
        submit: true,
      });
      toast.ok(`ASN ${res.asn.asn_no} 已预约`, {
        detail: `暂存位 ${res.asn.staging_location || '待分配'} · 共 ${res.asn.total_qty} 件`,
      });
      return res.asn;
    },
  });

  if (!ret) return null;

  const go = await confirmDialog({
    title: '预约成功',
    message: `ASN ${ret.asn_no} · 暂存位 ${ret.staging_location || '待分配'}`,
    detail: `${ret.supplier_name}\n预计到货：${ret.expected_arrival_at}\n预约数量：${ret.total_qty} 件\n\n车辆到达后请到「入库预检」页面登记实到数量。`,
    okText: '去登记到货',
    cancelText: '留在此页',
    type: 'success',
  });
  return { asn: ret, gotoArrival: go };
}
