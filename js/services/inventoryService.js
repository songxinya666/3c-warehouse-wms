/**
 * inventoryService.js — 库存台账唯一写入口
 *
 * 所有数量变动都必须经过 adjustLot()，以保证：
 *   - qty_available 永远由公式重算，不散落 +=
 *   - 每次变动都写一条流水（ledgerService）
 *   - 任何负库存立即 abort 整个事务
 *
 * 冻结语义：qty_frozen 是「数量」维度，不是「状态」维度。
 *   冻结只影响 qty_available，不改变 qty_on_hand、不改变库位占用。
 */

import { BizError, ERR } from '../core/errors.js?v=1.0.17';
import { num } from '../core/utils.js?v=1.0.17';
import * as ledger from './ledgerService.js?v=1.0.17';
import { operatorName } from './authService.js?v=1.0.17';

const lotKey = (sku, batch, loc, status) => [sku, batch, loc, status];

export async function getLot(tx, sku, batch, loc, status) {
  return tx.get('inventory_lot', lotKey(sku, batch, loc, status));
}

/** 库位当前占用（台账汇总，不落库） */
export async function locationOccupancy(tx, locationCode) {
  const rows = await tx.getByIndex('inventory_lot', 'location_code', locationCode);
  return rows.reduce((a, r) => a + num(r.qty_on_hand), 0);
}

/** 库位剩余容量 */
export async function locationFreeCapacity(tx, locationCode, extraQty = 0) {
  const loc = await tx.get('location', locationCode);
  if (!loc) throw new BizError(ERR.NOT_FOUND, `库位 ${locationCode} 不存在`);
  const occ = await locationOccupancy(tx, locationCode);
  return {
    loc,
    occupancy: occ,
    free: num(loc.capacity_qty) - occ,
    enough: occ + extraQty <= num(loc.capacity_qty),
  };
}

/**
 * 台账变动的唯一入口
 * @param {object} key {sku_code,batch_no,location_code,stock_status}
 * @param {object} deltas {onHand, locked, frozen}（可为负）
 * @param {object} meta {bizType, docType, docNo, docLineNo, remark, receiveAt, supplierCode, poNo, unitCost, skuName, zoneCode, serialCount}
 */
export async function adjustLot(tx, key, deltas, meta = {}) {
  const { sku_code: sku, batch_no: batch, location_code: loc, stock_status: status } = key;
  if (!sku || !batch || !loc || !status) {
    throw new BizError(ERR.VALIDATION, '库存键不完整（需 SKU + 批次 + 库位 + 库存状态）');
  }

  const dOn = num(deltas.onHand);
  const dLock = num(deltas.locked);
  const dFrz = num(deltas.frozen);

  let lot = await getLot(tx, sku, batch, loc, status);

  if (!lot) {
    if (dOn < 0) {
      throw new BizError(ERR.INSUFFICIENT_STOCK, `库位 ${loc} 上不存在 SKU ${sku} / 批次 ${batch} 的库存，无法扣减`);
    }
    const skuRow = await tx.get('sku', sku);
    const locRow = await tx.get('location', loc);
    lot = {
      sku_code: sku,
      sku_name: meta.skuName || (skuRow ? skuRow.sku_name : ''),
      category: skuRow ? skuRow.category : '',
      batch_no: batch,
      location_code: loc,
      zone_code: locRow ? locRow.zone_code : (meta.zoneCode || ''),
      stock_status: status,
      qty_on_hand: 0,
      qty_locked: 0,
      qty_frozen: 0,
      qty_available: 0,
      unit_cost: num(meta.unitCost ?? (skuRow ? skuRow.unit_cost : 0)),
      amount: 0,
      receive_at: meta.receiveAt || new Date().toISOString(),
      expire_at: '',
      last_move_at: '',
      supplier_code: meta.supplierCode || '',
      po_no: meta.poNo || '',
      serial_count: 0,
      remark: '',
    };
  }

  const nextOn = num(lot.qty_on_hand) + dOn;
  const nextLocked = num(lot.qty_locked) + dLock;
  const nextFrozen = num(lot.qty_frozen) + dFrz;

  if (nextOn < 0) {
    throw new BizError(ERR.INSUFFICIENT_STOCK,
      `库存不足：${lot.sku_name || sku} 批次 ${batch} 在 ${loc} 现有 ${lot.qty_on_hand}，本次需扣减 ${Math.abs(dOn)}`);
  }
  if (nextLocked < 0) {
    throw new BizError(ERR.VALIDATION, `锁定数量异常：${lot.sku_name || sku} 批次 ${batch} 锁定后为 ${nextLocked}`);
  }
  if (nextFrozen < 0) {
    throw new BizError(ERR.VALIDATION, `冻结数量异常：${lot.sku_name || sku} 批次 ${batch} 冻结后为 ${nextFrozen}`);
  }
  if (nextLocked + nextFrozen > nextOn) {
    throw new BizError(ERR.INSUFFICIENT_STOCK,
      `可用库存不足：${lot.sku_name || sku} 批次 ${batch} 在库 ${nextOn}，已锁定 ${nextLocked}，已冻结 ${nextFrozen}`);
  }

  const nextAvailable = nextOn - nextLocked - nextFrozen;

  const next = {
    ...lot,
    qty_on_hand: nextOn,
    qty_locked: nextLocked,
    qty_frozen: nextFrozen,
    qty_available: nextAvailable,
    amount: Number((nextOn * num(lot.unit_cost)).toFixed(2)),
    last_move_at: new Date().toISOString(),
  };
  if (deltas.serialCountDelta) {
    next.serial_count = Math.max(0, num(lot.serial_count) + num(deltas.serialCountDelta));
  }

  const isEmpty = nextOn === 0 && nextLocked === 0 && nextFrozen === 0;
  if (isEmpty) {
    await tx.del('inventory_lot', lotKey(sku, batch, loc, status));
  } else {
    await tx.put('inventory_lot', next);
  }

  await ledger.write(tx, {
    bizType: meta.bizType || 'ADJUST_IN',
    docType: meta.docType || '',
    docNo: meta.docNo || '',
    docLineNo: meta.docLineNo ?? '',
    skuCode: sku,
    skuName: next.sku_name,
    batchNo: batch,
    locationCode: loc,
    zoneCode: next.zone_code,
    stockStatus: status,
    qtyChange: dOn,
    qtyAfter: nextOn,
    lockedChange: dLock,
    frozenChange: dFrz,
    serialSn: meta.serialSn || '',
    operator: meta.operator || operatorName(),
    remark: meta.remark || '',
  });

  return next;
}

