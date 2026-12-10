/**
 * outboundService.js — 出库链路业务命令
 * 订单 → 分配锁定 → 波次 → 拣货 → 复核 → 打包 → 发运
 *
 * 库存时点：
 *   分配  = 锁定（locked+，在库不变，可用-）
 *   拣货  = 出库位（onHand-，locked-）  ← 货已离开货架
 *   发运  = 释放残余锁定 + 序列号出库 + 订单完结
 */

import { registerCommand } from '../data/datastore.js?v=1.0.17';
import { BizError, ERR } from '../core/errors.js?v=1.0.17';
import { num } from '../core/utils.js?v=1.0.17';
import { docNo } from '../core/idGen.js?v=1.0.17';
import { dateStr } from '../core/format.js?v=1.0.17';
import { assertTransition } from './stateMachine.js?v=1.0.17';
import * as inv from './inventoryService.js?v=1.0.17';
import * as excel from './exceptionService.js?v=1.0.17';
import * as serial from './serialService.js?v=1.0.17';
import * as alloc from './allocationService.js?v=1.0.17';
import { log, logStatus } from './auditService.js?v=1.0.17';
import { operatorName } from './authService.js?v=1.0.17';

const nowIso = () => new Date().toISOString();

/* ============================ 出库订单 ============================ */

registerCommand('outbound.createOrder', async (payload, tx) => {
  const operator = operatorName();
  const customer = await tx.get('customer', payload.customer_code);
  if (!customer) throw new BizError(ERR.NOT_FOUND, `客户 ${payload.customer_code} 不存在`);

  const rawLines = (payload.lines || []).filter(l => l.sku_code && num(l.require_qty) > 0);
  if (!rawLines.length) throw new BizError(ERR.VALIDATION, '至少需要一行有效明细（SKU + 数量）');

  const orderNo = await docNo(tx, 'SO');
  const lines = [];
  let totalQty = 0;
  let amount = 0;

  for (let i = 0; i < rawLines.length; i += 1) {
    const l = rawLines[i];
    const sku = await tx.get('sku', l.sku_code);
    if (!sku) throw new BizError(ERR.NOT_FOUND, `SKU ${l.sku_code} 不存在`);
    const price = num(l.unit_price) || num(sku.unit_cost) * 1.25;
    const qty = num(l.require_qty);
    totalQty += qty;
    amount += price * qty;
    lines.push({
      order_no: orderNo,
      line_no: i + 1,
      sku_code: l.sku_code,
      sku_name: sku.sku_name,
      batch_no: l.batch_no || '',
      require_qty: qty,
      allocated_qty: 0,
      picked_qty: 0,
      checked_qty: 0,
      shipped_qty: 0,
      unit_price: Number(price.toFixed(2)),
      amount: Number((price * qty).toFixed(2)),
      status: 'CREATED',
      remark: l.remark || '',
    });
  }

  const order = {
    order_no: orderNo,
    customer_code: customer.customer_code,
    customer_name: customer.customer_name,
    order_type: payload.order_type || customer.channel || 'ECOM',
    priority: payload.priority || 'NORMAL',
    order_date: payload.order_date || dateStr(new Date()),
    promised_ship_at: payload.promised_ship_at || '',
    carrier_code: payload.carrier_code || '',
    waybill_no: '',
    line_count: lines.length,
    total_qty: totalQty,
    allocated_qty: 0,
    picked_qty: 0,
    checked_qty: 0,
    shipped_qty: 0,
    amount: Number(amount.toFixed(2)),
    status: 'DRAFT',
    exception_flag: false,
    wave_no: '',
    cancel_reason: '',
    created_by: operator,
    created_at: nowIso(),
  };

  await tx.put('sales_order', order);
  for (const l of lines) await tx.put('sales_order_line', l);
  await logStatus(tx, { docType: 'SO', docNo: orderNo, from: '', to: 'DRAFT', action: '创建出库订单' });

  let finalOrder = order;
  let allocations = [];
  const events = [['doc:changed', { docType: 'SO', docNo: orderNo }]];

  if (payload.submit !== false) {
    const plans = await alloc.buildAllocationPlan(tx, lines);
    allocations = await alloc.applyAllocation(tx, { order, plans, operator });

    const to = assertTransition('SO', 'DRAFT', 'ALLOCATE');
    const byLine = new Map();
    for (const a of allocations) byLine.set(a.line_no, (byLine.get(a.line_no) || 0) + num(a.qty_alloc));

    for (const l of lines) {
      const got = byLine.get(l.line_no) || 0;
      await tx.put('sales_order_line', { ...l, allocated_qty: got, status: 'ALLOCATED' });
    }

    finalOrder = { ...order, status: to, allocated_qty: allocations.reduce((a, x) => a + num(x.qty_alloc), 0) };
    await tx.put('sales_order', finalOrder);
    await logStatus(tx, { docType: 'SO', docNo: orderNo, from: 'DRAFT', to, action: '提交并锁定库存' });
    events.push(['inventory:changed', { reason: 'lock' }]);
  }

  await log(tx, {
    module: '出库管理', action: payload.submit === false ? '创建出库订单（草稿）' : '创建出库订单并锁定',
    tableName: 'sales_order', rowKey: orderNo, after: finalOrder,
  });

  return { order: finalOrder, allocations, events };
});

