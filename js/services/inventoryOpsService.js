/**
 * inventoryOpsService.js — 在库管理业务命令
 *
 * 覆盖四类单据：
 *   移库 MOVE      草稿 → 已提交 → 已执行（源库位出、目标库位入，序列号随货移位）
 *   盘点 STOCKTAKE 生成 → 计数 → 提交 → 差异审核 → 过账 → 关闭（MAJOR 差异自动开异常单）
 *   冻结 FREEZE    冻结只动 qty_frozen，不动在库与库位占用；解冻反向
 *   调整 ADJUST    报损/报溢/纠错，审批通过后过账
 *
 * 所有库存变动统一走 inventoryService.adjustLot（唯一写入口），本文件只负责单据流程与校验。
 */

import { registerCommand } from '../data/datastore.js?v=1.0.17';
import { BizError, ERR } from '../core/errors.js?v=1.0.17';
import { num } from '../core/utils.js?v=1.0.17';
import { docNo } from '../core/idGen.js?v=1.0.17';
import { dateStr, nowBiz, nowIso } from '../core/format.js?v=1.0.17';
import { THRESHOLDS } from '../core/config.js?v=1.0.17';
import { assertTransition } from './stateMachine.js?v=1.0.17';
import * as inv from './inventoryService.js?v=1.0.17';
import * as excel from './exceptionService.js?v=1.0.17';
import * as serial from './serialService.js?v=1.0.17';
import { log, logStatus } from './auditService.js?v=1.0.17';
import { operatorName } from './authService.js?v=1.0.17';

/* ============================ 公共小工具 ============================ */

async function findLot(tx, { sku_code, batch_no, location_code, stock_status }) {
  const rows = await tx.getByIndex('inventory_lot', 'sku_code', sku_code);
  return rows.find(r => r.batch_no === batch_no
    && r.location_code === location_code
    && r.stock_status === (stock_status || 'GOOD')) || null;
}

/** 序列号随货移库（只处理在库 SN） */
async function moveSerials(tx, { skuCode, batchNo, fromLoc, toLoc, qty, operator, docNo: dn }) {
  if (qty <= 0) return 0;
  const rows = await tx.getByIndex('serial_number', 'location_code', fromLoc);
  const pick = rows
    .filter(s => s.sku_code === skuCode && s.batch_no === batchNo && s.sn_status === 'IN_STOCK')
    .slice(0, qty);
  for (const s of pick) {
    await serial.moveSerial(tx, {
      sn: s.sn,
      toStatus: 'IN_STOCK',
      toLocation: toLoc,
      docType: 'MOVE',
      docNo: dn,
      eventType: 'MOVE',
      operator,
      remark: `库位 ${fromLoc} → ${toLoc}`,
    });
  }
  return pick.length;
}

/* ============================ 一、移库 ============================ */

