/**
 * exceptionService.js — 异常工单闭环
 *
 * 关键闭环：处理方式 → 库存动作 → 标记完成 → 关闭工单 → 自动解锁关联单据
 */

import { BizError, ERR } from '../core/errors.js?v=1.0.17';
import { num } from '../core/utils.js?v=1.0.17';
import { docNo } from '../core/idGen.js?v=1.0.17';
import { EXC_TYPE, STOCK_STATUS } from '../core/enums.js?v=1.0.17';
import { HANDLE_TYPES } from '../core/config.js?v=1.0.17';
import { assertTransition } from './stateMachine.js?v=1.0.17';
import * as inv from './inventoryService.js?v=1.0.17';
import { operatorName } from './authService.js?v=1.0.17';
import { logStatus } from './auditService.js?v=1.0.17';

const OPEN_STATUS = ['OPEN', 'CLAIMED', 'PROCESSING', 'PENDING_VERIFY'];

/** 查询某单据是否还有未关闭工单 */
export async function openTicketsOf(tx, docType, docNoStr) {
  const rows = await tx.getByIndex('exception_ticket', 'doc', [docType, docNoStr]);
  return rows.filter(r => OPEN_STATUS.includes(r.status));
}

export async function hasOpen(tx, docType, docNoStr) {
  return (await openTicketsOf(tx, docType, docNoStr)).length > 0;
}

/** 断言单据无未关闭异常（用于流程向下流转前的强校验） */
export async function assertNoOpen(tx, docType, docNoStr, actionName = '向下流转') {
  const list = await openTicketsOf(tx, docType, docNoStr);
  if (list.length) {
    throw new BizError(ERR.EXCEPTION_OPEN,
      `单据 ${docNoStr} 存在 ${list.length} 张未关闭的异常工单（${list.map(t => t.exception_no).join('、')}），禁止${actionName}`);
  }
}

/**
 * 登记异常
 * @param {object} payload {excType, docType, docNo, docLineNo, skuCode, batchNo, locationCode,
 *   expectQty, actualQty, description, source, level, owner}
 */
export async function raise(tx, payload) {
  const meta = EXC_TYPE[payload.excType] || { name: payload.excType, cat: 'INVENTORY' };
  const exceptionNo = await docNo(tx, 'EXCEPTION');
  const expectQty = num(payload.expectQty);
  const actualQty = num(payload.actualQty);
  const diffQty = expectQty - actualQty;
  const diffRate = expectQty ? Math.abs(diffQty) / expectQty : 0;

  const skuRow = payload.skuCode ? await tx.get('sku', payload.skuCode) : null;

  const ticket = {
    exception_no: exceptionNo,
    exc_type: payload.excType,
    exc_cat: meta.cat,
    exc_sub: meta.name,
    source: payload.source || 'AUTO',
    level: payload.level || (diffRate > 0.1 ? 'L2' : 'L1'),
    doc_type: payload.docType || '',
    doc_no: payload.docNo || '',
    doc_line_no: payload.docLineNo ?? '',
    sku_code: payload.skuCode || '',
    sku_name: skuRow ? skuRow.sku_name : (payload.skuName || ''),
    batch_no: payload.batchNo || '',
    location_code: payload.locationCode || '',
    expect_qty: expectQty,
    actual_qty: actualQty,
    diff_qty: diffQty,
    diff_rate: Number(diffRate.toFixed(4)),
    description: payload.description || `${meta.name}：应 ${expectQty}，实 ${actualQty}，差异 ${diffQty}`,
    status: 'OPEN',
    owner: payload.owner || '',
    creator: payload.creator || operatorName(),
    created_at: new Date().toISOString(),
    claim_at: '',
    closed_at: '',
    duration_min: 0,
    handle_type: '',
    handle_remark: '',
    inventory_action_done: false,
    remark: payload.remark || '',
  };
  await tx.put('exception_ticket', ticket);
  await tx.put('exception_action', {
    exception_no: exceptionNo, seq: 1, action: 'REGISTER', handle_type: '',
    params: JSON.stringify({ source: ticket.source, level: ticket.level }),
    inventory_effect: '', operator: ticket.creator, created_at: ticket.created_at,
    remark: '工单登记',
  });
  return ticket;
}