registerCommand('outbound.allocateOrder', async ({ order_no: orderNo }, tx) => {
  const operator = operatorName();
  const order = await tx.get('sales_order', orderNo);
  if (!order) throw new BizError(ERR.NOT_FOUND, '出库订单不存在');
  if (order.status !== 'DRAFT') {
    throw new BizError(ERR.VALIDATION, `订单状态为 ${order.status}，只有「草稿」可以锁定库存`);
  }

  const lines = await tx.getByIndex('sales_order_line', 'order_no', orderNo);
  if (!lines.length) throw new BizError(ERR.VALIDATION, '订单没有明细行');

  const plans = await alloc.buildAllocationPlan(tx, lines);
  const allocations = await alloc.applyAllocation(tx, { order, plans, operator });

  const byLine = new Map();
  for (const a of allocations) byLine.set(a.line_no, (byLine.get(a.line_no) || 0) + num(a.qty_alloc));
  for (const l of lines) {
    await tx.put('sales_order_line', { ...l, allocated_qty: byLine.get(l.line_no) || 0, status: 'ALLOCATED' });
  }

  const to = assertTransition('SO', 'DRAFT', 'ALLOCATE');
  const allocated = allocations.reduce((a, x) => a + num(x.qty_alloc), 0);
  const next = { ...order, status: to, allocated_qty: allocated };
  await tx.put('sales_order', next);
  await logStatus(tx, { docType: 'SO', docNo: orderNo, from: 'DRAFT', to, action: '提交并锁定库存' });
  await log(tx, { module: '出库管理', action: '锁定库存', tableName: 'sales_order', rowKey: orderNo, after: next });

  return {
    order: next,
    allocations,
    allocated,
    parts: allocations.length,
    events: [
      ['inventory:changed', { reason: 'lock', qty: allocated }],
      ['doc:changed', { docType: 'SO', docNo: orderNo }],
    ],
  };
});

registerCommand('outbound.cancelOrder', async ({ order_no: orderNo, reason }, tx) => {
  const operator = operatorName();
  const order = await tx.get('sales_order', orderNo);
  if (!order) throw new BizError(ERR.NOT_FOUND, '出库订单不存在');

  const released = await alloc.releaseAllocations(tx, { orderNo, operator, reason: reason || '订单取消释放锁定' });
  const to = assertTransition('SO', order.status, 'CANCEL');
  const next = { ...order, status: to, cancel_reason: reason || '人工取消' };
  await tx.put('sales_order', next);
  await logStatus(tx, { docType: 'SO', docNo: orderNo, from: order.status, to, action: '取消订单并释放锁定', reason });

  return {
    order: next,
    released: released.length,
    events: [
      ['inventory:changed', { reason: 'unlock' }],
      ['doc:changed', { docType: 'SO', docNo: orderNo }],
    ],
  };
});

/* ============================ 波次 ============================ */

