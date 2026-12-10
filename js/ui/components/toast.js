/**
 * toast.js — 消息提示
 */

import { h } from '../../core/utils.js?v=1.0.17';

const ICONS = {
  success: '<svg viewBox="0 0 16 16" width="15" height="15"><circle cx="8" cy="8" r="7" stroke="currentColor" stroke-width="1.4" fill="none"/><path d="M5 8.2l2.1 2.1L11 6" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  error: '<svg viewBox="0 0 16 16" width="15" height="15"><circle cx="8" cy="8" r="7" stroke="currentColor" stroke-width="1.4" fill="none"/><path d="M8 4.6v4.2M8 11.2v.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  warn: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M8 2.2l6 11H2l6-11z" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linejoin="round"/><path d="M8 6.2v3M8 10.9v.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  info: '<svg viewBox="0 0 16 16" width="15" height="15"><circle cx="8" cy="8" r="7" stroke="currentColor" stroke-width="1.4" fill="none"/><path d="M8 7.2v4M8 5.1v.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
};

let root = null;
const MAX = 3;

function getRoot() {
  if (!root) root = document.getElementById('toast-root');
  return root;
}

export function toast(message, type = 'info', opts = {}) {
  const el = getRoot();
  if (!el) { console.log(`[toast:${type}]`, message); return () => {}; }

  while (el.children.length >= MAX) el.removeChild(el.firstChild);

  const node = h('div', { class: `toast toast--${type}` },
    h('div', { class: 'toast__icon', html: ICONS[type] || ICONS.info }),
    h('div', { class: 'toast__body' },
      h('div', { class: 'toast__title' }, message),
      opts.detail ? h('div', { class: 'toast__detail' }, opts.detail) : null,
    ),
  );
  el.appendChild(node);

  const timeout = opts.timeout ?? (type === 'error' ? 5200 : 3000);
  let timer = null;
  const close = () => {
    clearTimeout(timer);
    node.classList.add('is-out');
    setTimeout(() => node.remove(), 200);
  };
  timer = setTimeout(close, timeout);
  node.addEventListener('click', close);
  return close;
}

export const ok = (m, o) => toast(m, 'success', o);
export const err = (m, o) => toast(m, 'error', o);
export const warn = (m, o) => toast(m, 'warn', o);
export const info = (m, o) => toast(m, 'info', o);