/**
 * 收货：货进收货暂存位，状态为待上架
 * 说明：增加「在库」但不增加可分配量（分配只认 GOOD 状态）
 */
export async function receiveToStaging(tx, { receipt, lines, operator }) {
  for (const line of lines) {
    if (num(line.actual_qty) <= 0) continue;
    await adjustLot(tx, {
      sku_code: line.sku_code,
      batch_no: line.batch_no,
      location_code: line.staging_location,
      stock_status: 'PENDING_PUTAWAY',
    }, { onHand: num(line.actual_qty) }, {
      bizType: 'RECEIVE',
      docType: 'RECEIPT',
      docNo: receipt.receipt_no,
      docLineNo: line.line_no,
      operator,
      remark: `收货入暂存位（ASN ${receipt.asn_no}）`,
      receiveAt: receipt.arrive_at,
      supplierCode: receipt.supplier_code,
      poNo: receipt.po_no,
      serialCountDelta: line.serial_collected ? num(line.serial_collected) : 0,
    });
  }
}

/**
 * 质检：把待上架转为良品 / 待检 / 不良品
 * 支持部分合格：良品与不良品拆行
 */
export async function applyQc(tx, { receipt, lines, operator }) {
  for (const line of lines) {
    const total = num(line.actual_qty);
    if (total <= 0) continue;
    const ok = num(line.qc_qty_ok);
    const ng = num(line.qc_qty_ng);
    if (ok + ng !== total) {
      throw new BizError(ERR.VALIDATION,
        `${line.sku_code} 行质检数量不匹配：合格 ${ok} + 不合格 ${ng} ≠ 实到 ${total}`);
    }

    // 先把待上架整行扣掉
    await adjustLot(tx, {
      sku_code: line.sku_code,
      batch_no: line.batch_no,
      location_code: line.staging_location,
      stock_status: 'PENDING_PUTAWAY',
    }, { onHand: -total }, {
      bizType: 'QC_TRANSFER',
      docType: 'RECEIPT',
      docNo: receipt.receipt_no,
      docLineNo: line.line_no,
      operator,
      remark: '质检状态转移（转出）',
    });

    // 良品回暂存位（GOOD，待上架）
    if (ok > 0) {
      await adjustLot(tx, {
        sku_code: line.sku_code,
        batch_no: line.batch_no,
        location_code: line.staging_location,
        stock_status: 'GOOD',
      }, { onHand: ok }, {
        bizType: 'QC_TRANSFER',
        docType: 'RECEIPT',
        docNo: receipt.receipt_no,
        docLineNo: line.line_no,
        operator,
        remark: '质检合格转入待上架良品',
        receiveAt: receipt.arrive_at,
        supplierCode: receipt.supplier_code,
        poNo: receipt.po_no,
        serialCountDelta: num(line.qc_qty_ok),
      });
    }
    // 不合格品单独放不良品状态
    if (ng > 0) {
      await adjustLot(tx, {
        sku_code: line.sku_code,
        batch_no: line.batch_no,
        location_code: line.staging_location,
        stock_status: 'DAMAGED',
      }, { onHand: ng }, {
        bizType: 'QC_TRANSFER',
        docType: 'RECEIPT',
        docNo: receipt.receipt_no,
        docLineNo: line.line_no,
        operator,
        remark: '质检不合格转不良品',
        receiveAt: receipt.arrive_at,
      });
    }
  }
}

