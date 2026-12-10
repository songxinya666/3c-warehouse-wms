/**
 * orderForm.js — 新增出库订单表单
 *
 * 出库链路的源头：提交即试算可用库存 → 按「拣货面优先 + FIFO」锁定批次并绑定库位。
 * 库存不足时整单拒绝，不会产生半单（试算在写之前完成）。
 */

import { db, command } from '../../data/datastore.js?v=1.0.17';
import { h, num } from '../../core/utils.js?v=1.0.17';
import { openDocEditor } from '../../ui/components/docEditor.js?v=1.0.17';
import { confirmDialog } from '../../ui/components/modal.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { money, today, addDays, dateStr } from '../../core/format.js?v=1.0.17';
import { assertPerm } from '../../core/guard.js?v=1.0.17';
import { toneTag } from '../../ui/components/tag.js?v=1.0.17';
import { TONE } from '../../core/enums.js?v=1.0.17';

/** 读取下拉选项（客户 / 承运商 / SKU）+ 各 SKU 当前可用量 */
export async function loadOrderOptions() {
  const [customers, carriers, skus, lots] = await Promise.all([
    db.all('customer', { where: { status: 'ACTIVE' }, orderBy: [{ field: 'customer_code', dir: 'asc' }] }),
    db.all('carrier', { where: { status: 'ACTIVE' }, orderBy: [{ field: 'carrier_code', dir: 'asc' }] }),
    db.all('sku', { where: { status: 'ACTIVE' }, orderBy: [{ field: 'sku_code', dir: 'asc' }] }),
    db.all('inventory_lot'),
  ]);

  const availMap = new Map();
  for (const l of lots) {
    if (l.stock_status !== 'GOOD') continue;
    availMap.set(l.sku_code, (availMap.get(l.sku_code) || 0) + num(l.qty_available));
  }

  return {
    customers,
    carriers,
    skus,
    availMap,
    customerOptions: customers.map(c => ({
      value: c.customer_code,
      label: `${c.customer_code} · ${c.customer_name}`,
      data: { customer_name: c.customer_name, channel: c.channel, default_carrier: c.default_carrier || '' },
    })),
    carrierOptions: carriers.map(c => ({ value: c.carrier_code, label: `${c.carrier_name}` })),
    skuOptions: skus.map(s => ({
      value: s.sku_code,
      label: `${s.sku_code} · ${s.sku_name}`,
      data: { sku_name: s.sku_name, unit_cost: s.unit_cost, is_serial: s.is_serial },
    })),
    skuMap: new Map(skus.map(s => [s.sku_code, s])),
  };
}

const ORDER_TYPES = [
  { value: 'ECOM', label: '电商订单' },
  { value: 'RETAIL', label: '门店补货' },
  { value: 'WHOLESALE', label: '批发订单' },
];

const PRIORITIES = [
  { value: 'NORMAL', label: '普通' },
  { value: 'HIGH', label: '加急' },
  { value: 'URGENT', label: '特急' },
];

/**
 * 打开新增出库订单弹窗
 * @param {object} opts { preset: { customer_code, lines:[{sku_code, require_qty}] }, onCreated }
 */
