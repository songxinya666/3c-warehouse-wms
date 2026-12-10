/**
 * demoDataService.js — 一键生成演示数据（正式服务，不是 dev 脚本）
 *
 * 目标：任何人打开系统，点一下「生成演示数据」，就能得到一个「看起来像真在运转」的仓库：
 *   · 过去 7 天有分批到货、陆续发运（趋势图不是一条平线）
 *   · 出库订单停在不同环节（待排波 / 待拣 / 待复核 / 待发运 / 已发运）
 *   · 有短拣、盘亏这类真异常，且已经走过「开单 → 领取 → 闭环」的完整流程
 *   · 序列号从收货一路跟到发运，可逐台追溯
 *
 * 实现原则：
 *   1. 全部通过正式业务命令生成，不直接篡改台账（保证口径与真实作业一致）
 *   2. 只有"时间"和"演示用的处理时长"做回填，让报表有跨天分布
 *   3. 幂等：每次生成先清空业务表，只保留基础档案
 */

import { db, command } from '../data/datastore.js?v=1.0.17';
import { TABLES } from '../data/schema.js?v=1.0.17';
import { num } from '../core/utils.js?v=1.0.17';
import { makeImei } from '../core/idGen.js?v=1.0.17';
import { ensureBootstrap } from './seedService.js?v=1.0.17';
import './inboundService.js?v=1.0.17';
import './outboundService.js?v=1.0.17';
import './inventoryOpsService.js?v=1.0.17';
import './exceptionCommands.js?v=1.0.17';
import './alertService.js?v=1.0.17';

/** 基础档案：生成演示数据时保留 */
const MASTER_TABLES = new Set(['zone', 'location', 'sku', 'supplier', 'customer', 'carrier', 'user', 'role', 'system_config']);

/** 需要按批次回填时间的表：[表名, 主键字段, 时间字段...] */
const DATE_FIELDS = [
  ['inventory_ledger', 'id', ['created_at']],
  ['operation_log', 'id', ['created_at']],
  ['doc_status_log', 'id', ['created_at']],
  ['serial_event', 'id', ['created_at']],
  ['purchase_order', 'po_no', ['created_at', 'order_date']],
  ['asn', 'asn_no', ['created_at']],
  ['receipt', 'receipt_no', ['created_at', 'receive_at']],
  ['putaway_task', 'putaway_no', ['created_at', 'finish_at']],
  ['sales_order', 'order_no', ['created_at', 'order_date', 'promised_ship_at']],
  ['wave', 'wave_no', ['created_at', 'released_at', 'finished_at']],
  ['picking_task', 'picking_no', ['start_at', 'finish_at']],
  ['check_pack', 'check_no', ['check_at', 'pack_at']],
  ['shipment', 'shipment_no', ['shipped_at']],
  ['move_order', 'move_no', ['apply_at', 'execute_at']],
  ['adjust_order', 'adjust_no', ['apply_at', 'approve_at', 'execute_at']],
  ['stocktake_task', 'stocktake_no', ['created_at', 'start_at', 'finish_at']],
  ['exception_ticket', 'exception_no', ['created_at', 'claim_at', 'closed_at']],
  ['alert_record', 'alert_no', ['created_at']],
  ['serial_number', 'sn', ['inbound_at', 'outbound_at']],
];

const DAY_MS = 86400000;

/* ============================ 工具 ============================ */

