/**
 * verify-m5.js — M5 异常工单闭环与预警自动验收
 *
 * 链路：
 *   出库短拣 → 系统自动开单 + 锁单
 *   → 人工登记一张异常单（验证人工池）
 *   → 领取 → 处理（按实发）→ 自动放行关联订单
 *   → 库存预警扫描（低库存 / 库位 / 超时 / 呆滞）+ 幂等性
 */

export async function run() {
  const { command, db } = await import('/js/data/datastore.js');
  await import('/js/services/inboundService.js');
  await import('/js/services/outboundService.js');
  await import('/js/services/inventoryOpsService.js');
  await import('/js/services/exceptionCommands.js');
  await import('/js/services/alertService.js');
  const { makeImei } = await import('/js/core/idGen.js');

  const checks = [];
  const ok = (name, cond, detail = '') => checks.push({ name, pass: !!cond, detail });
  const sumBy = (rows, f) => rows.reduce((a, r) => a + (Number(f(r)) || 0), 0);
  const state = {};

  /* ---------- 重置 ---------- */
  const { TABLE_NAMES } = await import('/js/data/schema.js');
  const seed = await import('/js/services/seedService.js');
  await db.clear(TABLE_NAMES);
  await seed.ensureBootstrap();

  /* ---------- 造库存 ---------- */
  const phones = await db.all('sku', { where: { is_serial: true, category: 'PHONE' } });
  const ears = await db.all('sku', { where: { is_serial: false, category: 'EARPHONE' } });
  const phone = phones[0];
  const ear = ears[0];

  const poRes = await command('inbound.createPo', {
    supplier_code: 'SUP001',
    order_date: new Date().toISOString().slice(0, 10),
    release: true,
    lines: [
      { sku_code: phone.sku_code, order_qty: 6 },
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
  const sns = Array.from({ length: 6 }, (_, i) => makeImei(phone.category, 710001 + i));
  const qcRes = await command('inbound.qc', {
    receipt_no: arrRes.receiptNo,
    lines: [
      { line_no: rlPhone.line_no, qc_qty_ok: 6, qc_qty_ng: 0, sns },
      { line_no: rlEar.line_no, qc_qty_ok: 20, qc_qty_ng: 0 },
    ],
  });
  const puLines = await db.all('putaway_task_line', { where: { putaway_no: qcRes.putawayNo } });
  await command('inbound.putaway', {
    putaway_no: qcRes.putawayNo,
    lines: puLines.map(l => ({ line_no: l.line_no, target_location: l.suggest_location, actual_qty: l.qty })),
  });
  const onHand0 = sumBy(await db.all('inventory_lot'), l => l.qty_on_hand);
  ok('前置：库存就绪 26 件', onHand0 === 26, `onHand=${onHand0}`);

  /* ---------- 出库并短拣制造异常 ---------- */
  const customer = (await db.all('customer', { where: { status: 'ACTIVE' } }))[0];
  const soRes = await command('outbound.createOrder', {
    customer_code: customer.customer_code,
    order_type: 'ECOM',
    submit: true,
    lines: [
      { sku_code: phone.sku_code, require_qty: 2 },
      { sku_code: ear.sku_code, require_qty: 4 },
    ],
  });
  const so = soRes.order;
  const waveRes = await command('outbound.createWave', { order_nos: [so.order_no] });
  const pickingNo = waveRes.picking.picking_no;

  /* 手机行少拣 1 台 */
  const pickLines = await db.all('picking_task_line', { where: { picking_no: pickingNo } });
  await command('outbound.confirmPicking', {
    picking_no: pickingNo,
    lines: pickLines.map(l => ({
      line_no: l.line_no,
      actual_qty: l.sku_code === phone.sku_code ? Number(l.require_qty) - 1 : Number(l.require_qty),
    })),
  });

  const autoTickets = (await db.all('exception_ticket')).filter(t => t.source === 'AUTO');
  state.auto = {
    count: autoTickets.length,
    no: autoTickets[0]?.exception_no,
    status: autoTickets[0]?.status,
    docNo: autoTickets[0]?.doc_no,
  };
  ok('短拣自动开工单并挂到订单上', autoTickets.length === 1 && autoTickets[0].doc_type === 'SO',
    `${autoTickets[0]?.exception_no} → ${autoTickets[0]?.doc_type} ${autoTickets[0]?.doc_no}`);

  const soLocked = await db.get('sales_order', so.order_no);
  ok('订单被自动锁单', soLocked.status === 'EXCEPTION_HOLD', `status=${soLocked.status}`);

  /* ---------- 人工登记一张 ---------- */
  const manualRes = await command('exception.register', {
    exc_type: 'INBOUND_DAMAGE',
    level: 'L1',
    doc_type: 'RECEIPT',
    doc_no: arrRes.receiptNo,
    sku_code: ear.sku_code,
    description: '验收：外箱边角压损，耳机包装盒轻微变形',
    remark: '人工巡检发现',
  });
  const manual = manualRes.ticket;
  state.manual = { no: manual.exception_no, status: manual.status, source: manual.source };
  ok('人工登记进入同一工单池', manual.source === 'MANUAL' && manual.status === 'OPEN',
    `${manual.exception_no} / ${manual.source} / ${manual.status}`);

  /* ---------- 领取 ---------- */
  const claimRes = await command('exception.claim', { exception_no: manual.exception_no });
  state.claim = { status: claimRes.ticket.status, owner: claimRes.ticket.owner };
  ok('领取工单后状态变为已领取', claimRes.ticket.status === 'CLAIMED' && !!claimRes.ticket.owner,
    `${claimRes.ticket.status} / ${claimRes.ticket.owner}`);

  /* ---------- 处理人工工单（按实收上架，无库存动作也能闭环） ---------- */
  const handleManual = await command('exception.handle', {
    exception_no: manual.exception_no,
    handle_type: 'ACCEPT_AS_IS',
    remark: '验收：外观轻微压损不影响功能，正常上架',
  });
  state.manualClose = { closed: handleManual.closed, status: handleManual.ticket.status };
  ok('人工工单处理后闭环', handleManual.closed && handleManual.ticket.status === 'CLOSED',
    `status=${handleManual.ticket.status}`);

  /* ---------- 处理自动工单 → 订单自动放行 ---------- */
  const handleAuto = await command('exception.handle', {
    exception_no: autoTickets[0].exception_no,
    handle_type: 'ACCEPT_AS_IS',
    remark: '验收：货架实存不足，按实拣数量继续发运',
  });
  const soAfter = await db.get('sales_order', so.order_no);
  state.autoClose = {
    closed: handleAuto.closed,
    unlocked: (handleAuto.unlocked || []).map(u => `${u.doc_type}:${u.to}`),
    orderStatus: soAfter.status,
  };
  ok('自动工单闭环后订单自动放行', soAfter.status !== 'EXCEPTION_HOLD',
    `${handleAuto.unlocked.map(u => `${u.doc_type} ${u.doc_no} → ${u.to}`).join('；')} / 订单=${soAfter.status}`);

  /* ---------- 库存预警 ---------- */
  const scan1 = await command('alert.scan', {});
  const alerts = await db.all('alert_record');
  const byType = alerts.reduce((m, a) => { m[a.alert_type] = (m[a.alert_type] || 0) + 1; return m; }, {});
  state.alerts = { created: scan1.created, total: scan1.total, byType };
  ok('预警扫描生成记录', scan1.created > 0 && alerts.length === scan1.created,
    `命中 ${scan1.total} 项 / 入库 ${scan1.created} 条 / 类型 ${JSON.stringify(byType)}`);

  const scan2 = await command('alert.scan', {});
  ok('预警扫描幂等（重复扫描不重复入库）', scan2.created === 0, `第二次新增 ${scan2.created} 条`);

  const lowStock = alerts.find(a => a.alert_type === 'LOW_STOCK');
  ok('低库存预警识别正确', !!lowStock, lowStock ? lowStock.message : '未识别到低库存');

  const ignoreRes = await command('alert.ignore', { alert_no: alerts[0].alert_no });
  const ignored = await db.get('alert_record', alerts[0].alert_no);
  ok('预警可忽略', ignoreRes.ok && ignored.status === 'IGNORED', `${alerts[0].alert_no} → ${ignored.status}`);

  /* ---------- 工单轨迹完整性 ---------- */
  const acts = await db.all('exception_action');
  const autoActs = acts.filter(a => a.exception_no === autoTickets[0].exception_no);
  ok('工单动作轨迹完整（登记 → 闭环）',
    autoActs.some(a => a.action === 'REGISTER') && autoActs.some(a => a.action === 'CLOSE'),
    autoActs.map(a => a.action).join(' → '));

  const openLeft = (await db.all('exception_ticket')).filter(t => !['CLOSED', 'CANCELLED'].includes(t.status));
  ok('全部工单已闭环', openLeft.length === 0, `未闭环 ${openLeft.length} 张`);

  const passed = checks.filter(c => c.pass).length;
  return { passed, total: checks.length, allPassed: passed === checks.length, checks, state };
}