registerCommand('inventory.createMove', async (payload, tx) => {
  const operator = operatorName();
  const raw = (payload.lines || []).filter(l => l.sku_code && num(l.qty) > 0);
  if (!raw.length) throw new BizError(ERR.VALIDATION, '至少需要一行有效移库明细（SKU + 数量）');

  const moveNo = await docNo(tx, 'MOVE');
  const lines = [];
  let totalQty = 0;

  for (let i = 0; i < raw.length; i += 1) {
    const r = raw[i];
    const lineNo = i + 1;
    if (r.from_location === r.to_location) {
      throw new BizError(ERR.VALIDATION, `第 ${lineNo} 行：源库位与目标库位相同（${r.from_location}）`);
    }
    const sku = await tx.get('sku', r.sku_code);
    if (!sku) throw new BizError(ERR.NOT_FOUND, `第 ${lineNo} 行：SKU ${r.sku_code} 不存在`);

    const src = await findLot(tx, {
      sku_code: r.sku_code, batch_no: r.batch_no,
      location_code: r.from_location, stock_status: r.stock_status,
    });
    if (!src) {
      throw new BizError(ERR.NOT_FOUND, `第 ${lineNo} 行：源库位 ${r.from_location} 无 ${r.sku_code} / 批次 ${r.batch_no} 的库存`);
    }
    if (num(src.qty_frozen) > 0) {
      throw new BizError(ERR.FROZEN_STOCK, `第 ${lineNo} 行：源库存存在冻结 ${src.qty_frozen} 件，冻结期间禁止移库`);
    }
    if (num(src.qty_available) < num(r.qty)) {
      throw new BizError(ERR.INSUFFICIENT_STOCK,
        `第 ${lineNo} 行：源库位可用不足（${r.from_location} 可用 ${src.qty_available}，本次 ${r.qty}）`);
    }

    const cap = await inv.locationFreeCapacity(tx, r.to_location, num(r.qty));
    if (!cap.enough) {
      throw new BizError(ERR.LOCATION_FULL,
        `第 ${lineNo} 行：目标库位 ${r.to_location} 容量不足（上限 ${cap.loc.capacity_qty}，已占 ${cap.occupancy}，本次移入 ${r.qty}）`);
    }

    totalQty += num(r.qty);
    lines.push({
      move_no: moveNo,
      line_no: lineNo,
      sku_code: r.sku_code,
      sku_name: sku.sku_name,
      batch_no: r.batch_no,
      stock_status: r.stock_status || 'GOOD',
      from_location: r.from_location,
      to_location: r.to_location,
      qty: num(r.qty),
      actual_qty: 0,
      from_zone: (await tx.get('location', r.from_location))?.zone_code || '',
      to_zone: (await tx.get('location', r.to_location))?.zone_code || '',
      status: 'PENDING',
      fail_reason: '',
    });
  }

  const task = {
    move_no: moveNo,
    move_type: payload.move_type || 'NORMAL',
    line_count: lines.length,
    total_qty: totalQty,
    status: 'DRAFT',
    applicant: operator,
    approver: '',
    apply_at: nowIso(),
    execute_at: '',
    remark: payload.remark || '',
  };

  await tx.put('move_order', task);
  for (const l of lines) await tx.put('move_order_line', l);
  await logStatus(tx, { docType: 'MOVE', docNo: moveNo, from: '', to: 'DRAFT', action: `新建移库单（${lines.length} 行 / ${totalQty} 件）` });
  await log(tx, { module: 'inventory', action: 'CREATE_MOVE', target: moveNo, detail: `移库 ${lines.length} 行，合计 ${totalQty} 件` });

  return { move_no: moveNo, line_count: lines.length, total_qty: totalQty };
});

registerCommand('inventory.executeMove', async ({ move_no: moveNo }, tx) => {
  const operator = operatorName();
  const order = await tx.get('move_order', moveNo);
  if (!order) throw new BizError(ERR.NOT_FOUND, `移库单 ${moveNo} 不存在`);
  if (order.status === 'EXECUTED') throw new BizError(ERR.VALIDATION, `移库单 ${moveNo} 已执行`);

  let to = order.status;
  if (order.status === 'DRAFT') {
    to = assertTransition('MOVE', 'DRAFT', 'SUBMIT');
    await tx.put('move_order', { ...order, status: to });
    await logStatus(tx, { docType: 'MOVE', docNo: moveNo, from: 'DRAFT', to, action: '提交移库单' });
  }

  const lines = (await tx.getByIndex('move_order_line', 'move_no', moveNo))
    .sort((a, b) => num(a.line_no) - num(b.line_no));

  let doneQty = 0;
  let snMoved = 0;
  const fails = [];
  for (const line of lines) {
    try {
      await inv.moveLine(tx, { line, operator, moveNo });
      const snCount = await moveSerials(tx, {
        skuCode: line.sku_code, batchNo: line.batch_no,
        fromLoc: line.from_location, toLoc: line.to_location,
        qty: num(line.qty), operator, docNo: moveNo,
      });
      snMoved += snCount;
      doneQty += num(line.qty);
      await tx.put('move_order_line', { ...line, actual_qty: num(line.qty), status: 'DONE', fail_reason: '' });
    } catch (e) {
      fails.push({ line_no: line.line_no, reason: e.message });
      await tx.put('move_order_line', { ...line, actual_qty: 0, status: 'FAILED', fail_reason: e.message });
    }
  }

  const toExec = assertTransition('MOVE', to, 'EXECUTE');
  await tx.put('move_order', {
    ...order, status: toExec, execute_at: nowIso(),
  });
  await logStatus(tx, { docType: 'MOVE', docNo: moveNo, from: to, to: toExec, action: `执行移库（成功 ${doneQty} 件）` });

  if (fails.length) {
    for (const f of fails) {
      await excel.raise(tx, {
        excType: 'OTHER',
        docType: 'MOVE',
        docNo: moveNo,
        docLineNo: f.line_no,
        description: `移库行执行失败：${f.reason}`,
        source: 'AUTO',
      });
    }
  }

  return { move_no: moveNo, status: toExec, moved_qty: doneQty, sn_moved: snMoved, failed: fails };
});