registerCommand('outbound.createWave', async (payload, tx) => {
  const operator = operatorName();
  const orderNos = (payload.order_nos || []).filter(Boolean);
  if (!orderNos.length) throw new BizError(ERR.VALIDATION, '请至少选择一张待分配订单');

  const orders = [];
  for (const no of orderNos) {
    const o = await tx.get('sales_order', no);
    if (!o) throw new BizError(ERR.NOT_FOUND, `订单 ${no} 不存在`);
    if (o.status !== 'ALLOCATED') {
      throw new BizError(ERR.VALIDATION, `订单 ${no} 状态为 ${o.status}，只有「待分配」的订单可以加入波次`);
    }
    orders.push(o);
  }

  const waveNo = await docNo(tx, 'WAVE');
  const pickingNo = await docNo(tx, 'PICKING');

  // 汇总所有已锁定分配，按库位顺序生成拣货行（一分配行 = 一拣货行，保证可追溯）
  const locMap = new Map((await tx.getAll('location')).map(l => [l.location_code, l]));
  const allocRows = [];
  for (const o of orders) {
    const rows = await tx.getByIndex('outbound_allocation', 'order_no', o.order_no);
    allocRows.push(...rows.filter(a => a.status === 'LOCKED'));
  }
  if (!allocRows.length) throw new BizError(ERR.VALIDATION, '所选订单没有可拣货的锁定库存');

  allocRows.sort((a, b) => {
    const sa = num(locMap.get(a.location_code)?.pick_seq) || 9999;
    const sb = num(locMap.get(b.location_code)?.pick_seq) || 9999;
    if (sa !== sb) return sa - sb;
    return String(a.order_no).localeCompare(String(b.order_no));
  });

  const skuSet = new Set(allocRows.map(a => a.sku_code));
  const totalQty = allocRows.reduce((a, x) => a + num(x.qty_alloc), 0);

  const wave = {
    wave_no: waveNo,
    wave_date: dateStr(new Date()),
    wave_type: payload.wave_type || 'AUTO',
    order_count: orders.length,
    line_count: allocRows.length,
    sku_count: skuSet.size,
    total_qty: totalQty,
    picked_qty: 0,
    checked_qty: 0,
    shipped_qty: 0,
    pick_zones: Array.from(new Set(allocRows.map(a => locMap.get(a.location_code)?.zone_code).filter(Boolean))).join(','),
    status: 'CREATED',
    planner: operator,
    released_at: '',
    finished_at: '',
    created_at: nowIso(),
  };
  await tx.put('wave', wave);

  const task = {
    picking_no: pickingNo,
    wave_no: waveNo,
    assignee: '',
    pick_mode: payload.pick_mode || 'ORDER',
    line_count: allocRows.length,
    total_qty: totalQty,
    picked_qty: 0,
    diff_qty: 0,
    start_at: '',
    finish_at: '',
    status: 'CREATED',
    device: 'PC',
    remark: '',
  };
  await tx.put('picking_task', task);

  let seq = 1;
  for (const a of allocRows) {
    const loc = locMap.get(a.location_code);
    await tx.put('picking_task_line', {
      picking_no: pickingNo,
      line_no: seq,
      wave_no: waveNo,
      order_no: a.order_no,
      order_line_no: a.line_no,
      alloc_seq: a.alloc_seq,
      sku_code: a.sku_code,
      sku_name: a.sku_name,
      batch_no: a.batch_no,
      location_code: a.location_code,
      require_qty: num(a.qty_alloc),
      actual_qty: 0,
      diff_qty: 0,
      serial_sns: [],
      pick_seq: num(loc?.pick_seq) || 9999,
      status: 'CREATED',
      remark: '',
      finished_at: '',
    });
    await tx.put('outbound_allocation', { ...a, wave_no: waveNo, picking_no: pickingNo });
    seq += 1;
  }

  // 订单 → 已排波
  let oseq = 1;
  for (const o of orders) {
    await tx.put('wave_order', { wave_no: waveNo, order_no: o.order_no, seq: oseq, status: 'CREATED' });
    oseq += 1;
    const to = assertTransition('SO', o.status, 'JOIN_WAVE');
    await tx.put('sales_order', { ...o, status: to, wave_no: waveNo });
    await logStatus(tx, { docType: 'SO', docNo: o.order_no, from: o.status, to, action: `加入波次 ${waveNo}` });
  }

  const waveTo = assertTransition('WAVE', 'CREATED', 'RELEASE');
  const nextWave = { ...wave, status: waveTo, released_at: nowIso() };
  await tx.put('wave', nextWave);
  await logStatus(tx, { docType: 'WAVE', docNo: waveNo, from: 'CREATED', to: waveTo, action: '生成并下发波次' });
  await logStatus(tx, { docType: 'PICKING', docNo: pickingNo, from: '', to: 'CREATED', action: '波次自动生成拣货任务' });
  await log(tx, { module: '出库管理', action: '生成拣货波次', tableName: 'wave', rowKey: waveNo, after: nextWave });

  return {
    wave: nextWave,
    picking: task,
    events: [
      ['doc:changed', { docType: 'WAVE', docNo: waveNo }],
      ['doc:changed', { docType: 'PICKING', docNo: pickingNo }],
    ],
  };
});

/* ============================ 拣货 ============================ */

