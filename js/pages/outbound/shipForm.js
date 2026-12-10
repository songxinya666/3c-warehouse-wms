/**
 * shipForm.js — 发运确认（唯一正式扣减库存的入口）
 *
 * 发运时同时做四件事：
 *   ① 扣台账（短拣残余锁定一起释放）
 *   ② 写 SHIP 出库流水
 *   ③ 序列号状态 IN_STOCK/已拣 → SHIPPED，记录客户
 *   ④ 订单 → 已发运，刷 KPI
 */

import { num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { openFormModal } from '../../ui/components/form.js?v=1.0.17';
import { confirmDialog } from '../../ui/components/modal.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { assertPerm } from '../../core/guard.js?v=1.0.17';
import { addDays, dateStr } from '../../core/format.js?v=1.0.17';

const PACK_MATERIALS_HINT = '耗材信息来自复核/打包环节，可在打包页修改';

/**
 * 打开发运确认弹窗
 * @param {string} orderNo
 */
export async function openShipForm(orderNo) {
  assertPerm('outbound.ship.write');

  const so = await db.get('sales_order', orderNo);
  if (!so) { toast.err('出库订单不存在'); return null; }
  if (so.status !== 'PACKED') {
    toast.err(`订单状态为「${so.status}」，只有「待发运」才能发运确认`);
    return null;
  }

  const carriers = await db.all('carrier', { where: { status: 'ACTIVE' }, orderBy: [{ field: 'carrier_code', dir: 'asc' }] });
  const checks = await db.all('check_pack', { where: { order_no: orderNo } });
  const cur = checks.sort((a, b) => String(b.check_at).localeCompare(String(a.check_at)))[0];

  const allocs = await db.all('outbound_allocation', { where: { order_no: orderNo } });
  const pickedQty = allocs.reduce((a, x) => a + num(x.qty_picked), 0);
  const allocQty = allocs.reduce((a, x) => a + num(x.qty_alloc), 0);
  const snCount = allocs.reduce((a, x) => a + (x.serial_sns || []).length, 0);
  const residual = allocQty - pickedQty;

  const v = await openFormModal({
    title: `发运确认 · ${orderNo}`,
    sub: `${so.customer_name} · 本次出库 ${pickedQty} 件${snCount ? ` · ${snCount} 台机器` : ''}`,
    notice: `发运是唯一正式扣减库存的环节：将扣减台账在库量 ${pickedQty} 件、释放残余锁定 ${residual} 件、写入 SHIP 流水并刷新 KPI。`,
    okText: '确认发运',
    width: 760,
    values: {
      carrier_code: so.carrier_code || (carriers[0] ? carriers[0].carrier_code : ''),
      waybill_no: '',
      carton_count: cur ? cur.carton_count || 0 : 0,
      plan_ship_at: so.promised_ship_at || dateStr(addDays(new Date(), 1)),
      remark: '',
    },
    fields: [
      {
        key: 'carrier_code', label: '承运商', type: 'select', required: true,
        options: carriers.map(c => ({ value: c.carrier_code, label: `${c.carrier_name}（${c.carrier_code}）` })),
      },
      {
        key: 'waybill_no', label: '运单号', type: 'text', required: true,
        placeholder: '如 SF1234567890', hint: '客户可凭运单号查询物流轨迹',
      },
      { key: 'carton_count', label: '箱数', type: 'number', min: 0, step: 1 },
      { key: 'plan_ship_at', label: '计划发运日', type: 'date' },
      { key: 'remark', label: '备注', type: 'textarea', span: 'full', rows: 2, placeholder: `选填。${PACK_MATERIALS_HINT}` },
    ],
  });
  if (!v) return null;

  try {
    const res = await command('outbound.ship', {
      order_no: orderNo,
      carrier_code: v.carrier_code,
      waybill_no: v.waybill_no,
      carton_count: num(v.carton_count),
      plan_ship_at: v.plan_ship_at,
      remark: v.remark,
    });
    toast.ok(`发运完成：${res.shipment.shipment_no} · ${res.shippedQty} 件 · 序列号出库 ${res.serialCount} 台`);

    const go = await confirmDialog({
      title: '发运完成',
      message: `${res.shipment.shipment_no} · 运单 ${res.shipment.waybill_no}`,
      detail: `本次出库 ${res.shippedQty} 件已扣减库存并写入 SHIP 流水。\n序列号 ${res.serialCount} 台状态变为「已出库」，可到「序列号追溯」查询完整流向。\n\n客户签收后可在发运记录中登记签收，订单才会最终结案。`,
      okText: '查看发运记录',
      cancelText: '留在本页',
      type: 'success',
    });
    return { ...res, gotoRecords: go };
  } catch (e) {
    toast.err(e.message || '发运失败');
    return null;
  }
}

/** 签收登记 */
export async function openSignForm(shipmentNo) {
  assertPerm('outbound.ship.write');
  const s = await db.get('shipment', shipmentNo);
  if (!s) { toast.err('发运单不存在'); return null; }
  if (s.status === 'SIGNED') { toast.info('该发运单已签收'); return null; }

  const v = await openFormModal({
    title: `签收登记 · ${shipmentNo}`,
    sub: `${s.customer_name || ''} · 运单 ${s.waybill_no || '-'}`,
    notice: '登记签收后订单自动结案（已发运 → 已关闭），并计入准时交付 KPI。',
    okText: '确认签收',
    width: 620,
    values: { receiver: '' },
    fields: [
      { key: 'receiver', label: '签收人', type: 'text', required: true, placeholder: '如：张三（客户仓库）' },
    ],
  });
  if (!v) return null;

  try {
    await command('outbound.sign', { shipment_no: shipmentNo, receiver: v.receiver });
    toast.ok('已登记签收，订单结案');
    return { ok: true };
  } catch (e) {
    toast.err(e.message || '签收失败');
    return null;
  }
}