export async function claim(tx, { exceptionNo, operator }) {
  const t = await tx.get('exception_ticket', exceptionNo);
  if (!t) throw new BizError(ERR.NOT_FOUND, `异常工单 ${exceptionNo} 不存在`);
  const to = assertTransition('EXCEPTION', t.status, 'CLAIM');
  const next = { ...t, status: to, owner: operator || operatorName(), claim_at: new Date().toISOString() };
  await tx.put('exception_ticket', next);
  await appendAction(tx, next, 'CLAIM', '', { operator });
  return next;
}

async function appendAction(tx, ticket, action, handleType, { operator, params, effect, remark } = {}) {
  const rows = await tx.getByIndex('exception_action', 'exception_no', ticket.exception_no);
  const seq = rows.reduce((a, r) => Math.max(a, num(r.seq)), 0) + 1;
  await tx.put('exception_action', {
    exception_no: ticket.exception_no,
    seq,
    action,
    handle_type: handleType || '',
    params: params ? JSON.stringify(params) : '',
    inventory_effect: effect ? JSON.stringify(effect) : '',
    operator: operator || operatorName(),
    created_at: new Date().toISOString(),
    remark: remark || '',
  });
}

/**
 * 处理并关闭工单
 * @param {object} payload {exceptionNo, handleType, qty, remark}
 */
export async function handleAndClose(tx, payload) {
  const t = await tx.get('exception_ticket', payload.exceptionNo);
  if (!t) throw new BizError(ERR.NOT_FOUND, `异常工单 ${payload.exceptionNo} 不存在`);
  if (t.status === 'CLOSED') throw new BizError(ERR.VALIDATION, '该工单已关闭');
  if (t.status === 'CANCELLED') throw new BizError(ERR.VALIDATION, '该工单已作废');

  const handleType = payload.handleType;
  if (!HANDLE_TYPES.some(h => h.code === handleType)) {
    throw new BizError(ERR.VALIDATION, `未知的处理方式：${handleType}`);
  }
  if (handleType === 'PENDING_CHECK') {
    // 转人工核查：不关单、不做库存动作
    let cur = t;
    if (cur.status === 'OPEN') {
      cur = { ...cur, status: assertTransition('EXCEPTION', 'OPEN', 'CLAIM'), owner: payload.operator || operatorName(), claim_at: new Date().toISOString() };
      await tx.put('exception_ticket', cur);
    }
    if (cur.status === 'CLAIMED') {
      cur = { ...cur, status: assertTransition('EXCEPTION', 'CLAIMED', 'PROCESS') };
      await tx.put('exception_ticket', cur);
    }
    const to = assertTransition('EXCEPTION', cur.status, 'VERIFY');
    const next = { ...cur, status: to, handle_type: handleType, handle_remark: payload.remark || '' };
    await tx.put('exception_ticket', next);
    await appendAction(tx, next, 'VERIFY', handleType, { operator: payload.operator, remark: payload.remark });
    return { ticket: next, effect: null, closed: false };
  }

  const effect = await applyInventoryAction(tx, t, payload);

  // 关闭
  const closedAt = new Date().toISOString();
  const created = new Date(t.created_at).getTime();
  const next = {
    ...t,
    status: 'CLOSED',
    handle_type: handleType,
    handle_remark: payload.remark || '',
    inventory_action_done: true,
    closed_at: closedAt,
    duration_min: Math.max(0, Math.round((new Date(closedAt).getTime() - created) / 60000)),
  };
  // 退换会生成退货单：把单号与待补发数量记在工单上，便于追溯
  if (effect && effect.returnNo) {
    next.rtv_no = effect.returnNo;
    next.return_qty = num(effect.qty);
    next.pending_replace_qty = num(effect.qty);
  }
  await tx.put('exception_ticket', next);
  await appendAction(tx, next, 'CLOSE', handleType, {
    operator: payload.operator, effect, remark: payload.remark,
  });

  // 自动解锁关联单据
  const unlocked = await releaseDocIfClean(tx, next);
  return { ticket: next, effect, closed: true, unlocked };
}

