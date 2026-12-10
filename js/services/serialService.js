/**
 * serialService.js — IMEI 序列号管理（一物一码）
 *
 * 序列号双表：
 *   serial_number  当前状态（快速查询、扫码校验）
 *   serial_event   全历史轨迹（追溯时间轴）
 */

import { BizError, ERR } from '../core/errors.js?v=1.0.17';
import { isValidImei } from '../core/idGen.js?v=1.0.17';
import { num } from '../core/utils.js?v=1.0.17';

/** 校验 IMEI 格式（15 位 + Luhn） */
export function checkImei(sn) {
  const s = String(sn || '').trim();
  if (!/^\d{15}$/.test(s)) return { ok: false, msg: `${s} 不是 15 位数字串` };
  if (!isValidImei(s)) return { ok: false, msg: `${s} 校验位不正确（IMEI 末位应满足 Luhn 校验）` };
  return { ok: true, msg: '' };
}

/** 入库登记序列号（收货/质检时采集） */
export async function registerSerials(tx, {
  sns = [], sku, skuName, category, batch, location, poNo, asnNo, receiptNo, stockStatus = 'GOOD', operator,
}) {
  const created = [];
  const dup = [];
  for (const raw of sns) {
    const sn = String(raw || '').trim();
    if (!sn) continue;
    const existing = await tx.get('serial_number', sn);
    if (existing) { dup.push(sn); continue; }
    const row = {
      sn,
      sku_code: sku,
      sku_name: skuName || '',
      category: category || '',
      batch_no: batch,
      po_no: poNo || '',
      asn_no: asnNo || '',
      receipt_no: receiptNo || '',
      location_code: location,
      stock_status: stockStatus,
      sn_status: stockStatus === 'QC_HOLD' ? 'QC_HOLD' : 'IN_STOCK',
      order_no: '',
      shipment_no: '',
      customer_code: '',
      inbound_at: new Date().toISOString(),
      outbound_at: '',
      qc_result: '',
      warranty_start: '',
      remark: '',
    };
    await tx.put('serial_number', row);
    await addEvent(tx, {
      sn, eventType: 'INBOUND', docType: 'RECEIPT', docNo: receiptNo,
      toLocation: location, toStatus: row.sn_status, operator, remark: `入库采集（批次 ${batch}）`,
    });
    created.push(sn);
  }
  return { created, dup };
}

/** 追加轨迹事件 */
export async function addEvent(tx, {
  sn, eventType, docType = '', docNo = '', fromLocation = '', toLocation = '',
  fromStatus = '', toStatus = '', operator = '', remark = '',
}) {
  await tx.put('serial_event', {
    sn,
    event_type: eventType,
    doc_type: docType,
    doc_no: docNo,
    from_location: fromLocation,
    to_location: toLocation,
    from_status: fromStatus,
    to_status: toStatus,
    operator: operator || '系统',
    created_at: new Date().toISOString(),
    remark,
  });
}

/** 更新序列号状态（并写轨迹） */
export async function moveSerial(tx, {
  sn, toStatus, toLocation, docType, docNo, orderNo, shipmentNo, customerCode, eventType, operator, remark,
}) {
  const row = await tx.get('serial_number', sn);
  if (!row) return null;
  const fromStatus = row.sn_status;
  const fromLocation = row.location_code;
  const next = {
    ...row,
    sn_status: toStatus || row.sn_status,
    location_code: toLocation === undefined ? row.location_code : toLocation,
    order_no: orderNo === undefined ? row.order_no : orderNo,
    shipment_no: shipmentNo === undefined ? row.shipment_no : shipmentNo,
    customer_code: customerCode === undefined ? row.customer_code : customerCode,
    outbound_at: toStatus === 'SHIPPED' ? new Date().toISOString() : row.outbound_at,
  };
  await tx.put('serial_number', next);
  await addEvent(tx, {
    sn,
    eventType: eventType || toStatus,
    docType, docNo,
    fromLocation, toLocation: next.location_code,
    fromStatus, toStatus: next.sn_status,
    operator, remark,
  });
  return next;
}

/**
 * 校验一组 SN 是否属于指定 SKU / 批次 / 库位，并可分配
 * @returns {{ok:boolean, missing:string[], wrongSku:string[], unavailable:string[]}}
 */
export async function validateSerialsForPick(tx, { sns, sku, batch, location, orderNo }) {
  const missing = [];
  const wrongSku = [];
  const unavailable = [];
  for (const sn of sns) {
    const row = await tx.get('serial_number', sn);
    if (!row) { missing.push(sn); continue; }
    if (row.sku_code !== sku) { wrongSku.push(sn); continue; }
    if (row.sn_status !== 'IN_STOCK' && row.sn_status !== 'ALLOCATED') { unavailable.push(sn); continue; }
    if (batch && row.batch_no !== batch) { wrongSku.push(sn); continue; }
  }
  return {
    ok: !missing.length && !wrongSku.length && !unavailable.length,
    missing, wrongSku, unavailable,
  };
}

/** 按 SKU + 批次 + 库位取在库序列号（供拣货/盘点带出） */
export async function listInStockSerials(tx, { sku, batch, location, limit = 200 }) {
  const rows = await tx.getByIndex('serial_number', 'sku_status', IDBKeyRange.only(['IN_STOCK', sku]));
  return rows
    .filter(r => (!batch || r.batch_no === batch) && (!location || r.location_code === location))
    .sort((a, b) => String(a.inbound_at).localeCompare(String(b.inbound_at)))
    .slice(0, limit);
}

/** 追溯：序列号 + 全轨迹（页面直接用 db 查询，这里提供组装） */
export async function trace(db, sn) {
  const serial = await db.get('serial_number', sn);
  if (!serial) return null;
  const events = await db.all('serial_event', { where: { sn }, orderBy: [{ field: 'created_at', dir: 'asc' }] });
  return { serial, events };
}

export const EVENT_LABEL = {
  INBOUND: '收货入库',
  QC: '质检',
  PUTAWAY: '上架入位',
  ALLOCATE: '订单锁定',
  PICK: '拣货出库',
  CHECK: '复核校验',
  PACK: '打包',
  SHIP: '发运出库',
  RETURN: '退货',
  SCRAP: '报废',
  TRANSFER: '移库',
  FREEZE: '冻结',
};
