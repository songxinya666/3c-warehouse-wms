/**
 * errors.js — 业务错误
 * 所有可预期的业务校验失败都抛 BizError，由页面统一 toast 展示。
 */

export class BizError extends Error {
  constructor(code, message, details = null) {
    super(message || code);
    this.name = 'BizError';
    this.code = code;
    this.details = details;
  }
}

export const ERR = {
  NOT_FOUND: 'NOT_FOUND',
  ILLEGAL_TRANSITION: 'ILLEGAL_TRANSITION',
  INSUFFICIENT_STOCK: 'INSUFFICIENT_STOCK',
  LOCATION_FULL: 'LOCATION_FULL',
  LOCATION_MIX: 'LOCATION_MIX',
  FROZEN_STOCK: 'FROZEN_STOCK',
  EXCEPTION_OPEN: 'EXCEPTION_OPEN',
  QTY_INVALID: 'QTY_INVALID',
  DUP_DOC: 'DUP_DOC',
  PERMISSION: 'PERMISSION',
  VALIDATION: 'VALIDATION',
  TXN_EXPIRED: 'TXN_EXPIRED',
  SERIAL_MISMATCH: 'SERIAL_MISMATCH',
  STOCK_CHANGED: 'STOCK_CHANGED',
};

export function err(code, message, details) {
  return new BizError(code, message, details);
}

/** 把任意错误转成可展示文案 */
export function errText(e) {
  if (!e) return '未知错误';
  if (e instanceof BizError) return e.message;
  if (e && e.message) return e.message;
  return String(e);
}

/** 判断是否为业务错误（不需要打印堆栈） */
export const isBiz = e => e instanceof BizError;
