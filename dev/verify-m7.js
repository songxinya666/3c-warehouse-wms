/**
 * verify-m7.js — 演示数据生成器 + 序列号追溯验收（临时脚本，验收后可删）
 *
 * 一个"能一键生成演示数据"的系统，最怕生成出来的数据自己不自洽：
 * 盘点过不了账、KPI 全是空值、趋势图只有今天一根柱子。
 * 这里就把这些点全部量化断言一遍，并且验证两次生成的结果稳定（幂等）。
 */

export async function run() {
  const { db } = await import('/js/data/datastore.js');
  const demo = await import('/js/services/demoDataService.js?t=' + Date.now());
  const checks = [];
  const ok = (name, cond, detail = '') => checks.push({ name, pass: !!cond, detail });
  const num = v => Number(v) || 0;

  /* ---------- 第一次生成 ---------- */
  const t0 = performance.now();
  const r1 = await demo.generateDemo({ orders: 10 });
  const ms = Math.round(performance.now() - t0);
  const s = r1.summary;
  ok('生成器：一次跑通全链路', s.receipts >= 3 && s.orders === 10 && s.shipments > 0 && s.ledger > 40,
    `${ms}ms · 收货 ${s.receipts} 批 / 订单 ${s.orders} 张 / 发运 ${s.shipments} 单 / 流水 ${s.ledger} 条`);
  ok('生成器：性能可接受（<5s）', ms < 5000, `${ms}ms`);
  ok('生成器：给 PDA 留了待办（待收货 / 上架中 / 待盘点）',
    !!(s.pdaTodo && s.pdaTodo.asnNo && s.pdaTodo.putawayNo && s.pdaTodo.stocktakeNo),
    s.pdaTodo ? `ASN ${s.pdaTodo.asnNo} / 上架 ${s.pdaTodo.putawayNo} / 盘点 ${s.pdaTodo.stocktakeNo}` : '缺少 pdaTodo');

  /* ---------- 数据自洽 ---------- */
  const lots = await db.all('inventory_lot');
  const led = await db.all('inventory_ledger');
  const tickets = await db.all('exception_ticket');
  const sns = await db.all('serial_number');
  const evs = await db.all('serial_event');
  const stLines = await db.all('stocktake_line');
  const orders = await db.all('sales_order');

  const sumByLot = new Map();
  for (const x of led) {
    const k = `${x.sku_code}|${x.batch_no}|${x.location_code}|${x.stock_status}`;
    sumByLot.set(k, (sumByLot.get(k) || 0) + num(x.qty_change));
  }
  const rollBad = lots.filter(l => (sumByLot.get(`${l.sku_code}|${l.batch_no}|${l.location_code}|${l.stock_status}`) || 0) !== num(l.qty_on_hand));
  ok('生成后：流水可还原每个批次结存', rollBad.length === 0, `不一致 ${rollBad.length} 个批次`);

  const formBad = lots.filter(l => num(l.qty_available) !== num(l.qty_on_hand) - num(l.qty_locked) - num(l.qty_frozen));
  ok('生成后：可用量公式自洽', formBad.length === 0, `不一致 ${formBad.length} 个批次`);

  const negBad = lots.filter(l => num(l.qty_on_hand) < 0 || num(l.qty_locked) < 0 || num(l.qty_frozen) < 0);
  ok('生成后：无负数库存', negBad.length === 0, `异常 ${negBad.length} 个批次`);

  const lockSum = lots.reduce((a, l) => a + num(l.qty_locked), 0);
  const allocs = await db.all('outbound_allocation');
  const allocLock = allocs.filter(a => a.status === 'LOCKED').reduce((a, x) => a + num(x.qty_alloc) - num(x.qty_picked), 0);
  ok('生成后：锁定守恒（台账锁定 = 分配未拣）', lockSum === allocLock, `台账 ${lockSum} vs 分配 ${allocLock}`);

  const stageCount = {};
  for (const o of orders) stageCount[o.status] = (stageCount[o.status] || 0) + 1;
  ok('生成后：订单覆盖多个环节', Object.keys(stageCount).length >= 4,
    Object.entries(stageCount).map(([k, v]) => `${k}:${v}`).join(' '));

  /* ---------- 跨天分布（趋势图不能只有一根柱） ---------- */
  const days = new Set(led.map(x => String(x.created_at).slice(0, 10)));
  ok('生成后：流水分布在多个自然日', days.size >= 3, `${days.size} 天：${[...days].sort().join(' / ')}`);

  const inboundDays = new Set(led.filter(x => num(x.qty_change) > 0 && x.biz_type === 'PUTAWAY').map(x => String(x.created_at).slice(0, 10)));
  const outboundDays = new Set(led.filter(x => x.biz_type === 'PICK').map(x => String(x.created_at).slice(0, 10)));
  ok('生成后：出入库都跨天分布', inboundDays.size >= 2 && outboundDays.size >= 2,
    `入库 ${inboundDays.size} 天 / 出库 ${outboundDays.size} 天`);

  /* ---------- KPI 可用性 ---------- */
  const kpi = await import('/js/services/kpiService.js');
  const metrics = await kpi.computeMetrics();
  const nulls = Object.values(metrics).filter(m => m.value === null).map(m => m.name);
  ok('生成后：KPI 8 项全部有值', nulls.length === 0,
    nulls.length ? `无值：${nulls.join('、')}` : Object.values(metrics).map(m => `${m.key}=${m.value}`).join(' '));

  const overview = await kpi.getOverview();
  ok('生成后：近 7 天趋势有数据', Object.values(overview.trend).filter(x => x.in || x.out).length >= 3,
    Object.entries(overview.trend).map(([d, v]) => `${d.slice(5)}=${v.in}/${v.out}`).join(' '));

  /* ---------- 异常链路 ---------- */
  const closed = tickets.filter(t => t.status === 'CLOSED');
  ok('生成后：存在已闭环工单且处理时长 > 0', closed.length > 0 && closed.every(t => num(t.duration_min) > 0),
    `闭环 ${closed.length} 张，时长 ${closed.map(t => (num(t.duration_min) / 60).toFixed(1) + 'h').join('/')}`);
  ok('生成后：存在未闭环工单（异常处理台不是空的）',
    tickets.some(t => ['OPEN', 'CLAIMED', 'PROCESSING', 'PENDING_VERIFY'].includes(t.status)),
    `${tickets.length} 张工单`);

  /* ---------- 序列号追溯 ---------- */
  ok('生成后：每台序列号都有轨迹', sns.every(x => evs.some(e => e.sn === x.sn)), `${sns.length} 台 / ${evs.length} 条事件`);
  const shippedSns = sns.filter(x => x.sn_status === 'SHIPPED');
  ok('生成后：已发运序列号都挂发运单', shippedSns.length > 0 && shippedSns.every(x => x.shipment_no && x.outbound_at),
    `${shippedSns.length} 台`);

  const sample = shippedSns[0];
  if (sample) {
    const chain = evs.filter(e => e.sn === sample.sn).map(e => e.event_type);
    ok('序列号追溯：发运样本轨迹包含 收货→上架→拣货→复核→发运',
      ['INBOUND', 'PUTAWAY', 'PICK', 'CHECK', 'SHIP'].every(t => chain.includes(t)),
      `${sample.sn}: ${chain.join(' → ')}`);
  }

  /* ---------- 幂等：再生成一次结果稳定 ---------- */
  const r2 = await demo.generateDemo({ orders: 10 });
  const s2 = r2.summary;
  ok('幂等：重复生成不叠加旧数据',
    Math.abs(s2.orders - s.orders) <= 0 && s2.receipts === s.receipts && Math.abs(s2.ledger - s.ledger) <= 6,
    `第一次 ${s.orders} 单 / ${s.ledger} 流水，第二次 ${s2.orders} 单 / ${s2.ledger} 流水`);

  const failed = checks.filter(c => !c.pass);
  return { passed: checks.length - failed.length, total: checks.length, checks, fails: failed };
}