registerCommand('inventory.cancelMove', async ({ move_no: moveNo, reason }, tx) => {
  const order = await tx.get('move_order', moveNo);
  if (!order) throw new BizError(ERR.NOT_FOUND, `移库单 ${moveNo} 不存在`);
  const to = assertTransition('MOVE', order.status, 'CANCEL');
  await tx.put('move_order', { ...order, status: to, remark: `${order.remark || ''} 取消：${reason || ''}`.trim() });
  await logStatus(tx, { docType: 'MOVE', docNo: moveNo, from: order.status, to, action: '取消移库单', reason });
  return { move_no: moveNo, status: to };
});

/* ============================ 二、循环盘点 ============================ */

/** 按范围抽取盘点行（多条件 AND 组合，空值表示不限制） */
async function buildStocktakeLines(tx, {
  scope_type: scopeType, scope_value: scopeValue,
  zone_code, category, abc_class, sku_code, location_code,
}) {
  const lots = (await tx.getAll('inventory_lot')).filter(l => num(l.qty_on_hand) > 0);
  if (!lots.length) return [];

  const locCache = new Map();
  for (const lot of lots) {
    if (!locCache.has(lot.location_code)) {
      locCache.set(lot.location_code, await tx.get('location', lot.location_code));
    }
  }
  const skuCache = new Map();
  for (const lot of lots) {
    if (!skuCache.has(lot.sku_code)) skuCache.set(lot.sku_code, await tx.get('sku', lot.sku_code));
  }

  const multi = !!(zone_code || category || abc_class || sku_code || location_code);

  return lots.filter(lot => {
    const loc = locCache.get(lot.location_code);
    const sku = skuCache.get(lot.sku_code);

    if (multi) {
      if (zone_code && (!loc || loc.zone_code !== zone_code)) return false;
      if (category && (!sku || sku.category !== category)) return false;
      if (abc_class && (!sku || sku.abc_class !== abc_class)) return false;
      if (sku_code && lot.sku_code !== sku_code) return false;
      if (location_code && lot.location_code !== location_code) return false;
      return true;
    }

    if (scopeType === 'ZONE') return loc && loc.zone_code === scopeValue;
    if (scopeType === 'CATEGORY') return sku && sku.category === scopeValue;
    if (scopeType === 'ABC') return sku && sku.abc_class === scopeValue;
    if (scopeType === 'SKU') return lot.sku_code === scopeValue;
    if (scopeType === 'LOCATION') return lot.location_code === scopeValue;
    return true;
  }).map(lot => {
    const loc = locCache.get(lot.location_code);
    const sku = skuCache.get(lot.sku_code);
    return {
      location_code: lot.location_code,
      zone_code: loc ? loc.zone_code : '',
      sku_code: lot.sku_code,
      sku_name: sku ? sku.sku_name : lot.sku_code,
      batch_no: lot.batch_no,
      stock_status: lot.stock_status,
      abc_class: sku ? sku.abc_class : 'C',
      unit_cost: num(sku ? sku.unit_cost : 0),
      book_qty: num(lot.qty_on_hand),
      locked_qty: num(lot.qty_locked),
      frozen_qty: num(lot.qty_frozen),
    };
  }).sort((a, b) => String(a.location_code).localeCompare(String(b.location_code))
    || String(a.sku_code).localeCompare(String(b.sku_code)));
}

