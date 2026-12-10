/**
 * modal.js — 弹窗 / 抽屉 / 确认框
 */

import { h, clear } from '../../core/utils.js?v=1.0.17';

const $modalRoot = () => document.getElementById('modal-root');

function closeIcon() {
  return h('button', { class: 'icon-btn modal__close', title: '关闭 (Esc)', on: { click: () => {} } },
    h('span', { html: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>' }));
}

/**
 * 打开弹窗
 * @returns {{ close:Function, el:HTMLElement, setBody:Function, setFooter:Function }}
 */
export function openModal({
  title, sub, body, footer, width = 720, wide = false, narrow = false,
  onClose = null, closeOnMask = true, className = '',
} = {}) {
  const mask = h('div', { class: 'mask' });
  const modal = h('div', { class: `modal ${wide ? 'modal--wide' : ''} ${narrow ? 'modal--narrow' : ''} ${className}` },
    h('div', { class: 'modal__head' },
      h('div', { class: 'modal__title' }, title || ''),
      sub ? h('div', { class: 'modal__sub' }, sub) : null,
    ),
    h('div', { class: 'modal__body' }),
    h('div', { class: 'modal__foot' }),
  );
  if (width) modal.style.width = width + 'px';

  const bodyEl = modal.querySelector('.modal__body');
  const footEl = modal.querySelector('.modal__foot');
  const closeBtn = closeIcon();
  modal.querySelector('.modal__head').appendChild(closeBtn);

  if (body) {
    if (typeof body === 'string') bodyEl.innerHTML = body;
    else bodyEl.appendChild(body);
  }

  const api = {
    el: modal,
    bodyEl,
    footEl,
    setBody(node) {
      clear(bodyEl);
      if (typeof node === 'string') bodyEl.innerHTML = node;
      else if (node) bodyEl.appendChild(node);
    },
    setFooter(node) {
      clear(footEl);
      if (typeof node === 'string') footEl.innerHTML = node;
      else if (node) footEl.appendChild(node);
    },
    close,
  };

  if (footer) {
    if (typeof footer === 'string') footEl.innerHTML = footer;
    else footEl.appendChild(footer);
  }

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    mask.remove();
    document.removeEventListener('keydown', onKey);
    if (typeof onClose === 'function') onClose();
  }

  function onKey(e) {
    if (e.key === 'Escape') close();
  }

  closeBtn.addEventListener('click', close);
  if (closeOnMask) {
    mask.addEventListener('mousedown', e => {
      if (e.target === mask) close();
    });
  }
  document.addEventListener('keydown', onKey);

  mask.appendChild(modal);
  $modalRoot().appendChild(mask);

  setTimeout(() => {
    const first = bodyEl.querySelector('input:not([type=hidden]):not([readonly]), select, textarea');
    if (first) first.focus();
  }, 30);

  return api;
}

/** 通用按钮区 */
export function makeFooter({ okText = '确定', cancelText = '取消', onOk, onCancel, okType = 'primary', extra = [], hint = '' }) {
  const okBtn = h('button', { class: `btn btn--${okType}` }, okText);
  const cancelBtn = h('button', { class: 'btn' }, cancelText || '取消');
  const wrap = h('div', { class: 'flex items-center gap-2', style: { width: '100%' } },
    hint ? h('div', { class: 't-xs t-muted' }, hint) : null,
    h('div', { class: 'modal__foot-right' }, extra, cancelBtn, okBtn),
  );
  return { wrap, okBtn, cancelBtn };
}

/**
 * 确认框
 * @returns {Promise<boolean>}
 */
export function confirmDialog({
  title = '确认操作', message = '', detail = '', type = 'info',
  okText = '确定', cancelText = '取消', okType = 'primary',
} = {}) {
  return new Promise(resolve => {
    let settled = false;
    const body = h('div', {},
      h('div', { class: `modal__tip modal__tip--${type}` },
        h('div', {}, message)),
      detail ? h('div', { class: 't-sm t-sec', style: { lineHeight: 1.7, whiteSpace: 'pre-wrap' } }, detail) : null,
    );
    const { wrap, okBtn, cancelBtn } = makeFooter({ okText, cancelText, okType: okType === 'primary' ? 'primary' : okType });
    okBtn.onclick = () => { settled = true; api.close(); resolve(true); };
    cancelBtn.onclick = () => { settled = true; api.close(); resolve(false); };
    const api = openModal({
      title, body, footer: wrap, narrow: true,
      onClose: () => { if (!settled) resolve(false); },
    });
  });
}

/**
 * 危险确认：需要输入指定文本（默认输入单号或 RESET）
 * @returns {Promise<boolean>}
 */
export function dangerConfirm({
  title = '危险操作确认', message = '', expect = 'RESET', expectLabel = '请输入 RESET 以确认',
  okText = '确认执行', detail = '',
} = {}) {
  return new Promise(resolve => {
    let settled = false;
    const input = h('input', { class: 'input', placeholder: expect, style: { width: '100%', height: '32px' } });
    const body = h('div', {},
      h('div', { class: 'modal__tip modal__tip--danger' }, h('div', {}, message)),
      detail ? h('div', { class: 't-sm t-sec mb-3', style: { lineHeight: 1.7, whiteSpace: 'pre-wrap' } }, detail) : null,
      h('div', { class: 'form-field' },
        h('label', { class: 'form-field__label' }, expectLabel),
        input,
      ),
    );
    const okBtn = h('button', { class: 'btn btn--danger', disabled: true }, okText);
    const cancelBtn = h('button', { class: 'btn' }, '取消');
    const wrap = h('div', { class: 'flex items-center gap-2', style: { width: '100%' } },
      h('div', { class: 'modal__foot-right' }, cancelBtn, okBtn));

    input.addEventListener('input', () => {
      okBtn.disabled = input.value.trim() !== expect;
    });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !okBtn.disabled) okBtn.click();
    });
    okBtn.onclick = () => { settled = true; api.close(); resolve(true); };
    cancelBtn.onclick = () => { settled = true; api.close(); resolve(false); };

    const api = openModal({
      title, body, footer: wrap, narrow: true,
      onClose: () => { if (!settled) resolve(false); },
    });
  });
}

