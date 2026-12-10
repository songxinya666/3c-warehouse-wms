/**
 * kpiCard.js — 指标卡片
 */

import { h } from '../../core/utils.js?v=1.0.17';
import { num, pct } from '../../core/format.js?v=1.0.17';

/**
 * @param {object} m { name, value, unit, formula, source, target, better, note, num, den }
 */
export function kpiCard(m) {
  const hasVal = m.value !== null && m.value !== undefined;
  const isPct = m.unit === '%';
  const display = hasVal
    ? (isPct ? (m.value * 100).toFixed(1) : num(m.value, Number.isInteger(m.value) ? 0 : 1))
    : '—';

  let rate = null;
  if (hasVal && m.target) {
    rate = m.better === 'down'
      ? (m.value <= m.target ? 1 : Math.max(0, m.target / (m.value || 1)))
      : Math.min(1, m.value / m.target);
  }

  const card = h('div', { class: 'kpi-card', title: `口径：${m.formula}\n数据来源：${m.source || '-'}` },
    h('div', { class: 'kpi-card__label' },
      h('span', {}, m.name),
      h('span', { class: 'kpi-card__help', title: `口径公式：${m.formula}\n数据来源：${m.source || '-'}` }, '?'),
    ),
    h('div', {},
      h('span', { class: 'kpi-card__value', style: hasVal ? null : { color: 'var(--c-text-3)' } }, display),
      hasVal && m.unit ? h('span', { class: 'kpi-card__unit' }, m.unit) : null,
    ),
    m.note ? h('div', { class: 't-xs t-muted', style: { marginTop: '4px' } }, m.note) : null,
    rate !== null
      ? h('div', { class: `kpi-card__target ${rate >= 1 ? 'is-ok' : ''}` },
        h('i', { style: { width: Math.round(rate * 100) + '%' } }))
      : null,
    m.target
      ? h('div', { class: 'kpi-card__foot' },
        h('span', {}, `目标 ${m.better === 'down' ? '≤' : '≥'} ${isPct ? (m.target * 100).toFixed(0) + '%' : m.target}`),
        hasVal ? h('span', { class: `kpi-card__delta ${rate >= 1 ? 'is-up' : 'is-down'}` }, rate >= 1 ? '达标' : '未达标') : null,
      )
      : null,
  );
  return card;
}

/** 简易数值卡片（工作台用） */
export function statCard({ label, value, unit = '', foot = '', tone = '', icon = '' }) {
  return h('div', { class: 'kpi-card' },
    h('div', { class: 'kpi-card__label' }, icon ? h('span', { html: icon }) : null, h('span', {}, label)),
    h('div', {},
      h('span', { class: 'kpi-card__value', style: tone ? { color: tone } : null }, value),
      unit ? h('span', { class: 'kpi-card__unit' }, unit) : null,
    ),
    foot ? h('div', { class: 'kpi-card__foot' }, h('span', {}, foot)) : null,
  );
}