registerCommand('inventory.generateStocktake', async (payload, tx) => {
  const operator = operatorName();
  const scopeType = payload.scope_type || 'ALL';
  const scopeValue = payload.scope_value || '';
  const zoneCode = payload.zone_code || '';
  const category = payload.category || '';
  const abcClass = payload.abc_class || '';
  const skuCode = payload.sku_code || '';
  const locationCode = payload.location_code || '';

  const picked = await buildStocktakeLines(tx, {
    scope_type: scopeType, scope_value: scopeValue,
    zone_code: zoneCode, category, abc_class: abcClass, sku_code: skuCode, location_code: locationCode,
  });
  if (!picked.length) {
    throw new BizError(ERR.VALIDATION, '当前筛选范围内没有在库库存，无法生成盘点任务');
  }

  const scopeLabel = [zoneCode, category, abcClass ? `${abcClass} 类` : '', skuCode, locationCode]
    .filter(Boolean).join(' / ') || scopeValue || '全部库存';

  const stocktakeNo = await docNo(tx, 'STOCKTAKE');
  const lines = picked.map((p, i) => ({
    stocktake_no: stocktakeNo,
    line_no: i + 1,
    location_code: p.location_code,
    zone_code: p.zone_code,
    sku_code: p.sku_code,
    sku_name: p.sku_name,
    batch_no: p.batch_no,
    stock_status: p.stock_status,
    abc_class: p.abc_class,
    unit_cost: p.unit_cost,
    book_qty: p.book_qty,
    count_qty: null,
    diff_qty: 0,
    diff_rate: 0,
    diff_level: '',
    handle_type: '',
    count_at: '',
    counter: '',
    remark: '',
  }));

  const task = {
    stocktake_no: stocktakeNo,
    take_type: payload.take_type || 'CYCLE',
    scope_type: zoneCode ? 'ZONE' : category ? 'CATEGORY' : abcClass ? 'ABC' : skuCode ? 'SKU' : locationCode ? 'LOCATION' : 'ALL',
    scope_value: scopeLabel,
    plan_date: payload.plan_date || dateStr(new Date()),
    line_count: lines.length,
    counted_count: 0,
    diff_count: 0,
    gain_qty: 0,
    loss_qty: 0,
    diff_rate: 0,
    status: 'CREATED',
    creator: operator,
    assignee: payload.assignee || operator,
    start_at: '',
    finish_at: '',
    remark: payload.remark || '',
    created_at: nowIso(),
  };

  await tx.put('stocktake_task', task);
  for (const l of lines) await tx.put('stocktake_line', l);
  await logStatus(tx, { docType: 'STOCKTAKE', docNo: stocktakeNo, from: '', to: 'CREATED', action: `生成盘点任务（${lines.length} 行）` });
  await log(tx, { module: 'inventory', action: 'CREATE_STOCKTAKE', target: stocktakeNo, detail: `范围 ${scopeLabel}，${lines.length} 行` });

  return { stocktake_no: stocktakeNo, line_count: lines.length };
});