export async function openOrderForm({ preset = {}, onCreated = null } = {}) {
  assertPerm('outbound.order.write');
  const { customerOptions, carrierOptions, skuOptions, skuMap, availMap } = await loadOrderOptions();

  const header = [
    {
      key: 'customer_code', label: '客户', type: 'select', required: true, options: customerOptions,
      hint: '客户渠道决定默认订单类型',
      onChange(v, values, api) {
        const c = customerOptions.find(o => o.value === v);
        const ch = c && c.data ? c.data.channel : '';
        if (ch && ORDER_TYPES.some(t => t.value === ch)) api.set('order_type', ch);
        const car = c && c.data ? c.data.default_carrier : '';
        if (car && !values.carrier_code) api.set('carrier_code', car);
      },
    },
    { key: 'order_type', label: '订单类型', type: 'select', required: true, options: ORDER_TYPES, default: 'ECOM' },
    { key: 'priority', label: '优先级', type: 'select', required: true, options: PRIORITIES, default: 'NORMAL' },
    { key: 'order_date', label: '下单日期', type: 'date', required: true, default: today() },
    {
      key: 'promised_ship_at', label: '承诺发货日', type: 'date',
      default: dateStr(addDays(new Date(), 1)),
      hint: '超期未发运会计入 KPI 延期考核',
    },
    { key: 'carrier_code', label: '承运商', type: 'select', options: carrierOptions, hint: '可留空，发运时再指定' },
    { key: 'remark', label: '备注', type: 'textarea', span: 'full', rows: 2, placeholder: '选填' },
  ];

  const linesCfg = {
    columns: [
      {
        key: 'sku_code', title: 'SKU', width: 226, type: 'select', required: true,
        options: skuOptions, placeholder: '请选择 SKU',
        onPick(v, row) {
          // 单价是行级必填项，默认带出 SKU 档案成本价，避免漏填；带出后可手动改
          const s = skuMap.get(v);
          if (s && !num(row.unit_price)) row.unit_price = num(s.unit_cost);
        },
      },
      { key: 'sku_name', title: '商品名称', width: 168, type: 'text', disabled: true, placeholder: '自动带出' },
      {
        key: '_avail', title: '可用库存', width: 92, type: 'calc', align: 'right',
        calc: row => {
          if (!row.sku_code) return h('span', { class: 't-muted' }, '-');
          const avail = availMap.get(row.sku_code) || 0;
          const bad = num(row.require_qty) > avail;
          return toneTag(String(avail), bad ? TONE.DANGER : TONE.SUCCESS, { sm: true, noDot: true });
        },
      },
      { key: 'require_qty', title: '需求数量', width: 92, type: 'number', required: true, min: 1, align: 'right', default: 1 },
      { key: 'unit_price', title: '单价', width: 92, type: 'number', required: true, min: 0, step: 0.01, align: 'right' },
      {
        key: '_amount', title: '金额', width: 104, type: 'calc', align: 'right',
        calc: row => money(num(row.require_qty) * num(row.unit_price)),
      },
      { key: 'batch_no', title: '指定批次', width: 120, type: 'text', placeholder: '留空 = FIFO 自动选' },
      { key: 'remark', title: '行备注', width: 150, type: 'text', placeholder: '选填' },
    ],
    rows: (preset.lines && preset.lines.length)
      ? preset.lines.map(l => ({ ...l, require_qty: l.require_qty || 1, unit_price: l.unit_price || 0 }))
      : [{ sku_code: '', sku_name: '', require_qty: 1, unit_price: 0, batch_no: '', remark: '' }],
    addText: '+ 添加商品行',
    summary: rows => [
      { label: '行数', value: rows.length },
      { label: '总数量', value: rows.reduce((a, r) => a + num(r.require_qty), 0) },
      { label: '总金额', value: money(rows.reduce((a, r) => a + num(r.require_qty) * num(r.unit_price), 0)) },
    ],
    validateRow(row) {
      if (num(row.require_qty) <= 0) return '需求数量必须大于 0';
      if (num(row.unit_price) < 0) return '单价不能为负';
      return null;
    },
  };

  const ret = await openDocEditor({
    title: '新增出库订单',
    sub: '提交即校验可用库存 · 按「拣货面优先 + 同批次 FIFO」锁定批次并绑定库位',
    okText: '创建并锁定库存',
    width: 1120,
    notice: '提交后进入「待分配」状态：库存只是被锁定（可用量减少、在库量不变），货还留在货架上，直到拣货才真正出库位。',
    header,
    headerValues: { customer_code: preset.customer_code || '' },
    lines: linesCfg,
    linesTitle: '出库明细',
    validate({ lines }) {
      const errs = [];
      const seen = new Map();
      const needBySku = new Map();
      lines.forEach((l, i) => {
        if (seen.has(l.sku_code)) {
          errs.push(`第 ${i + 1} 行与第 ${seen.get(l.sku_code) + 1} 行 SKU 重复，请合并数量`);
        } else {
          seen.set(l.sku_code, i);
        }
        needBySku.set(l.sku_code, (needBySku.get(l.sku_code) || 0) + num(l.require_qty));
      });
      for (const [sku, need] of needBySku) {
        const avail = availMap.get(sku) || 0;
        if (need > avail) {
          const s = skuMap.get(sku);
          errs.push(`${s ? s.sku_name : sku}：需求 ${need} 超过可用库存 ${avail}`);
        }
      }
      return errs;
    },
    async onSubmit({ header: hd, lines }) {
      const res = await command('outbound.createOrder', {
        customer_code: hd.customer_code,
        order_type: hd.order_type,
        priority: hd.priority,
        order_date: hd.order_date,
        promised_ship_at: hd.promised_ship_at,
        carrier_code: hd.carrier_code,
        remark: hd.remark,
        submit: true,
        lines: lines.map(l => ({
          sku_code: l.sku_code,
          require_qty: num(l.require_qty),
          unit_price: num(l.unit_price),
          batch_no: l.batch_no,
          remark: l.remark,
        })),
      });
      toast.ok(`出库订单 ${res.order.order_no} 已创建，锁定 ${res.order.allocated_qty} 件`);
      return res.order;
    },
  });

  if (!ret) return null;
  if (typeof onCreated === 'function') onCreated(ret);

  const go = await confirmDialog({
    title: '出库订单已创建',
    message: `${ret.order_no} · ${ret.customer_name} · 锁定 ${ret.allocated_qty} 件`,
    detail: '是否立即加入拣货波次？\n加入波次后系统按库位拣货顺序生成拣货任务，拣货员可按路线一次拣多单。',
    okText: '去生成波次',
    cancelText: '稍后再说',
    type: 'success',
  });
  return { order: ret, wantWave: go };
}