/* ===================== 异常闭环后回写拣货任务 ===================== */

/**
 * 补拣 / 订单改量处理后，必须同步回写拣货任务，否则「拣货确认」页会一直挂着「短拣」，
 * 但订单其实已经放行——两边打架。
 *
 * - 补拣：行实拣 += qty（不超过应拣）
 * - 订单改量：行应拣收口到实拣（按实拣发货，不再有差异）
 * @returns {Array|null} 被回写的任务摘要
 */
async function syncPickingAfterHandle(tx, t, { addActual = 0, collapseToActual = false } = {}) {
  if (t.doc_type !== 'SO' || !t.doc_no) return null;
  const lines = await tx.getByIndex('picking_task_line', 'order_no', t.doc_no);
  const hits = lines.filter(l =>
    l.sku_code === t.sku_code && (!t.location_code || l.location_code === t.location_code));

  const pickingNos = new Set();
  for (const l of hits) {
    let nextRequire = num(l.require_qty);
    let nextActual = num(l.actual_qty);
    if (addActual) nextActual = Math.min(nextActual + addActual, nextRequire);
    if (collapseToActual) nextRequire = nextActual;
    if (nextActual === num(l.actual_qty) && nextRequire === num(l.require_qty)) continue;

    const done = nextActual >= nextRequire;
    await tx.put('picking_task_line', {
      ...l,
      require_qty: nextRequire,
      actual_qty: nextActual,
      diff_qty: nextActual - nextRequire,
      status: done ? 'PICKED' : 'SHORT_PICKED',
      finished_at: done ? (l.finished_at || new Date().toISOString()) : l.finished_at,
    });
    pickingNos.add(l.picking_no);
  }

  const out = [];
  for (const no of pickingNos) {
    const task = await tx.get('picking_task', no);
    if (!task) continue;
    const all = await tx.getByIndex('picking_task_line', 'picking_no', no);
    const pickedQty = all.reduce((a, x) => a + num(x.actual_qty), 0);
    const totalQty = all.reduce((a, x) => a + num(x.require_qty), 0);
    const diffQty = all.reduce((a, x) => a + Math.abs(num(x.actual_qty) - num(x.require_qty)), 0);
    const allDone = all.every(x => num(x.actual_qty) >= num(x.require_qty));

    let status = task.status;
    if (allDone && task.status !== 'PICKED') {
      status = assertTransition('PICKING', task.status, 'FINISH');
    } else if (!allDone && task.status !== 'SHORT_PICKED') {
      status = assertTransition('PICKING', task.status, 'SHORT');
    }
    if (status === task.status && pickedQty === num(task.picked_qty) && totalQty === num(task.total_qty)) continue;

    const nextTask = {
      ...task,
      picked_qty: pickedQty,
      total_qty: totalQty,
      diff_qty: diffQty,
      status,
      finish_at: allDone ? (task.finish_at || new Date().toISOString()) : task.finish_at,
    };
    await tx.put('picking_task', nextTask);
    await logStatus(tx, {
      docType: 'PICKING', docNo: no, from: task.status, to: status,
      action: allDone ? '异常闭环后拣货任务收口完成' : '异常闭环后拣货任务仍有差异',
    });
    out.push({ picking_no: no, status, picked_qty: pickedQty, diff_qty: diffQty });
  }
  return out.length ? out : null;
}

