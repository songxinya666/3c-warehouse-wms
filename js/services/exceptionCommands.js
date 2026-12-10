/**
 * exceptionCommands.js — 异常工单业务命令（页面层唯一入口）
 *
 * 把 exceptionService 的底层能力包装成原子命令：
 *   登记 → 领取 → 处理（7 种处理方式）→ 自动解锁关联单据 / 同步库存
 *
 * 与 inbound/outbound/inventory 的自动开单共用同一工单池，人工登记的也走同一套流转。
 */

import { registerCommand } from '../data/datastore.js?v=1.0.17';
import { BizError, ERR } from '../core/errors.js?v=1.0.17';
import { assertTransition } from './stateMachine.js?v=1.0.17';
import * as excel from './exceptionService.js?v=1.0.17';
import { logStatus } from './auditService.js?v=1.0.17';
import { operatorName } from './authService.js?v=1.0.17';
import { EXC_TYPE } from '../core/enums.js?v=1.0.17';
import { HANDLE_TYPES } from '../core/config.js?v=1.0.17';

const nowIso = () => new Date().toISOString();

/** 人工登记异常单 */
registerCommand('exception.register', async (payload, tx) => {
  const operator = operatorName();
  if (!payload.exc_type || !EXC_TYPE[payload.exc_type]) {
    throw new BizError(ERR.VALIDATION, '请选择有效的异常类型');
  }
  if (!payload.description) {
    throw new BizError(ERR.VALIDATION, '请填写异常描述');
  }

  const ticket = await excel.raise(tx, {
    excType: payload.exc_type,
    docType: payload.doc_type || '',
    docNo: payload.doc_no || '',
    docLineNo: payload.doc_line_no ?? '',
    skuCode: payload.sku_code || '',
    batchNo: payload.batch_no || '',
    locationCode: payload.location_code || '',
    expectQty: payload.expect_qty,
    actualQty: payload.actual_qty,
    level: payload.level || 'L1',
    description: payload.description,
    source: 'MANUAL',
    owner: payload.owner || '',
    remark: payload.remark || '',
  });

  await logStatus(tx, {
    docType: 'EXCEPTION', docNo: ticket.exception_no, from: '', to: 'OPEN',
    action: `人工登记异常（${EXC_TYPE[payload.exc_type].name}）`,
  });

  return {
    ticket,
    events: [
      ['doc:changed', { docType: 'EXCEPTION' }],
      ['exception:opened', { no: ticket.exception_no }],
    ],
  };
});

/** 领取工单 */
registerCommand('exception.claim', async ({ exception_no: no }, tx) => {
  const operator = operatorName();
  const ticket = await tx.get('exception_ticket', no);
  if (!ticket) throw new BizError(ERR.NOT_FOUND, `工单 ${no} 不存在`);
  const next = await excel.claim(tx, { exceptionNo: no, operator });
  await logStatus(tx, { docType: 'EXCEPTION', docNo: no, from: ticket.status, to: next.status, action: '领取工单' });
  return { ticket: next, events: [['doc:changed', { docType: 'EXCEPTION' }]] };
});

/** 处理并闭环（PENDING_CHECK 只转核查，不关单） */
registerCommand('exception.handle', async (payload, tx) => {
  const operator = operatorName();
  const no = payload.exception_no;
  const ticket = await tx.get('exception_ticket', no);
  if (!ticket) throw new BizError(ERR.NOT_FOUND, `工单 ${no} 不存在`);
  if (!HANDLE_TYPES.some(h => h.code === payload.handle_type)) {
    throw new BizError(ERR.VALIDATION, `未知的处理方式：${payload.handle_type}`);
  }

  const res = await excel.handleAndClose(tx, {
    exceptionNo: no,
    handleType: payload.handle_type,
    qty: payload.qty,
    remark: payload.remark,
    operator,
  });

  const closed = res.ticket.status === 'CLOSED';
  await logStatus(tx, {
    docType: 'EXCEPTION', docNo: no, from: ticket.status, to: res.ticket.status,
    action: closed ? `处理闭环（${HANDLE_TYPES.find(h => h.code === payload.handle_type)?.name}）` : '转人工核查',
    reason: payload.remark || '',
  });

  return {
    ticket: res.ticket,
    effect: res.effect,
    closed,
    unlocked: res.unlocked || [],
    events: [
      ['doc:changed', { docType: 'EXCEPTION' }],
      ['inventory:changed', { reason: 'exception' }],
      ...(closed ? [['exception:closed', { no }]] : []),
    ],
  };
});

/** 误报作废（仅待处理可作废） */
registerCommand('exception.cancel', async ({ exception_no: no, reason }, tx) => {
  const ticket = await tx.get('exception_ticket', no);
  if (!ticket) throw new BizError(ERR.NOT_FOUND, `工单 ${no} 不存在`);
  const to = assertTransition('EXCEPTION', ticket.status, 'CANCEL');
  await tx.put('exception_ticket', {
    ...ticket,
    status: to,
    closed_at: nowIso(),
    handle_remark: reason || '误报作废',
  });
  await logStatus(tx, { docType: 'EXCEPTION', docNo: no, from: ticket.status, to, action: '误报作废', reason });
  return { ticket: { ...ticket, status: to }, events: [['doc:changed', { docType: 'EXCEPTION' }]] };
});
