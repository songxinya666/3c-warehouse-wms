/**
 * verify-m3.js — M3 出库主链路自动验收脚本（临时文件，验收后可删）
 *
 * 前置：先用入库链路造出真实库存（避免手工塞数据导致口径失真）。
 * 然后完整跑一遍出库：
 *   下单锁定 → 生成波次 → 拣货（故意短拣 1 台）→ 自动异常 + 锁单
 *   → 异常闭环放行 → 复核 → 打包 → 发运 → 签收结案
 *
 * 三项守恒（计划 M3 验收标准）：
 *   ① 锁定守恒：locked 增量 = 分配量
 *   ② 流水守恒：onHand 净变动 = 发运量（拣货扣减 + 残余解锁）
 *   ③ 序列号守恒：SHIPPED 数量 = 发运量
 */

export async function run() {
  const { command, db, registerCommand } = await import('/js/data/datastore.js');
  await import('/js/services/inboundService.js');
  await import('/js/services/outboundService.js');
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
  const sumBy = (rows, f) => rows.reduce((a, r) => a + (Number(f(r)) || 0), 0);

  /* ---------- 重置数据 ---------- */
  const { TABLE_NAMES } = await import('/js/data/schema.js');
  const seed = await import('/js/services/seedService.js');
  await db.clear(TABLE_NAMES);
  await seed.ensureBootstrap();

  /* ================================================================
   * 第一部分：用入库链路造库存（手机 8 台 + 耳机 20 个）
   * ================================================================ */
  const phones = await db.all('sku', { where: { is_serial: true, category: 'PHONE' } });
  const ears = await db.all('sku', { where: { is_serial: false, category: 'EARPHONE' } });
  if (!phones.length || !ears.length) throw new Error('缺少演示 SKU，请先初始化主数据');
  const phone = phones[0];
  const ear = ears[0];
  state.sku = { phone: phone.sku_code, earphone: ear.sku_code };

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
  ok('入库前置：到货无差异', arrRes.exceptionCount === 0, `差异率=${(arrRes.diffRate * 100).toFixed(1)}%`);

  const rcLines = await db.all('receipt_line', { where: { receipt_no: arrRes.receiptNo } });
  const rlPhone = rcLines.find(l => l.sku_code === phone.sku_code);
  const rlEar = rcLines.find(l => l.sku_code === ear.sku_code);
  const inboundSns = Array.from({ length: 8 }, (_, i) => makeImei(phone.category, 810001 + i));

  const qcRes = await command('inbound.qc', {
    receipt_no: arrRes.receiptNo,
    lines: [
      { line_no: rlPhone.line_no, qc_qty_ok: 8, qc_qty_ng: 0, sns: inboundSns },
      { line_no: rlEar.line_no, qc_qty_ok: 20, qc_qty_ng: 0 },
    ],
  });
  const puLines = await db.all('putaway_task_line', { where: { putaway_no: qcRes.putawayNo } });
  await command('inbound.putaway', {
    putaway_no: qcRes.putawayNo,
    lines: puLines.map(l => ({ line_no: l.line_no, target_location: l.suggest_location, actual_qty: l.qty })),
  });

  const lots0 = await db.all('inventory_lot');
  const onHand0 = sumBy(lots0, l => l.qty_on_hand);
  const avail0 = sumBy(lots0, l => l.qty_available);
  state.baseline = { onHand: onHand0, available: avail0 };
  ok('入库前置：库存就绪 28 件', onHand0 === 28 && avail0 === 28, `onHand=${onHand0} / available=${avail0}`);

  /* ================================================================
   * 第二部分：出库订单（提交即锁定）
   * ================================================================ */
  const customers = await db.all('customer', { where: { status: 'ACTIVE' } });
  const customer = customers[0];

  const soRes = await command('outbound.createOrder', {
    customer_code: customer.customer_code,
    order_type: 'ECOM',
    priority: 'HIGH',
    submit: true,
    lines: [
      { sku_code: phone.sku_code, require_qty: 3 },
      { sku_code: ear.sku_code, require_qty: 10 },
    ],
  });
  const so = soRes.order;
  state.order = { no: so.order_no, status: so.status, total: so.total_qty, allocated: so.allocated_qty };
  ok('出库订单提交并锁定库存', so.status === 'ALLOCATED' && so.allocated_qty === 13,
    `${so.order_no} / ${so.status} / 锁定 ${so.allocated_qty}/${so.total_qty}`);

  const lotsAfterAlloc = await db.all('inventory_lot');
  const onHand1 = sumBy(lotsAfterAlloc, l => l.qty_on_hand);
  const avail1 = sumBy(lotsAfterAlloc, l => l.qty_available);
  const locked1 = sumBy(lotsAfterAlloc, l => l.qty_locked);
  ok('守恒①（锁定）：可用量减少 13、在库量不变',
    avail1 === avail0 - 13 && onHand1 === onHand0 && locked1 === 13,
    `onHand ${onHand0}→${onHand1} / available ${avail0}→${avail1} / locked=${locked1}`);

  const allocs = await db.all('outbound_allocation', { where: { order_no: so.order_no } });
  ok('分配明细绑定库位且拆批正确',
    allocs.length >= 2 && allocs.every(a => !!a.location_code && a.qty_alloc > 0),
    allocs.map(a => `${a.sku_code}@${a.location_code}:${a.qty_alloc}`).join(' , '));
  const phoneAllocQty = sumBy(allocs.filter(a => a.sku_code === phone.sku_code), a => a.qty_alloc);
  ok('手机分配总量 = 需求 3', phoneAllocQty === 3, `phone alloc=${phoneAllocQty}`);

  /* ================================================================
   * 第三部分：生成波次
   * ================================================================ */
  const waveRes = await command('outbound.createWave', { order_nos: [so.order_no] });
  const wave = waveRes.wave;
  const task = waveRes.picking;
  state.wave = { no: wave.wave_no, status: wave.status, lineCount: wave.line_count, total: wave.total_qty };
  ok('波次生成并下发', wave.status === 'RELEASED' && wave.total_qty === 13,
    `${wave.wave_no} / ${wave.status} / ${wave.line_count} 行 / 应拣 ${wave.total_qty}`);

  const soAfterWave = await db.get('sales_order', so.order_no);
  ok('订单推进到已排波', soAfterWave.status === 'WAVED', `status=${soAfterWave.status}`);

  const pickLines = await db.all('picking_task_line', { where: { picking_no: task.picking_no } });
  const seqs = pickLines.map(l => l.pick_seq);
  ok('拣货行按库位拣货顺序排列',
    pickLines.length === allocs.length && seqs.every((s, i) => i === 0 || s >= seqs[i - 1]),
    pickLines.map(l => `${l.location_code}(seq=${l.pick_seq})`).join(' → '));

  /* ================================================================
   * 第四部分：拣货（手机故意短拣 1 台）
   * ================================================================ */
  const plPhone = pickLines.filter(l => l.sku_code === phone.sku_code);
  const shortLine = plPhone[0];
  const inputs = pickLines.map(l => ({
    line_no: l.line_no,
    actual_qty: l === shortLine ? Number(l.require_qty) - 1 : Number(l.require_qty),
  }));

  const pickRes = await command('outbound.confirmPicking', { picking_no: task.picking_no, lines: inputs });
  state.picking = { picked: pickRes.pickedQty, diff: pickRes.diffQty, taskStatus: pickRes.task.status, excs: (pickRes.diffs || []).length };
  ok('拣货差异自动开异常', (pickRes.diffs || []).length === 1,
    `差异 ${pickRes.diffQty} / 异常 ${(pickRes.diffs || []).map(d => d.exception).join(',')}`);
  ok('拣货任务转短拣异常', pickRes.task.status === 'SHORT_PICKED', `status=${pickRes.task.status}`);

  const soAfterPick = await db.get('sales_order', so.order_no);
  ok('订单被锁定，禁止进入复核', soAfterPick.status === 'EXCEPTION_HOLD' && soAfterPick.exception_flag === true,
    `status=${soAfterPick.status} / exception_flag=${soAfterPick.exception_flag}`);

  const lotsAfterPick = await db.all('inventory_lot');
  const onHand2 = sumBy(lotsAfterPick, l => l.qty_on_hand);
  const locked2 = sumBy(lotsAfterPick, l => l.qty_locked);
  ok('拣货只扣已拣数量（12 件出库位）',
    onHand2 === onHand1 - 12 && locked2 === locked1 - 12,
    `onHand ${onHand1}→${onHand2} / locked ${locked1}→${locked2}`);

  // 复核必须被拒绝
  let blocked = false;
  try {
    await command('outbound.check', { order_no: so.order_no, lines: [] });
  } catch (e) {
    blocked = true;
  }
  ok('锁单状态下复核被拒绝', blocked, blocked ? '已拒绝' : '竟然通过了');

  /* ================================================================
   * 第五部分：异常闭环 → 自动放行
   * ================================================================ */
  const excNo = pickRes.diffs[0].exception;
  const excRes = await command('verify.handleException', {
    exceptionNo: excNo,
    handleType: 'ACCEPT_AS_IS',
    remark: '货架实存不足，短拣 1 台，按实捡数量发运',
  });
  ok('拣货异常工单闭环', excRes.ticket.status === 'CLOSED', `${excNo} → ${excRes.ticket.status}`);

  const soAfterExc = await db.get('sales_order', so.order_no);
  state.afterException = { order: soAfterExc.status };
  ok('异常闭环后订单自动放行到「已拣货」', soAfterExc.status === 'PICKED', `status=${soAfterExc.status}`);

  /* ================================================================
   * 第六部分：复核 → 打包 → 发运 → 签收
   * ================================================================ */
  const soLines = await db.all('sales_order_line', { where: { order_no: so.order_no } });
  const allocs2 = await db.all('outbound_allocation', { where: { order_no: so.order_no } });

  const checkRes = await command('outbound.check', {
    order_no: so.order_no,
    carton_count: 2,
    weight: 3.4,
    volume: 0.02,
    pack_material: '防静电袋+纸箱',
    lines: soLines.map(l => ({
      line_no: l.line_no,
      actual_qty: sumBy(allocs2.filter(a => a.line_no === l.line_no), a => a.qty_picked),
    })),
  });
  ok('复核通过', checkRes.pass === true && checkRes.check.result === 'PASS',
    `${checkRes.check.check_no} / 实复核 ${checkRes.check.checked_qty} / 序列号 ${checkRes.check.serial_check}`);
  ok('复核序列号逐台核对', checkRes.check.serial_check === 2, `serial_check=${checkRes.check.serial_check}`);

  const packRes = await command('outbound.pack', {
    order_no: so.order_no, carton_count: 2, weight: 3.4, volume: 0.02, pack_material: '防静电袋+纸箱',
  });
  const soAfterPack = await db.get('sales_order', so.order_no);
  ok('打包完成进入待发运', soAfterPack.status === 'PACKED' && packRes.check.status === 'PACKED',
    `SO=${soAfterPack.status} / check=${packRes.check.status}`);

  const shipRes = await command('outbound.ship', {
    order_no: so.order_no,
    carrier_code: (await db.all('carrier', { where: { status: 'ACTIVE' } }))[0]?.carrier_code || 'C001',
    waybill_no: 'SF' + Date.now().toString().slice(-10),
    carton_count: 2,
  });
  state.shipment = { no: shipRes.shipment.shipment_no, qty: shipRes.shippedQty, sn: shipRes.serialCount, status: shipRes.shipment.status };
  ok('发运确认（正式出库）', shipRes.shipment.status === 'SHIPPED' && shipRes.shippedQty === 12,
    `${shipRes.shipment.shipment_no} / ${shipRes.shippedQty} 件 / 序列号 ${shipRes.serialCount} 台`);

  const signRes = await command('outbound.sign', { shipment_no: shipRes.shipment.shipment_no, receiver: '客户仓 张三' });
  const soFinal = await db.get('sales_order', so.order_no);
  state.final = { shipment: signRes.shipment.status, order: soFinal.status };
  ok('签收后订单结案', signRes.shipment.status === 'SIGNED' && soFinal.status === 'CLOSED',
    `shipment=${signRes.shipment.status} / order=${soFinal.status}`);

  /* ================================================================
   * 第七部分：三项守恒 + 流水 + 序列号
   * ================================================================ */
  const lotsFinal = await db.all('inventory_lot');
  const onHand3 = sumBy(lotsFinal, l => l.qty_on_hand);
  const avail3 = sumBy(lotsFinal, l => l.qty_available);
  const locked3 = sumBy(lotsFinal, l => l.qty_locked);

  ok('守恒②（流水）：在库净变动 = 发运量 12', onHand0 - onHand3 === 12,
    `onHand ${onHand0}→${onHand3}（净减 ${onHand0 - onHand3}）`);
  ok('发运后锁定量清零', locked3 === 0, `locked=${locked3}`);
  ok('短拣残余锁定已释放（可用量回到 16）', avail3 === onHand3 && avail3 === 16,
    `onHand=${onHand3} / available=${avail3}`);

  const badLot = lotsFinal.find(l => l.qty_available !== l.qty_on_hand - l.qty_locked - l.qty_frozen);
  ok('可用量公式自洽', !badLot, badLot ? JSON.stringify(badLot) : '全部一致');

  const ledger = await db.all('inventory_ledger');
  const byBiz = ledger.reduce((m, r) => { m[r.biz_type] = (m[r.biz_type] || 0) + 1; return m; }, {});
  state.ledger = byBiz;
  ok('LOCK 流水 = 分配行数', (byBiz.LOCK || 0) === allocs.length, `LOCK=${byBiz.LOCK} / allocs=${allocs.length}`);
  ok('PICK 流水 = 拣货行数', (byBiz.PICK || 0) === pickLines.length, `PICK=${byBiz.PICK} / lines=${pickLines.length}`);

  // 短拣产生的残余锁定在发运时释放，流水类型必须是 UNLOCK（不是 SHIP，否则等于二次出库）
  const allocsFinal = await db.all('outbound_allocation', { where: { order_no: so.order_no } });
  const shortAllocs = allocsFinal.filter(a => Number(a.qty_alloc) > Number(a.qty_picked));
  ok('残余锁定释放写 UNLOCK 流水', (byBiz.UNLOCK || 0) === shortAllocs.length,
    `UNLOCK=${byBiz.UNLOCK} / 短拣分配行=${shortAllocs.length}`);
  ok('发运不重复写扣减流水（onHand 已在拣货时扣）', (byBiz.SHIP || 0) === 0,
    `SHIP=${byBiz.SHIP || 0}（口径：拣货出库位，发运只释放锁定）`);

  const sns = await db.all('serial_number');
  const shipped = sns.filter(s => s.sn_status === 'SHIPPED');
  state.serial = { total: sns.length, shipped: shipped.length };
  ok('守恒③（序列号）：SHIPPED 数 = 发运手机数 2',
    shipped.length === 2 && sns.length === 8,
    `SHIPPED=${shipped.length} / 总序列号=${sns.length}`);
  ok('出库序列号记录客户与发运单',
    shipped.every(s => s.customer_code === customer.customer_code && s.shipment_no === shipRes.shipment.shipment_no),
    shipped.map(s => `${s.sn}:${s.customer_code}/${s.shipment_no}`).join(' , '));

  const snEvents = await db.all('serial_event');
  const evTypes = Array.from(new Set(snEvents.map(e => e.event_type)));
  ok('序列号事件链完整（入库→上架→拣货→复核→发运）',
    ['INBOUND', 'PUTAWAY', 'PICK', 'CHECK', 'SHIP'].every(t => evTypes.includes(t)),
    evTypes.join(' , '));

  const waveFinal = await db.get('wave', wave.wave_no);
  state.waveFinal = waveFinal.status;
  ok('波次在订单全部发运后完结', ['COMPLETED', 'CHECKING'].includes(waveFinal.status), `wave=${waveFinal.status}`);

  return {
    allPassed: checks.every(c => c.pass),
    passed: checks.filter(c => c.pass).length,
    total: checks.length,
    checks,
    state,
  };
}
