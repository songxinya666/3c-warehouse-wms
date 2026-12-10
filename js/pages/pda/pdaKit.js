/**
 * pdaKit.js — PDA 手持视图公共套件
 *
 * 与桌面端组件的取舍差异：
 *  - 只有拇指够得到的地方才放按钮，主操作统一 46px 高，数字输入 48px 高
 *  - 扫码优先：每页顶部一个常驻扫码框，回车即触发，键盘/扫码枪同一套逻辑
 *  - 一页只干一件事：不做多标签、不做复杂筛选，单据靠列表点选或扫码带入
 */

import { h, num, clear } from '../../core/utils.js?v=1.0.17';
import { navigate } from '../../core/router.js?v=1.0.17';
import { store } from '../../core/store.js?v=1.0.17';

const SVG = {
  back: '<svg viewBox="0 0 16 16" width="18" height="18"><path d="M10 3L5 8l5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  scan: '<svg viewBox="0 0 20 20" width="20" height="20"><path d="M3 6.5V4.5A1.5 1.5 0 0 1 4.5 3h2M13.5 3h2A1.5 1.5 0 0 1 17 4.5v2M17 13.5v2a1.5 1.5 0 0 1-1.5 1.5h-2M6.5 17h-2A1.5 1.5 0 0 1 3 15.5v-2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M7 7.5v5M10 7.5v5M13 7.5v5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
  receive: '<svg viewBox="0 0 20 20" width="18" height="18"><path d="M10 3v8.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="M6.4 8.2L10 11.8l3.6-3.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><path d="M3.5 14.5v1.2a1.3 1.3 0 0 0 1.3 1.3h10.4a1.3 1.3 0 0 0 1.3-1.3v-1.2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
  putaway: '<svg viewBox="0 0 20 20" width="18" height="18"><path d="M10 16.5V8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="M6.4 11.8L10 8.2l3.6 3.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><path d="M3.5 5.5V4.3A1.3 1.3 0 0 1 4.8 3h10.4a1.3 1.3 0 0 1 1.3 1.3v1.2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
  pick: '<svg viewBox="0 0 20 20" width="18" height="18"><path d="M3.5 10h9" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="M9.5 6.4L13.1 10l-3.6 3.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><path d="M16.5 4.5v11" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
  check: '<svg viewBox="0 0 20 20" width="18" height="18"><path d="M4.5 10.5l3.6 3.6L15.5 6.5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  count: '<svg viewBox="0 0 20 20" width="18" height="18"><rect x="4.5" y="3" width="11" height="14" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M7.4 7.4h5.2M7.4 10.4h5.2M7.4 13.4h3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
};

/* ============================ 视图切换 ============================ */

/**
 * PDA 页面必须自己把外壳切成 handheld 布局：直接把 #/pda 粘进地址栏时
 * 没有人帮我们调 setViewMode，只靠顶部按钮会漏掉这种情况。
 */
export function setPdaView(on) {
  document.body.dataset.view = on ? 'pda' : 'desktop';
  const btn = document.getElementById('btn-pda');
  if (btn) btn.classList.toggle('is-active', !!on);
}

/** 回桌面端（不经过 navigate，避免 viewMode 与 body 状态打架） */
export function exitPda(to = '/dashboard') {
  store.setViewMode('desktop');
  navigate(to);
}

/* ============================ 页面骨架 ============================ */

/**
 * @param {HTMLElement} root 路由给的容器（.pda-root）
 * @param {{title?:string, back?:string|null, right?:string|Node, foot?:boolean}} opts
 */
export function pdaPage(root, { title = '', back = '/pda', right = '', foot = true } = {}) {
  setPdaView(true);

  const backBtn = back
    ? h('button', {
      class: 'pda-nav__back',
      type: 'button',
      html: SVG.back,
      on: { click: () => navigate(back) },
    })
    : null;

  const titleEl = h('div', { class: 'pda-nav__title' }, title);
  const rightEl = h('div', { class: 'pda-nav__right' }, right);
  const nav = h('div', { class: 'pda-nav' }, backBtn, titleEl, rightEl);

  const body = h('div', { class: 'pda-body' });
  const footEl = foot ? h('div', { class: 'pda-foot' }) : null;
  const page = h('div', { class: 'pda-page' }, nav, body, footEl);
  root.appendChild(page);

  return { page, nav, body, foot: footEl, titleEl, rightEl };

  /* 说明：不在此处注册 unmount，页面模块自己收尾时调 setPdaView(false) */
}

/* ============================ 顶部扫码框 ============================ */

/**
 * @param {{placeholder?:string, hint?:string, onScan:(code:string)=>void}} opts
 */
export function scanBox({ placeholder = '扫描单号 / 库位 / IMEI', hint = '扫码枪回车即生效，也可手动输入后按回车', onScan } = {}) {
  const input = h('input', {
    class: 'pda-scan__input',
    type: 'text',
    placeholder,
    autocomplete: 'off',
    autocapitalize: 'off',
    spellcheck: false,
  });
  const icon = h('span', { class: 'pda-scan__icon', html: SVG.scan });
  const el = h('div', { class: 'pda-scan' }, icon, input, hint ? h('div', { class: 'pda-scan__hint' }, hint) : null);

  input.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const code = input.value.trim();
    if (!code) return;
    input.value = '';
    onScan && onScan(code);
  });

  return { el, input, focus: () => input.focus() };
}