/**
 * 回写订单 / 订单行的已拣数量（以分配行为唯一事实来源）
 *
 * 拣货确认走的是 outboundService.refreshOrderPicked；而补拣、订单改量、异常放行
 * 都不经过那条路，若不回写，会出现「分配行已经拣满 80/80，但出库复核页已拣显示 0」的打架。
 *
 * @param {boolean} collapse 订单改量：订单行应拣收口到实拣（按实拣发货）
 * @returns {number} 回写后的已拣总量
 */
export async function syncOrderPicked(tx, orderNo, { collapse = false } = {}) {
  const allocs = await tx.getByIndex('outbound_allocation', 'order_no', orderNo);
  const lines = await tx.getByIndex('sales_order_line', 'order_no', orderNo);
  if (!lines.length) return 0; // 明细缺失时不动表头，避免把已拣清零

  let total = 0;
  for (const l of lines) {
    const mine = allocs.filter(a => a.line_no === l.line_no);
    const picked = mine.reduce((x, a) => x + num(a.qty_picked), 0);
    const requireQty = collapse ? picked : num(l.require_qty);
    total += picked;

    const status = picked >= requireQty ? 'PICKED' : 'PARTIAL';
    if (picked === num(l.picked_qty) && requireQty === num(l.require_qty) && status === l.status) continue;
    await tx.put('sales_order_line', {
      ...l,
      require_qty: requireQty,
      picked_qty: picked,
      ...(collapse ? { allocated_qty: picked } : {}),
      status,
    });
  }

  const so = await tx.get('sales_order', orderNo);
  if (!so) return total;
  const patch = { picked_qty: total };
  if (collapse) {
    patch.total_qty = total;
    patch.allocated_qty = total;
  }
  await tx.put('sales_order', { ...so, ...patch });
  return total;
}

/* ============================ 库存扣减工具 ============================ */

/**
 * 扣减优先级：入库类异常的不良品在 DAMAGED，必须优先扣不良品，
 * 且不允许回落扣合格品（入库异常处理的是刚到货/不良的货，动良品就是账错）。
 */
const DEDUCT_ORDER_INBOUND = ['DAMAGED', 'PENDING_PUTAWAY', 'QC_HOLD'];
const DEDUCT_ORDER_RETURN = ['DAMAGED', 'QC_HOLD'];
const DEDUCT_ORDER_DEFAULT = ['GOOD', 'DAMAGED'];

function deductOrderOf(t) {
  return (EXC_TYPE[t.exc_type] || {}).cat === 'INBOUND' ? DEDUCT_ORDER_INBOUND : DEDUCT_ORDER_DEFAULT;
}

/** 读取工单对应 SKU + 批次 + 库位在各库存状态下的现有量 */
async function lotBuckets(tx, t) {
  const out = [];
  if (!t.sku_code || !t.batch_no || !t.location_code) return out;
  for (const st of DEDUCT_ORDER_INBOUND) {
    const lot = await tx.get('inventory_lot', [t.sku_code, t.batch_no, t.location_code, st]);
    if (lot && num(lot.qty_on_hand) > 0) out.push({ status: st, qty: num(lot.qty_on_hand) });
  }
  return out;
}

/**
 * 按优先级跨库存状态累加扣减，扣满即停；扣不满直接报错（不再静默少扣）
 * @returns {Array<{loc:string,status:string,qty:number}>} 每个状态的扣减明细（负数为扣减）
 */
