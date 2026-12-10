/**
 * format.js — 格式化工具
 */

const pad = n => String(n).padStart(2, '0');

export function toDate(v) {
  if (!v) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'number') return new Date(v);
  const d = new Date(String(v).replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 千分位数字 */
export function num(v, digits = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '-';
  return n.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** 金额（￥） */
export function money(v, digits = 2) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '-';
  return '￥' + n.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** 金额缩写（万） */
export function moneyShort(v) {
  const n = Number(v) || 0;
  if (Math.abs(n) >= 10000) return '￥' + (n / 10000).toFixed(1) + '万';
  return '￥' + n.toFixed(0);
}

/** 比率 → 百分比字符串，入参为 0~1 */
export function pct(ratio, digits = 1) {
  const n = Number(ratio);
  if (!Number.isFinite(n)) return '-';
  return (n * 100).toFixed(digits) + '%';
}

/** 千分比/差值百分比（带正负号） */
export function pctSigned(ratio, digits = 1) {
  const n = Number(ratio) || 0;
  const s = (n * 100).toFixed(digits);
  return (n > 0 ? '+' : '') + s + '%';
}

export function dateStr(v) {
  const d = toDate(v);
  if (!d) return '-';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function dateTime(v) {
  const d = toDate(v);
  if (!d) return '-';
  return `${dateStr(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function dateTimeSec(v) {
  const d = toDate(v);
  if (!d) return '-';
  return `${dateTime(d)}:${pad(d.getSeconds())}`;
}

export function timeStr(v) {
  const d = toDate(v);
  if (!d) return '-';
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const today = () => dateStr(new Date());

export function nowIso() {
  return new Date().toISOString();
}

/** 业务时间：本地格式 'YYYY-MM-DD HH:mm:ss' */
export function nowBiz() {
  const d = new Date();
  return `${dateStr(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function addDays(v, days) {
  const d = toDate(v) || new Date();
  const n = new Date(d.getTime());
  n.setDate(n.getDate() + days);
  return n;
}

export function addMinutes(v, mins) {
  const d = toDate(v) || new Date();
  return new Date(d.getTime() + mins * 60000);
}

/** 相差天数（b - a） */
export function dayDiff(a, b) {
  const da = toDate(a), db = toDate(b);
  if (!da || !db) return 0;
  const ms = new Date(db.getFullYear(), db.getMonth(), db.getDate())
    - new Date(da.getFullYear(), da.getMonth(), da.getDate());
  return Math.round(ms / 86400000);
}

/** 相差分钟 */
export function minutesBetween(a, b) {
  const da = toDate(a), db = toDate(b);
  if (!da || !db) return 0;
  return Math.round((db - da) / 60000);
}

/** 库龄（天） */
export function ageDays(v) {
  const d = toDate(v);
  if (!d) return 0;
  return Math.max(0, dayDiff(d, new Date()));
}

/** 时长（分钟 → 人类可读） */
export function duration(mins) {
  const m = Math.round(Number(mins) || 0);
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h < 24) return r ? `${h} 小时 ${r} 分` : `${h} 小时`;
  const d = Math.floor(h / 24);
  return `${d} 天 ${h % 24} 小时`;
}

/** 相对时间 */
export function relTime(v) {
  const d = toDate(v);
  if (!d) return '-';
  const diff = Math.round((Date.now() - d.getTime()) / 60000);
  if (diff < 1) return '刚刚';
  if (diff < 60) return `${diff} 分钟前`;
  if (diff < 1440) return `${Math.floor(diff / 60)} 小时前`;
  if (diff < 43200) return `${Math.floor(diff / 1440)} 天前`;
  return dateStr(d);
}

/** 紧凑数字（1.2k / 34.5万） */
export function compactNum(v) {
  const n = Number(v) || 0;
  if (Math.abs(n) >= 100000000) return (n / 100000000).toFixed(1) + '亿';
  if (Math.abs(n) >= 10000) return (n / 10000).toFixed(1) + '万';
  if (Math.abs(n) >= 1000) return (n / 1000).toFixed(1) + 'k';
  return String(Math.round(n));
}

/** 日期区间快捷值 */
export function rangePreset(key) {
  const now = new Date();
  const end = dateStr(now);
  switch (key) {
    case 'today': return { start: end, end };
    case '7d': return { start: dateStr(addDays(now, -6)), end };
    case '30d': return { start: dateStr(addDays(now, -29)), end };
    case 'month': {
      const s = new Date(now.getFullYear(), now.getMonth(), 1);
      return { start: dateStr(s), end };
    }
    default: return { start: '', end: '' };
  }
}

/** 状态文本（带 TODO 空值兜底） */
export const dash = v => (v === null || v === undefined || v === '' ? '-' : v);