registerCommand('inventory.submitStocktakeCount', async (payload, tx) => {
  const operator = operatorName();
  const stocktakeNo = payload.stocktake_no;
  const task = await tx.get('stocktake_task', stocktakeNo);
  if (!task) throw new BizError(ERR.NOT_FOUND, `盘点单 ${stocktakeNo} 不存在`);
  if (['ADJUSTED', 'CLOSED', 'CANCELLED'].includes(task.status)) {
    throw new BizError(ERR.VALIDATION, `盘点单 ${stocktakeNo} 已${task.status === 'CANCELLED' ? '取消' : '过账'}，不能再次录入`);
  }

  /* 状态推进：CREATED/ASSIGNED → COUNTING */
  let cur = task.status;
  if (cur === 'CREATED') {
    cur = assertTransition('STOCKTAKE', cur, 'START');
    await tx.put('stocktake_task', { ...task, status: cur, start_at: nowIso(), assignee: task.assignee || operator });
    await logStatus(tx, { docType: 'STOCKTAKE', docNo: stocktakeNo, from: task.status, to: cur, action: '开始盘点' });
  } else if (cur === 'ASSIGNED') {
    cur = assertTransition('STOCKTAKE', cur, 'START');
    await tx.put('stocktake_task', { ...task, status: cur, start_at: task.start_at || nowIso() });
    await logStatus(tx, { docType: 'STOCKTAKE', docNo: stocktakeNo, from: task.status, to: cur, action: '开始盘点' });
  }

  const lines = (await tx.getByIndex('stocktake_line', 'stocktake_no', stocktakeNo))
    .sort((a, b) => num(a.line_no) - num(b.line_no));
  const countMap = new Map((payload.counts || []).map(c => [num(c.line_no), c]));

  let counted = 0;
  let diffCount = 0;
  let gain = 0;
  let loss = 0;
  let totalBook = 0;
  let totalAbsDiff = 0;
  const majorLines = [];

  for (const line of lines) {
    const input = countMap.get(num(line.line_no));
    const countQty = input && input.count_qty !== '' && input.count_qty !== null && input.count_qty !== undefined
      ? num(input.count_qty)
      : num(line.count_qty);
    if (input || line.count_qty !== null) counted += 1;

    const book = num(line.book_qty);
    const diff = countQty - book;
    const rate = book > 0 ? Math.abs(diff) / book : (diff === 0 ? 0 : 1);
    const tol = THRESHOLDS.stocktakeTolerance[line.abc_class] ?? 0.01;
    let level = 'OK';
    if (diff !== 0) level = Math.abs(rate) <= tol ? 'MINOR' : 'MAJOR';

    if (diff !== 0) {
      diffCount += 1;
      if (diff > 0) gain += diff; else loss += Math.abs(diff);
      if (level === 'MAJOR') majorLines.push({ ...line, count_qty: countQty, diff_qty: diff, diff_rate: rate });
    }
    totalBook += book;
    totalAbsDiff += Math.abs(diff);

    await tx.put('stocktake_line', {
      ...line,
      count_qty: countQty,
      diff_qty: diff,
      diff_rate: rate,
      diff_level: level,
      count_at: nowIso(),
      counter: input?.counter || operator,
      remark: input?.remark || line.remark || '',
    });
  }

  const diffRateAll = totalBook ? totalAbsDiff / totalBook : 0;
  const to = assertTransition('STOCKTAKE', cur, 'SUBMIT');
  await tx.put('stocktake_task', {
    ...task,
    status: to,
    counted_count: counted,
    diff_count: diffCount,
    gain_qty: gain,
    loss_qty: loss,
    diff_rate: diffRateAll,
    finish_at: nowIso(),
  });
  await logStatus(tx, {
    docType: 'STOCKTAKE', docNo: stocktakeNo, from: cur, to,
    action: `提交实盘（差异 ${diffCount} 行 / 差异率 ${(diffRateAll * 100).toFixed(2)}%）`,
  });

  /* 重大差异自动开异常工单，进入闭环 */
  const tickets = [];
  for (const l of majorLines) {
    const t = await excel.raise(tx, {
      excType: 'STOCK_DIFF',
      docType: 'STOCKTAKE',
      docNo: stocktakeNo,
      docLineNo: l.line_no,
      skuCode: l.sku_code,
      batchNo: l.batch_no,
      locationCode: l.location_code,
      expectQty: l.book_qty,
      actualQty: l.count_qty,
      level: 'L2',
      description: `${l.sku_name} @ ${l.location_code} 盘点重大差异：账存 ${l.book_qty} → 实盘 ${l.count_qty}（差异 ${l.diff_qty > 0 ? '+' : ''}${l.diff_qty}，${l.abc_class} 类容差 ${(THRESHOLDS.stocktakeTolerance[l.abc_class] * 100).toFixed(1)}%）`,
      source: 'AUTO',
    });
    tickets.push(t.exception_no || t);
  }

  return {
    stocktake_no: stocktakeNo,
    status: to,
    counted_count: counted,
    diff_count: diffCount,
    gain_qty: gain,
    loss_qty: loss,
    diff_rate: diffRateAll,
    major_lines: majorLines.length,
    tickets,
  };
});