async function deductByPriority(tx, t, { qty, order, bizType, docType, docNo: docNoStr, remark, operator }) {
  let remain = num(qty);
  if (!(remain > 0)) throw new BizError(ERR.VALIDATION, '处理数量必须大于 0');
  if (!t.sku_code || !t.batch_no || !t.location_code) {
    throw new BizError(ERR.VALIDATION, `工单 ${t.exception_no} 缺少 SKU / 批次 / 库位，无法执行库存动作`);
  }

  // 先记下扣减前的可用量：扣不满时要报给用户看（扣减过程中 lot 会被清零）
  const snapshot = await lotBuckets(tx, t);
  const allowBasis = (order || DEDUCT_ORDER_DEFAULT).reduce((s, st) => {
    const hit = snapshot.find(x => x.status === st);
    return s + (hit ? hit.qty : 0);
  }, 0);

  const items = [];
  for (const st of (order || DEDUCT_ORDER_DEFAULT)) {
    if (remain <= 0) break;
    const lot = await tx.get('inventory_lot', [t.sku_code, t.batch_no, t.location_code, st]);
    if (!lot || num(lot.qty_on_hand) <= 0) continue;
    const q = Math.min(num(lot.qty_on_hand), remain);
    await inv.adjustLot(tx, {
      sku_code: t.sku_code, batch_no: t.batch_no, location_code: t.location_code, stock_status: st,
    }, { onHand: -q }, { bizType, docType, docNo: docNoStr, operator, remark });
    items.push({ loc: t.location_code, status: st, qty: -q });
    remain -= q;
  }

  if (remain > 0) {
    const basis = (order || DEDUCT_ORDER_DEFAULT)
      .map(st => {
        const hit = snapshot.find(x => x.status === st);
        return hit ? `${(STOCK_STATUS[st] || {}).name || st} ${hit.qty}` : '';
      })
      .filter(Boolean).join('、');
    throw new BizError(ERR.INSUFFICIENT_STOCK,
      `可扣数量不足：本次需要 ${qty} 件，${t.location_code} 可扣范围只有 ${basis || '0 件'}（合计 ${allowBasis} 件）`);
  }
  return items;
}

/** 退货回冲采购单已到货量（头按剩余量重算状态，行按 SKU 回冲） */
async function rollbackPoReceived(tx, poNo, skuCode, qty, operator, returnNo, reason) {
  const po = await tx.get('purchase_order', poNo);
  if (!po) return null;
  const nextReceived = Math.max(0, num(po.received_qty) - qty);
  const poTo = nextReceived <= 0
    ? 'RELEASED'
    : (nextReceived >= num(po.total_qty) ? 'RECEIVED' : 'PARTIALLY_RECEIVED');
  await tx.put('purchase_order', { ...po, received_qty: nextReceived, status: poTo });
  if (poTo !== po.status) {
    await logStatus(tx, {
      docType: 'PO', docNo: poNo, from: po.status, to: poTo,
      action: `退货回冲已到货量（${returnNo}）`, reason: reason || '',
    });
  }

  const lines = await tx.getByIndex('purchase_order_line', 'po_no', poNo);
  const target = lines.find(pl => pl.sku_code === skuCode && num(pl.received_qty) > 0) || lines.find(pl => pl.sku_code === skuCode);
  if (target) {
    await tx.put('purchase_order_line', { ...target, received_qty: Math.max(0, num(target.received_qty) - qty) });
  }
  return { po_no: poNo, from: po.status, to: poTo, received_qty: nextReceived };
}

