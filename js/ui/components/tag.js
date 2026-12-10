/**
 * tag.js — 状态标签
 */

import { h } from '../../core/utils.js?v=1.0.17';
import { statusName, statusTone, TONE, STOCK_STATUS, SN_STATUS } from '../../core/enums.js?v=1.0.17';

/** 按单据类型 + 状态码渲染标签 */
export function statusTag(docType, code, opts = {}) {
  if (!code) return h('span', { class: 't-muted t-xs' }, '-');
  const tone = statusTone(docType, code);
  const name = statusName(docType, code);
  const voidCls = ['CANCELLED', 'CLOSED', 'REJECTED', 'SCRAPPED'].includes(code) && opts.strike !== false ? ' tag--void' : '';
  return h('span', { class: `tag tag--${tone}${voidCls}${opts.sm ? ' tag--sm' : ''}` }, name);
}

/** 任意文本 + 色调 */
export function toneTag(text, tone = TONE.NEUTRAL, opts = {}) {
  return h('span', { class: `tag tag--${tone}${opts.noDot ? ' tag--no-dot' : ''}${opts.sm ? ' tag--sm' : ''}${opts.solid ? ' tag--solid' : ''}` }, text);
}

/** 库存状态 */
export const stockTag = code => statusTag('STOCK', code);

/** 序列号状态 */
export const snTag = code => statusTag('SN', code);

/** 布尔/是-否 */
export function boolTag(v, trueText = '是', falseText = '否', toneWhenTrue = TONE.WARN) {
  return h('span', { class: `tag tag--${v ? toneWhenTrue : TONE.NEUTRAL} tag--no-dot` }, v ? trueText : falseText);
}

/** 差异标签：0 中性，正数蓝色，负数红色 */
export function diffTag(v, unit = '') {
  const n = Number(v) || 0;
  if (n === 0) return h('span', { class: 't-muted t-xs' }, '0' + unit);
  return h('span', { class: `tag tag--${n > 0 ? TONE.INFO : TONE.DANGER} tag--no-dot` }, (n > 0 ? '+' : '') + n + unit);
}

/** ABC 分类徽标 */
export function abcTag(abc) {
  const tone = abc === 'A' ? TONE.DANGER : abc === 'B' ? TONE.WARN : TONE.NEUTRAL;
  return h('span', { class: `tag tag--${tone} tag--no-dot tag--sm` }, abc || '-');
}

/** 单元格文本（自动占位） */
export function txt(v, opts = {}) {
  if (v === null || v === undefined || v === '') return h('span', { class: 't-muted' }, '-');
  return h('span', { class: opts.class || '' , title: opts.title || String(v) }, String(v));
}

/** 单号（可点击） */
export function docLink(text, onClick) {
  return h('span', { class: 'dt__link t-mono', on: { click: onClick } }, text);
}

/** 数量 + 单位 */
export function qtyCell(n, uom = '') {
  return h('span', {},
    h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, (Number(n) || 0).toLocaleString('zh-CN')),
    uom ? h('span', { class: 'uom' }, uom) : null);
}

export { STOCK_STATUS, SN_STATUS };