registerCommand('inventory.postStocktake', async ({ stocktake_no: stocktakeNo }, tx) => {
  const operator = operatorName();
  const task = await tx.get('stocktake_task', stocktakeNo);
  if (!task) throw new BizError(ERR.NOT_FOUND, `盘点单 ${stocktakeNo} 不存在`);
  if (task.status !== 'COUNTED') {
    throw new BizError(ERR.VALIDATION, `盘点单当前状态为「${task.status}」，只有已提交实盘的盘点单可以过账`);
  }

  /* 重大差异必须先在异常模块闭环 */
  const openTickets = (await tx.getAll('exception_ticket')).filter(
    t => t.doc_type === 'STOCKTAKE' && t.doc_no === stocktakeNo && t.status !== 'CLOSED',
  );
  if (openTickets.length) {
    throw new BizError(ERR.EXCEPTION_OPEN,
      `该盘点单还有 ${openTickets.length} 张异常工单未闭环（${openTickets.map(t => t.exception_no).join('、')}），请先到「异常处理执行」处理完再过账`);
  }

  const reviewed = assertTransition('STOCKTAKE', task.status, 'REVIEW');
  await tx.put('stocktake_task', { ...task, status: reviewed });
  await logStatus(tx, { docType: 'STOCKTAKE', docNo: stocktakeNo, from: 'COUNTED', to: reviewed, action: '差异审核通过' });

  const lines = (await tx.getByIndex('stocktake_line', 'stocktake_no', stocktakeNo))
    .sort((a, b) => num(a.line_no) - num(b.line_no));
  let posted = 0;
  for (const line of lines) {
    if (num(line.diff_qty) === 0) continue;
    await inv.applyStocktakeLine(tx, { line, operator, stocktakeNo });
    await tx.put('stocktake_line', { ...line, handle_type: 'POSTED' });
    posted += 1;
  }

  const adjusted = assertTransition('STOCKTAKE', reviewed, 'POST');
  await tx.put('stocktake_task', { ...task, status: adjusted, counted_count: task.counted_count, finish_at: nowIso() });
  await logStatus(tx, { docType: 'STOCKTAKE', docNo: stocktakeNo, from: reviewed, to: adjusted, action: `差异过账（${posted} 行）` });

  return { stocktake_no: stocktakeNo, status: adjusted, posted_lines: posted };
});

registerCommand('inventory.closeStocktake', async ({ stocktake_no: stocktakeNo }, tx) => {
  const task = await tx.get('stocktake_task', stocktakeNo);
  if (!task) throw new BizError(ERR.NOT_FOUND, `盘点单 ${stocktakeNo} 不存在`);
  const to = assertTransition('STOCKTAKE', task.status, 'CLOSE');
  await tx.put('stocktake_task', { ...task, status: to });
  await logStatus(tx, { docType: 'STOCKTAKE', docNo: stocktakeNo, from: task.status, to, action: '盘点点结关闭' });
  return { stocktake_no: stocktakeNo, status: to };
});

registerCommand('inventory.cancelStocktake', async ({ stocktake_no: stocktakeNo, reason }, tx) => {
  const task = await tx.get('stocktake_task', stocktakeNo);
  if (!task) throw new BizError(ERR.NOT_FOUND, `盘点单 ${stocktakeNo} 不存在`);
  const to = assertTransition('STOCKTAKE', task.status, 'CANCEL');
  await tx.put('stocktake_task', { ...task, status: to, remark: `${task.remark || ''} 取消：${reason || ''}`.trim() });
  await logStatus(tx, { docType: 'STOCKTAKE', docNo: stocktakeNo, from: task.status, to, action: '取消盘点', reason });
  return { stocktake_no: stocktakeNo, status: to };
});

/* ============================ 三、冻结 / 解冻 ============================ */

