/**
 * kpiService.js — KPI 指标口径与计算
 * 每个指标必须有明确公式与数据来源，看板上可展示口径说明。
 */

import { db } from '../data/datastore.js?v=1.0.17';
import { num } from '../core/utils.js?v=1.0.17';
import { THRESHOLDS } from '../core/config.js?v=1.0.17';
import { toDate, minutesBetween, dateStr } from '../core/format.js?v=1.0.17';

const safeDiv = (a, b) => (b ? a / b : 0);

/* ============================ 指标定义 ============================ */

export const METRICS = [
  {
    key: 'stock_accuracy',
    name: '库存准确率',
    unit: '%',
    better: 'up',
    target: 0.98,
    formula: '账实一致的盘点行数 ÷ 盘点总行数（差异在容差内视为一致）',
    source: '盘点明细 stocktake_line',
  },
  {
    key: 'otif',
    name: '订单准时满足率',
    unit: '%',
    better: 'up',
    target: 0.95,
    formula: '承诺时间前「按订单量全额发运」的订单数 ÷ 已到期订单数',
    source: '出库订单 + 发运单',
  },
  {
    key: 'on_time_ship',
    name: '准时发货率',
    unit: '%',
    better: 'up',
    target: 0.95,
    formula: '实发时间 ≤ 承诺发货时间的订单数 ÷ 已发运订单数',
    source: '出库订单 + 发运单',
  },
  {
    key: 'upph',
    name: 'UPPH 人时拣货件数',
    unit: '件/人时',
    better: 'up',
    target: 60,
    formula: '拣货总件数 ÷ 拣货总工时（小时）',
    source: '拣货作业 picking_task',
  },
  {
    key: 'loc_utilization',
    name: '库位利用率',
    unit: '%',
    better: 'up',
    target: 0.85,
    formula: '有库存的可用库位数 ÷ 可用库位总数',
    source: '库位档案 + 库存台账',
  },
  {
    key: 'dio',
    name: '库存周转天数',
    unit: '天',
    better: 'down',
    target: 30,
    formula: '期间平均库存金额 ÷ 期间出库金额 × 期间天数',
    source: '库存台账 + 库存流水',
  },
  {
    key: 'variance_rate',
    name: '盘盈亏率',
    unit: '%',
    better: 'down',
    target: 0.01,
    formula: 'Σ|盘盈亏数量| ÷ Σ账存数量',
    source: '盘点明细',
  },
  {
    key: 'exc_avg_hours',
    name: '异常平均处理时长',
    unit: '小时',
    better: 'down',
    target: 4,
    formula: 'Σ(关闭时间 − 登记时间) ÷ 已关闭工单数',
    source: '异常工单',
  },
];

/* ============================ 计算实现 ============================ */

async function calcStockAccuracy() {
  const lines = await db.all('stocktake_line');
  if (!lines.length) return { value: null, num: 0, den: 0, note: '尚无盘点记录' };
  let ok = 0;
  for (const l of lines) {
    const abc = l.abc_class || 'C';
    const tol = THRESHOLDS.stocktakeTolerance[abc] ?? 0.02;
    const book = num(l.book_qty);
    const diff = Math.abs(num(l.diff_qty));
    const rate = book ? diff / book : (diff === 0 ? 0 : 1);
    if (rate <= tol) ok += 1;
  }
  return { value: safeDiv(ok, lines.length), num: ok, den: lines.length };
}

async function calcOtif() {
  const orders = await db.all('sales_order', {
    where: { status: { in: ['SHIPPED', 'CLOSED', 'PACKED', 'CHECKED', 'PICKED', 'PICKING', 'WAVED', 'ALLOCATED'] } },
  });
  const now = Date.now();
  const due = orders.filter(o => {
    const p = toDate(o.promised_ship_at);
    return p && p.getTime() <= now;
  });
  if (!due.length) return { value: null, num: 0, den: 0, note: '尚无到期订单' };
  const ok = due.filter(o => (o.status === 'SHIPPED' || o.status === 'CLOSED')
    && num(o.shipped_qty) >= num(o.total_qty) && num(o.total_qty) > 0).length;
  return { value: safeDiv(ok, due.length), num: ok, den: due.length };
}