/**
 * 右侧抽屉
 */
export function openDrawer({ title, sub, body, footer, wide = false } = {}) {
  const mask = h('div', { class: 'drawer-mask' });
  const drawer = h('div', { class: `drawer ${wide ? 'drawer--wide' : ''}` },
    h('div', { class: 'drawer__head' },
      h('div', { class: 'modal__title' }, title || ''),
      sub ? h('div', { class: 'modal__sub' }, sub) : null,
      h('div', { style: { marginLeft: 'auto' } }, h('button', {
        class: 'icon-btn', title: '关闭',
        html: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
      })),
    ),
    h('div', { class: 'drawer__body' }),
    footer ? h('div', { class: 'drawer__foot' }) : null,
  );
  const bodyEl = drawer.querySelector('.drawer__body');
  if (typeof body === 'string') bodyEl.innerHTML = body;
  else if (body) bodyEl.appendChild(body);
  if (footer) {
    const f = drawer.querySelector('.drawer__foot');
    if (typeof footer === 'string') f.innerHTML = footer;
    else f.appendChild(footer);
  }

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    mask.remove();
    drawer.remove();
    document.removeEventListener('keydown', onKey);
  }
  function onKey(e) { if (e.key === 'Escape') close(); }
  document.addEventListener('keydown', onKey);
  mask.addEventListener('click', close);
  drawer.querySelector('.drawer__head .icon-btn').addEventListener('click', close);

  document.getElementById('modal-root').appendChild(mask);
  document.getElementById('modal-root').appendChild(drawer);
  return { el: drawer, bodyEl, close };
}

/** 关闭所有弹窗/抽屉 */
export function closeAll() {
  const root = $modalRoot();
  if (root) clear(root);
}
