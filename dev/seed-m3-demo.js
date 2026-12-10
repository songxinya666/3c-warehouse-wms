/**
 * seed-m3-demo.js — 造出库各环节"停在中间态"的演示数据（临时脚本）
 *
 * 目的：让 6 个出库页面都有真实数据可看，便于页面走查与截图。
 * 全部通过正式业务命令生成，不使用直接写表，保证台账口径与真实作业一致。
 *
 * 生成结果：
 *   1 张 待排波（ALLOCATED）
 *   1 张 已排波待拣货（WAVED + 拣货任务 CREATED）
 *   1 张 已拣货待复核（PICKED）
 *   1 张 已复核待打包（CHECKED）
 *   1 张 待发运（PACKED）
 *   1 张 已发运（SHIPPED，发运记录页可见）
 */

export async function run() {
  const { command, db } = await import('/js/data/datastore.js');
  await import('/js/services/inboundService.js');
  await import('/js/services/outboundService.js');
  const excel = await import('/js/services/exceptionService.js');
  const { makeImei } = await import('/js/core/idGen.js');
  const { registerCommand } = await import('/js/data/datastore.js');

  registerCommand('verify.handleException', async (payload, tx) => excel.handleAndClose(tx, payload));

  /* ---------- 1. 入库造库存 ---------- */
  const phones = await db.all('sku', { where: { is_serial: true, category: 'PHONE' } });
  const ears = await db.all('sku', { where: { is_serial: false, category: 'EARPHONE' } });
  const watches = await db.all('sku', { where: { is_serial: true, category: 'WATCH' } });
  const phone = phones[0];
  const ear = ears[0];
  const watch = watches[0] || phone;

  const already = await db.all('inventory_lot');
  const stockQty = already.reduce((a, l) => a + (l.stock_status === 'GOOD' ? l.qty_on_hand : 0), 0);

  if (stockQty < 60) {
    const poRes = await command('inbound.createPo', {
      supplier_code: 'SUP001',
      order_date: new Date().toISOString().slice(0, 10),
      release: true,
      lines: [
        { sku_code: phone.sku_code, order_qty: 24 },
        { sku_code: ear.sku_code, order_qty: 40 },
        { sku_code: watch.sku_code, order_qty: 12 },
      ],
    });
    const asnRes = await command('inbound.createAsn', { po_no: poRes.po.po_no, submit: true });
    const asnNo = asnRes.asn.asn_no;
    const asnLines = await db.all('asn_line', { where: { asn_no: asnNo } });
    const arr = await command('inbound.arrive', {
      asn_no: asnNo,
      lines: asnLines.map(l => ({ line_no: l.line_no, actual_qty: l.expected_qty })),
    });
    const rcLines = await db.all('receipt_line', { where: { receipt_no: arr.receiptNo } });
    const qcLines = rcLines.map((l, i) => ({
      line_no: l.line_no,
      qc_qty_ok: l.actual_qty,
      qc_qty_ng: 0,
      sns: [phone.sku_code, watch.sku_code].includes(l.sku_code)
        ? Array.from({ length: l.actual_qty }, (_, k) => makeImei(i === 0 ? phone.category : watch.category, 910000 + i * 100 + k))
        : [],
    }));
    const qc = await command('inbound.qc', { receipt_no: arr.receiptNo, lines: qcLines });
    const puLines = await db.all('putaway_task_line', { where: { putaway_no: qc.putawayNo } });
    await command('inbound.putaway', {
      putaway_no: qc.putawayNo,
      lines: puLines.map(l => ({ line_no: l.line_no, target_location: l.suggest_location, actual_qty: l.qty })),
    });
  }

  const customers = await db.all('customer', { where: { status: 'ACTIVE' } });
  const carriers = await db.all('carrier', { where: { status: 'ACTIVE' } });
  const carrier = carriers[0];

  let seq = 0;
  const dayStr = offset => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  async function makeOrder(qtyPhone, qtyEar) {
    seq += 1;
    const c = customers[seq % customers.length];
    // 第 5 单故意给一个已过期的承诺发货日，便于验证「超期」红标
    const promised = seq === 5 ? dayStr(-1) : dayStr(seq >= 6 ? 2 : 1);
    const r = await command('outbound.createOrder', {
      customer_code: c.customer_code,
      order_type: seq % 2 ? 'ECOM' : 'RETAIL',
      priority: seq === 2 ? 'URGENT' : seq === 4 ? 'HIGH' : 'NORMAL',
      promised_ship_at: promised,
      submit: true,
      lines: [
        { sku_code: phone.sku_code, require_qty: qtyPhone },
        { sku_code: ear.sku_code, require_qty: qtyEar },
      ],
    });
    return r.order;
  }

  async function waveOf(order) {
    return command('outbound.createWave', { order_nos: [order.order_no] });
  }

  async function pickAll(pickingNo, shortOne = false) {
    const lines = await db.all('picking_task_line', { where: { picking_no: pickingNo } });
    const inputs = lines.map((l, i) => ({
      line_no: l.line_no,
      actual_qty: shortOne && i === 0 ? Number(l.require_qty) - 1 : Number(l.require_qty),
    }));
    return command('outbound.confirmPicking', { picking_no: pickingNo, lines: inputs });
  }

  async function checkOrder(orderNo) {
    const lines = await db.all('sales_order_line', { where: { order_no: orderNo } });
    const allocs = await db.all('outbound_allocation', { where: { order_no: orderNo } });
    return command('outbound.check', {
      order_no: orderNo,
      carton_count: 2, weight: 2.6, volume: 0.015, pack_material: '防静电袋+纸箱',
      lines: lines.map(l => ({
        line_no: l.line_no,
        actual_qty: allocs.filter(a => a.line_no === l.line_no).reduce((x, a) => x + Number(a.qty_picked), 0),
      })),
    });
  }

  const made = {};

  // ① 待排波
  made.allocated = await makeOrder(2, 4);

  // ② 已排波待拣货
  const o2 = await makeOrder(3, 5);
  made.waved = o2;
  await waveOf(o2);

  // ③ 已拣货待复核
  const o3 = await makeOrder(2, 6);
  const w3 = await waveOf(o3);
  await pickAll(w3.picking.picking_no);
  made.picked = o3;

  // ④ 已复核待打包
  const o4 = await makeOrder(2, 4);
  const w4 = await waveOf(o4);
  await pickAll(w4.picking.picking_no);
  await checkOrder(o4.order_no);
  made.checked = o4;

  // ⑤ 待发运
  const o5 = await makeOrder(1, 3);
  const w5 = await waveOf(o5);
  await pickAll(w5.picking.picking_no);
  await checkOrder(o5.order_no);
  await command('outbound.pack', { order_no: o5.order_no, carton_count: 1, weight: 1.2, volume: 0.008, pack_material: '标准纸箱' });
  made.packed = o5;

  // ⑥ 已发运（发运记录页）
  const o6 = await makeOrder(1, 2);
  const w6 = await waveOf(o6);
  await pickAll(w6.picking.picking_no);
  await checkOrder(o6.order_no);
  await command('outbound.pack', { order_no: o6.order_no, carton_count: 1, weight: 0.9, volume: 0.006, pack_material: '标准纸箱' });
  const ship = await command('outbound.ship', {
    order_no: o6.order_no,
    carrier_code: carrier.carrier_code,
    waybill_no: 'SF' + (Date.now() + '').slice(-10),
    carton_count: 1,
  });
  made.shipped = o6;

  const lots = await db.all('inventory_lot');
  return {
    orders: Object.fromEntries(Object.entries(made).map(([k, v]) => [k, `${v.order_no}:${v.status}`])),
    shipment: ship.shipment.shipment_no,
    onHand: lots.reduce((a, l) => a + Number(l.qty_on_hand), 0),
    available: lots.reduce((a, l) => a + Number(l.qty_available), 0),
    locked: lots.reduce((a, l) => a + Number(l.qty_locked), 0),
  };
}