/** 按处理方式执行库存动作 */
async function applyInventoryAction(tx, t, payload) {
  const operator = payload.operator || operatorName();
  const qty = num(payload.qty) || Math.abs(num(t.diff_qty)) || Math.abs(num(t.actual_qty));
  const effect = { handleType: payload.handleType, qty, items: [] };

  const spec = HANDLE_TYPES.find(h => h.code === payload.handleType);
  if (spec && spec.needQty && !(num(payload.qty) > 0) && !(qty > 0)) {
    throw new BizError(ERR.VALIDATION, `${spec.name}需要填写处理数量（大于 0）`);
  }

  switch (payload.handleType) {
    case 'ACCEPT_AS_IS': {
      // 按实收上架：收货环节已按实到数量入账，此处无需再动库存。
      // 单据放行统一交给 releaseDocIfClean（含状态流水留痕），这里不直接改状态。
      effect.note = '已按实到数量入账，差异量直接结案（采购单按短收处理）';
      break;
    }
    case 'REJECT_RETURN': {
      // 拒收退回：按异常类型决定扣减来源（入库类不良品优先），跨状态扣满
      effect.items = await deductByPriority(tx, t, {
        qty, order: deductOrderOf(t), bizType: 'REJECT', docType: 'EXCEPTION', docNo: t.exception_no,
        operator, remark: `拒收退回（关联 ${t.doc_no}）`,
      });
      break;
    }
    case 'RETURN_EXCHANGE': {
      // 退换（退货换新）：不良品退回供应商，生成退货单，采购已到货量回冲，等供应商补发
      const cat = (EXC_TYPE[t.exc_type] || {}).cat;
      if (cat !== 'INBOUND') {
        throw new BizError(ERR.VALIDATION, '退换只适用于入库类异常（质检不合格 / 入库破损 / 批次不符）');
      }

      const receipt = (t.doc_type === 'RECEIPT' && t.doc_no) ? await tx.get('receipt', t.doc_no) : null;
      const sku = t.sku_code ? await tx.get('sku', t.sku_code) : null;
      const returnNo = await docNo(tx, 'RETURN');

      const items = await deductByPriority(tx, t, {
        qty, order: DEDUCT_ORDER_RETURN, bizType: 'RETURN_OUT', docType: 'RETURN', docNo: returnNo,
        operator, remark: `退货换新（异常单 ${t.exception_no}）`,
      });

      const unitCost = num(sku && sku.unit_cost);
      const amount = Math.round(unitCost * num(qty) * 100) / 100;
      const supplierCode = (receipt && receipt.supplier_code) || '';
      const supplier = supplierCode ? await tx.get('supplier', supplierCode) : null;

      await tx.put('return_order', {
        return_no: returnNo,
        return_type: 'EXCHANGE',
        supplier_code: supplierCode,
        supplier_name: (supplier && supplier.supplier_name) || (receipt && receipt.supplier_name) || '',
        po_no: (receipt && receipt.po_no) || '',
        receipt_no: (receipt && receipt.receipt_no) || '',
        asn_no: (receipt && receipt.asn_no) || '',
        exception_no: t.exception_no,
        total_qty: num(qty),
        total_amount: amount,
        exchange_qty: num(qty),
        replaced_qty: 0,
        status: 'PENDING',
        reason: payload.remark || '',
        created_at: new Date().toISOString(),
        created_by: operator,
        replaced_at: '',
        closed_at: '',
        remark: `${t.sku_code} ${(sku && sku.sku_name) || ''} 批次 ${t.batch_no}`,
      });
      await tx.put('return_order_line', {
        return_no: returnNo, line_no: 1,
        sku_code: t.sku_code, sku_name: (sku && sku.sku_name) || '',
        batch_no: t.batch_no, location_code: t.location_code,
        stock_status: (items[0] && items[0].status) || 'DAMAGED',
        qty: num(qty), unit_cost: unitCost, amount, remark: '',
      });

      // 退货后供应商需补发：采购单已到货量回冲，状态回到部分到货
      if (receipt && receipt.po_no) {
        const po = await rollbackPoReceived(tx, receipt.po_no, t.sku_code, num(qty), operator, returnNo, payload.remark);
        if (po) effect.po = po;
      }

      effect.returnNo = returnNo;
      effect.items = items;
      effect.note = `已生成退货单 ${returnNo}，供应商待补发 ${qty} 件`;
      break;
    }
    case 'REPICK': {
      // 补拣：从原库位再扣差额（同时释放等量锁定）
      // 注意：短拣后分配状态是 PARTIAL 而不是 LOCKED，只认 LOCKED 会让补拣变成空操作
      const alloc = t.doc_no ? (await tx.getByIndex('outbound_allocation', 'order_no', t.doc_no))
        .find(a => a.sku_code === t.sku_code && ['LOCKED', 'PARTIAL'].includes(a.status)) : null;
      if (alloc) {
        await inv.pickOut(tx, { alloc, qty, operator, pickingNo: alloc.picking_no });
        effect.items.push({ alloc: `${alloc.order_no}#${alloc.line_no}`, qty: -qty });
        const nextPicked = num(alloc.qty_picked) + qty;
        await tx.put('outbound_allocation', {
          ...alloc,
          qty_picked: nextPicked,
          status: nextPicked >= num(alloc.qty_alloc) ? 'PICKED' : 'PARTIAL',
        });
      }
      // 关键：把补拣量回写到拣货任务，否则「拣货确认」页一直显示短拣
      const synced = await syncPickingAfterHandle(tx, t, { addActual: qty });
      // 订单 / 订单行的已拣数量同步回写，否则「出库复核」页已拣停在短拣时的数字
      await syncOrderPicked(tx, t.doc_no);
      if (synced) {
        effect.picking = synced;
        effect.note = `已补拣 ${qty} 件，拣货任务 ${synced.map(s => s.picking_no).join('、')} 已更新为「已拣货」`;
      }
      break;
    }
    case 'ORDER_QTY_CHANGE': {
      // 订单改量：释放差额锁定，订单行按实拣数量收口
      if (t.doc_type === 'SO' && t.doc_no) {
        const allocs = (await tx.getByIndex('outbound_allocation', 'order_no', t.doc_no))
          .filter(a => ['LOCKED', 'PARTIAL'].includes(a.status) && Number(a.qty_alloc) > Number(a.qty_picked));
        for (const a of allocs) {
          const residual = num(a.qty_alloc) - num(a.qty_picked);
          if (residual > 0) {
            await inv.adjustLot(tx, {
              sku_code: a.sku_code, batch_no: a.batch_no,
              location_code: a.location_code, stock_status: a.stock_status || 'GOOD',
            }, { locked: -residual }, {
              bizType: 'UNLOCK', docType: 'EXCEPTION', docNo: t.exception_no,
              operator, remark: '订单改量释放差额锁定',
            });
            await tx.put('outbound_allocation', { ...a, status: 'RELEASED', release_at: new Date().toISOString(), release_reason: '订单改量' });
            effect.items.push({ alloc: `${a.order_no}#${a.line_no}`, released: residual });
          }
        }
        const order = await tx.get('sales_order', t.doc_no);
        if (order) {
          // 订单行应拣收口到实拣后，再按实拣重算表头（total_qty / picked_qty 一起改）
          await syncOrderPicked(tx, t.doc_no, { collapse: true });
          const next = await tx.get('sales_order', t.doc_no);
          if (next) await tx.put('sales_order', { ...next, exception_flag: false });
        }
        // 订单改量后应拣数收口到实拣，拣货任务不再挂「短拣」
        const synced = await syncPickingAfterHandle(tx, t, { collapseToActual: true });
        if (synced) {
          effect.picking = synced;
          effect.note = `订单已按实拣数量改量，拣货任务 ${synced.map(s => s.picking_no).join('、')} 已收口`;
        }
      }
      break;
    }
    case 'SCRAP': {
      // 报损：按异常类型决定扣减来源（入库类不良品优先），记损失金额
      const sku = t.sku_code ? await tx.get('sku', t.sku_code) : null;
      const loss = Math.round(num(sku && sku.unit_cost) * num(qty) * 100) / 100;
      effect.items = await deductByPriority(tx, t, {
        qty, order: deductOrderOf(t), bizType: 'ADJUST_OUT', docType: 'EXCEPTION', docNo: t.exception_no,
        operator, remark: `报损处理（关联 ${t.doc_no}，损失 ¥${loss}）`,
      });
      effect.lossAmount = loss;
      effect.note = `已报废 ${qty} 件，损失金额 ¥${loss.toLocaleString('zh-CN')}`;
      break;
    }
    case 'RECONCILE': {
      // 调账：以实际数量为准
      if (t.sku_code && t.batch_no && t.location_code) {
        const lot = await tx.get('inventory_lot', [t.sku_code, t.batch_no, t.location_code, 'GOOD']);
        const actual = num(t.actual_qty);
        const book = num(t.expect_qty);
        const diff = actual - book;
        if (lot && diff !== 0) {
          await inv.adjustLot(tx, { sku_code: t.sku_code, batch_no: t.batch_no, location_code: t.location_code, stock_status: 'GOOD' },
            { onHand: diff }, {
              bizType: diff > 0 ? 'ADJUST_IN' : 'ADJUST_OUT',
              docType: 'EXCEPTION', docNo: t.exception_no,
              operator, remark: `调账结案（账 ${book} → 实 ${actual}）`,
            });
          effect.items.push({ loc: t.location_code, qty: diff });
        }
      }
      break;
    }
    default:
      break;
  }
  return effect;
}

