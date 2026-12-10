/**
 * alertService.js — 库存与作业预警
 *
 * 预警不是异常工单：异常是"已经出问题需要处置"，预警是"即将出问题需要关注"。
 * 四类规则（可重复扫描，同一对象同一类型只保留一条未处理记录）：
 *   LOW_STOCK        可用库存低于安全库存
 *   LOCATION_FULL    库位占用率超过 90%
 *   EXC_TIMEOUT      异常工单超过 24 小时未闭环
 *   SLOW_MOVE        在库超过 90 天仍未出库
 */

import { registerCommand } from '../data/datastore.js?v=1.0.17';
import { num } from '../core/utils.js?v=1.0.17';
import { docNo } from '../core/idGen.js?v=1.0.17';
import { THRESHOLDS } from '../core/config.js?v=1.0.17';
import { nowIso, ageDays } from '../core/format.js?v=1.0.17';

const ALERT_TYPE = {
  LOW_STOCK: '低库存',
  LOCATION_FULL: '库位将满',
  EXC_TIMEOUT: '异常超时',
  SLOW_MOVE: '库存呆滞',
};

export { ALERT_TYPE };

/** 已有未处理预警的键集合，用于去重 */
async function openKeys(tx) {
  const rows = await tx.getAll('alert_record');
  const set = new Set();
  for (const r of rows) {
    if (r.status === 'OPEN') set.add(`${r.alert_type}|${r.object_type}|${r.object_key}`);
  }
  return set;
}

/**
 * 纯计算：返回应当存在的预警列表（不落库）
 * @returns {Array<{alert_type,level,object_type,object_key,object_name,threshold,current_value,message}>}
 */
export async function evaluate(tx) {
  const out = [];

  /* ---------- 1. 低库存 ---------- */
  const skus = await tx.getAll('sku');
  const lots = await tx.getAll('inventory_lot');
  const availBySku = new Map();
  const touchedSkus = new Set();
  for (const l of lots) {
    touchedSkus.add(l.sku_code);                       // 只要有过库存记录就纳入预警范围
    if (l.stock_status !== 'GOOD') continue;
    availBySku.set(l.sku_code, (availBySku.get(l.sku_code) || 0) + num(l.qty_available));
  }
  for (const sku of skus) {
    const safety = num(sku.safety_stock);
    if (safety <= 0) continue;
    if (!touchedSkus.has(sku.sku_code)) continue;      // 从未到过货的 SKU 不在这里刷屏（属采购计划范畴）
    const avail = availBySku.get(sku.sku_code) || 0;
    if (avail < safety * THRESHOLDS.lowStockFactor) {
      out.push({
        alert_type: 'LOW_STOCK',
        level: avail === 0 ? 'L2' : 'L1',
        object_type: 'SKU',
        object_key: sku.sku_code,
        object_name: `${sku.sku_name}（${sku.sku_code}）`,
        threshold: safety,
        current_value: avail,
        message: `${sku.sku_name} 可用 ${avail} 件，低于安全库存 ${safety} 件${avail === 0 ? '（已断货）' : ''}`,
      });
    }
  }

  /* ---------- 2. 库位将满 ---------- */
  const locs = await tx.getAll('location');
  const occByLoc = new Map();
  for (const l of lots) {
    occByLoc.set(l.location_code, (occByLoc.get(l.location_code) || 0) + num(l.qty_on_hand));
  }
  for (const loc of locs) {
    const cap = num(loc.capacity_qty);
    if (cap <= 0) continue;
    const occ = occByLoc.get(loc.location_code) || 0;
    const rate = occ / cap;
    if (rate >= THRESHOLDS.locationWarnRate) {
      out.push({
        alert_type: 'LOCATION_FULL',
        level: rate >= 1 ? 'L2' : 'L1',
        object_type: 'LOCATION',
        object_key: loc.location_code,
        object_name: loc.location_code,
        threshold: cap,
        current_value: occ,
        message: `库位 ${loc.location_code} 占用 ${occ}/${cap}（${(rate * 100).toFixed(0)}%），接近或达到容量上限`,
      });
    }
  }

  /* ---------- 3. 异常超时 ---------- */
  const tickets = await tx.getAll('exception_ticket');
  const now = Date.now();
  for (const t of tickets) {
    if (t.status === 'CLOSED' || t.status === 'CANCELLED') continue;
    const hours = (now - new Date(t.created_at).getTime()) / 3600000;
    if (hours >= THRESHOLDS.exceptionTimeoutHours) {
      out.push({
        alert_type: 'EXC_TIMEOUT',
        level: hours >= 48 ? 'L2' : 'L1',
        object_type: 'EXCEPTION',
        object_key: t.exception_no,
        object_name: t.exception_no,
        threshold: THRESHOLDS.exceptionTimeoutHours,
        current_value: Math.round(hours),
        message: `异常工单 ${t.exception_no}（${t.exc_sub || t.exc_type}）已挂起 ${Math.round(hours)} 小时未闭环`,
      });
    }
  }

  /* ---------- 4. 库存呆滞 ---------- */
  for (const l of lots) {
    if (num(l.qty_on_hand) <= 0) continue;
    const days = ageDays(l.receive_at);
    if (days >= 90) {
      out.push({
        alert_type: 'SLOW_MOVE',
        level: 'L1',
        object_type: 'LOT',
        object_key: `${l.sku_code}@${l.location_code}`,
        object_name: `${l.sku_code} @ ${l.location_code}`,
        threshold: 90,
        current_value: days,
        message: `${l.sku_code} 批次 ${l.batch_no} 在库 ${days} 天（${l.location_code}），建议促销或调拨`,
      });
    }
  }

  return out;
}

/** 扫描并写入预警（幂等：同一对象同一类型只保留一条未处理） */
registerCommand('alert.scan', async (payload, tx) => {
  const candidates = await evaluate(tx);
  const exists = await openKeys(tx);
  const created = [];

  for (const c of candidates) {
    const key = `${c.alert_type}|${c.object_type}|${c.object_key}`;
    if (exists.has(key)) continue;
    const no = await docNo(tx, 'ALERT');
    await tx.put('alert_record', {
      alert_no: no,
      alert_type: c.alert_type,
      level: c.level,
      object_type: c.object_type,
      object_key: c.object_key,
      object_name: c.object_name,
      threshold: c.threshold,
      current_value: c.current_value,
      message: c.message,
      status: 'OPEN',
      created_at: nowIso(),
      resolved_at: '',
    });
    exists.add(key);
    created.push(no);
  }

  return {
    created: created.length,
    total: candidates.length,
    nos: created,
    events: [['alert:changed', { created: created.length }]],
  };
});

/** 标记预警已解除（问题消失后清理） */
registerCommand('alert.resolve', async ({ alert_no: no }, tx) => {
  const row = await tx.get('alert_record', no);
  if (!row) return { ok: false };
  await tx.put('alert_record', { ...row, status: 'RESOLVED', resolved_at: nowIso() });
  return { ok: true, events: [['alert:changed', { resolved: 1 }]] };
});

/** 忽略预警 */
registerCommand('alert.ignore', async ({ alert_no: no }, tx) => {
  const row = await tx.get('alert_record', no);
  if (!row) return { ok: false };
  await tx.put('alert_record', { ...row, status: 'IGNORED', resolved_at: nowIso() });
  return { ok: true, events: [['alert:changed', { ignored: 1 }]] };
});