registerCommand('outbound.confirmPicking', async (payload, tx) => {
  const operator = operatorName();
  const task = await tx.get('picking_task', payload.picking_no);
  if (!task) throw new BizError(ERR.NOT_FOUND, '拣货任务不存在');
  if (!['CREATED', 'ASSIGNED', 'PICKING', 'SHORT_PICKED'].includes(task.status)) {
    throw new BizError(ERR.VALIDATION, `拣货任务状态为 ${task.status}，不可再拣货`);
  }

  const lines = await tx.getByIndex('picking_task_line', 'picking_no', task.picking_no);
  const inputMap = new Map((payload.lines || []).map(l => [num(l.line_no), l]));

  const skus = new Map((await tx.getAll('sku')).map(s => [s.sku_code, s]));
  const diffs = [];
  let pickedQty = 0;
  let diffQty = 0;

  const touchedOrders = new Set();

  for (const line of lines) {
    const inp = inputMap.get(num(line.line_no)) || {};
    const requireQty = num(line.require_qty);
    const actual = inp.actual_qty === undefined ? requireQty : num(inp.actual_qty);
    if (actual < 0) throw new BizError(ERR.VALIDATION, `第 ${line.line_no} 行实拣数量不能为负`);
    if (actual > requireQty) {
      throw new BizError(ERR.VALIDATION,
        `第 ${line.line_no} 行实拣 ${actual} 超过分配 ${requireQty}（如需多拣请先在订单侧加量）`);
    }

    const allocRow = await tx.get('outbound_allocation', [line.order_no, line.order_line_no, line.alloc_seq]);
    if (!allocRow) throw new BizError(ERR.NOT_FOUND, '分配明细丢失，请重新生成波次');

    // 序列号校验（一物一码）
    let sns = Array.isArray(inp.sns) ? inp.sns.filter(Boolean) : [];
    const sku = skus.get(line.sku_code);
    if (sku && sku.is_serial && actual > 0 && sns.length) {
      const v = await serial.validateSerialsForPick(tx, {
        sns, sku: line.sku_code, batch: line.batch_no, location: line.location_code, orderNo: line.order_no,
      });
      if (!v.ok) {
        throw new BizError(ERR.SERIAL_MISMATCH,
          `第 ${line.line_no} 行序列号校验失败：不存在 ${v.missing.length}、SKU/批次不符 ${v.wrongSku.length}、状态不可用 ${v.unavailable.length}`);
      }
      if (sns.length > actual) {
        throw new BizError(ERR.SERIAL_MISMATCH, `第 ${line.line_no} 行采集 ${sns.length} 个序列号，多于实拣 ${actual}`);
      }
    } else if (sku && sku.is_serial && actual > 0 && !sns.length) {
      // 未采集时自动从库位取在库序列号（演示友好，真实 WMS 应强制扫码）
      const avail = await serial.listInStockSerials(tx, {
        sku: line.sku_code, batch: line.batch_no, location: line.location_code, limit: actual,
      });
      sns = avail.map(r => r.sn);
    }

    if (actual > 0) {
      await inv.pickOut(tx, { alloc: allocRow, qty: actual, operator, pickingNo: task.picking_no });
      for (const sn of sns) {
        await serial.moveSerial(tx, {
          sn, toStatus: 'PICKED', toLocation: '', docType: 'PICKING', docNo: task.picking_no,
          orderNo: line.order_no, eventType: 'PICK', operator,
          remark: `拣货出库（订单 ${line.order_no}）`,
        });
      }
    }

    const diff = actual - requireQty;
    pickedQty += actual;
    if (diff !== 0) diffQty += Math.abs(diff);

    await tx.put('picking_task_line', {
      ...line,
      actual_qty: actual,
      diff_qty: diff,
      serial_sns: sns,
      status: actual >= requireQty ? 'PICKED' : 'SHORT_PICKED',
      finished_at: nowIso(),
    });

    await tx.put('outbound_allocation', {
      ...allocRow,
      qty_picked: num(allocRow.qty_picked) + actual,
      serial_sns: Array.from(new Set([...(allocRow.serial_sns || []), ...sns])),
      status: actual >= num(allocRow.qty_alloc) ? 'PICKED' : 'PARTIAL',
    });

    if (diff !== 0) {
      const t = await excel.raise(tx, {
        excType: 'PICK_DIFF',
        // 差异归属到具体出库订单：异常闭环后由 releaseDocIfClean 自动解除该订单锁定
        docType: 'SO',
        docNo: line.order_no,
        docLineNo: line.line_no,
        skuCode: line.sku_code,
        batchNo: line.batch_no,
        locationCode: line.location_code,
        expectQty: requireQty,
        actualQty: actual,
        description: `${line.sku_name} 拣货差异 ${diff > 0 ? '+' : ''}${diff}（应拣 ${requireQty}，实拣 ${actual}）· 拣货单 ${task.picking_no} · 订单 ${line.order_no}`,
        source: 'AUTO',
      });
      diffs.push({ line, diff, ticket: t, orderNo: line.order_no });
    }

    touchedOrders.add(line.order_no);
  }

  if (!pickedQty) throw new BizError(ERR.VALIDATION, '本次没有拣任何数量');

  const totalPicked = num(task.picked_qty) + pickedQty;

  // 拣货任务状态：先进入拣货中，再按是否有差异分支
  let cur = task;
  if (cur.status === 'CREATED' || cur.status === 'ASSIGNED') {
    const to = assertTransition('PICKING', cur.status, 'START');
    cur = { ...cur, status: to, start_at: cur.start_at || nowIso(), assignee: cur.assignee || operator };
    await tx.put('picking_task', cur);
    await logStatus(tx, { docType: 'PICKING', docNo: task.picking_no, from: task.status, to, action: '开始拣货' });
  }

  let nextTask;
  if (diffs.length) {
    const to = assertTransition('PICKING', cur.status, 'SHORT');
    nextTask = { ...cur, status: to, picked_qty: totalPicked, diff_qty: num(task.diff_qty) + diffQty };
    await tx.put('picking_task', nextTask);
    await logStatus(tx, { docType: 'PICKING', docNo: task.picking_no, from: cur.status, to, action: '存在拣货差异' });
  } else {
    const to = assertTransition('PICKING', cur.status, 'FINISH');
    nextTask = { ...cur, status: to, picked_qty: totalPicked, finish_at: nowIso() };
    await tx.put('picking_task', nextTask);
    await logStatus(tx, { docType: 'PICKING', docNo: task.picking_no, from: cur.status, to, action: '拣货完成' });
  }

  // 订单状态：有差异 → 锁单；无差异 → 已拣货
  const orderNos = Array.from(touchedOrders);
  for (const no of orderNos) {
    const so = await tx.get('sales_order', no);
    if (!so) continue;
    if (diffs.some(d => d.orderNo === no)) {
      await holdOrder(tx, no);
      continue;
    }
    await refreshOrderPicked(tx, so);
  }

  // 波次
  const wave = await tx.get('wave', task.wave_no);
  if (wave) {
    if (diffs.length) {
      if (wave.status === 'RELEASED') {
        const to = assertTransition('WAVE', 'RELEASED', 'START_PICK');
        await tx.put('wave', { ...wave, status: to });
      }
    } else if (wave.status === 'RELEASED' || wave.status === 'PICKING') {
      const from = wave.status === 'RELEASED' ? assertTransition('WAVE', 'RELEASED', 'START_PICK') : wave.status;
      const to = assertTransition('WAVE', from, 'PICKED');
      await tx.put('wave', { ...wave, status: to, picked_qty: num(wave.picked_qty) + pickedQty });
    } else {
      await tx.put('wave', { ...wave, picked_qty: num(wave.picked_qty) + pickedQty });
    }
  }

  await log(tx, { module: '出库管理', action: '拣货确认', tableName: 'picking_task', rowKey: task.picking_no, after: { pickedQty, diffQty } });

  return {
    task: nextTask,
    pickedQty,
    diffQty,
    diffs: diffs.map(d => ({ orderNo: d.orderNo, line: d.line.line_no, diff: d.diff, exception: d.ticket.exception_no })),
    events: [
      ['inventory:changed', { reason: 'pick', qty: pickedQty }],
      ['doc:changed', { docType: 'PICKING', docNo: task.picking_no }],
      ['doc:changed', { docType: 'SO' }],
      ...(diffs.length ? [['doc:changed', { docType: 'EXCEPTION' }]] : []),
      ['kpi:dirty', {}],
    ],
  };
});

