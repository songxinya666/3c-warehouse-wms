/**
 * statsService.js — 待办计数与轻量统计
 */

import { db } from '../data/datastore.js?v=1.0.17';

export async function getTodoCounts() {
  const openExcStatus = { in: ['OPEN', 'CLAIMED', 'PROCESSING', 'PENDING_VERIFY'] };
  const [
    receivingTodo, putawayPending, soAllocated, pickingPending,
    checkPending, shipPending, stocktakeCounting, exceptionOpen,
    lowStockAlert,
  ] = await Promise.all([
    // 待收货/质检：ASN 已预约但还没登记到货 + 收货单还没完成质检
    Promise.all([
      db.count('asn', { where: { status: 'SUBMITTED' } }),
      db.count('receipt', { where: { status: { in: ['CREATED', 'IN_QC'] } } }),
    ]).then(([a, b]) => a + b),
    db.count('putaway_task', { where: { status: { in: ['CREATED', 'IN_PROGRESS'] } } }),
    db.count('sales_order', { where: { status: 'ALLOCATED' } }),
    db.count('picking_task', { where: { status: { in: ['CREATED', 'ASSIGNED', 'PICKING', 'SHORT_PICKED'] } } }),
    db.count('sales_order', { where: { status: { in: ['PICKED', 'CHECKED'] } } }),
    db.count('sales_order', { where: { status: 'PACKED' } }),
    db.count('stocktake_task', { where: { status: { in: ['CREATED', 'ASSIGNED', 'COUNTING', 'COUNTED', 'REVIEWED'] } } }),
    db.count('exception_ticket', { where: { status: openExcStatus } }),
    db.count('alert_record', { where: { status: 'OPEN' } }),
  ]);
  return {
    receivingTodo, putawayPending, soAllocated, pickingPending,
    checkPending, shipPending, stocktakeCounting, exceptionOpen, lowStockAlert,
  };
}

/** 顶部/左侧徽标刷新 */
export async function refreshTodos() {
  try {
    const counts = await getTodoCounts();
    const { setTodoCounts } = await import('../ui/shell.js?v=1.0.17');
    setTodoCounts(counts);
    return counts;
  } catch (e) {
    console.warn('[stats] 待办统计失败', e);
    return {};
  }
}