/**
 * 上架：待上架位（GOOD）→ 目标库位（GOOD）
 * 校验：目标库位容量、混 SKU 规则
 */
export async function putawayLine(tx, { line, operator, receipt, putawayNo }) {
  const qty = num(line.actual_qty);
  if (qty <= 0) return;

  const target = line.target_location;
  if (!target) throw new BizError(ERR.VALIDATION, `第 ${line.line_no} 行未指定目标库位`);

  const cap = await locationFreeCapacity(tx, target, qty);
  if (!cap.enough) {
    throw new BizError(ERR.LOCATION_FULL,
      `库位 ${target} 容量不足：最大 ${cap.loc.capacity_qty}，已占用 ${cap.occupancy}，本次上架 ${qty}，超出 ${cap.occupancy + qty - cap.loc.capacity_qty}`);
  }

  if (!cap.loc.allow_mix_sku) {
    const others = (await tx.getByIndex('inventory_lot', 'location_code', target))
      .filter(l => num(l.qty_on_hand) > 0 && l.sku_code !== line.sku_code);
    if (others.length) {
      throw new BizError(ERR.LOCATION_MIX, `库位 ${target} 禁止混放多 SKU，已存有 ${others[0].sku_code}`);
    }
  }
  if (cap.loc.status !== 'AVAILABLE') {
    throw new BizError(ERR.VALIDATION, `库位 ${target} 当前状态为 ${cap.loc.status}，不可上架`);
  }

  // 源：待上架位 GOOD 扣减
  await adjustLot(tx, {
    sku_code: line.sku_code,
    batch_no: line.batch_no,
    location_code: line.from_location,
    stock_status: 'GOOD',
  }, { onHand: -qty }, {
    bizType: 'PUTAWAY',
    docType: 'PUTAWAY',
    docNo: putawayNo,
    docLineNo: line.line_no,
    operator,
    remark: `上架移出 ${line.from_location}`,
  });

  // 目标：正式存储位 GOOD 增加
  await adjustLot(tx, {
    sku_code: line.sku_code,
    batch_no: line.batch_no,
    location_code: target,
    stock_status: 'GOOD',
  }, { onHand: qty }, {
    bizType: 'PUTAWAY',
    docType: 'PUTAWAY',
    docNo: putawayNo,
    docLineNo: line.line_no,
    operator,
    remark: `上架入 ${target}`,
    receiveAt: receipt ? receipt.arrive_at : undefined,
    supplierCode: receipt ? receipt.supplier_code : '',
    poNo: receipt ? receipt.po_no : '',
    serialCountDelta: num(line.serial_count),
  });
}

/** 锁定：订单分配时调用 */
export async function lockStock(tx, { alloc, operator }) {
  await adjustLot(tx, {
    sku_code: alloc.sku_code,
    batch_no: alloc.batch_no,
    location_code: alloc.location_code,
    stock_status: alloc.stock_status || 'GOOD',
  }, { locked: num(alloc.qty_alloc) }, {
    bizType: 'LOCK',
    docType: 'SO',
    docNo: alloc.order_no,
    docLineNo: alloc.line_no,
    operator,
    remark: `订单锁定（${alloc.qty_alloc}）`,
  });
}

