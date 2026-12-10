/**
 * verify-m6.js — M6 查询统计自动验收（临时脚本，验收后可删）
 *
 * 查询页本身只是"筛选 + 聚合"，最容易出的问题是：
 *   ① 下钻查不到主表（明细成了孤儿行）
 *   ② 枚举码翻不出中文（页面显示成 PICK_DIFF / QC_TRANSFER）
 *   ③ 聚合口径与明细对不上（页脚合计 ≠ 行明细合计）
 *   ④ 关联字段指到不存在的单据
 * 所以这里不做 UI 断言，而是直接拿种子数据校验这些"查询前提"。
 */

export async function run() {
  const { db } = await import('/js/data/datastore.js');
  const { BIZ_TYPES } = await import('/js/core/enums.js');
  const checks = [];
  const ok = (name, cond, detail = '') => checks.push({ name, pass: !!cond, detail });
  const num = v => Number(v) || 0;

  /* ---------- 造一份完整演示数据 ---------- */
  const demo = await import('/js/services/demoDataService.js?t=' + Date.now());
  const seeded = await demo.generateDemo({ orders: 10 });
  const s = seeded.summary;
  ok('演示数据：主链路 + 在库作业全部产出', s.ledger > 30 && s.pickings >= 5 && s.checks >= 3,
    `流水 ${s.ledger} 条 / 拣货 ${s.pickings} 张 / 复核 ${s.checks} 张 / 盘点 ${s.stocktakeNo}`);

  const [pickings, pickLines, checks_, moves, moveLines, reps, tickets, led, sns, snEvents, orders, locs] = await Promise.all([
    db.all('picking_task'), db.all('picking_task_line'), db.all('check_pack'),
    db.all('move_order'), db.all('move_order_line'), db.all('replenish_task'),
    db.all('exception_ticket'), db.all('inventory_ledger'), db.all('serial_number'),
    db.all('serial_event'), db.all('sales_order'), db.all('location'),
  ]);

  /* ================================================================
   * 一、主表 ↔ 明细：不允许孤儿行（否则下钻是空表）
   * ================================================================ */
  const pickingNos = new Set(pickings.map(p => p.picking_no));
  const orphanPick = pickLines.filter(l => !pickingNos.has(l.picking_no));
  ok('拣货查询：明细都能找到主任务', orphanPick.length === 0, `孤儿行 ${orphanPick.length}`);

  const moveNos = new Set(moves.map(m => m.move_no));
  const orphanMove = moveLines.filter(l => !moveNos.has(l.move_no));
  ok('移库查询：明细都能找到移库单', orphanMove.length === 0, `孤儿行 ${orphanMove.length}`);

  /* ================================================================
   * 二、聚合口径：页脚合计 = 行明细合计
   * ================================================================ */
  const agg = new Map();
  for (const l of pickLines) {
    const a = agg.get(l.picking_no) || { req: 0, act: 0, orders: new Set() };
    a.req += num(l.require_qty); a.act += num(l.actual_qty); a.orders.add(l.order_no);
    agg.set(l.picking_no, a);
  }
  let aggBad = 0;
  for (const p of pickings) {
    const a = agg.get(p.picking_no);
    if (!a) continue;
    if (num(p.picked_qty) !== a.act) aggBad += 1;
  }
  ok('拣货查询：任务头已拣量 = 行实拣合计', aggBad === 0, `不一致 ${aggBad} 张`);

  const moveAggBad = moveLines.filter(l => num(l.actual_qty) > num(l.qty)).length;
  ok('移库查询：行实移量不超过计划量', moveAggBad === 0, `超移 ${moveAggBad} 行`);

  const repBad = reps.filter(r => r.status === 'DONE' && num(r.actual_qty) > num(r.suggest_qty)).length;
  ok('补货查询：实补量不超过建议量', repBad === 0, `超补 ${repBad} 条`);

  const chkBad = checks_.filter(c => num(c.diff_qty) !== num(c.checked_qty) - num(c.expected_qty)).length;
  ok('复核查询：差异 = 实复核 − 应复核', chkBad === 0, `不一致 ${chkBad} 条`);

  /* ================================================================
   * 三、枚举翻译：不能出现"只有机器码"的行
   * ================================================================ */
  const badBiz = led.filter(r => !BIZ_TYPES[r.biz_type]);
  ok('流水报表：异动类型全部可翻译成中文', badBiz.length === 0,
    badBiz.length ? `未知类型 ${[...new Set(badBiz.map(r => r.biz_type))].join(',')}` : `${led.length} 条流水类型齐全`);

  const SN_EVENTS = ['INBOUND', 'PUTAWAY', 'MOVE', 'PICK', 'CHECK', 'SHIP', 'ALLOCATED', 'RETURNED', 'SCRAPPED'];
  const badEvent = snEvents.filter(e => !SN_EVENTS.includes(e.event_type));
  ok('序列号追溯：轨迹事件类型全部可翻译', badEvent.length === 0,
    badEvent.length ? `未知事件 ${[...new Set(badEvent.map(e => e.event_type))].join(',')}` : `${snEvents.length} 条轨迹`);

  /* ================================================================
   * 四、关联完整性：单据号必须真的存在
   * ================================================================ */
  const orderNos = new Set(orders.map(o => o.order_no));
  const badChkOrder = checks_.filter(c => !orderNos.has(c.order_no));
  ok('复核查询：订单号都能关联到出库订单', badChkOrder.length === 0, `失联 ${badChkOrder.length} 条`);

  const locCodes = new Set(locs.map(l => l.location_code));
  const badRepLoc = reps.filter(r => r.pick_location && !locCodes.has(r.pick_location));
  ok('补货查询：拣货位都是有效库位', badRepLoc.length === 0, `无效库位 ${badRepLoc.length} 条`);

  const DOC_FIELD = {
    SO: ['sales_order', 'order_no'], PICKING: ['picking_task', 'picking_no'],
    RECEIPT: ['receipt', 'receipt_no'], PUTAWAY: ['putaway_task', 'putaway_no'],
    STOCKTAKE: ['stocktake_task', 'stocktake_no'], MOVE: ['move_order', 'move_no'],
    ADJUST: ['adjust_order', 'adjust_no'], ASN: ['asn', 'asn_no'],
  };
  const docSets = new Map();
  for (const [docType, [table, field]] of Object.entries(DOC_FIELD)) {
    const rows = await db.all(table);
    docSets.set(docType, new Set(rows.map(r => r[field])));
  }
  const badTicketDoc = tickets.filter(t => t.doc_no && docSets.has(t.doc_type)
    && !docSets.get(t.doc_type).has(t.doc_no));
  ok('异常查询：关联单据都能回溯到原单', badTicketDoc.length === 0,
    badTicketDoc.length ? badTicketDoc.slice(0, 3).map(t => `${t.exception_no}→${t.doc_no}`).join(',') : `${tickets.length} 张工单`);

  /* ================================================================
   * 五、序列号追溯：已发运必须闭环
   * ================================================================ */
  const shipped = sns.filter(s => s.sn_status === 'SHIPPED');
  const badShipped = shipped.filter(s => !s.shipment_no || !s.outbound_at);
  ok('序列号追溯：已出库都有发运单与出库时间', badShipped.length === 0,
    `已出库 ${shipped.length} 台，缺信息 ${badShipped.length} 台`);

  const noEvent = sns.filter(s => !snEvents.some(e => e.sn === s.sn));
  ok('序列号追溯：每台序列号至少 1 条轨迹', noEvent.length === 0, `无轨迹 ${noEvent.length} 台`);

  /* ================================================================
   * 六、KPI 口径：能算出来，且与逐单重算一致
   * ================================================================ */
  const kpi = await import('/js/services/kpiService.js');
  const metrics = await kpi.computeMetrics();
  const nullOnes = Object.values(metrics).filter(m => m.value === null).map(m => m.name);
  ok('KPI 看板：8 项指标均有数据支撑', nullOnes.length === 0,
    nullOnes.length ? `无值：${nullOnes.join('、')}` : Object.values(metrics).map(m => `${m.key}=${m.value}`).join(' '));

  const stLines = await db.all('stocktake_line');
  let within = 0;
  for (const l of stLines) {
    const tol = (l.abc_class === 'A' ? 0 : l.abc_class === 'B' ? 0.01 : 0.02);
    const rate = num(l.book_qty) ? Math.abs(num(l.diff_qty)) / num(l.book_qty) : (num(l.diff_qty) ? 1 : 0);
    if (rate <= tol) within += 1;
  }
  const expectAcc = stLines.length ? within / stLines.length : 0;
  ok('KPI 口径：库存准确率与逐行重算一致',
    Math.abs(num(metrics.stock_accuracy.value) - expectAcc) < 1e-9,
    `看板 ${(num(metrics.stock_accuracy.value) * 100).toFixed(1)}% vs 重算 ${(expectAcc * 100).toFixed(1)}%`);

  const closed = tickets.filter(t => t.status === 'CLOSED');
  const avgMin = closed.length ? closed.reduce((a, t) => a + num(t.duration_min), 0) / closed.length : 0;
  ok('KPI 口径：异常平均处理时长与逐单重算一致',
    Math.abs(num(metrics.exc_avg_hours.value) - avgMin / 60) < 0.11,
    `看板 ${num(metrics.exc_avg_hours.value)}h vs 重算 ${(avgMin / 60).toFixed(2)}h`);

  /* ================================================================
   * 七、对账自检本身：5 条不变式在干净数据上必须全绿
   * ================================================================ */
  const lots = await db.all('inventory_lot');
  const sumByLot = new Map();
  for (const r of led) {
    const k = `${r.sku_code}|${r.batch_no}|${r.location_code}|${r.stock_status}`;
    sumByLot.set(k, (sumByLot.get(k) || 0) + num(r.qty_change));
  }
  const rollBad = lots.filter(l => {
    const k = `${l.sku_code}|${l.batch_no}|${l.location_code}|${l.stock_status}`;
    return (sumByLot.get(k) || 0) !== num(l.qty_on_hand);
  });
  ok('对账自检：流水可正向还原每个批次结存', rollBad.length === 0, `不一致 ${rollBad.length} 个批次`);

  const formBad = lots.filter(l => num(l.qty_available) !== num(l.qty_on_hand) - num(l.qty_locked) - num(l.qty_frozen));
  ok('对账自检：可用量 = 在库 − 锁定 − 冻结', formBad.length === 0, `不一致 ${formBad.length} 个批次`);

  /* ================================================================
   * 八、日志：状态流转可做字段级对比
   * ================================================================ */
  const ologs = await db.all('operation_log');
  const diffable = ologs.filter(l => l.before && l.after);
  let parsed = 0;
  for (const l of diffable) {
    try { JSON.parse(l.before); JSON.parse(l.after); parsed += 1; } catch { /* ignore */ }
  }
  ok('操作日志：状态流转日志带可解析的 before/after',
    diffable.length > 0 && parsed === diffable.length,
    `${diffable.length} 条可对比，解析成功 ${parsed} 条`);

  const failed = checks.filter(c => !c.pass);
  return {
    passed: checks.length - failed.length,
    total: checks.length,
    checks,
    fails: failed,
  };
}
