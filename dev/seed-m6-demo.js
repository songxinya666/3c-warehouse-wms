/**
 * seed-m6-demo.js — 造 M6 查询统计所需的完整演示数据（临时脚本）
 *
 * 先跑一遍 M3 演示（入库 + 出库六种中间态），再补上：
 *   移库 / 一次带差异的循环盘点（含自动开单 + 闭环过账）/ 补货执行 / 手工异常 / 预警扫描
 * 目的：让 8 个查询页 + 3 个系统页都有真实数据可看、可截图、可对账。
 */

export async function run() {
  const { command, db, registerCommand } = await import('/js/data/datastore.js');
  await import('/js/services/inventoryOpsService.js');
  await import('/js/services/exceptionCommands.js');
  await import('/js/services/alertService.js');
  const excel = await import('/js/services/exceptionService.js');

  // 供演示脚本用的异常闭环命令（正式入口是 exception.handle）
  registerCommand('seed.handleException', async (payload, tx) => excel.handleAndClose(tx, {
    exceptionNo: payload.exception_no,
    handleType: payload.handle_type || 'ACCEPT_AS_IS',
    qty: payload.qty,
    remark: payload.remark || '',
  }));

  const m3 = await import('/dev/seed-m3-demo.js?t=' + Date.now());
  const m3res = await m3.run();

  const log = [];
  const lots0 = await db.all('inventory_lot');

  /* ==================== 1. 移库 ==================== */
  const src = lots0
    .filter(l => l.stock_status === 'GOOD' && l.zone_code === 'Z-STO' && Number(l.qty_available) >= 4)
    .sort((a, b) => Number(b.qty_available) - Number(a.qty_available))[0];
  let moveNo = '';
  if (src) {
    const locs = (await db.all('location', { where: { zone_code: 'Z-STO', status: 'AVAILABLE' } }))
      .filter(l => l.location_code !== src.location_code);
    // 找一个容量够的目标位
    const usedBy = new Map();
    for (const l of lots0) usedBy.set(l.location_code, (usedBy.get(l.location_code) || 0) + Number(l.qty_on_hand));
    const target = locs.find(l => (Number(l.capacity_qty) - (usedBy.get(l.location_code) || 0)) >= 3);
    if (target) {
      const mv = await command('inventory.createMove', {
        move_type: 'NORMAL',
        remark: '演示：整箱区库位整理，将散箱并入相邻货位',
        lines: [{
          sku_code: src.sku_code, batch_no: src.batch_no, stock_status: src.stock_status,
          from_location: src.location_code, to_location: target.location_code, qty: 3,
        }],
      });
      moveNo = mv.move_no;
      await command('inventory.executeMove', { move_no: moveNo });
      log.push(`移库 ${moveNo}：${src.location_code} → ${target.location_code} 3 件`);
    }
  }

  /* ==================== 2. 循环盘点（带差异 + 闭环） ==================== */
  const gen = await command('inventory.generateStocktake', {
    take_type: 'CYCLE',
    plan_date: new Date().toISOString().slice(0, 10),
    zone_code: 'Z-STO',
  });
  const stNo = gen.stocktake_no;
  const stLines = (await db.all('stocktake_line')).filter(l => l.stocktake_no === stNo)
    .sort((a, b) => Number(a.line_no) - Number(b.line_no));
  const target0 = stLines.find(l => Number(l.book_qty) >= 3) || stLines[0];
  const counts = stLines.map(l => ({
    line_no: l.line_no,
    count_qty: l === target0 ? Math.max(0, Number(l.book_qty) - 1) : Number(l.book_qty),
    remark: l === target0 ? '演示：货架最上层少 1 台，疑似漏扫' : '',
  }));
  const submitted = await command('inventory.submitStocktakeCount', { stocktake_no: stNo, counts });
  log.push(`盘点 ${stNo}：${stLines.length} 行，差异 ${submitted.diff_count} 行，自动开单 ${submitted.tickets.length} 张`);

  for (const no of submitted.tickets) {
    await command('seed.handleException', {
      exception_no: no,
      handle_type: 'ACCEPT_AS_IS',
      remark: '演示：盘亏属实，按实盘数调整结案',
    });
  }
  await command('inventory.postStocktake', { stocktake_no: stNo });
  log.push(`盘点 ${stNo}：异常闭环后已过账`);

  /* ==================== 3. 补货 ==================== */
  const scan = await command('inventory.scanReplenish', {});
  let replenished = 0;
  if (scan.nos && scan.nos.length) {
    for (const no of scan.nos.slice(0, 2)) {
      try {
        await command('inventory.executeReplenish', { replenish_no: no });
        replenished += 1;
      } catch (e) {
        console.warn('[seed-m6] 补货执行失败', no, e && e.message);
      }
    }
  }
  log.push(`补货：扫描生成 ${scan.created} 条建议，执行 ${replenished} 条`);

  /* ==================== 4. 手工异常（未闭环，便于看板展示） ==================== */
  const skuPool = await db.all('sku');
  const phone = skuPool.find(s => s.category === 'PHONE');
  const excNos = [];
  const manual = [
    {
      exc_type: 'PICK_DIFF', level: 'L2', doc_type: 'SO', doc_no: m3res.orders?.picked?.split(':')[0] || '',
      sku_code: phone ? phone.sku_code : '', expect_qty: 3, actual_qty: 2,
      description: '拣货时货架实物少于账面 1 台，已拍照留证，等待复核确认',
    },
    {
      exc_type: 'LOC_OVERFLOW', level: 'L1',
      sku_code: phone ? phone.sku_code : '',
      description: '上架时目标货位剩余容量不足 2 台，需人工指定备选库位',
    },
    {
      exc_type: 'OTHER', level: 'L1',
      description: '叉车作业时刮擦到货架横梁，已报修，暂不影响该列存储作业',
    },
  ];
  for (const m of manual) {
    const r = await command('exception.register', m);
    excNos.push(r.ticket.exception_no);
  }
  await command('exception.claim', { exception_no: excNos[0] });
  log.push(`手工异常：登记 ${excNos.length} 张，领取 1 张`);

  /* ==================== 5. 预警扫描 ==================== */
  const alertRes = await command('alert.scan', {});
  log.push(`预警扫描：新增 ${alertRes.created ?? alertRes.total ?? 0} 条`);

  /* ==================== 6. 让 KPI 有不退化的演示值 ==================== */
  // 已发运订单：把承诺发货时间稍微后移、发货时间稍微前移，
  // 使其成为「已到期且准时全额发运」的样本（否则 OTIF / 准时发货率在演示里恒为 0）
  const shippedOrderNo = m3res.orders && m3res.orders.shipped ? String(m3res.orders.shipped).split(':')[0] : '';
  if (shippedOrderNo) {
    const ships = await db.all('shipment', { where: { order_no: shippedOrderNo } });
    const sh = ships[0];
    if (sh) {
      await db.update('shipment', sh.shipment_no, {
        shipped_at: new Date(Date.now() - 3 * 3600000).toISOString(),
      });
      await db.update('sales_order', shippedOrderNo, {
        promised_ship_at: new Date(Date.now() - 2 * 3600000).toISOString(),
      });
      log.push(`发运时间回拨：${sh.shipment_no} 记为 3 小时前发出，承诺时间 2 小时前（准时达标样本）`);
    }
  }

  const lots = await db.all('inventory_lot');
  return {
    log,
    moveNo,
    stocktakeNo: stNo,
    exceptions: excNos,
    orders: m3res.orders,
    shipment: m3res.shipment,
    onHand: lots.reduce((a, l) => a + Number(l.qty_on_hand), 0),
    available: lots.reduce((a, l) => a + Number(l.qty_available), 0),
    locked: lots.reduce((a, l) => a + Number(l.qty_locked), 0),
    counts: {
      ledger: (await db.all('inventory_ledger')).length,
      serials: (await db.all('serial_number')).length,
      tickets: (await db.all('exception_ticket')).length,
      checks: (await db.all('check_pack')).length,
      pickings: (await db.all('picking_task')).length,
      replenish: (await db.all('replenish_task')).length,
      moves: (await db.all('move_order')).length,
    },
  };
}
