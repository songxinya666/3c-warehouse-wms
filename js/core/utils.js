/**
 * utils.js — DOM 构建与通用工具
 */

/** 创建元素：h('div', {class:'a', on:{click:fn}}, '文本', child) */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class' || k === 'className') el.className = v;
      else if (k === 'html') el.innerHTML = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'style') {
        if (typeof v === 'string') el.setAttribute('style', v);
        else Object.assign(el.style, v);
      } else if (k === 'dataset') {
        Object.assign(el.dataset, v);
      } else if (k === 'on' && typeof v === 'object') {
        for (const [ev, fn] of Object.entries(v)) {
          if (typeof fn === 'function') el.addEventListener(ev, fn);
        }
      } else if (k.startsWith('on') && typeof v === 'function') {
        el.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (k === 'attrs' && typeof v === 'object') {
        for (const [ak, av] of Object.entries(v)) el.setAttribute(ak, av);
      } else if (k in el && k !== 'list' && typeof v !== 'object') {
        try { el[k] = v; } catch { el.setAttribute(k, v); }
      } else {
        el.setAttribute(k, v);
      }
    }
  }
  appendChildren(el, children);
  return el;
}

function appendChildren(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false || c === '') continue;
    if (Array.isArray(c)) appendChildren(el, c);
    else if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

export const frag = (...children) => {
  const f = document.createDocumentFragment();
  appendChildren(f, children);
  return f;
};

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function clear(el) {
  while (el && el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function setHtml(el, html) {
  el.innerHTML = html;
  return el;
}

/** 转义 HTML */
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

/** 防抖 */
export function debounce(fn, wait = 300) {
  let t = null;
  const wrapped = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
}

/** 节流 */
export function throttle(fn, wait = 200) {
  let last = 0, timer = null;
  return (...args) => {
    const now = Date.now();
    const remain = wait - (now - last);
    if (remain <= 0) {
      last = now;
      fn(...args);
    } else if (!timer) {
      timer = setTimeout(() => {
        last = Date.now();
        timer = null;
        fn(...args);
      }, remain);
    }
  };
}

export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const nextTick = () => new Promise(r => setTimeout(r, 0));

/** 深拷贝（结构化数据） */
export const clone = v => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

/** 唯一 ID */
let _uid = 0;
export const uid = (prefix = 'id') => `${prefix}-${Date.now().toString(36)}-${(_uid++).toString(36)}`;

/** 数字安全转换 */
export function num(v, def = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

/** 求和 */
export function sum(list, key) {
  if (!Array.isArray(list)) return 0;
  return list.reduce((acc, x) => acc + (key ? num(x[key]) : num(x)), 0);
}

/** 分组 */
export function groupBy(list, keyFn) {
  const map = new Map();
  for (const item of list || []) {
    const k = typeof keyFn === 'function' ? keyFn(item) : item[keyFn];
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(item);
  }
  return map;
}

/** 排序（不改原数组） */
export function sortBy(list, keyFn, dir = 'asc') {
  const sign = dir === 'desc' ? -1 : 1;
  return [...(list || [])].sort((a, b) => {
    const va = typeof keyFn === 'function' ? keyFn(a) : a[keyFn];
    const vb = typeof keyFn === 'function' ? keyFn(b) : b[keyFn];
    if (va === vb) return 0;
    if (va === null || va === undefined) return 1;
    if (vb === null || vb === undefined) return -1;
    if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * sign;
    return String(va).localeCompare(String(vb), 'zh-CN') * sign;
  });
}

/** 去重 */
export const uniq = arr => Array.from(new Set(arr));

/** 按 key 建索引 */
export function indexBy(list, key) {
  const m = new Map();
  for (const x of list || []) m.set(typeof key === 'function' ? key(x) : x[key], x);
  return m;
}

/** 分页切片 */
export function paginate(list, page, size) {
  const total = list.length;
  const start = (page - 1) * size;
  return { rows: list.slice(start, start + size), total };
}

/** 从数组中随机取（用注入的 rand 以保证可复现） */
export function pick(arr, rand = Math.random) {
  return arr[Math.floor(rand() * arr.length)];
}

/** 安全 JSON 解析 */
export function safeJson(str, def = null) {
  if (str === null || str === undefined || str === '') return def;
  if (typeof str === 'object') return str;
  try { return JSON.parse(str); } catch { return def; }
}

/** 触发下载 */
export function downloadText(filename, text, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob(['\uFEFF' + text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 键盘：是否可输入元素 */
export function isTypingTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

/** 单位与包装 */
export function qtyWithUom(qty, uom = '件') {
  return `${Number(qty || 0).toLocaleString('zh-CN')} ${uom}`;
}