/**
 * 拣货差异锁单：把订单推进到「异常锁定」。
 * 注意订单此时通常还停在「已排波」（因为 refreshOrderPicked 只在无差异时才走），
 * 必须先补一步 START_PICK 进入「拣货中」，才符合状态机 WAVED → PICKING → HOLD 的合法路径。
 */
async function holdOrder(tx, orderNo) {
  let so = await tx.get('sales_order', orderNo);
  if (!so || so.status === 'EXCEPTION_HOLD') return so;

  if (so.status === 'WAVED') {
    const to = assertTransition('SO', 'WAVED', 'START_PICK');
    so = { ...so, status: to };
    await tx.put('sales_order', so);
    await logStatus(tx, { docType: 'SO', docNo: orderNo, from: 'WAVED', to, action: '开始拣货' });
  }

  const to = assertTransition('SO', so.status, 'HOLD');
  const next = { ...so, status: to, exception_flag: true };
  await tx.put('sales_order', next);
  await logStatus(tx, { docType: 'SO', docNo: orderNo, from: so.status, to, action: '拣货差异锁单' });
  return next;
}

/** 订单所有分配行都拣完之后，把订单推进到已拣货 */
async function refreshOrderPicked(tx, so) {
  const allocs = await tx.getByIndex('outbound_allocation', 'order_no', so.order_no);
  const allPicked = allocs.length > 0 && allocs.every(a => ['PICKED', 'SHIPPED', 'RELEASED', 'PARTIAL'].includes(a.status));
  const lines = await tx.getByIndex('sales_order_line', 'order_no', so.order_no);
  let pickedTotal = 0;
  for (const l of lines) {
    const q = allocs.filter(a => a.line_no === l.line_no).reduce((x, a) => x + num(a.qty_picked), 0);
    pickedTotal += q;
    await tx.put('sales_order_line', { ...l, picked_qty: q, status: q >= num(l.require_qty) ? 'PICKED' : 'PARTIAL' });
  }
  if (!allPicked) {
    if (so.status === 'WAVED' || so.status === 'ALLOCATED') {
      const to = assertTransition('SO', so.status, 'START_PICK');
      await tx.put('sales_order', { ...so, status: to, picked_qty: pickedTotal });
      await logStatus(tx, { docType: 'SO', docNo: so.order_no, from: so.status, to, action: '开始拣货' });
    } else {
      await tx.put('sales_order', { ...so, picked_qty: pickedTotal });
    }
    return;
  }
  if (['WAVED', 'PICKING'].includes(so.status)) {
    let st = so.status;
    if (st === 'WAVED') st = assertTransition('SO', st, 'START_PICK');
    const to = assertTransition('SO', st, 'PICKED');
    await tx.put('sales_order', { ...so, status: to, picked_qty: pickedTotal });
    await logStatus(tx, { docType: 'SO', docNo: so.order_no, from: so.status, to, action: '拣货完成' });
  } else {
    await tx.put('sales_order', { ...so, picked_qty: pickedTotal });
  }
}

