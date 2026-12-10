/**
 * idGen.js — 单号生成（必须在事务内调用，天然防重号）
 * 序列存放在 system_config：config_key = 'seq:PO:20261026'
 */

import { SEQ_PREFIX } from './config.js?v=1.0.17';
import { dateStr } from './format.js?v=1.0.17';

/**
 * @param {Tx} tx 事务上下文
 * @param {string} prefix 前缀，如 'PO'
 * @param {object} opts { date: Date, len: 3 }
 * @returns {Promise<string>} 如 PO-20261026-001
 */
export async function nextDocNo(tx, prefix, opts = {}) {
  const d = opts.date || new Date();
  const day = dateStr(d).replace(/-/g, '');
  const key = `seq:${prefix}:${day}`;
  const row = await tx.get('system_config', key);
  const next = (row ? Number(row.config_value) || 0 : 0) + 1;
  await tx.put('system_config', {
    config_key: key,
    config_value: next,
    value_type: 'number',
    group: 'SEQ',
    description: `单号序列 ${prefix}-${day}`,
    updated_at: new Date().toISOString(),
    updated_by: 'system',
  });
  return `${prefix}-${day}-${String(next).padStart(opts.len || 3, '0')}`;
}

/** 按单据类型生成 */
export function docNo(tx, docType, opts) {
  const prefix = SEQ_PREFIX[docType] || docType;
  return nextDocNo(tx, prefix, opts);
}

/** 批次号：B + 年月日 + 2 位流水（业务上由收货批次决定，这里提供规则） */
export function makeBatchNo(date, seq = 1) {
  const day = dateStr(date || new Date()).replace(/-/g, '');
  return `B${day}${String(seq).padStart(2, '0')}`;
}

/** 请求 ID（串联一次操作产生的多条日志） */
let reqSeq = 0;
export function newRequestId() {
  reqSeq += 1;
  return `REQ-${Date.now().toString(36)}-${reqSeq}`;
}

/** 生成 IMEI：15 位（8 位 TAC + 6 位流水 + Luhn 校验位） */
const TAC_BY_CATEGORY = {
  PHONE: '86420101',
  WATCH: '35791802',
};

export function makeImei(category, seq, rand = Math.random) {
  const tac = TAC_BY_CATEGORY[category] || '86000000';
  const body = tac + String(seq % 1000000).padStart(6, '0');
  return body + luhnCheckDigit(body);
}

/** Luhn 校验位 */
export function luhnCheckDigit(numStr) {
  let sum = 0;
  let double = true;
  for (let i = numStr.length - 1; i >= 0; i -= 1) {
    let d = Number(numStr[i]);
    if (Number.isNaN(d)) return 0;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return (10 - (sum % 10)) % 10;
}

/** 校验 IMEI 是否合法 */
export function isValidImei(sn) {
  const s = String(sn || '').trim();
  if (!/^\d{15}$/.test(s)) return false;
  return luhnCheckDigit(s.slice(0, 14)) === Number(s[14]);
}
