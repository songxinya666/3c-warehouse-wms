/**
 * verify-order-picked.js — 异常闭环回写订单已拣数量（临时验收脚本）
 *
 * 复现的问题：短拣 → 拣货差异异常 → 补拣完成后分配行已经拣满，
 * 但「出库复核」页的「已拣」还是 0，拣货差异显示 -110。
 * 原因：只有「拣货确认」会走 refreshOrderPicked 回写 sales_order.picked_qty，
 * 异常闭环（补拣 / 改量 / 直接结案放行）不经过那条路。
 */

const NO = 'SO-TEST-ORDER-PICKED';

export async function run() {
  const { adapter } = await import('/js/data/datastore.js');
  const { syncOrderPicked } = await import('/js/services/exceptionService.js?t=' + Date.now());
  const checks = [];
  const ok = (name, cond, detail = '') => checks.push({ name, pass: !!cond, detail });
  const n = v => Number(v) || 0;

  const clear = () => adapter.transactionAll(async tx => {
    await tx.del('sales_order', NO);
    await tx.removeWhere('sales_order_line', { where: { order_no: NO } });
    await tx.removeWhere('outbound_allocation', { where: { order_no: NO } });
  });

  const seed = () => adapter.transactionAll(async tx => {
    await tx.put('sales_order', {
      order_no: NO, customer_name: '测试客户', status: 'EXCEPTION_HOLD',
      total_qty: 110, allocated_qty: 110, picked_qty: 0, exception_flag: true,
    });
    await tx.put('sales_order_line', { order_no: NO, line_no: 1, sku_code: 'A', require_qty: 80, allocated_qty: 80, picked_qty: 0, status: 'ALLOCATED' });
    await tx.put('sales_order_line', { order_no: NO, line_no: 2, sku_code: 'B', require_qty: 30, allocated_qty: 30, picked_qty: 0, status: 'ALLOCATED' });
    await tx.put('outbound_allocation', { order_no: NO, line_no: 1, alloc_seq: 1, sku_code: 'A', qty_alloc: 80, qty_picked: 78, status: 'PARTIAL' });
    await tx.put('outbound_allocation', { order_no: NO, line_no: 2, alloc_seq: 1, sku_code: 'B', qty_alloc: 30, qty_picked: 30, status: 'PICKED' });
  });

  const setPicked = (lineNo, qty, status) => adapter.transactionAll(async tx => {
    const a = await tx.get('outbound_allocation', [NO, lineNo, 1]);
    await tx.put('outbound_allocation', { ...a, qty_picked: qty, status });
  });

  await clear();

  /* ---------- 1. 短拣（78/80）回写 ---------- */
  await seed();
  let total = await adapter.transactionAll(tx => syncOrderPicked(tx, NO));
  let so = await adapter.get('sales_order', NO);
  let lines = await adapter.all('sales_order_line', { where: { order_no: NO } });
  ok('短拣回写：表头已拣 = 分配行实拣之和', total === 108 && n(so.picked_qty) === 108, `函数返回 ${total} / 表头 ${so.picked_qty}`);
  ok('短拣回写：78/80 → PARTIAL、30/30 → PICKED',
    lines.find(l => l.line_no === 1).status === 'PARTIAL' && lines.find(l => l.line_no === 2).status === 'PICKED',
    lines.map(l => `${l.line_no}:${l.status}`).join(' '));

  /* ---------- 2. 补拣后（80/80）回写 ---------- */
  await setPicked(1, 80, 'PICKED');
  total = await adapter.transactionAll(tx => syncOrderPicked(tx, NO));
  so = await adapter.get('sales_order', NO);
  lines = await adapter.all('sales_order_line', { where: { order_no: NO } });
  ok('补拣回写：表头已拣 0 → 110', total === 110 && n(so.picked_qty) === 110, `表头 ${so.picked_qty}`);
  ok('补拣回写：订单行全部 PICKED', lines.every(l => l.status === 'PICKED'), lines.map(l => `${l.line_no}:${l.picked_qty}/${l.require_qty}`).join(' '));

  /* ---------- 3. 订单改量（按实拣收口） ---------- */
  await seed();
  await setPicked(1, 75, 'PICKED');
  total = await adapter.transactionAll(tx => syncOrderPicked(tx, NO, { collapse: true }));
  so = await adapter.get('sales_order', NO);
  lines = await adapter.all('sales_order_line', { where: { order_no: NO } });
  const l1 = lines.find(l => l.line_no === 1);
  ok('改量收口：需求 110 → 105、已拣 105', n(so.total_qty) === 105 && n(so.picked_qty) === 105, `总需求 ${so.total_qty} / 已拣 ${so.picked_qty}`);
  ok('改量收口：短拣行应拣收口到 75 且无差异', l1.require_qty === 75 && l1.picked_qty === 75 && l1.status === 'PICKED', `行1 ${l1.picked_qty}/${l1.require_qty} ${l1.status}`);

  /* ---------- 4. 幂等 ---------- */
  const t1 = await adapter.transactionAll(tx => syncOrderPicked(tx, NO, { collapse: true }));
  const t2 = await adapter.transactionAll(tx => syncOrderPicked(tx, NO, { collapse: true }));
  ok('重复执行稳定（幂等）', t1 === t2 && t2 === 105, `${t1} / ${t2}`);

  await clear();
  return checks;
}