/* ============================ 复核 + 打包 ============================ */

registerCommand('outbound.check', async (payload, tx) => {
  const operator = operatorName();
  const order = await tx.get('sales_order', payload.order_no);
  if (!order) throw new BizError(ERR.NOT_FOUND, '出库订单不存在');
  if (order.status !== 'PICKED') {
    throw new BizError(ERR.VALIDATION, `订单状态为 ${order.status}，只有「已拣货」才能复核`);
  }

  const allocs = (await tx.getByIndex('outbound_allocation', 'order_no', order.order_no))
    .filter(a => a.status === 'PICKED' || a.status === 'PARTIAL');
  const lines = await tx.getByIndex('sales_order_line', 'order_no', order.order_no);
  const inputMap = new Map((payload.lines || []).map(l => [num(l.line_no), l]));

  let expected = 0;
  let checked = 0;
  const problems = [];
  const allSns = [];

  for (const l of lines) {
    const picked = allocs.filter(a => a.line_no === l.line_no).reduce((x, a) => x + num(a.qty_picked), 0);
    expected += picked;
    const inp = inputMap.get(num(l.line_no)) || {};
    const actual = inp.actual_qty === undefined ? picked : num(inp.actual_qty);
    checked += actual;
    const diff = actual - picked;
    if (diff !== 0) {
      problems.push(`${l.sku_name}：应复核 ${picked}，实复核 ${actual}`);
      const ticket = await excel.raise(tx, {
        excType: 'CHECK_DIFF',
        docType: 'SO',
        docNo: order.order_no,
        docLineNo: l.line_no,
        skuCode: l.sku_code,
        expectQty: picked,
        actualQty: actual,
        description: `${l.sku_name} 复核数量不符（应 ${picked}，实 ${actual}）`,
        source: 'AUTO',
      });
      problems.push(`已生成异常单 ${ticket.exception_no}`);
    }
    await tx.put('sales_order_line', { ...l, checked_qty: actual, status: diff === 0 ? 'CHECKED' : 'PARTIAL' });

    // 序列号逐台核对
    const lineSns = [];
    for (const a of allocs.filter(x => x.line_no === l.line_no)) {
      lineSns.push(...(a.serial_sns || []));
    }
    if (Array.isArray(inp.sns) && inp.sns.length) {
      const wrong = inp.sns.filter(s => !lineSns.includes(s));
      if (wrong.length) {
        problems.push(`${l.sku_name}：${wrong.length} 个序列号不属于本次拣货（示例 ${wrong[0]}）`);
      }
      allSns.push(...inp.sns);
    } else {
      allSns.push(...lineSns);
    }
  }

  const checkNo = await docNo(tx, 'CHECK');
  const pass = problems.length === 0;
  const checkRow = {
    check_no: checkNo,
    order_no: order.order_no,
    customer_name: order.customer_name,
    check_type: 'FULL',
    expected_qty: expected,
    checked_qty: checked,
    diff_qty: checked - expected,
    serial_check: allSns.length,
    carton_count: num(payload.carton_count) || 0,
    weight: num(payload.weight) || 0,
    volume: num(payload.volume) || 0,
    pack_material: payload.pack_material || '',
    result: pass ? 'PASS' : 'FAIL',
    fail_reason: problems.join('；'),
    status: pass ? 'CHECKED' : 'REJECTED',
    checker: operator,
    check_at: nowIso(),
    pack_at: '',
    remark: payload.remark || '',
  };
  await tx.put('check_pack', checkRow);
  await logStatus(tx, { docType: 'CHECK', docNo: checkNo, from: '', to: checkRow.status, action: pass ? '复核通过' : '复核不符' });

  if (pass) {
    for (const s of allSns) {
      await serial.moveSerial(tx, {
        sn: s, toStatus: 'PICKED', docType: 'CHECK', docNo: checkNo,
        orderNo: order.order_no, eventType: 'CHECK', operator, remark: '复核校验通过',
      });
    }
    const to = assertTransition('SO', 'PICKED', 'CHECK');
    await tx.put('sales_order', { ...order, status: to, checked_qty: checked });
    await logStatus(tx, { docType: 'SO', docNo: order.order_no, from: 'PICKED', to, action: '复核通过' });
  } else {
    const to = assertTransition('SO', 'PICKED', 'HOLD');
    await tx.put('sales_order', { ...order, status: to, exception_flag: true, checked_qty: checked });
    await logStatus(tx, { docType: 'SO', docNo: order.order_no, from: 'PICKED', to, action: '复核不符锁单' });
  }

  await log(tx, { module: '出库管理', action: '出库复核', tableName: 'check_pack', rowKey: checkNo, after: checkRow });

  return {
    check: checkRow,
    pass,
    problems,
    events: [
      ['doc:changed', { docType: 'SO', docNo: order.order_no }],
      ['doc:changed', { docType: 'CHECK', docNo: checkNo }],
      ...(pass ? [] : [['doc:changed', { docType: 'EXCEPTION' }]]),
    ],
  };
});

