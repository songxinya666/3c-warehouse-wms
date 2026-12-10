/**
 * auditService.js — 操作日志 + 单据状态流水
 * 必须在事务内调用（tx 必传），保证与业务写入同一事务提交
 */

import { store } from '../core/store.js?v=1.0.17';
import { newRequestId } from '../core/idGen.js?v=1.0.17';

/** 写操作日志 */
export async function log(tx, payload) {
  const user = store.get('user');
  const role = store.get('role');
  const row = {
    request_id: payload.requestId || newRequestId(),
    user_code: user ? user.user_code : 'SYSTEM',
    user_name: user ? user.user_name : '系统',
    role_code: role ? role.role_code : '',
    module: payload.module || '',
    action: payload.action || '',
    table_name: payload.tableName || '',
    row_key: payload.rowKey === undefined ? '' : String(payload.rowKey),
    doc_no: payload.docNo || '',
    before: payload.before ? safeStr(payload.before) : '',
    after: payload.after ? safeStr(payload.after) : '',
    result: payload.result || 'SUCCESS',
    error_msg: payload.errorMsg || '',
    duration_ms: payload.durationMs || 0,
    created_at: new Date().toISOString(),
    remark: payload.remark || '',
  };
  return tx.put('operation_log', row);
}

/** 单据类型 → 所属模块（写日志时用，避免每个调用方都传 module） */
const MODULE_BY_DOC = {
  PO: 'inbound', ASN: 'inbound', RECEIPT: 'inbound', PUTAWAY: 'inbound', RETURN: 'inbound',
  SO: 'outbound', WAVE: 'outbound', PICKING: 'outbound', CHECK: 'outbound', SHIPMENT: 'outbound',
  MOVE: 'inventory', ADJUST: 'inventory', STOCKTAKE: 'inventory', FREEZE: 'inventory',
  EXCEPTION: 'exception', ALERT: 'system',
};

/**
 * 写单据状态流水
 * 除了 doc_status_log，还会补一条带 before / after 的 operation_log，
 * 让「操作日志」页能直接对每次状态流转做字段级对比（字段名统一叫 status）。
 */
export async function logStatus(tx, { docType, docNo, from, to, action, reason = '' }) {
  const user = store.get('user');
  const role = store.get('role');
  const at = new Date().toISOString();

  const r = await tx.put('doc_status_log', {
    doc_type: docType,
    doc_no: docNo,
    from_status: from || '',
    to_status: to,
    action: action || '',
    operator: user ? user.user_name : '系统',
    operator_role: role ? role.role_name : '',
    reason,
    created_at: at,
  });

  await log(tx, {
    module: MODULE_BY_DOC[docType] || '',
    action: action || `${docType} 状态流转`,
    docNo,
    tableName: 'doc_status_log',
    rowKey: `${docType}:${docNo}`,
    before: from ? { status: from } : null,
    after: { status: to },
    remark: reason,
  });

  return r;
}

function safeStr(obj) {
  try {
    const s = JSON.stringify(obj);
    return s.length > 2000 ? s.slice(0, 2000) + '…' : s;
  } catch {
    return String(obj);
  }
}

/** 批量写日志（一次操作涉及多表时） */
export async function logMany(tx, list) {
  for (const item of list) await log(tx, item);
}
