/**
 * ledgerService.js — 库存流水写入（唯一入口，只增不改不删）
 * 必须与业务写入处于同一事务
 */

let seqCounter = 0;

export async function write(tx, payload) {
  seqCounter = (seqCounter + 1) % 1e9;
  const row = {
    seq_no: `L${Date.now().toString(36).toUpperCase()}${String(seqCounter).padStart(4, '0')}`,
    biz_type: payload.bizType,
    doc_type: payload.docType || '',
    doc_no: payload.docNo || '',
    doc_line_no: payload.docLineNo ?? '',
    sku_code: payload.skuCode,
    sku_name: payload.skuName || '',
    batch_no: payload.batchNo || '',
    location_code: payload.locationCode || '',
    zone_code: payload.zoneCode || '',
    stock_status: payload.stockStatus || 'GOOD',
    qty_change: Number(payload.qtyChange || 0),
    qty_after: Number(payload.qtyAfter || 0),
    locked_change: Number(payload.lockedChange || 0),
    frozen_change: Number(payload.frozenChange || 0),
    serial_sn: payload.serialSn || '',
    operator: payload.operator || '系统',
    created_at: payload.createdAt || new Date().toISOString(),
    remark: payload.remark || '',
  };
  await tx.put('inventory_ledger', row);
  return row;
}

export async function writeMany(tx, list) {
  const out = [];
  for (const p of list) out.push(await write(tx, p));
  return out;
}