registerCommand('outbound.pack', async (payload, tx) => {
  const operator = operatorName();
  const order = await tx.get('sales_order', payload.order_no);
  if (!order) throw new BizError(ERR.NOT_FOUND, '出库订单不存在');
  if (order.status !== 'CHECKED') {
    throw new BizError(ERR.VALIDATION, `订单状态为 ${order.status}，只有「已复核」才能打包`);
  }

  const checks = await tx.getByIndex('check_pack', 'order_no', order.order_no);
  const cur = checks.sort((a, b) => String(b.check_at).localeCompare(String(a.check_at)))[0];
  if (!cur) throw new BizError(ERR.NOT_FOUND, '复核记录不存在');

  const carton = num(payload.carton_count) || 1;
  const next = {
    ...cur,
    carton_count: carton,
    weight: num(payload.weight),
    volume: num(payload.volume),
    pack_material: payload.pack_material || cur.pack_material || '5号箱',
    status: 'PACKED',
    pack_at: nowIso(),
    remark: payload.remark || cur.remark,
  };
  await tx.put('check_pack', next);
  await logStatus(tx, { docType: 'CHECK', docNo: cur.check_no, from: 'CHECKED', to: 'PACKED', action: '打包完成' });

  const to = assertTransition('SO', 'CHECKED', 'PACK');
  await tx.put('sales_order', { ...order, status: to });
  await logStatus(tx, { docType: 'SO', docNo: order.order_no, from: 'CHECKED', to, action: '打包完成' });

  return {
    check: next,
    events: [['doc:changed', { docType: 'SO', docNo: order.order_no }]],
  };
});

/* ============================ 发运 ============================ */

