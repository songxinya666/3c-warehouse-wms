/**
 * returnService.js — 退货单（RTV）后续动作
 *
 * 退货单由「异常处理 → 退换（退货换新）」生成，生成时已完成：
 *   ① 不良品出库扣减（流水 RETURN_OUT）
 *   ② 采购单已到货量回冲
 * 本文件只负责退货单自身的状态收口：
 *   PENDING（待取货/待补发）→ REPLACED（已换新）/ CLOSED（结案）
 *
 * 换新货到货仍走「ASN 预约 → 入库预检 → 质检 → 上架」标准链路，不在这里直接入账。
 */

import { registerCommand } from '../data/datastore.js?v=1.0.17';
import { BizError, ERR } from '../core/errors.js?v=1.0.17';
import { num } from '../core/utils.js?v=1.0.17';
import { nowIso } from '../core/format.js?v=1.0.17';
import { logStatus } from './auditService.js?v=1.0.17';
import { operatorName } from './authService.js?v=1.0.17';

const CASE_STATUS = ['PENDING', 'REPLACED', 'CLOSED', 'CANCELLED'];
const STATUS_NAME = { PENDING: '待取货/待补发', REPLACED: '已换新', CLOSED: '已结案', CANCELLED: '已撤销' };

async function loadOrder(tx, returnNo) {
  if (!returnNo) throw new BizError(ERR.VALIDATION, '未指定退货单号');
  const order = await tx.get('return_order', returnNo);
  if (!order) throw new BizError(ERR.NOT_FOUND, `退货单 ${returnNo} 不存在`);
  if (order.status === 'CANCELLED') throw new BizError(ERR.VALIDATION, `退货单 ${returnNo} 已撤销`);
  if (order.status === 'CLOSED') throw new BizError(ERR.VALIDATION, `退货单 ${returnNo} 已结案`);
  if (!CASE_STATUS.includes(order.status)) {
    throw new BizError(ERR.VALIDATION, `退货单状态异常：${order.status}`);
  }
  return order;
}

/** 登记换新到货：记录供应商补发数量，补齐后状态转「已换新」 */
registerCommand('return.markReplaced', async (payload, tx) => {
  const operator = operatorName();
  const order = await loadOrder(tx, payload.return_no);

  const exchangeQty = num(order.exchange_qty);
  const done = num(order.replaced_qty);
  const incoming = payload.qty === undefined || payload.qty === '' ? exchangeQty - done : num(payload.qty);
  if (!(incoming > 0)) throw new BizError(ERR.VALIDATION, '补发数量必须大于 0');
  if (done + incoming > exchangeQty) {
    throw new BizError(ERR.VALIDATION,
      `补发数量超出：退货 ${exchangeQty} 件，已补发 ${done} 件，本次最多 ${exchangeQty - done} 件`);
  }

  const replacedQty = done + incoming;
  const to = replacedQty >= exchangeQty ? 'REPLACED' : order.status;
  const next = {
    ...order,
    replaced_qty: replacedQty,
    status: to,
    replaced_at: nowIso(),
    remark: payload.remark ? `${order.remark}｜${payload.remark}` : order.remark,
  };
  await tx.put('return_order', next);
  await logStatus(tx, {
    docType: 'RETURN', docNo: order.return_no, from: order.status, to,
    action: `登记换新到货 ${incoming} 件`, reason: payload.remark || '',
  });

  return {
    order: next,
    incoming,
    closed: to === 'REPLACED',
    events: [['doc:changed', { docType: 'RETURN' }]],
  };
});

/** 结案：供应商不再补发（转索赔 / 差价冲抵等），必填原因 */
registerCommand('return.close', async (payload, tx) => {
  const order = await loadOrder(tx, payload.return_no);
  const why = String(payload.reason || payload.remark || '').trim();
  if (why.length < 4) throw new BizError(ERR.VALIDATION, '结案原因必填（不少于 4 个字），会写入状态流水');

  const next = { ...order, status: 'CLOSED', closed_at: nowIso(), close_reason: why };
  await tx.put('return_order', next);
  await logStatus(tx, {
    docType: 'RETURN', docNo: order.return_no, from: order.status, to: 'CLOSED', action: '退货单结案', reason: why,
  });

  return { order: next, events: [['doc:changed', { docType: 'RETURN' }]] };
});

export { STATUS_NAME };