function dayStr(offset) {
  const d = new Date(Date.now() + offset * DAY_MS);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 把某次批量写入产生的行，整体往前挪 days 天（制造跨天分布） */
async function shiftBack(sinceIso, days) {
  if (!days) return;
  const ms = days * DAY_MS;
  const shift = iso => {
    const t = Date.parse(iso);
    return Number.isNaN(t) ? iso : new Date(t - ms).toISOString();
  };
  for (const [table, keyField, fields] of DATE_FIELDS) {
    const rows = await db.all(table);
    for (const r of rows) {
      const patch = {};
      for (const f of fields) {
        const v = r[f];
        if (!v) continue;
        const iso = v.includes('T') ? v : `${v}T00:00:00.000Z`;
        if (iso < sinceIso) continue;
        patch[f] = f === 'order_date' ? shift(iso).slice(0, 10) : shift(iso);
      }
      if (Object.keys(patch).length) await db.update(table, r[keyField], patch);
    }
  }
}

/** 演示用：把已闭环工单的处理时长改成 realistic 的 1~5 小时 */
async function shapeTicketDuration(hours) {
  const tickets = (await db.all('exception_ticket')).filter(t => t.status === 'CLOSED');
  for (const t of tickets) {
    const created = Date.parse(t.created_at);
    if (Number.isNaN(created)) continue;
    const closed = new Date(created + hours * 3600000).toISOString();
    await db.update('exception_ticket', t.exception_no, {
      closed_at: closed,
      duration_min: hours * 60,
    });
  }
}

/* ============================ 主流程 ============================ */

export async function generateDemo(opts = {}) {
  const cfg = { orders: 10, ...opts };
  const log = [];

  await db.init();
  await ensureBootstrap();

  /* ---------- 1. 清空业务表 ---------- */
  const business = TABLES.map(t => t.name).filter(n => !MASTER_TABLES.has(n));
  await db.clear(business);
  log.push(`已清空 ${business.length} 张业务表，保留基础档案`);

  const skus = await db.all('sku', { where: { status: 'ACTIVE' } });
  const phones = skus.filter(s => s.category === 'PHONE' && s.is_serial);
  const watches = skus.filter(s => s.category === 'WATCH' && s.is_serial);
  const ears = skus.filter(s => s.category === 'EARPHONE' && !s.is_serial);
  const chargers = skus.filter(s => s.category === 'CHARGER' && !s.is_serial);
  if (!phones.length || !ears.length) throw new Error('基础档案缺少 SKU，请先重建基础档案');

  const suppliers = await db.all('supplier', { where: { status: 'ACTIVE' } });
  const customers = await db.all('customer', { where: { status: 'ACTIVE' } });
  const carriers = await db.all('carrier', { where: { status: 'ACTIVE' } });

  let snSeq = 7000000;
  const snSns = [];
  const nextImei = cat => {
    snSeq += 7;
    const sn = makeImei(cat, snSeq);
    snSns.push(sn);
    return sn;
  };

  /* ---------- 2. 分批到货（3 批，分布在过去 6 / 4 / 2 天） ---------- */
  const batches = [
    { daysAgo: 6, lines: [[phones[0], 24], [ears[0], 40]] },
    { daysAgo: 4, lines: [[phones[1] || phones[0], 16], [watches[0] || phones[0], 12]] },
    { daysAgo: 2, lines: [[ears[1] || ears[0], 30], [chargers[0] || ears[0], 24]] },
  ];

  let receipts = 0;
  for (const b of batches) {
    const since = new Date().toISOString();
    const poRes = await command('inbound.createPo', {
      supplier_code: suppliers[receipts % suppliers.length].supplier_code,
      order_date: dayStr(-b.daysAgo - 1),
      release: true,
      lines: b.lines.map(([sku, qty]) => ({ sku_code: sku.sku_code, order_qty: qty })),
    });
    const asnRes = await command('inbound.createAsn', { po_no: poRes.po.po_no, submit: true });
    const asnNo = asnRes.asn.asn_no;
    const asnLines = await db.all('asn_line', { where: { asn_no: asnNo } });
    const arr = await command('inbound.arrive', {
      asn_no: asnNo,
      lines: asnLines.map(l => ({ line_no: l.line_no, actual_qty: l.expected_qty })),
    });
    const rcLines = await db.all('receipt_line', { where: { receipt_no: arr.receiptNo } });
    const qcLines = rcLines.map(l => {
      const sku = skus.find(s => s.sku_code === l.sku_code);
      const isSerial = sku && sku.is_serial;
      return {
        line_no: l.line_no,
        qc_qty_ok: l.actual_qty,
        qc_qty_ng: 0,
        sns: isSerial
          ? Array.from({ length: num(l.actual_qty) }, () => nextImei(sku.category))
          : [],
      };
    });
    const qc = await command('inbound.qc', { receipt_no: arr.receiptNo, lines: qcLines });
    const puLines = await db.all('putaway_task_line', { where: { putaway_no: qc.putawayNo } });
    await command('inbound.putaway', {
      putaway_no: qc.putawayNo,
      lines: puLines.map(l => ({ line_no: l.line_no, target_location: l.suggest_location, actual_qty: l.qty })),
    });
    receipts += 1;
    await shiftBack(since, b.daysAgo);
  }
  log.push(`入库：${receipts} 批到货，分布在 D-6 / D-4 / D-2，序列号 ${snSns.length} 台`);

  /* ---------- 3. 出库：10 张订单停在不同环节 ---------- */
  const stages = ['shipped', 'shipped', 'shipped', 'shipped', 'packed', 'packed', 'checked', 'picked', 'waved', 'allocated'];
  const made = [];
  let seq = 0;

  // 按"实际到货的可用量"给每张订单分配 SKU 与数量，避免演示数据把自己分配爆
  const budget = new Map();
  for (const l of await db.all('inventory_lot')) {
    if (l.stock_status === 'GOOD') budget.set(l.sku_code, (budget.get(l.sku_code) || 0) + num(l.qty_available));
  }
  const takeLine = (pool, want) => {
    const cands = pool
      .filter(s => (budget.get(s.sku_code) || 0) > 2)
      .sort((a, b) => (budget.get(b.sku_code) || 0) - (budget.get(a.sku_code) || 0));
    if (!cands.length) return null;
    const sku = cands[0];
    const qty = Math.min(want, Math.max(1, (budget.get(sku.sku_code) || 0) - 2));
    budget.set(sku.sku_code, (budget.get(sku.sku_code) || 0) - qty);
    return { sku_code: sku.sku_code, require_qty: qty };
  };

  const pickAll = async (pickingNo, shortFirst = false) => {
    const lines = await db.all('picking_task_line', { where: { picking_no: pickingNo } });
    return command('outbound.confirmPicking', {
      picking_no: pickingNo,
      lines: lines.map((l, i) => ({
        line_no: l.line_no,
        actual_qty: shortFirst && i === 0 ? Math.max(0, num(l.require_qty) - 1) : num(l.require_qty),
      })),
    });
  };

  const doCheck = async orderNo => {
    const lines = await db.all('sales_order_line', { where: { order_no: orderNo } });
    const allocs = await db.all('outbound_allocation', { where: { order_no: orderNo } });
    return command('outbound.check', {
      order_no: orderNo,
      carton_count: 2, weight: 2.4, volume: 0.014, pack_material: '3号箱',
      lines: lines.map(l => ({
        line_no: l.line_no,
        actual_qty: allocs.filter(a => a.line_no === l.line_no).reduce((x, a) => x + num(a.qty_picked), 0),
      })),
    });
  };

  for (let i = 0; i < cfg.orders; i += 1) {
    const stage = stages[i % stages.length];
    seq += 1;
    const daysAgo = Math.max(0, 5 - Math.floor(i / 2));
    const since = new Date().toISOString();
    const c = customers[i % customers.length];

    const lines = [
      takeLine(phones, 2 + (i % 3)),
      takeLine(ears, 3 + (i % 4)),
    ].filter(Boolean);
    if (!lines.length) break;

    const order = await command('outbound.createOrder', {
      customer_code: c.customer_code,
      order_type: i % 2 ? 'ECOM' : 'RETAIL',
      priority: i % 5 === 1 ? 'URGENT' : i % 3 === 0 ? 'HIGH' : 'NORMAL',
      promised_ship_at: dayStr(-daysAgo + (i % 4 === 0 ? -1 : 1)),
      submit: true,
      lines,
    });

    const orderNo = order.order.order_no;
    let shipping = null;
    if (stage !== 'allocated') {
      const w = await command('outbound.createWave', { order_nos: [orderNo] });
      shipping = w.picking.picking_no;
      if (stage !== 'waved') {
        const shortPick = stage === 'picked' && i % 2 === 0;
        await pickAll(w.picking.picking_no, shortPick);
        // 短拣自动开单后立刻闭环（走"按实拣数量继续发运"），让订单能继续往下走
        if (shortPick) {
          const auto = (await db.all('exception_ticket')).filter(t => t.doc_no === orderNo && t.status !== 'CLOSED');
          for (const t of auto) {
            try {
              await command('exception.handle', {
                exception_no: t.exception_no,
                handle_type: 'ACCEPT_AS_IS',
                remark: '演示：货架实存不足，已确认按实拣数量发运',
              });
            } catch (e) { console.warn('[demo] 短拣闭环失败', e && e.message); }
          }
        }
        if (['checked', 'packed', 'shipped'].includes(stage)) await doCheck(orderNo);
        if (['packed', 'shipped'].includes(stage)) {
          await command('outbound.pack', {
            order_no: orderNo, carton_count: 1 + (i % 2), weight: 1.2 + i * 0.1,
            volume: 0.008, pack_material: '5号箱',
          });
        }
        if (stage === 'shipped') {
          await command('outbound.ship', {
            order_no: orderNo,
            carrier_code: carriers[i % carriers.length].carrier_code,
            waybill_no: `SF${Date.now().toString().slice(-8)}${i}`,
            carton_count: 1 + (i % 2),
          });
        }
      }
    }
    made.push({ order_no: orderNo, stage, picking_no: shipping });
    await shiftBack(since, daysAgo + (stage === 'shipped' ? 0 : 0));
  }
  log.push(`出库：${made.length} 张订单（已发运 ${made.filter(m => m.stage === 'shipped').length} / 待发运 ${made.filter(m => m.stage === 'packed').length} / 中间态若干）`);

  /* ---------- 4. 在库作业：移库 + 盘点（带差异，自动开单并闭环） ---------- */
  const lots = await db.all('inventory_lot');
  const src = lots
    .filter(l => l.stock_status === 'GOOD' && num(l.qty_available) >= 4)
    .sort((a, b) => num(b.qty_available) - num(a.qty_available))[0];
  let moveNo = '';
  if (src) {
    const used = new Map();
    for (const l of lots) used.set(l.location_code, (used.get(l.location_code) || 0) + num(l.qty_on_hand));
    const target = (await db.all('location', { where: { status: 'AVAILABLE' } }))
      .filter(l => l.location_code !== src.location_code && l.zone_code === src.zone_code)
      .find(l => num(l.capacity_qty) - (used.get(l.location_code) || 0) >= 3);
    if (target) {
      const since = new Date().toISOString();
      const mv = await command('inventory.createMove', {
        move_type: 'NORMAL',
        remark: '库位整理：散箱并入同巷道邻近货位',
        lines: [{
          sku_code: src.sku_code, batch_no: src.batch_no, stock_status: src.stock_status,
          from_location: src.location_code, to_location: target.location_code, qty: 3,
        }],
      });
      moveNo = mv.move_no;
      await command('inventory.executeMove', { move_no: moveNo });
      await shiftBack(since, 3);
    }
  }

  const stGen = await command('inventory.generateStocktake', {
    take_type: 'CYCLE', plan_date: dayStr(-1), zone_code: 'Z-STO',
  });
  const stNo = stGen.stocktake_no;
  const stLines = (await db.all('stocktake_line')).filter(l => l.stocktake_no === stNo)
    .sort((a, b) => num(a.line_no) - num(b.line_no));
  const bad = stLines.find(l => num(l.book_qty) >= 3) || stLines[0];
  const submitted = await command('inventory.submitStocktakeCount', {
    stocktake_no: stNo,
    counts: stLines.map(l => ({
      line_no: l.line_no,
      count_qty: l === bad ? Math.max(0, num(l.book_qty) - 1) : num(l.book_qty),
      remark: l === bad ? '货架最上层少 1 台，疑似漏扫' : '',
    })),
  });
  for (const no of submitted.tickets) {
    await command('exception.handle', {
      exception_no: no, handle_type: 'ACCEPT_AS_IS', remark: '盘亏属实，按实盘数调整结账',
    });
  }
  await command('inventory.postStocktake', { stocktake_no: stNo });

  log.push(`在库：移库 ${moveNo || '-'}，盘点 ${stNo}（${stLines.length} 行，差异 ${submitted.diff_count} 行已闭环过账）`);

  /* ---------- 4.5 给手持端留三件"真活" ---------- */
  // 演示数据如果每张单都走到底，PDA 的收货/上架/盘点页打开全是空的，
  // 看起来像坏掉了。这里刻留一张待收货 ASN、一张上架中任务、一张待盘点单。
  const pdaTodo = { asnNo: '', putawayNo: '', stocktakeNo: '' };
  const sincePda = new Date().toISOString();

  // (a) 只建预约不登记到货
  const poWait = await command('inbound.createPo', {
    supplier_code: suppliers[1 % suppliers.length].supplier_code,
    order_date: dayStr(0), release: true,
    lines: [{ sku_code: (watches[0] || phones[0]).sku_code, order_qty: 10 }],
  });
  pdaTodo.asnNo = (await command('inbound.createAsn', { po_no: poWait.po.po_no, submit: true })).asn.asn_no;

  // (b) 收货 + 质检走完，只上第一行，第二行留在暂存位 → 任务停在「上架中」
  const halfA = ears[1] || ears[0];
  const halfB = chargers[0] || ears[0];
  const poHalf = await command('inbound.createPo', {
    supplier_code: suppliers[0].supplier_code,
    order_date: dayStr(-1), release: true,
    lines: [
      { sku_code: halfA.sku_code, order_qty: 5 },
      ...(halfB.sku_code !== halfA.sku_code ? [{ sku_code: halfB.sku_code, order_qty: 8 }] : []),
    ],
  });
  const asnHalfNo = (await command('inbound.createAsn', { po_no: poHalf.po.po_no, submit: true })).asn.asn_no;
  const halfAsnLines = (await db.all('asn_line', { where: { asn_no: asnHalfNo } }))
    .sort((a, b) => num(a.line_no) - num(b.line_no));
  const halfArr = await command('inbound.arrive', {
    asn_no: asnHalfNo,
    lines: halfAsnLines.map(l => ({ line_no: l.line_no, actual_qty: l.expected_qty })),
  });
  const halfRcLines = (await db.all('receipt_line', { where: { receipt_no: halfArr.receiptNo } }))
    .sort((a, b) => num(a.line_no) - num(b.line_no));
  const halfQc = await command('inbound.qc', {
    receipt_no: halfArr.receiptNo,
    lines: halfRcLines.map(l => {
      const sku = skus.find(s => s.sku_code === l.sku_code);
      return {
        line_no: l.line_no,
        qc_qty_ok: l.actual_qty,
        qc_qty_ng: 0,
        sns: sku && sku.is_serial
          ? Array.from({ length: num(l.actual_qty) }, () => nextImei(sku.category))
          : [],
      };
    }),
  });
  receipts += 1;
  if (halfQc.putawayNo) {
    pdaTodo.putawayNo = halfQc.putawayNo;
    const puHalf = (await db.all('putaway_task_line', { where: { putaway_no: halfQc.putawayNo } }))
      .sort((a, b) => num(a.line_no) - num(b.line_no));
    await command('inbound.putaway', {
      putaway_no: halfQc.putawayNo,
      // 未传数量的行按「应上数量」处理，所以剩下的行必须显式给 0，否则会被整单上完
      lines: puHalf.map((l, i) => (i === 0
        ? { line_no: l.line_no, target_location: l.suggest_location, actual_qty: l.qty }
        : { line_no: l.line_no, actual_qty: 0 })),
    });
  }

  // (c) 生成一张循环盘点单但不录入实盘
  pdaTodo.stocktakeNo = (await command('inventory.generateStocktake', {
    take_type: 'CYCLE', plan_date: dayStr(0), zone_code: 'Z-STO',
  })).stocktake_no;

  await shiftBack(sincePda, 1);
  log.push(`PDA 待办：待收货 ${pdaTodo.asnNo}、上架中 ${pdaTodo.putawayNo || '-'}、待盘点 ${pdaTodo.stocktakeNo}`);

  /* ---------- 5. 报损调整（让流水类型更完整） ---------- */
  const adjLot = (await db.all('inventory_lot')).find(l => l.stock_status === 'GOOD' && num(l.qty_available) >= 2);
  if (adjLot) {
    const adj = await command('inventory.createAdjust', {
      adjust_type: 'DAMAGE', reason_code: 'BROKEN_SCREEN',
      remark: '抽检发现屏幕碎裂，报损处理',
      lines: [{
        sku_code: adjLot.sku_code, batch_no: adjLot.batch_no, location_code: adjLot.location_code,
        stock_status: adjLot.stock_status, book_qty: num(adjLot.qty_available),
        actual_qty: num(adjLot.qty_available) - 1, reason: '屏幕碎裂',
      }],
    });
    await command('inventory.submitAdjust', { adjust_no: adj.adjust_no });
    await command('inventory.approveAdjust', { adjust_no: adj.adjust_no, approved: true, remark: '情况属实，同意报损' });
    await command('inventory.executeAdjust', { adjust_no: adj.adjust_no });
    log.push(`调整：${adj.adjust_no} 报损 1 件（走完提交→审批→执行）`);
  }

  /* ---------- 6. 人工异常 + 预警 ---------- */
  const excNos = [];
  const manual = [
    {
      exc_type: 'LOC_OVERFLOW', level: 'L1',
      sku_code: phones[0].sku_code,
      description: '上架时目标货位剩余容量不足，需人工指定备选库位',
    },
    {
      exc_type: 'INBOUND_DAMAGE', level: 'L2',
      sku_code: (watches[0] || phones[0]).sku_code,
      expect_qty: 2, actual_qty: 1,
      description: '到货外箱受挤压，1 台表壳有划痕，已隔离待判定',
    },
  ];
  for (const m of manual) {
    const r = await command('exception.register', m);
    excNos.push(r.ticket.exception_no);
  }
  await command('exception.claim', { exception_no: excNos[1] });

  const alertRes = await command('alert.scan', {});

  // 让闭环工单的"处理时长"看起来像真干过活（1~5 小时）
  await shapeTicketDuration(3);
  log.push(`异常：人工登记 ${excNos.length} 张（1 张处理中），预警扫描新增 ${alertRes.created} 条`);

  /* ---------- 7. 汇总 ---------- */
  const finalLots = await db.all('inventory_lot');
  const count = async t => (await db.all(t)).length;
  const summary = {
    receipts,
    orders: made.length,
    shipments: await count('shipment'),
    pickings: await count('picking_task'),
    checks: await count('check_pack'),
    serials: await count('serial_number'),
    exceptions: await count('exception_ticket'),
    alerts: await count('alert_record'),
    ledger: await count('inventory_ledger'),
    stocktakeNo: stNo,
    moveNo,
    pdaTodo,
    onHand: finalLots.reduce((a, l) => a + num(l.qty_on_hand), 0),
  };

  return { log, summary, orders: made };
}

export default { generateDemo };
