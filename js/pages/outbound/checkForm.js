/**
 * checkForm.js — 出库复核表单
 *
 * 复核 = 发货前的最后一道数量 + 序列号关卡：
 *   实复核 ≠ 已拣数量 → 生成 CHECK_DIFF 异常并锁单
 *   序列号必须属于本次拣货记录，否则直接报错
 */

import { num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { openDocEditor } from '../../ui/components/docEditor.js?v=1.0.17';
import { confirmDialog } from '../../ui/components/modal.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { assertPerm } from '../../core/guard.js?v=1.0.17';
import { diffTag } from '../../ui/components/tag.js?v=1.0.17';
import { CONSUMABLES, DEFAULT_CONSUMABLE } from '../../core/config.js?v=1.0.17';

/**
 * 打开出库复核弹窗
 * @param {string} orderNo
 */
export async function openCheckForm(orderNo) {
  assertPerm('outbound.check.write');

  const order = await db.get('sales_order', orderNo);
  if (!order) { toast.err('出库订单不存在'); return null; }
  if (order.status !== 'PICKED') {
    toast.err(`订单状态为「${order.status}」，只有「已拣货」才能复核`);
    return null;
  }

  const [lines, allocs] = await Promise.all([
    db.all('sales_order_line', { where: { order_no: orderNo }, orderBy: [{ field: 'line_no', dir: 'asc' }] }),
    db.all('outbound_allocation', { where: { order_no: orderNo } }),
  ]);

  const pickedOf = lineNo => allocs.filter(a => a.line_no === lineNo).reduce((x, a) => x + num(a.qty_picked), 0);
  const snsOf = lineNo => allocs.filter(a => a.line_no === lineNo).flatMap(a => a.serial_sns || []);
  const locsOf = lineNo => Array.from(new Set(allocs.filter(a => a.line_no === lineNo).map(a => a.location_code))).join(', ');

  const header = [
    { key: 'carton_count', label: '箱数', type: 'number', min: 1, default: 1, hint: '打包装箱数量' },
    { key: 'weight', label: '重量(kg)', type: 'number', min: 0, step: 0.01, default: 0 },
    { key: 'volume', label: '体积(m³)', type: 'number', min: 0, step: 0.001, default: 0 },
    { key: 'pack_material', label: '耗材', type: 'select', options: CONSUMABLES, default: DEFAULT_CONSUMABLE, hint: '2/3/5/6 号防水袋或箱，号数越小规格越小' },
    { key: 'remark', label: '复核备注', type: 'textarea', span: 'full', rows: 2, placeholder: '选填，复核不符时会写入异常工单' },
  ];

  const linesCfg = {
    columns: [
      { key: 'sku_code', title: 'SKU', width: 104, type: 'text', disabled: true },
      { key: 'sku_name', title: '商品名称', width: 168, type: 'text', disabled: true },
      { key: 'require_qty', title: '订单需求', width: 78, type: 'calc', align: 'right', calc: r => String(num(r.require_qty)) },
      { key: 'picked_qty', title: '已拣', width: 66, type: 'calc', align: 'right', calc: r => String(num(r.picked_qty)) },
      { key: 'checked_qty', title: '实复核', width: 82, type: 'number', required: true, min: 0, align: 'right' },
      {
        key: '_diff', title: '差异', width: 66, type: 'calc', align: 'right',
        calc: r => diffTag(num(r.checked_qty) - num(r.picked_qty)),
      },
      {
        key: '_sn', title: '序列号', width: 92, type: 'calc', align: 'right',
        calc: r => (num(r.sn_count) ? `${r.sn_count} 台` : '-'),
      },
      {
        key: '_loc', title: '来源库位', width: 130, type: 'calc',
        calc: r => (r.locs ? r.locs : '-'),
      },
    ],
    rows: lines.map(l => ({
      line_no: l.line_no,
      sku_code: l.sku_code,
      sku_name: l.sku_name,
      require_qty: num(l.require_qty),
      picked_qty: pickedOf(l.line_no),
      checked_qty: pickedOf(l.line_no),
      sn_count: snsOf(l.line_no).length,
      locs: locsOf(l.line_no),
    })),
    minRows: 0,
    summary: rows => [
      { label: '行数', value: rows.length },
      { label: '已拣合计', value: rows.reduce((a, r) => a + num(r.picked_qty), 0) },
      { label: '实复核合计', value: rows.reduce((a, r) => a + num(r.checked_qty), 0) },
      { label: '序列号', value: rows.reduce((a, r) => a + num(r.sn_count), 0) + ' 台' },
    ],
    validateRow(row) {
      if (num(row.checked_qty) < 0) return '实复核数量不能为负';
      if (num(row.checked_qty) > num(row.picked_qty)) return '实复核数量不能超过已拣数量';
      return null;
    },
  };

  const ret = await openDocEditor({
    title: `出库复核 · ${order.order_no}`,
    sub: `${order.customer_name} · 复核数量与序列号后才可打包发运`,
    okText: '提交复核',
    width: 1120,
    notice: '复核是发货前最后一道数量关卡：实复核 ≠ 已拣数量会自动生成「复核不符」异常并锁定订单。',
    header,
    headerValues: { carton_count: 1, weight: 0, volume: 0, pack_material: DEFAULT_CONSUMABLE },
    lines: linesCfg,
    linesTitle: '复核明细（实复核数量默认等于已拣数量）',
    async onSubmit({ header: hd, lines: rows }) {
      const res = await command('outbound.check', {
        order_no: order.order_no,
        carton_count: num(hd.carton_count),
        weight: num(hd.weight),
        volume: num(hd.volume),
        pack_material: hd.pack_material,
        remark: hd.remark,
        lines: rows.map(r => ({
          line_no: r.line_no,
          actual_qty: num(r.checked_qty),
        })),
      });
      if (res.pass) toast.ok(`复核通过，共 ${res.check.checked_qty} 件`);
      else toast.warn('复核不符，已生成异常并锁单');
      return res;
    },
  });

  if (!ret) return null;

  if (ret.pass === false) {
    await confirmDialog({
      title: '复核不符',
      message: '数量与拣货记录不一致，已生成异常工单',
      detail: `${(ret.problems || []).slice(0, 6).join('\n')}\n\n订单已被锁定，需到「异常处理执行」闭环后才能继续打包发运。`,
      okText: '去处理异常',
      cancelText: '留在本页',
      type: 'danger',
    });
    return { ...ret, gotoException: true };
  }

  const go = await confirmDialog({
    title: '复核通过',
    message: `${ret.check.check_no} · 实复核 ${ret.check.checked_qty} 件 · 序列号 ${ret.check.serial_check} 台`,
    detail: '是否立即进入打包确认？',
    okText: '去打包',
    cancelText: '稍后再说',
    type: 'success',
  });
  return { ...ret, gotoPack: go };
}