async function calcOnTimeShip() {
  const shipped = await db.all('sales_order', { where: { status: { in: ['SHIPPED', 'CLOSED'] } } });
  if (!shipped.length) return { value: null, num: 0, den: 0, note: '尚无已发运订单' };
  const shipments = await db.all('shipment', { where: { status: { in: ['SHIPPED', 'SIGNED'] } } });
  const byOrder = new Map(shipments.map(s => [s.order_no, s]));
  let ok = 0;
  for (const o of shipped) {
    const s = byOrder.get(o.order_no);
    const promise = toDate(o.promised_ship_at);
    const actual = toDate(s?.shipped_at);
    if (promise && actual && actual.getTime() <= promise.getTime()) ok += 1;
  }
  return { value: safeDiv(ok, shipped.length), num: ok, den: shipped.length };
}

async function calcUpph() {
  const tasks = await db.all('picking_task', { where: { status: { in: ['PICKED', 'SHORT_PICKED'] } } });
  let qty = 0;
  let mins = 0;
  for (const t of tasks) {
    qty += num(t.picked_qty);
    const s = toDate(t.start_at) || toDate(t.finish_at);
    const e = toDate(t.finish_at);
    if (s && e) mins += Math.max(1, minutesBetween(s, e));
    else mins += 60;
  }
  const hours = mins / 60;
  return { value: hours ? Number((qty / hours).toFixed(1)) : 0, num: qty, den: Number(hours.toFixed(1)), note: `${qty} 件 / ${hours.toFixed(1)} 人时` };
}

async function calcLocUtilization() {
  const locs = await db.all('location', { where: { status: 'AVAILABLE' } });
  const lots = await db.all('inventory_lot', { where: { qty_on_hand: { gt: 0 } } });
  const used = new Set(lots.map(l => l.location_code));
  const usable = locs.filter(l => l.loc_type !== 'STAGING');
  return { value: safeDiv(usable.filter(l => used.has(l.location_code)).length, usable.length), num: usable.filter(l => used.has(l.location_code)).length, den: usable.length };
}

async function calcDio(days = 30) {
  const since = new Date(Date.now() - days * 86400000).toISOString();
  const [lots, ledger, skus] = await Promise.all([
    db.all('inventory_lot'),
    db.all('inventory_ledger', { where: { created_at: { gte: since } } }),
    db.all('sku'),
  ]);
  const avgAmount = lots.reduce((a, l) => a + num(l.qty_on_hand) * num(l.unit_cost), 0);

  // 本系统的出库结存发生在「拣货」环节（拣货即扣减库位），发运只释放残余锁定、不产生数量变动，
  // 所以出库金额必须把 PICK 一并计入，否则永远算不出周转天数。
  const OUT_BIZ = ['SHIP', 'PICK', 'ADJUST_OUT', 'STOCKTAKE_OUT', 'REJECT'];
  const costMap = new Map(skus.map(s => [s.sku_code, num(s.unit_cost)]));
  const outAmount = ledger
    .filter(r => OUT_BIZ.includes(r.biz_type) && num(r.qty_change) < 0)
    .reduce((a, r) => a + Math.abs(num(r.qty_change)) * (costMap.get(r.sku_code) || 0), 0);

  const dailyOut = outAmount / days;
  return {
    value: dailyOut ? Number((avgAmount / dailyOut).toFixed(1)) : null,
    num: Math.round(avgAmount),
    den: Math.round(dailyOut),
    note: `平均库存金额 ${Math.round(avgAmount).toLocaleString()} 元，近 ${days} 天日均出库 ${Math.round(dailyOut).toLocaleString()} 元`,
  };
}

async function calcVarianceRate() {
  const lines = await db.all('stocktake_line');
  if (!lines.length) return { value: null, num: 0, den: 0, note: '尚无盘点记录' };
  let diff = 0;
  let book = 0;
  for (const l of lines) {
    diff += Math.abs(num(l.diff_qty));
    book += num(l.book_qty);
  }
  return { value: safeDiv(diff, book), num: diff, den: book };
}

async function calcExcAvgHours() {
  const closed = await db.all('exception_ticket', { where: { status: 'CLOSED' } });
  if (!closed.length) return { value: null, num: 0, den: 0, note: '尚无已关闭工单' };
  let mins = 0;
  for (const t of closed) {
    const s = toDate(t.created_at);
    const e = toDate(t.closed_at);
    if (s && e) mins += Math.max(0, minutesBetween(s, e));
  }
  const hours = mins / 60;
  return { value: Number((hours / closed.length).toFixed(1)), num: closed.length, den: Number(hours.toFixed(1)) };
}

