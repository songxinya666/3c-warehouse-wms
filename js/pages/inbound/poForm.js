/**
 * poForm.js — 采购订单录入表单
 *
 * 表单 = 表头（供应商 / 日期 / 采购员）+ 明细行（SKU / 数量 / 单价 / 批次）
 * 提交走 inbound.createPo 原子命令，单号由事务内序列生成，天然防重号。
 */

import { db, command } from '../../data/datastore.js?v=1.0.17';
import { openDocEditor } from '../../ui/components/docEditor.js?v=1.0.17';
import { confirmDialog } from '../../ui/components/modal.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { money, today, addDays, dateStr } from '../../core/format.js?v=1.0.17';
import { num } from '../../core/utils.js?v=1.0.17';
import { operatorName } from '../../services/authService.js?v=1.0.17';
import { assertPerm } from '../../core/guard.js?v=1.0.17';

/** 读取下拉选项（供应商 / SKU） */
export async function loadPoOptions() {
  const [suppliers, skus] = await Promise.all([
    db.all('supplier', { where: { status: 'ACTIVE' }, orderBy: [{ field: 'supplier_code', dir: 'asc' }] }),
    db.all('sku', { where: { status: 'ACTIVE' }, orderBy: [{ field: 'sku_code', dir: 'asc' }] }),
  ]);
  return {
    suppliers,
    skus,
    supplierOptions: suppliers.map(s => ({ value: s.supplier_code, label: `${s.supplier_code} · ${s.supplier_name}` })),
    skuOptions: skus.map(s => ({
      value: s.sku_code,
      label: `${s.sku_code} · ${s.sku_name}`,
      data: { sku_name: s.sku_name, unit_cost: s.unit_cost },
    })),
    skuMap: new Map(skus.map(s => [s.sku_code, s])),
  };
}

/**
 * 打开采购订单录入弹窗
 * @param {object} opts { preset: { supplier_code, lines:[{sku_code, order_qty}] }, onCreated }
 */
export async function openPoForm({ preset = {}, onCreated = null } = {}) {
  assertPerm('inbound.po.write');
  const { supplierOptions, skuOptions } = await loadPoOptions();

  const header = [
    {
      key: 'supplier_code', label: '供应商', type: 'select', required: true, options: supplierOptions,
      hint: '只有启用状态的供应商可选',
    },
    { key: 'order_date', label: '下单日期', type: 'date', required: true, default: today() },
    {
      key: 'expected_arrival_date', label: '预计到货日', type: 'date',
      default: dateStr(addDays(new Date(), 7)),
      hint: '用于到货看板与超期提醒',
    },
    { key: 'buyer', label: '采购员', default: operatorName() },
    { key: 'remark', label: '备注', type: 'textarea', span: 'full', rows: 2, placeholder: '选填' },
  ];

  const linesCfg = {
    columns: [
      {
        key: 'sku_code', title: 'SKU', width: 240, type: 'select', required: true,
        options: skuOptions, placeholder: '请选择 SKU',
      },
      { key: 'sku_name', title: '商品名称', width: 180, type: 'text', disabled: true, placeholder: '自动带出' },
      { key: 'batch_no', title: '批次号', width: 120, type: 'text', placeholder: '可留空' },
      { key: 'order_qty', title: '采购数量', width: 96, type: 'number', required: true, min: 1, align: 'right', default: 1 },
      { key: 'unit_cost', title: '单价', width: 96, type: 'number', required: true, min: 0, step: 0.01, align: 'right' },
      {
        key: '_amount', title: '金额', width: 110, type: 'calc', align: 'right',
        calc: row => money(num(row.order_qty) * num(row.unit_cost)),
      },
      { key: 'expected_date', title: '要求到货日', width: 130, type: 'date' },
    ],
    rows: (preset.lines && preset.lines.length)
      ? preset.lines.map(l => ({ ...l, order_qty: l.order_qty || 1, unit_cost: l.unit_cost || 0 }))
      : [{ sku_code: '', sku_name: '', batch_no: '', order_qty: 1, unit_cost: 0, expected_date: '' }],
    addText: '+ 添加商品行',
    summary: rows => [
      { label: '行数', value: rows.length },
      { label: '总数量', value: rows.reduce((a, r) => a + num(r.order_qty), 0) },
      { label: '总金额', value: money(rows.reduce((a, r) => a + num(r.order_qty) * num(r.unit_cost), 0)) },
    ],
    validateRow(row) {
      if (num(row.order_qty) <= 0) return '采购数量必须大于 0';
      if (num(row.unit_cost) < 0) return '单价不能为负';
      return null;
    },
  };

  const ret = await openDocEditor({
    title: '新增采购订单',
    sub: '入库源头单据 · 提交后不影响正式库存，需经 ASN → 到货 → 质检 → 上架才入账',
    okText: '创建并下达',
    width: 1040,
    notice: '采购订单下达后状态为「待到货」，可继续创建 ASN 预约单；本单不产生任何库存流水。',
    header,
    headerValues: { supplier_code: preset.supplier_code || '' },
    lines: linesCfg,
    linesTitle: '采购明细',
    validate({ header: hd, lines }) {
      const errs = [];
      const seen = new Map();
      lines.forEach((l, i) => {
        if (seen.has(l.sku_code)) {
          errs.push(`第 ${i + 1} 行与第 ${seen.get(l.sku_code) + 1} 行 SKU 重复，请合并数量`);
        } else {
          seen.set(l.sku_code, i);
        }
      });
      if (!hd.expected_arrival_date) errs.push('建议填写预计到货日，便于到货看板统计');
      return errs;
    },
    async onSubmit({ header: hd, lines }) {
      const res = await command('inbound.createPo', {
        supplier_code: hd.supplier_code,
        order_date: hd.order_date,
        expected_arrival_date: hd.expected_arrival_date,
        buyer: hd.buyer,
        remark: hd.remark,
        release: true,
        lines: lines.map(l => ({
          sku_code: l.sku_code,
          order_qty: num(l.order_qty),
          unit_cost: num(l.unit_cost),
          batch_no: l.batch_no,
          expected_date: l.expected_date,
        })),
      });
      toast.ok(`采购订单 ${res.po.po_no} 已创建并下达`);
      return res.po;
    },
  });

  if (!ret) return null;
  if (typeof onCreated === 'function') onCreated(ret);

  const go = await confirmDialog({
    title: '采购订单已创建',
    message: `单号 ${ret.po_no} · 共 ${ret.total_qty} 件 · ${money(ret.amount)}`,
    detail: '是否立即为该订单创建 ASN 到货预约单？\n不创建也可以稍后在「新增 ASN 预约单」页面补建。',
    okText: '立即预约到货',
    cancelText: '稍后再说',
    type: 'success',
  });
  return { po: ret, wantAsn: go };
}