registerCommand('outbound.ship', async (payload, tx) => {
  const operator = operatorName();
  const order = await tx.get('sales_order', payload.order_no);
  if (!order) throw new BizError(ERR.NOT_FOUND, '出库订单不存在');
  if (order.status !== 'PACKED') {
    throw new BizError(ERR.VALIDATION, `订单状态为 ${order.status}，只有「待发运」才能发运确认`);
  }

  const shipmentNo = await docNo(tx, 'SHIPMENT');
  const allocs = await tx.getByIndex('outbound_allocation', 'order_no', order.order_no);
  const carrier = payload.carrier_code
    ? await tx.get('carrier', payload.carrier_code)
    : (order.carrier_code ? await tx.get('carrier', order.carrier_code) : null);

  let shippedQty = 0;
  const sns = [];
  const shippedByLine = new Map();

  for (const a of allocs) {
    if (['RELEASED', 'SHIPPED'].includes(a.status)) continue;
    const picked = num(a.qty_picked);
    shippedByLine.set(a.line_no, (shippedByLine.get(a.line_no) || 0) + picked);
    const residual = num(a.qty_alloc) - picked;
    if (residual > 0) {
      // 释放残余锁定（短拣结案后未拣的部分）
      await inv.deductForShipment(tx, { alloc: { ...a, qty_alloc: residual }, qty: residual, operator, shipmentNo });
    }
    shippedQty += picked;
    for (const s of (a.serial_sns || [])) {
      await serial.moveSerial(tx, {
        sn: s, toStatus: 'SHIPPED', toLocation: '', docType: 'SHIPMENT', docNo: shipmentNo,
        orderNo: order.order_no, shipmentNo, customerCode: order.customer_code,
        eventType: 'SHIP', operator, remark: `发运出库（${carrier ? carrier.carrier_name : '承运商'}）`,
      });
      sns.push(s);
    }
    await tx.put('outbound_allocation', {
      ...a, qty_shipped: picked, status: 'SHIPPED',
      release_at: nowIso(), release_reason: '发运完成',
    });
  }

  const lines = await tx.getByIndex('sales_order_line', 'order_no', order.order_no);
  for (const l of lines) {
    const q = shippedByLine.get(l.line_no) || 0;
    await tx.put('sales_order_line', { ...l, shipped_qty: q, status: 'SHIPPED' });
  }

  const shipment = {
    shipment_no: shipmentNo,
    order_no: order.order_no,
    customer_name: order.customer_name,
    carrier_code: carrier ? carrier.carrier_code : (order.carrier_code || ''),
    carrier_name: carrier ? carrier.carrier_name : '',
    waybill_no: payload.waybill_no || '',
    carton_count: num(payload.carton_count) || 0,
    total_qty: shippedQty,
    plan_ship_at: payload.plan_ship_at || order.promised_ship_at || '',
    shipped_at: nowIso(),
    receiver: '',
    sign_at: '',
    status: 'SHIPPED',
    operator,
    remark: payload.remark || '',
  };
  await tx.put('shipment', shipment);

  const to = assertTransition('SO', 'PACKED', 'SHIP');
  const nextOrder = { ...order, status: to, shipped_qty: shippedQty, waybill_no: shipment.waybill_no };
  await tx.put('sales_order', nextOrder);
  await logStatus(tx, { docType: 'SO', docNo: order.order_no, from: 'PACKED', to, action: '发运确认' });
  await logStatus(tx, { docType: 'SHIPMENT', docNo: shipmentNo, from: '', to: 'SHIPPED', action: '发运出库' });

  // 波次：累计发运量；所属订单全部发运后按合法路径推进到「已完成」
  if (order.wave_no) {
    const links = await tx.getByIndex('wave_order', 'wave_no', order.wave_no);
    let allShipped = true;
    for (const link of links) {
      const so = await tx.get('sales_order', link.order_no);
      if (so && so.status !== 'SHIPPED' && so.status !== 'CLOSED' && so.status !== 'CANCELLED') allShipped = false;
    }
    const wave = await tx.get('wave', order.wave_no);
    if (wave) {
      const before = wave.status;
      let st = wave.status;
      if (allShipped) {
        // 波次可能停在 RELEASED / PICKING（拣货有差异时不会自动推进），逐段补走合法流转
        for (const [from, action] of [
          ['RELEASED', 'START_PICK'],
          ['PICKING', 'PICKED'],
          ['PICKED', 'CHECKING'],
          ['CHECKING', 'COMPLETE'],
        ]) {
          if (st === from) st = assertTransition('WAVE', from, action);
        }
      }
      const nextWave = {
        ...wave,
        status: st,
        shipped_qty: num(wave.shipped_qty) + shippedQty,
        finished_at: st === 'COMPLETED' ? nowIso() : wave.finished_at,
      };
      await tx.put('wave', nextWave);
      if (st !== before) {
        await logStatus(tx, { docType: 'WAVE', docNo: wave.wave_no, from: before, to: st, action: allShipped ? '波次订单全部发运' : '波次推进' });
      }
    }
  }

  await log(tx, { module: '出库管理', action: '发运确认', tableName: 'shipment', rowKey: shipmentNo, after: shipment });

  return {
    shipment,
    order: nextOrder,
    shippedQty,
    serialCount: sns.length,
    events: [
      ['inventory:changed', { reason: 'ship', qty: shippedQty }],
      ['doc:changed', { docType: 'SO', docNo: order.order_no }],
      ['doc:changed', { docType: 'SHIPMENT', docNo: shipmentNo }],
      ['kpi:dirty', {}],
    ],
  };
});

/* ============================ 签收（收尾） ============================ */

registerCommand('outbound.sign', async ({ shipment_no: shipmentNo, receiver }, tx) => {
  const s = await tx.get('shipment', shipmentNo);
  if (!s) throw new BizError(ERR.NOT_FOUND, '发运单不存在');
  const to = assertTransition('SHIPMENT', s.status, 'SIGN');
  const next = { ...s, status: to, receiver: receiver || '', sign_at: nowIso() };
  await tx.put('shipment', next);
  await logStatus(tx, { docType: 'SHIPMENT', docNo: shipmentNo, from: s.status, to, action: '客户签收' });

  const order = await tx.get('sales_order', s.order_no);
  if (order && order.status === 'SHIPPED') {
    const soTo = assertTransition('SO', 'SHIPPED', 'CLOSE');
    await tx.put('sales_order', { ...order, status: soTo });
    await logStatus(tx, { docType: 'SO', docNo: order.order_no, from: 'SHIPPED', to: soTo, action: '签收结案' });
  }
  return { shipment: next, events: [['doc:changed', { docType: 'SHIPMENT', docNo: shipmentNo }]] };
});