const RELEASE_MAP = {
  SO: { table: 'sales_order', hold: 'EXCEPTION_HOLD', action: 'RELEASE_HOLD', extra: { exception_flag: false } },
  RECEIPT: { table: 'receipt', hold: 'SUSPENDED', action: 'RESUME', extra: { suspended_reason: '' } },
  ASN: { table: 'asn', hold: 'EXCEPTION_HOLD', action: 'RELEASE_HOLD' },
  PUTAWAY: { table: 'putaway_task', hold: 'SUSPENDED', action: 'RESUME' },
};

/**
 * 若关联单据已无未关闭工单，则解锁。
 * 收货单挂起时其 ASN 往往同时挂起，因此一并尝试释放上游单据。
 * @returns {Promise<Array<{docType,docNo,from,to}>>} 本次实际放行的单据列表
 */
async function releaseDocIfClean(tx, ticket) {
  const released = [];

  async function tryRelease(docType, docNoStr) {
    if (!docType || !docNoStr) return;
    const cfg = RELEASE_MAP[docType];
    if (!cfg) return;
    if (await hasOpen(tx, docType, docNoStr)) return;
    const doc = await tx.get(cfg.table, docNoStr);
    if (!doc || doc.status !== cfg.hold) return;
    const to = assertTransition(docType, doc.status, cfg.action);
    await tx.put(cfg.table, { ...doc, ...(cfg.extra || {}), status: to });
    // 订单放行前兜底回写已拣数量：补拣 / 改量 / 直接结案都不经过「拣货确认」
    if (docType === 'SO') await syncOrderPicked(tx, docNoStr);
    await logStatus(tx, {
      docType, docNo: docNoStr, from: doc.status, to,
      action: `异常闭环自动放行（${ticket.exception_no}）`,
    });
    released.push({ doc_type: docType, doc_no: docNoStr, from: doc.status, to });
  }

  await tryRelease(ticket.doc_type, ticket.doc_no);

  // 收货单 → 顺带释放其 ASN；上架任务 → 顺带释放收货单与其 ASN
  if (ticket.doc_type === 'RECEIPT') {
    const receipt = await tx.get('receipt', ticket.doc_no);
    if (receipt && receipt.asn_no) await tryRelease('ASN', receipt.asn_no);
  } else if (ticket.doc_type === 'PUTAWAY') {
    const task = await tx.get('putaway_task', ticket.doc_no);
    if (task && task.receipt_no) {
      await tryRelease('RECEIPT', task.receipt_no);
      const receipt = await tx.get('receipt', task.receipt_no);
      if (receipt && receipt.asn_no) await tryRelease('ASN', receipt.asn_no);
    }
  }

  return released;
}