/** 释放锁定 */
export async function unlockStock(tx, { alloc, operator, reason = '释放锁定' }) {
  await adjustLot(tx, {
    sku_code: alloc.sku_code,
    batch_no: alloc.batch_no,
    location_code: alloc.location_code,
    stock_status: alloc.stock_status || 'GOOD',
  }, { locked: -num(alloc.qty_alloc) }, {
    bizType: 'UNLOCK',
    docType: 'SO',
    docNo: alloc.order_no,
    docLineNo: alloc.line_no,
    operator,
    remark: reason,
  });
}

/**
 * 拣货出库：货离开库位，同时释放等量锁定
 * 语义：锁定 → 拣货（扣在库、扣锁定）→ 发运（只释放残余锁定）
 */
export async function pickOut(tx, { alloc, qty, operator, pickingNo }) {
  const q = num(qty);
  if (q <= 0) return;
  await adjustLot(tx, {
    sku_code: alloc.sku_code,
    batch_no: alloc.batch_no,
    location_code: alloc.location_code,
    stock_status: alloc.stock_status || 'GOOD',
  }, { onHand: -q, locked: -q }, {
    bizType: 'PICK',
    docType: 'PICKING',
    docNo: pickingNo || alloc.picking_no || '',
    docLineNo: alloc.line_no,
    operator,
    remark: `拣货出库（订单 ${alloc.order_no}，待发货）`,
  });
}

/** 发运：释放残余锁定（在库已在拣货时扣减） */
/**
 * 发运时释放残余锁定（短拣结案后未被拣走的那部分）
 *
 * 注意：货已在拣货环节出库位，这里 on_hand 不变，只减 locked，
 * 因此流水类型是 UNLOCK 而非 SHIP —— 否则会被口径当成二次出库造成重复扣减。
 */
export async function deductForShipment(tx, { alloc, qty, operator, shipmentNo }) {
  const q = num(qty);
  if (q <= 0) return;
  await adjustLot(tx, {
    sku_code: alloc.sku_code,
    batch_no: alloc.batch_no,
    location_code: alloc.location_code,
    stock_status: alloc.stock_status || 'GOOD',
  }, { locked: -q }, {
    bizType: 'UNLOCK',
    docType: 'SHIPMENT',
    docNo: shipmentNo,
    docLineNo: alloc.line_no,
    operator,
    remark: `发运结案释放残余锁定 ${q}（订单 ${alloc.order_no}，短拣不补）`,
  });
}

/** 移库 */
export async function moveLine(tx, { line, operator, moveNo }) {
  const qty = num(line.qty);
  if (qty <= 0) return;
  if (line.from_location === line.to_location) {
    throw new BizError(ERR.VALIDATION, `源库位与目标库位相同（${line.from_location}）`);
  }

  const src = await getLot(tx, line.sku_code, line.batch_no, line.from_location, line.stock_status);
  if (!src) throw new BizError(ERR.NOT_FOUND, `源库位 ${line.from_location} 无此 SKU/批次库存`);
  if (num(src.qty_frozen) > 0) {
    throw new BizError(ERR.FROZEN_STOCK, `源库存存在冻结数量 ${src.qty_frozen}，冻结库存禁止移库`);
  }
  if (num(src.qty_available) < qty) {
    throw new BizError(ERR.INSUFFICIENT_STOCK,
      `源库存可用不足：${line.from_location} 可用 ${src.qty_available}，本次移库 ${qty}`);
  }

  const cap = await locationFreeCapacity(tx, line.to_location, qty);
  if (!cap.enough) {
    throw new BizError(ERR.LOCATION_FULL,
      `目标库位 ${line.to_location} 容量不足：最大 ${cap.loc.capacity_qty}，已占用 ${cap.occupancy}，本次移入 ${qty}，超出 ${cap.occupancy + qty - cap.loc.capacity_qty}`);
  }
  if (!cap.loc.allow_mix_sku) {
    const others = (await tx.getByIndex('inventory_lot', 'location_code', line.to_location))
      .filter(l => num(l.qty_on_hand) > 0 && l.sku_code !== line.sku_code);
    if (others.length) {
      throw new BizError(ERR.LOCATION_MIX, `目标库位 ${line.to_location} 禁止混放多 SKU`);
    }
  }

  await adjustLot(tx, {
    sku_code: line.sku_code, batch_no: line.batch_no,
    location_code: line.from_location, stock_status: line.stock_status,
  }, { onHand: -qty }, {
    bizType: 'MOVE_OUT', docType: 'MOVE', docNo: moveNo, docLineNo: line.line_no,
    operator, remark: `移库移出 → ${line.to_location}`,
  });

  await adjustLot(tx, {
    sku_code: line.sku_code, batch_no: line.batch_no,
    location_code: line.to_location, stock_status: line.stock_status,
  }, { onHand: qty }, {
    bizType: 'MOVE_IN', docType: 'MOVE', docNo: moveNo, docLineNo: line.line_no,
    operator, remark: `移库移入 ← ${line.from_location}`,
    receiveAt: src.receive_at, unitCost: src.unit_cost,
  });
}