registerCommand('inventory.createFreeze', async (payload, tx) => {
  const operator = operatorName();
  const items = (payload.items || []).filter(i => i.sku_code && num(i.qty) > 0);
  if (!items.length) throw new BizError(ERR.VALIDATION, '至少需要一条有效冻结明细（SKU + 数量）');

  const created = [];
  for (const it of items) {
    const freezeNo = await docNo(tx, 'FREEZE');
    const lot = await findLot(tx, {
      sku_code: it.sku_code, batch_no: it.batch_no,
      location_code: it.location_code, stock_status: it.stock_status,
    });
    if (!lot) {
      throw new BizError(ERR.NOT_FOUND, `${it.location_code} 上不存在 ${it.sku_code} / 批次 ${it.batch_no} 的库存`);
    }
    if (num(lot.qty_available) < num(it.qty)) {
      throw new BizError(ERR.INSUFFICIENT_STOCK,
        `${it.location_code} 可冻结不足：可用 ${lot.qty_available}，本次冻结 ${it.qty}`);
    }
    const sku = await tx.get('sku', it.sku_code);

    await inv.freezeLot(tx, {
      sku: it.sku_code, batch: it.batch_no, loc: it.location_code,
      status: it.stock_status || 'GOOD', qty: num(it.qty),
      operator, freezeNo, reason: payload.reason,
    });

    const row = {
      freeze_no: freezeNo,
      scope_type: 'LOT',
      scope_value: `${it.sku_code}@${it.location_code}`,
      sku_code: it.sku_code,
      sku_name: sku ? sku.sku_name : it.sku_code,
      batch_no: it.batch_no,
      location_code: it.location_code,
      freeze_qty: num(it.qty),
      released_qty: 0,
      reason: payload.reason || '',
      doc_ref: payload.doc_ref || '',
      status: 'ACTIVE',
      operator,
      freeze_at: nowIso(),
      release_at: '',
      release_by: '',
    };
    await tx.put('stock_freeze', row);
    created.push(freezeNo);
    await logStatus(tx, { docType: 'FREEZE', docNo: freezeNo, from: '', to: 'ACTIVE', action: `冻结 ${it.qty} 件（${it.location_code}）` });
  }

  await log(tx, { module: 'inventory', action: 'FREEZE', target: created.join(','), detail: `冻结 ${created.length} 条，原因：${payload.reason || '未填'}` });
  return { freeze_nos: created, count: created.length };
});

registerCommand('inventory.releaseFreeze', async ({ freeze_no: freezeNo, qty }, tx) => {
  const operator = operatorName();
  const row = await tx.get('stock_freeze', freezeNo);
  if (!row) throw new BizError(ERR.NOT_FOUND, `冻结单 ${freezeNo} 不存在`);
  if (row.status !== 'ACTIVE') throw new BizError(ERR.VALIDATION, `冻结单 ${freezeNo} 已解冻`);

  const remain = num(row.freeze_qty) - num(row.released_qty);
  const releaseQty = qty ? Math.min(num(qty), remain) : remain;
  if (releaseQty <= 0) throw new BizError(ERR.VALIDATION, '可解冻数量为 0');

  await inv.unfreezeLot(tx, {
    sku: row.sku_code, batch: row.batch_no, loc: row.location_code,
    status: 'GOOD', qty: releaseQty, operator, freezeNo,
  });

  const releasedTotal = num(row.released_qty) + releaseQty;
  const status = releasedTotal >= num(row.freeze_qty) ? 'RELEASED' : 'ACTIVE';
  await tx.put('stock_freeze', {
    ...row,
    released_qty: releasedTotal,
    status,
    release_at: status === 'RELEASED' ? nowIso() : row.release_at,
    release_by: operator,
  });
  await logStatus(tx, {
    docType: 'FREEZE', docNo: freezeNo, from: row.status, to: status,
    action: status === 'RELEASED' ? `解冻 ${releaseQty} 件，冻结单已全部释放` : `部分解冻 ${releaseQty} 件`,
  });
  return { freeze_no: freezeNo, released_qty: releaseQty, status };
});

/* ============================ 四、库存调整 ============================ */