/* ============================ 数量步进器 ============================ */

export function stepper({ value = 0, min = 0, max = 999999, onChange = null } = {}) {
  const clamp = v => Math.max(min, Math.min(max, Math.round(num(v))));

  const input = h('input', {
    class: 'pda-num__input',
    type: 'number',
    inputmode: 'numeric',
    min: String(min),
    max: String(max),
    value: String(clamp(value)),
  });

  const apply = v => {
    const next = clamp(v);
    input.value = String(next);
    onChange && onChange(next);
  };

  const dec = h('button', { class: 'pda-num__btn', type: 'button', on: { click: () => apply(num(input.value) - 1) } }, '−');
  const inc = h('button', { class: 'pda-num__btn', type: 'button', on: { click: () => apply(num(input.value) + 1) } }, '+');

  // 手输时不立刻夹取，否则从 0 打「12」会被打断成 1；失焦时再纠正
  input.addEventListener('input', () => onChange && onChange(num(input.value)));
  input.addEventListener('blur', () => { input.value = String(clamp(input.value)); });

  const el = h('div', { class: 'pda-num' }, dec, input, inc);
  return {
    el,
    input,
    set: apply,
    get value() { return clamp(input.value); },
  };
}

/* ============================ 反馈 ============================ */

/** 全屏闪一下：扫对了绿、扫错了红，手上不用盯着小字 */
export function flash(kind = 'ok') {
  const el = h('div', { class: 'pda-flash' });
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add(kind === 'err' ? 'is-err' : 'is-ok'));
  setTimeout(() => el.remove(), 240);
}

export function msg(text, kind = 'info') {
  const mod = kind === 'ok' ? 'ok' : kind === 'err' ? 'err' : 'info';
  return h('div', { class: `pda-msg pda-msg--${mod}` }, text);
}

/** 可反复改写的提示区 */
export function msgArea() {
  const host = h('div', {});
  return {
    el: host,
    show(text, kind = 'info') {
      clear(host);
      if (text) host.appendChild(msg(text, kind));
    },
    clear() { clear(host); },
  };
}

export function emptyBox(text, actionLabel = '', onAction = null) {
  return h('div', { class: 'pda-empty' },
    h('div', {}, text),
    actionLabel
      ? h('button', {
        class: 'btn btn--primary mt-3',
        style: { minHeight: '42px', padding: '0 22px' },
        on: { click: () => onAction && onAction() },
      }, actionLabel)
      : null);
}

/* ============================ 小块积木 ============================ */

export function kv(k, v, cls = '') {
  return h('div', { class: 'pda-card__row' },
    h('span', { class: 'pda-card__k' }, k),
    h('span', { class: 'pda-card__v' + (cls ? ' ' + cls : '') }, v));
}

export function card(children, { cls = '', onClick = null } = {}) {
  const el = h('div', { class: 'pda-card' + (cls ? ' ' + cls : '') }, children);
  if (onClick) el.addEventListener('click', onClick);
  return el;
}

export function footBtn(text, { primary = false, danger = false, onClick = null, disabled = false } = {}) {
  const cls = danger ? 'btn btn--danger' : primary ? 'btn btn--primary' : 'btn';
  const b = h('button', { class: cls, type: 'button' }, text);
  if (disabled) b.disabled = true;
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

/** 进度环（conic-gradient，纯 CSS，不依赖 canvas） */
export function ringEl(ratio, text, meta = '') {
  const p = Math.max(0, Math.min(100, Math.round((num(ratio)) * 100)));
  return h('div', { class: 'pda-ring' },
    h('div', { class: 'pda-ring__circle', style: `--pct:${p}%` }, h('span', {}, text)),
    h('div', { class: 'pda-ring__meta' }, meta));
}

/** 步骤条：steps 为 ['扫码','录入','质检']，current 为 0-based 下标 */
export function stepsEl(steps, current) {
  return h('div', { class: 'pda-steps' }, steps.map((s, i) => h('div', {
    class: 'pda-step' + (i < current ? ' is-done' : i === current ? ' is-current' : ''),
    dataset: { no: i < current ? '✓' : String(i + 1) },
  }, s)));
}

/** 业务单据列表卡片（PDA 上列表只有一列，信息必须收敛到 4 行内） */
export function docRow({ title, sub = '', rows = [], badge = '', onClick = null }) {
  const head = h('div', { class: 'pda-card__hd' },
    h('span', { class: 'pda-card__loc' }, title),
    sub ? h('span', { class: 'pda-card__seq' }, sub) : null,
    badge ? h('span', { class: 'tag tag--info', style: { marginLeft: 'auto' } }, badge) : null);
  const el = h('div', { class: 'pda-card' }, head, rows);
  if (onClick) {
    el.style.cursor = 'pointer';
    el.addEventListener('click', onClick);
  }
  return el;
}
