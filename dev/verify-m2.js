/**
 * verify-m2.js — M2 入库主链路自动验收脚本（临时文件，验收后可删）
 *
 * 在浏览器页面上下文（已登录 U001）里直接驱动业务命令，模拟真实作业：
 *   采购订单 → ASN 预约 → 到货登记(故意差异 16.7%) → 自动异常+挂起
 *   → 异常处理(按实收上架) → 自动放行 → 质检(含 IMEI 采集 + 1 件不良)
 *   → 上架确认 → 校验库存台账 / 流水 / 库位占用
 */

export async function run() {
  const { command, db, registerCommand } = await import('/js/data/datastore.js');
  await import('/js/services/inboundService.js');
  const excel = await import('/js/services/exceptionService.js');
  const { makeImei } = await import('/js/core/idGen.js');

  // 临时注册异常处理命令（正式命令在 M5 补齐）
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
  const state = {};

  /* ---------- 重置数据（保证脚本可重复执行） ---------- */
  const { TABLE_NAMES } = await import('/js/data/schema.js');
  const seed = await import('/js/services/seedService.js');
  await db.clear(TABLE_NAMES);
  await seed.ensureBootstrap();

  /* ---------- 0. 准备 SKU ---------- */
  const phones = await db.all('sku', { where: { is_serial: true, category: 'PHONE' } });
  const others = await db.all('sku', { where: { is_serial: false, category: 'EARPHONE' } });
  if (!phones.length || !others.length) throw new Error('缺少演示 SKU，请先初始化数据');
  const phone = phones[0];
  const ear = others[0];
  state.sku = { phone: phone.sku_code, earphone: ear.sku_code };

  /* ---------- 1. 采购订单 ---------- */
  const poRes = await command('inbound.createPo', {
    supplier_code: 'SUP001',
    order_date: new Date().toISOString().slice(0, 10),
    expected_arrival_date: new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10),
    buyer: '验证脚本',
    release: true,
    lines: [
      { sku_code: phone.sku_code, order_qty: 6 },
      { sku_code: ear.sku_code, order_qty: 20 },
    ],
  });
  const po = poRes.po;
  state.po = { no: po.po_no, status: po.status, total: po.total_qty };
  ok('PO 创建并下达', po.status === 'RELEASED' && po.total_qty === 26, `${po.po_no} / ${po.status} / ${po.total_qty}件`);

  const invAfterPo = await db.count('inventory_lot');
  ok('PO 不产生库存', invAfterPo === 0, `inventory_lot 行数=${invAfterPo}`);

  /* ---------- 2. ASN ---------- */
  const asnRes = await command('inbound.createAsn', { po_no: po.po_no, submit: true });
  const asn = asnRes.asn;
  state.asn = { no: asn.asn_no, status: asn.status, staging: asn.staging_location, qty: asn.total_qty };
  ok('ASN 提交并预分配暂存位', asn.status === 'SUBMITTED' && !!asn.staging_location,
    `${asn.asn_no} / ${asn.status} / 暂存位=${asn.staging_location}`);

  /* ---------- 3. 到货登记（手机行 6 → 5，差异 16.7%） ---------- */
  const asnLines = await db.all('asn_line', { where: { asn_no: asn.asn_no } });
  const phoneLine = asnLines.find(l => l.sku_code === phone.sku_code);
  const earLine = asnLines.find(l => l.sku_code === ear.sku_code);

  const arrRes = await command('inbound.arrive', {
    asn_no: asn.asn_no,
    lines: [
      { line_no: phoneLine.line_no, actual_qty: 5 },
      { line_no: earLine.line_no, actual_qty: 20 },
    ],
  });
  state.arrival = { receipt: arrRes.receiptNo, diffRate: arrRes.diffRate, exCount: arrRes.exceptionCount };
  ok('到货差异触发异常', arrRes.exceptionCount === 1, `差异率=${(arrRes.diffRate * 100).toFixed(1)}% / 异常=${arrRes.exceptionCount}`);

  const receiptAfterArrive = await db.get('receipt', arrRes.receiptNo);
  const asnAfterArrive = await db.get('asn', asn.asn_no);
  ok('收货单挂起 + ASN 挂起',
    receiptAfterArrive.status === 'SUSPENDED' && asnAfterArrive.status === 'EXCEPTION_HOLD',
    `receipt=${receiptAfterArrive.status} / asn=${asnAfterArrive.status}`);

  const putawayTasks1 = await db.all('putaway_task', { where: { receipt_no: arrRes.receiptNo } });
  ok('挂起时不上架任务', putawayTasks1.length === 0, `putaway_task=${putawayTasks1.length}`);

  // 暂存位应已有待上架库存
  const stagingLots1 = (await db.all('inventory_lot')).filter(l => l.location_code === asn.staging_location);
  ok('货物进入收货暂存位（待上架状态）',
    stagingLots1.every(l => l.stock_status === 'PENDING_PUTAWAY') && stagingLots1.length === 2,
    stagingLots1.map(l => `${l.sku_code}:${l.qty_on_hand}/${l.stock_status}`).join(' , '));

  /* ---------- 4. 异常处理：按实收上架 ---------- */
  const excRes = await command('verify.handleException', {
    exceptionNo: arrRes.exceptions[0],
    handleType: 'ACCEPT_AS_IS',
    remark: '供应商确认短装 1 台，按实收结案',
  });
  ok('异常工单闭环', excRes.ticket.status === 'CLOSED', `${excRes.ticket.exception_no} → ${excRes.ticket.status}`);
  ok('异常闭环后单据自动放行', (excRes.unlocked || []).length === 2,
    (excRes.unlocked || []).map(u => `${u.docType} ${u.from}→${u.to}`).join(' , ') || '未放行');

  const receiptAfterExc = await db.get('receipt', arrRes.receiptNo);
  const asnAfterExc = await db.get('asn', asn.asn_no);
  state.afterException = { receipt: receiptAfterExc.status, asn: asnAfterExc.status };
  ok('收货单恢复可质检', ['IN_QC', 'CREATED'].includes(receiptAfterExc.status), `receipt=${receiptAfterExc.status}`);
  ok('ASN 解除挂起', asnAfterExc.status !== 'EXCEPTION_HOLD', `asn=${asnAfterExc.status}`);

  /* ---------- 5. 质检（手机 OK 5 台采集 IMEI；耳机 19 合格 1 不良） ---------- */
  const receiptLines = await db.all('receipt_line', { where: { receipt_no: arrRes.receiptNo } });
  const rlPhone = receiptLines.find(l => l.sku_code === phone.sku_code);
  const rlEar = receiptLines.find(l => l.sku_code === ear.sku_code);
  const sns = Array.from({ length: 5 }, (_, i) => makeImei(phone.category, 900001 + i));

  const qcRes = await command('inbound.qc', {
    receipt_no: arrRes.receiptNo,
    lines: [
      { line_no: rlPhone.line_no, qc_qty_ok: 5, qc_qty_ng: 0, sns },
      { line_no: rlEar.line_no, qc_qty_ok: 19, qc_qty_ng: 1, qc_reason: '外壳划痕' },
    ],
  });
  state.qc = { putaway: qcRes.putawayNo, snErrors: qcRes.snErrors };
  ok('质检生成上架任务', !!qcRes.putawayNo, `putaway=${qcRes.putawayNo}`);
  ok('IMEI 无校验错误', (qcRes.snErrors || []).length === 0, JSON.stringify(qcRes.snErrors || []));

  const snRows = await db.getMany('serial_number', sns);
  ok('IMEI 写入序列号台账', snRows.filter(Boolean).length === 5,
    `写入 ${snRows.filter(Boolean).length}/5，首条状态=${snRows[0] && snRows[0].sn_status}`);

  const lotsAfterQc = await db.all('inventory_lot');
  const stagingAfterQc = lotsAfterQc.filter(l => l.location_code === asn.staging_location);
  const good = stagingAfterQc.filter(l => l.stock_status === 'GOOD');
  const damaged = stagingAfterQc.filter(l => l.stock_status === 'DAMAGED');
  ok('合格品转 GOOD / 不合格转 DAMAGED',
    good.reduce((a, l) => a + l.qty_on_hand, 0) === 24 && damaged.reduce((a, l) => a + l.qty_on_hand, 0) === 1,
    `GOOD=${good.reduce((a, l) => a + l.qty_on_hand, 0)} / DAMAGED=${damaged.reduce((a, l) => a + l.qty_on_hand, 0)}`);

  const putawayLines = await db.all('putaway_task_line', { where: { putaway_no: qcRes.putawayNo } });
  ok('上架任务已推荐库位且不重复', putawayLines.length === 2 && putawayLines.every(l => !!l.suggest_location) && new Set(putawayLines.map(l => l.suggest_location)).size === 2,
    putawayLines.map(l => `${l.sku_code}→${l.suggest_location}`).join(' , '));

  /* ---------- 6. 上架确认 ---------- */
  const putRes = await command('inbound.putaway', {
    putaway_no: qcRes.putawayNo,
    lines: putawayLines.map(l => ({
      line_no: l.line_no, target_location: l.suggest_location, actual_qty: l.qty,
    })),
  });
  state.putaway = { done: putRes.doneQty, taskStatus: putRes.task.status };
  ok('上架完成', putRes.task.status === 'COMPLETED' && putRes.doneQty === 24,
    `done=${putRes.doneQty} / status=${putRes.task.status}`);

  const lotsFinal = await db.all('inventory_lot');
  const inStaging = lotsFinal.filter(l => l.location_code === asn.staging_location);
  const inStorage = lotsFinal.filter(l => l.zone_code === 'Z-STO' && l.qty_on_hand > 0);
  ok('存储区已有良品库存', inStorage.reduce((a, l) => a + l.qty_on_hand, 0) === 24,
    inStorage.map(l => `${l.location_code}:${l.sku_code}:${l.qty_on_hand}`).join(' , '));
  ok('暂存位仅剩不良品', inStaging.filter(l => l.stock_status === 'GOOD').length === 0,
    inStaging.map(l => `${l.sku_code}:${l.qty_on_hand}/${l.stock_status}`).join(' , ') || '空');

  /* ---------- 7. 台账 / 流水 / 锁定守恒 ---------- */
  const ledger = await db.all('inventory_ledger');
  const byBiz = ledger.reduce((m, r) => { m[r.biz_type] = (m[r.biz_type] || 0) + 1; return m; }, {});
  ok('库存流水已生成', ledger.length > 0, JSON.stringify(byBiz));
  ok('上架流水 4 条（2 行 × 出+入）', (byBiz.PUTAWAY || 0) === 4, `PUTAWAY=${byBiz.PUTAWAY}`);

  const badLot = lotsFinal.find(l => l.qty_available !== l.qty_on_hand - l.qty_locked - l.qty_frozen);
  ok('可用量公式自洽', !badLot, badLot ? JSON.stringify(badLot) : '全部一致');

  const receipts = await db.get('receipt', arrRes.receiptNo);
  const poFinal = await db.get('purchase_order', po.po_no);
  state.final = { receipt: receipts.status, po: poFinal.status, poReceived: poFinal.received_qty, poPutaway: poFinal.putaway_qty };
  ok('收货单状态推进', ['COMPLETED', 'PUTAWAY_PARTIAL', 'PUTAWAY_PENDING'].includes(receipts.status), `receipt=${receipts.status}`);
  ok('采购订单回写数量', poFinal.received_qty === 25 && poFinal.putaway_qty === 24,
    `received=${poFinal.received_qty} / putaway=${poFinal.putaway_qty} / status=${poFinal.status}`);

  const excs = await db.all('exception_ticket', { where: { doc_no: arrRes.receiptNo } });
  ok('质检不良也自动开异常', excs.length === 2,
    excs.map(e => `${e.exc_type}:${e.status}`).join(' , '));

  return {
    allPassed: checks.every(c => c.pass),
    passed: checks.filter(c => c.pass).length,
    total: checks.length,
    checks,
    state,
  };
}