registerCommand('inventory.createAdjust', async (payload, tx) => {
  const operator = operatorName();
  const raw = (payload.lines || []).filter(l => l.sku_code && num(l.actual_qty) !== num(l.book_qty));
  if (!raw.length) throw new BizError(ERR.VALIDATION, '至少需要一行「实存 ≠ 账存」的有效调整明细');

  const adjustNo = await docNo(tx, 'ADJUST');
  const lines = [];
  let totalQty = 0;
  let amount = 0;

  for (let i = 0; i < raw.length; i += 1) {
    const r = raw[i];
    const sku = await tx.get('sku', r.sku_code);
    if (!sku) throw new BizError(ERR.NOT_FOUND, `第 ${i + 1} 行：SKU ${r.sku_code} 不存在`);
    const book = num(r.book_qty);
    const actual = num(r.actual_qty);
    const diff = actual - book;
    const unitCost = num(r.unit_cost || sku.unit_cost);
    totalQty += Math.abs(diff);
    amount += Math.abs(diff) * unitCost;
    lines.push({
      adjust_no: adjustNo,
      line_no: i + 1,
      sku_code: r.sku_code,
      sku_name: sku.sku_name,
      batch_no: r.batch_no,
      location_code: r.location_code,
      stock_status: r.stock_status || 'GOOD',
      book_qty: book,
      actual_qty: actual,
      diff_qty: diff,
      unit_cost: unitCost,
      amount: Math.abs(diff) * unitCost,
      reason: r.reason || payload.reason_code || '',
      remark: r.remark || '',
    });
  }

  const order = {
    adjust_no: adjustNo,
    adjust_type: payload.adjust_type || 'CORRECT',
    reason_code: payload.reason_code || '',
    line_count: lines.length,
    total_qty: totalQty,
    amount,
    status: 'DRAFT',
    applicant: operator,
    approver: '',
    apply_at: nowIso(),
    approve_at: '',
    execute_at: '',
    remark: payload.remark || '',
  };
  await tx.put('adjust_order', order);
  for (const l of lines) await tx.put('adjust_order_line', l);
  await logStatus(tx, { docType: 'ADJUST', docNo: adjustNo, from: '', to: 'DRAFT', action: `新建调整单（${lines.length} 行）` });
  return { adjust_no: adjustNo, line_count: lines.length, total_qty: totalQty, amount };
});

registerCommand('inventory.submitAdjust', async ({ adjust_no: adjustNo }, tx) => {
  const order = await tx.get('adjust_order', adjustNo);
  if (!order) throw new BizError(ERR.NOT_FOUND, `调整单 ${adjustNo} 不存在`);
  const to = assertTransition('ADJUST', order.status, 'SUBMIT');
  await tx.put('adjust_order', { ...order, status: to });
  await logStatus(tx, { docType: 'ADJUST', docNo: adjustNo, from: order.status, to, action: '提交审批' });
  return { adjust_no: adjustNo, status: to };
});

registerCommand('inventory.approveAdjust', async ({ adjust_no: adjustNo, approved, remark }, tx) => {
  const operator = operatorName();
  const order = await tx.get('adjust_order', adjustNo);
  if (!order) throw new BizError(ERR.NOT_FOUND, `调整单 ${adjustNo} 不存在`);
  const action = approved === false ? 'REJECT' : 'APPROVE';
  const to = assertTransition('ADJUST', order.status, action);
  await tx.put('adjust_order', {
    ...order, status: to, approver: operator, approve_at: nowIso(),
    remark: remark ? `${order.remark || ''} ${remark}`.trim() : order.remark,
  });
  await logStatus(tx, {
    docType: 'ADJUST', docNo: adjustNo, from: order.status, to,
    action: approved === false ? '审批驳回' : '审批通过', reason: remark || '',
  });
  return { adjust_no: adjustNo, status: to };
});

registerCommand('inventory.executeAdjust', async ({ adjust_no: adjustNo }, tx) => {
  const operator = operatorName();
  const order = await tx.get('adjust_order', adjustNo);
  if (!order) throw new BizError(ERR.NOT_FOUND, `调整单 ${adjustNo} 不存在`);
  if (order.status !== 'APPROVED') throw new BizError(ERR.VALIDATION, `调整单当前为「${order.status}」，需审批通过后才能执行`);

  const lines = (await tx.getByIndex('adjust_order_line', 'adjust_no', adjustNo))
    .sort((a, b) => num(a.line_no) - num(b.line_no));
  let posted = 0;
  for (const line of lines) {
    if (!num(line.diff_qty)) continue;
    await inv.adjustByLine(tx, { line, adjustType: order.adjust_type, operator, adjustNo });
    posted += 1;
  }

  const to = assertTransition('ADJUST', order.status, 'EXECUTE');
  await tx.put('adjust_order', { ...order, status: to, execute_at: nowIso() });
  await logStatus(tx, { docType: 'ADJUST', docNo: adjustNo, from: order.status, to, action: `执行调整（${posted} 行过账）` });
  return { adjust_no: adjustNo, status: to, posted_lines: posted };
});