const CALCULATORS = {
  stock_accuracy: calcStockAccuracy,
  otif: calcOtif,
  on_time_ship: calcOnTimeShip,
  upph: calcUpph,
  loc_utilization: calcLocUtilization,
  dio: calcDio,
  variance_rate: calcVarianceRate,
  exc_avg_hours: calcExcAvgHours,
};

/** 计算全部指标 */
export async function computeMetrics() {
  const out = {};
  for (const m of METRICS) {
    const fn = CALCULATORS[m.key];
    if (!fn) continue;
    try {
      const r = await fn();
      out[m.key] = { ...m, ...r };
    } catch (e) {
      console.warn(`[kpi] ${m.key} 计算失败`, e);
      out[m.key] = { ...m, value: null, note: '计算失败' };
    }
  }
  return out;
}

/** 计算单个指标 */
export async function computeMetric(key) {
  const fn = CALCULATORS[key];
  if (!fn) return null;
  const meta = METRICS.find(m => m.key === key);
  const r = await fn();
  return { ...meta, ...r };
}

/* ============================ 概览数据（工作台用） ============================ */

export async function getOverview() {
  const [lots, skus, locs, ledger7, orders, excs] = await Promise.all([
    db.all('inventory_lot'),
    db.all('sku'),
    db.all('location'),
    db.all('inventory_ledger', { where: { created_at: { gte: new Date(Date.now() - 7 * 86400000).toISOString() } } }),
    db.all('sales_order'),
    db.all('exception_ticket'),
  ]);

  const stockQty = lots.reduce((a, l) => a + num(l.qty_on_hand), 0);
  const stockAmount = lots.reduce((a, l) => a + num(l.qty_on_hand) * num(l.unit_cost), 0);
  const lockedQty = lots.reduce((a, l) => a + num(l.qty_locked), 0);
  const frozenQty = lots.reduce((a, l) => a + num(l.qty_frozen), 0);

  // 库区占用
  const zoneUsage = {};
  const locZone = new Map(locs.map(l => [l.location_code, l.zone_code]));
  for (const l of lots) {
    const z = l.zone_code || locZone.get(l.location_code) || 'UNKNOWN';
    if (!zoneUsage[z]) zoneUsage[z] = { qty: 0, skuSet: new Set() };
    zoneUsage[z].qty += num(l.qty_on_hand);
    zoneUsage[z].skuSet.add(l.sku_code);
  }

  // 近 7 天出入库趋势
  const trend = {};
  for (let i = 6; i >= 0; i -= 1) {
    trend[dateStr(new Date(Date.now() - i * 86400000))] = { in: 0, out: 0 };
  }
  for (const r of ledger7) {
    const d = String(r.created_at).slice(0, 10);
    if (!trend[d]) continue;
    if (num(r.qty_change) > 0) trend[d].in += num(r.qty_change);
    else trend[d].out += Math.abs(num(r.qty_change));
  }

  // 出库 TOP SKU（近 7 天）
  const outBySku = new Map();
  for (const r of ledger7) {
    if (r.biz_type === 'SHIP') {
      outBySku.set(r.sku_code, (outBySku.get(r.sku_code) || 0) + Math.abs(num(r.qty_change)));
    }
  }
  const skuMap = new Map(skus.map(s => [s.sku_code, s]));
  const topSku = Array.from(outBySku.entries())
    .map(([code, qty]) => ({ sku_code: code, sku_name: skuMap.get(code)?.sku_name || code, qty }))
    .sort((a, b) => b.qty - a.qty)
    .slice(0, 6);

  const today = dateStr(new Date());
  const todayIn = ledger7.filter(r => String(r.created_at).slice(0, 10) === today && num(r.qty_change) > 0)
    .reduce((a, r) => a + num(r.qty_change), 0);
  const todayOut = ledger7.filter(r => String(r.created_at).slice(0, 10) === today && num(r.qty_change) < 0)
    .reduce((a, r) => a + Math.abs(num(r.qty_change)), 0);

  return {
    skuCount: skus.length,
    locCount: locs.length,
    lotCount: lots.length,
    stockQty,
    stockAmount,
    lockedQty,
    frozenQty,
    zoneUsage,
    trend,
    topSku,
    orderCount: orders.length,
    exceptionOpen: excs.filter(e => ['OPEN', 'CLAIMED', 'PROCESSING', 'PENDING_VERIFY'].includes(e.status)).length,
    todayIn,
    todayOut,
    ledger7Count: ledger7.length,
  };
}
