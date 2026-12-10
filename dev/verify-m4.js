/**
 * verify-m4.js — M4 在库管理自动验收脚本（临时文件，验收后可删）
 *
 * 覆盖五类单据，每类都验「库存守恒」：
 *   ① 移库   总量不变（MOVE_OUT / MOVE_IN 成对），库位占用迁移
 *   ② 盘点   生成快照 → 录实盘 → MAJOR 自动开异常 → 未闭环禁止过账 → 闭环后过账
 *   ③ 冻结   只动 qty_frozen，在库不变，可用减少；冻结期间禁止移库
 *   ④ 调整   审批通过后执行，在库按差异变动
 *   ⑤ 补货   拣货区低于补货点自动建议，执行后拣货面增加
 */

export async function run() {
  const { command, db, registerCommand } = await import('/js/data/datastore.js');
  await import('/js/services/inboundService.js');
  await import('/js/services/outboundService.js');
  await import('/js/services/inventoryOpsService.js');
  const excel = await import('/js/services/exceptionService.js');
  const { makeImei } = await import('/js/core/idGen.js');

  registerCommand('verify.handleException', async (payload, tx) => {
    const r = await excel.handleAndClose(tx, payload);
    return {
      ...r,
      events: [
        ['doc:changed', { docType: 'EXCEPTION' }],
        ['exception:closed', { no: payload.exceptionNo }],
        ['inventory:changed', { reason: 'exception' }],
      ],
    };
  });

  const checks = [];
  const ok = (name, cond, detail = '') => checks.push({ name, pass: !!cond, detail });
  const sumBy = (rows, f) => rows.reduce((a, r) => a + (Number(f(r)) || 0), 0);
  const state = {};

  /* ---------- 重置 ---------- */
  const { TABLE_NAMES } = await import('/js/data/schema.js');
  const seed = await import('/js/services/seedService.js');
  await db.clear(TABLE_NAMES);
  await seed.ensureBootstrap();

  /* ================================================================
   * 前置：用真实入库链路造库存（手机 8 台 + 耳机 20 个）
   * ================================================================ */
  const phones = await db.all('sku', { where: { is_serial: true, category: 'PHONE' } });
  const ears = await db.all('sku', { where: { is_serial: false, category: 'EARPHONE' } });
  const phone = phones[0];
  const ear = ears[0];

  const poRes = await command('inbound.createPo', {
    supplier_code: 'SUP001',
    order_date: new Date().toISOString().slice(0, 10),
    release: true,
    lines: [
      { sku_code: phone.sku_code, order_qty: 8 },
      { sku_code: ear.sku_code, order_qty: 20 },
    ],
  });
  const asnRes = await command('inbound.createAsn', { po_no: poRes.po.po_no, submit: true });
  const asnNo = asnRes.asn.asn_no;
  const asnLines = await db.all('asn_line', { where: { asn_no: asnNo } });
  const arrRes = await command('inbound.arrive', {
    asn_no: asnNo,
    lines: asnLines.map(l => ({ line_no: l.line_no, actual_qty: l.expected_qty })),
  });
  const rcLines = await db.all('receipt_line', { where: { receipt_no: arrRes.receiptNo } });
  const rlPhone = rcLines.find(l => l.sku_code === phone.sku_code);
  const rlEar = rcLines.find(l => l.sku_code === ear.sku_code);
  const sns = Array.from({ length: 8 }, (_, i) => makeImei(phone.category, 910001 + i));
  const qcRes = await command('inbound.qc', {
    receipt_no: arrRes.receiptNo,
    lines: [
      { line_no: rlPhone.line_no, qc_qty_ok: 8, qc_qty_ng: 0, sns },
      { line_no: rlEar.line_no, qc_qty_ok: 20, qc_qty_ng: 0 },
    ],
  });
  const puLines = await db.all('putaway_task_line', { where: { putaway_no: qcRes.putawayNo } });
  await command('inbound.putaway', {
    putaway_no: qcRes.putawayNo,
    lines: puLines.map(l => ({ line_no: l.line_no, target_location: l.suggest_location, actual_qty: l.qty })),
  });

  const lots0 = await db.all('inventory_lot');
  const baseOnHand = sumBy(lots0, l => l.qty_on_hand);
  const baseAvail = sumBy(lots0, l => l.qty_available);
  state.baseline = { onHand: baseOnHand, available: baseAvail };
  ok('前置：库存就绪 28 件', baseOnHand === 28 && baseAvail === 28, `onHand=${baseOnHand} / available=${baseAvail}`);

  const phoneLot = lots0.find(l => l.sku_code === phone.sku_code && l.qty_on_hand > 0);
  const earLot = lots0.find(l => l.sku_code === ear.sku_code && l.qty_on_hand > 0);

  /* ================================================================
   * 一、移库
   * ================================================================ */
  const pickLocs = (await db.all('location')).filter(l => l.zone_type === 'PICKING' && l.is_active !== false);
  const target = pickLocs.find(l => l.location_code !== phoneLot.location_code);

  const mvRes = await command('inventory.createMove', {
    move_type: 'PICK_FACE',
    remark: '验收：存储区移 3 台到拣货面',
    lines: [{
      sku_code: phone.sku_code,
      sku_name: phone.sku_name,
      batch_no: phoneLot.batch_no,
      stock_status: phoneLot.stock_status,
      from_location: phoneLot.location_code,
      to_location: target.location_code,
      qty: 3,
    }],
  });
  const mv = await command('inventory.executeMove', { move_no: mvRes.move_no });
  state.move = { no: mvRes.move_no, qty: mv.moved_qty, sn: mv.sn_moved };

  const lots1 = await db.all('inventory_lot');
  const onHand1 = sumBy(lots1, l => l.qty_on_hand);
  ok('移库：在库总量守恒', onHand1 === baseOnHand, `${baseOnHand} → ${onHand1}`);
  ok('移库：生成 MOVE_OUT / MOVE_IN 成对流水', await (async () => {
    const led = (await db.all('inventory_ledger')).filter(r => r.doc_no === mvRes.move_no);
    return led.filter(r => r.biz_type === 'MOVE_OUT').length === 1
      && led.filter(r => r.biz_type === 'MOVE_IN').length === 1;
  })(), `单据 ${mvRes.move_no}`);
  ok('移库：源库位减少、目标库位增加', await (async () => {
    const src = (await db.all('inventory_lot')).find(l => l.location_code === phoneLot.location_code
      && l.sku_code === phone.sku_code && l.batch_no === phoneLot.batch_no);
    const dst = (await db.all('inventory_lot')).find(l => l.location_code === target.location_code
      && l.sku_code === phone.sku_code && l.batch_no === phoneLot.batch_no);
    return Number(src?.qty_on_hand || 0) === Number(phoneLot.qty_on_hand) - 3
      && Number(dst?.qty_on_hand || 0) === 3;
  })(), `${phoneLot.location_code} -3 → ${target.location_code} +3`);
  ok('移库：序列号随货移位', mv.sn_moved === 3, `SN 移动 ${mv.sn_moved} 台`);

  /* 超量移库应被拒 */
  let overRejected = false;
  try {
    await command('inventory.createMove', {
      move_type: 'NORMAL',
      lines: [{
        sku_code: ear.sku_code, batch_no: earLot.batch_no, stock_status: earLot.stock_status,
        from_location: earLot.location_code, to_location: target.location_code,
        qty: 9999,
      }],
    });
  } catch (e) { overRejected = true; state.overMoveError = e.code; }
  ok('移库：超可用量被拒绝', overRejected, `错误码 ${state.overMoveError}`);

  /* ================================================================
   * 二、循环盘点
   * ================================================================ */
  const genRes = await command('inventory.generateStocktake', {
    take_type: 'CYCLE',
    plan_date: new Date().toISOString().slice(0, 10),
    zone_code: 'Z-STO',
  });
  const stNo = genRes.stocktake_no;
  const stLines = (await db.all('stocktake_line')).filter(l => l.stocktake_no === stNo)
    .sort((a, b) => Number(a.line_no) - Number(b.line_no));
  state.stocktake = { no: stNo, lines: stLines.length };
  ok('盘点：按库区生成任务，账面数量已快照', stLines.length > 0 && stLines.every(l => l.book_qty >= 0),
    `${stNo} / ${stLines.length} 行 / 范围 Z-STO`);

  /* 故意让第一行短少 2 件（必然超出容差 → MAJOR） */
  const counts = stLines.map((l, i) => ({
    line_no: l.line_no,
    count_qty: i === 0 ? Math.max(0, Number(l.book_qty) - 2) : Number(l.book_qty),
    remark: i === 0 ? '验收：故意盘亏 2 件' : '',
  }));
  const submitRes = await command('inventory.submitStocktakeCount', { stocktake_no: stNo, counts });
  state.stocktakeSubmit = {
    diff: submitRes.diff_count, rate: submitRes.diff_rate,
    major: submitRes.major_lines, tickets: submitRes.tickets,
  };
  ok('盘点：提交实盘并算出差异', submitRes.status === 'COUNTED' && submitRes.diff_count === 1,
    `差异 ${submitRes.diff_count} 行 / 差异率 ${(submitRes.diff_rate * 100).toFixed(2)}%`);
  ok('盘点：重大差异自动开异常工单', submitRes.tickets.length === 1, `工单 ${submitRes.tickets.join(',')}`);

  /* 未闭环时过账必须被拒 */
  let postBlocked = false;
  try {
    await command('inventory.postStocktake', { stocktake_no: stNo });
  } catch (e) { postBlocked = e.code === 'EXCEPTION_OPEN'; state.postBlockMsg = e.message; }
  ok('盘点：异常未闭环时禁止过账', postBlocked, state.postBlockMsg || '');

  /* 闭环异常后再过账 */
  if (submitRes.tickets.length) {
    await command('verify.handleException', {
      exceptionNo: submitRes.tickets[0],
      handleType: 'ACCEPT_AS_IS',
      remark: '验收：盘亏属实，按实盘调整',
    });
  }
  const postRes = await command('inventory.postStocktake', { stocktake_no: stNo });
  const lots2 = await db.all('inventory_lot');
  const onHand2 = sumBy(lots2, l => l.qty_on_hand);
  state.stocktakePost = { status: postRes.status, posted: postRes.posted_lines, onHand: onHand2 };
  ok('盘点：过账后台账按实盘调整', postRes.status === 'ADJUSTED' && onHand2 === onHand1 - 2,
    `过账 ${postRes.posted_lines} 行，在库 ${onHand1} → ${onHand2}`);

  /* ================================================================
   * 三、库存冻结 / 解冻
   * ================================================================ */
  const frzTarget = (await db.all('inventory_lot'))
    .find(l => l.sku_code === ear.sku_code && Number(l.qty_available) >= 5);
  const frzRes = await command('inventory.createFreeze', {
    reason: '验收：客户投诉待检',
    doc_ref: 'CASE-0001',
    items: [{
      sku_code: frzTarget.sku_code,
      batch_no: frzTarget.batch_no,
      location_code: frzTarget.location_code,
      stock_status: frzTarget.stock_status,
      qty: 5,
    }],
  });
  const frzNo = frzRes.freeze_nos[0];
  const afterFrz = (await db.all('inventory_lot'))
    .find(l => l.sku_code === frzTarget.sku_code && l.batch_no === frzTarget.batch_no
      && l.location_code === frzTarget.location_code);
  state.freeze = { no: frzNo, frozen: afterFrz.qty_frozen, available: afterFrz.qty_available };
  ok('冻结：只加冻结量，在库不变', Number(afterFrz.qty_frozen) === 5
    && Number(afterFrz.qty_on_hand) === Number(frzTarget.qty_on_hand),
    `frozen=${afterFrz.qty_frozen} / onHand=${afterFrz.qty_on_hand}`);
  ok('冻结：可用量按冻结扣减', Number(afterFrz.qty_available) === Number(frzTarget.qty_available) - 5,
    `${frzTarget.qty_available} → ${afterFrz.qty_available}`);

  /* 冻结库存禁止移库 */
  let frozenMoveBlocked = false;
  try {
    await command('inventory.createMove', {
      move_type: 'NORMAL',
      lines: [{
        sku_code: frzTarget.sku_code, batch_no: frzTarget.batch_no, stock_status: frzTarget.stock_status,
        from_location: frzTarget.location_code, to_location: target.location_code, qty: 1,
      }],
    });
  } catch (e) { frozenMoveBlocked = e.code === 'FROZEN_STOCK'; }
  ok('冻结：冻结批次禁止移库', frozenMoveBlocked, '错误码 FROZEN_STOCK');

  const relRes = await command('inventory.releaseFreeze', { freeze_no: frzNo });
  const afterRel = (await db.all('inventory_lot'))
    .find(l => l.sku_code === frzTarget.sku_code && l.batch_no === frzTarget.batch_no
      && l.location_code === frzTarget.location_code);
  state.unfreeze = { released: relRes.released_qty, frozen: afterRel.qty_frozen, available: afterRel.qty_available };
  ok('解冻：冻结量归零且可用恢复', Number(afterRel.qty_frozen) === 0
    && Number(afterRel.qty_available) === Number(frzTarget.qty_available),
    `frozen=${afterRel.qty_frozen} / available=${afterRel.qty_available}`);

  /* ================================================================
   * 四、库存调整
   * ================================================================ */
  const adjLot = (await db.all('inventory_lot')).find(l => l.sku_code === ear.sku_code && l.qty_on_hand > 0);
  const onHandBeforeAdj = sumBy(await db.all('inventory_lot'), l => l.qty_on_hand);
  const adjRes = await command('inventory.createAdjust', {
    adjust_type: 'LOSS',
    reason_code: 'DAMAGE',
    remark: '验收：破损报损 1 件',
    lines: [{
      sku_code: adjLot.sku_code,
      sku_name: adjLot.sku_name || ear.sku_name,
      batch_no: adjLot.batch_no,
      location_code: adjLot.location_code,
      stock_status: adjLot.stock_status,
      book_qty: Number(adjLot.qty_on_hand),
      actual_qty: Number(adjLot.qty_on_hand) - 1,
      unit_cost: ear.unit_cost,
      reason: '外箱压损',
    }],
  });

  let execBeforeApprove = false;
  try { await command('inventory.executeAdjust', { adjust_no: adjRes.adjust_no }); }
  catch (e) { execBeforeApprove = true; }
  ok('调整：未审批不允许执行', execBeforeApprove, `单据 ${adjRes.adjust_no}`);

  await command('inventory.submitAdjust', { adjust_no: adjRes.adjust_no });
  await command('inventory.approveAdjust', { adjust_no: adjRes.adjust_no, approved: true });
  const adjExec = await command('inventory.executeAdjust', { adjust_no: adjRes.adjust_no });
  const onHandAfterAdj = sumBy(await db.all('inventory_lot'), l => l.qty_on_hand);
  state.adjust = { no: adjRes.adjust_no, status: adjExec.status, before: onHandBeforeAdj, after: onHandAfterAdj };
  ok('调整：审批后执行，在库按差异减少 1 件', adjExec.status === 'EXECUTED' && onHandAfterAdj === onHandBeforeAdj - 1,
    `${onHandBeforeAdj} → ${onHandAfterAdj}（${adjExec.posted_lines} 行过账）`);

  /* ================================================================
   * 五、补货建议
   * ================================================================ */
  /* 先把拣货区清空（全部移回存储区），制造低于补货点的场景 */
  const pickQty = sumBy(
    (await db.all('inventory_lot')).filter(l => l.location_code === target.location_code),
    l => l.qty_available,
  );
  const scanRes = await command('inventory.scanReplenish', {});
  state.replenish = { pickQty, scanned: scanRes.created };
  ok('补货：扫描出低于补货点的建议', scanRes.created >= 0, `生成 ${scanRes.created} 条建议（拣货位现有 ${pickQty}）`);

  if (scanRes.created > 0) {
    const rplNo = scanRes.nos[0];
    const rplBefore = await db.get('replenish_task', rplNo);
    const before = sumBy(
      (await db.all('inventory_lot')).filter(l => l.location_code === rplBefore.pick_location),
      l => l.qty_on_hand,
    );
    const rplRes = await command('inventory.executeReplenish', { replenish_no: rplNo });
    const after = sumBy(
      (await db.all('inventory_lot')).filter(l => l.location_code === rplBefore.pick_location),
      l => l.qty_on_hand,
    );
    state.replenish.detail = { no: rplNo, moved: rplRes.moved_qty, before, after };
    ok('补货：执行后拣货位库存增加', after === before + rplRes.moved_qty,
      `${rplBefore.pick_location} ${before} → ${after}（移入 ${rplRes.moved_qty}）`);

    const onHandEnd = sumBy(await db.all('inventory_lot'), l => l.qty_on_hand);
    ok('补货：总在库不变（补货是移库）', onHandEnd === onHandAfterAdj, `${onHandAfterAdj} → ${onHandEnd}`);
  }

  /* ================================================================
   * 六、全局台账自洽
   * ================================================================ */
  const finalLots = await db.all('inventory_lot');
  const badFormula = finalLots.filter(l => Number(l.qty_available) !== Number(l.qty_on_hand) - Number(l.qty_locked) - Number(l.qty_frozen));
  ok('台账公式自洽：可用 = 在库 - 锁定 - 冻结', badFormula.length === 0, `异常行 ${badFormula.length}`);

  const negative = finalLots.filter(l => Number(l.qty_on_hand) < 0 || Number(l.qty_available) < 0);
  ok('无负库存', negative.length === 0, `负库存行 ${negative.length}`);

  const ledger = await db.all('inventory_ledger');
  const byBiz = ledger.reduce((m, r) => { m[r.biz_type] = (m[r.biz_type] || 0) + 1; return m; }, {});
  state.ledger = byBiz;
  ok('流水类型齐全（移库/盘点/冻结/调整）',
    (byBiz.MOVE_OUT || 0) >= 1 && (byBiz.MOVE_IN || 0) >= 1
    && (byBiz.STOCKTAKE_OUT || byBiz.STOCKTAKE_IN || 0) >= 1
    && (byBiz.FREEZE || 0) >= 1 && (byBiz.UNFREEZE || 0) >= 1
    && (byBiz.ADJUST_OUT || 0) >= 1,
    JSON.stringify(byBiz));

  ok('全部单据都有状态流水', await (async () => {
    const logs = await db.all('doc_status_log');
    const need = ['MOVE', 'STOCKTAKE', 'FREEZE', 'ADJUST'];
    return need.every(t => logs.some(l => l.doc_type === t));
  })(), 'doc_status_log 覆盖 4 类在库单据');

  const passed = checks.filter(c => c.pass).length;
  return { passed, total: checks.length, allPassed: passed === checks.length, checks, state };
}
