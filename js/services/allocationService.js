/**
 * allocationService.js — 出库库存分配（按批次 FIFO + 库位绑定）
 *
 * 设计要点：
 *  1. 锁定必须绑定"库位"，否则拣货员不知道该去哪个货架取货
 *  2. 分配策略：同批次先进先出（receive_at 升序）→ 单库位不够时自动拆批
 *  3. 先整体试算（不足则整单报错，不写任何数据），再落库 + 锁库存，避免半单
 */

import { BizError, ERR } from '../core/errors.js?v=1.0.17';
import { num } from '../core/utils.js?v=1.0.17';
import * as inv from './inventoryService.js?v=1.0.17';

/**
 * 试算：不给够就直接报错，不产生任何写入
 * @returns {Array<{line, need, parts:[{sku_code,sku_name,batch_no,location_code,stock_status,qty_alloc}], shortage}>}
 */
export async function buildAllocationPlan(tx, lines) {
  const plans = [];

  for (const line of lines) {
    const need = num(line.require_qty);
    if (need <= 0) continue;

    const lots = (await tx.getByIndex('inventory_lot', 'sku_code', line.sku_code))
      .filter(l => l.stock_status === 'GOOD' && num(l.qty_available) > 0)
      // 存储区按入库时间先进先出
      .sort((a, b) => String(a.receive_at || '').localeCompare(String(b.receive_at || '')));

    let remain = need;
    const parts = [];
    for (const lot of lots) {
      if (remain <= 0) break;
      const take = Math.min(remain, num(lot.qty_available));
      parts.push({
        sku_code: line.sku_code,
        sku_name: line.sku_name,
        batch_no: lot.batch_no,
        location_code: lot.location_code,
        stock_status: lot.stock_status || 'GOOD',
        qty_alloc: take,
      });
      remain -= take;
    }

    plans.push({ line, need, parts, shortage: remain });
  }

  const short = plans.filter(p => p.shortage > 0);
  if (short.length) {
    const detail = short.map(p => `${p.line.sku_name}（需 ${p.need}，缺 ${p.shortage}）`).join('；');
    throw new BizError(ERR.INSUFFICIENT_STOCK, `可用库存不足：${detail}`, { short: short.map(p => p.line.sku_code) });
  }
  return plans;
}

/**
 * 落库：写分配明细 + 锁定库存（每笔锁定都生成 LOCK 流水）
 * @returns {Array} 分配明细行
 */
export async function applyAllocation(tx, { order, plans, operator }) {
  const allocs = [];
  let seq = 1;
  const now = new Date().toISOString();

  for (const plan of plans) {
    for (const part of plan.parts) {
      const alloc = {
        order_no: order.order_no,
        line_no: plan.line.line_no,
        alloc_seq: seq,
        sku_code: part.sku_code,
        sku_name: part.sku_name,
        batch_no: part.batch_no,
        location_code: part.location_code,
        stock_status: part.stock_status,
        qty_alloc: part.qty_alloc,
        qty_picked: 0,
        qty_checked: 0,
        qty_shipped: 0,
        serial_sns: [],
        status: 'LOCKED',
        wave_no: '',
        picking_no: '',
        lock_at: now,
        release_at: '',
        release_reason: '',
      };
      seq += 1;
      await tx.put('outbound_allocation', alloc);
      await inv.lockStock(tx, { alloc, operator });
      allocs.push(alloc);
    }
  }
  return allocs;
}

/** 释放某订单的全部未拣锁定（取消订单 / 复核退回用） */
export async function releaseAllocations(tx, { orderNo, operator, reason = '订单取消释放锁定' }) {
  const allocs = await tx.getByIndex('outbound_allocation', 'order_no', orderNo);
  const released = [];
  for (const a of allocs) {
    if (a.status !== 'LOCKED') continue;
    const remain = num(a.qty_alloc) - num(a.qty_picked);
    if (remain <= 0) continue;
    await inv.unlockStock(tx, { alloc: { ...a, qty_alloc: remain }, operator, reason });
    const next = {
      ...a,
      status: 'RELEASED',
      release_at: new Date().toISOString(),
      release_reason: reason,
    };
    await tx.put('outbound_allocation', next);
    released.push(next);
  }
  return released;
}

/** 订单分配进度汇总 */
export async function allocationSummary(tx, orderNo) {
  const allocs = await tx.getByIndex('outbound_allocation', 'order_no', orderNo);
  return {
    lines: allocs.length,
    qtyAlloc: allocs.reduce((a, x) => a + num(x.qty_alloc), 0),
    qtyPicked: allocs.reduce((a, x) => a + num(x.qty_picked), 0),
    qtyShipped: allocs.reduce((a, x) => a + num(x.qty_shipped), 0),
    allocated: allocs.filter(x => x.status === 'LOCKED').length,
  };
}