/** 冻结：只加 frozen，不动在库 */
export async function freezeLot(tx, { sku, batch, loc, status, qty, operator, freezeNo, reason }) {
  const lot = await getLot(tx, sku, batch, loc, status);
  if (!lot) throw new BizError(ERR.NOT_FOUND, `库位 ${loc} 上不存在该 SKU/批次库存`);
  if (num(lot.qty_available) < qty) {
    throw new BizError(ERR.INSUFFICIENT_STOCK,
      `可冻结数量不足：${loc} 可用 ${lot.qty_available}，本次冻结 ${qty}`);
  }
  await adjustLot(tx, { sku_code: sku, batch_no: batch, location_code: loc, stock_status: status },
    { frozen: qty }, {
    bizType: 'FREEZE', docType: 'FREEZE', docNo: freezeNo, operator,
    remark: `库存冻结：${reason || ''}`,
  });
}

/** 解冻 */
export async function unfreezeLot(tx, { sku, batch, loc, status, qty, operator, freezeNo }) {
  const lot = await getLot(tx, sku, batch, loc, status);
  if (!lot) throw new BizError(ERR.NOT_FOUND, `库位 ${loc} 上不存在该 SKU/批次库存`);
  if (num(lot.qty_frozen) < qty) {
    throw new BizError(ERR.VALIDATION, `冻结数量不足：当前冻结 ${lot.qty_frozen}，本次解冻 ${qty}`);
  }
  await adjustLot(tx, { sku_code: sku, batch_no: batch, location_code: loc, stock_status: status },
    { frozen: -qty }, {
    bizType: 'UNFREEZE', docType: 'FREEZE', docNo: freezeNo, operator, remark: '库存解冻',
  });
}

/** 库存调整（报损/报溢/纠错） */
export async function adjustByLine(tx, { line, adjustType, operator, adjustNo }) {
  const diff = num(line.diff_qty);
  if (!diff) return;
  const bizType = diff > 0 ? 'ADJUST_IN' : 'ADJUST_OUT';
  await adjustLot(tx, {
    sku_code: line.sku_code, batch_no: line.batch_no,
    location_code: line.location_code, stock_status: line.stock_status || 'GOOD',
  }, { onHand: diff }, {
    bizType, docType: 'ADJUST', docNo: adjustNo, docLineNo: line.line_no,
    operator, remark: `${adjustType === 'LOSS' ? '报损' : adjustType === 'GAIN' ? '报溢' : '纠错'}：${line.reason || ''}`,
    unitCost: line.unit_cost,
  });
}

/** 盘点过账：以实盘覆盖账面 */
export async function applyStocktakeLine(tx, { line, operator, stocktakeNo }) {
  const diff = num(line.diff_qty);
  if (!diff) return;
  await adjustLot(tx, {
    sku_code: line.sku_code, batch_no: line.batch_no,
    location_code: line.location_code, stock_status: line.stock_status || 'GOOD',
  }, { onHand: diff }, {
    bizType: diff > 0 ? 'STOCKTAKE_IN' : 'STOCKTAKE_OUT',
    docType: 'STOCKTAKE', docNo: stocktakeNo, docLineNo: line.line_no,
    operator, remark: `盘点差异过账（账存 ${line.book_qty} → 实存 ${line.count_qty}）`,
  });
}

/** 查询可分配库存（FIFO 候选） */
export async function availableLots(tx, skuCode, minQty = 1) {
  const rows = await tx.getByIndex('inventory_lot', 'sku_code', skuCode);
  return rows
    .filter(l => l.stock_status === 'GOOD' && num(l.qty_available) >= minQty)
    .sort((a, b) => String(a.receive_at).localeCompare(String(b.receive_at)));
}

/** SKU 总可用量 */
export async function totalAvailable(tx, skuCode) {
  const rows = await tx.getByIndex('inventory_lot', 'sku_code', skuCode);
  return rows.filter(l => l.stock_status === 'GOOD').reduce((a, l) => a + num(l.qty_available), 0);
}
