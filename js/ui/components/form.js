/**
 * form.js — JSON 配置驱动的表单（弹窗内使用）
 */

import { h, clear, num } from '../../core/utils.js?v=1.0.17';
import { openModal } from './modal.js?v=1.0.17';

/**
 * 字段配置：
 * { key, label, type:'text'|'number'|'select'|'date'|'textarea'|'checkbox'|'static'|'datetime',
 *   options:[{value,label}], required, min, max, step, placeholder, hint, span:'full'|1,
 *   readonly, disabled, validate(v, all) }
 */
export function buildForm(fields, initial = {}) {
  const values = { ...initial };
  const controls = new Map();
  const errEls = new Map();
  const el = h('div', { class: 'form-grid' });

  for (const f of fields) {
    if (f.type === 'section') {
      el.appendChild(h('div', { class: 'form-section' }, f.label));
      continue;
    }
    const item = h('div', { class: `form-field ${f.span === 'full' ? 'form-field--full' : ''}` });
    item.appendChild(h('label', { class: 'form-field__label' },
      h('span', {}, f.label),
      f.required ? h('span', { class: 'req' }, '*') : null));

    const ctrl = h('div', { class: 'form-field__ctrl' });
    let input;
    const v = values[f.key];

    if (f.type === 'static') {
      ctrl.appendChild(h('div', { class: 'form-static' }, f.format ? f.format(v) : (v ?? '-')));
      input = null;
    } else if (f.type === 'select') {
      input = h('select', { class: 'select', disabled: !!f.disabled },
        f.placeholder !== false ? h('option', { value: '' }, f.placeholder || '请选择') : null,
        (f.options || []).map(o => h('option', { value: o.value, selected: String(v ?? '') === String(o.value) }, o.label)));
      input.addEventListener('change', () => { values[f.key] = input.value; f.onChange && f.onChange(input.value, values, api); });
      ctrl.appendChild(input);
    } else if (f.type === 'textarea') {
      input = h('textarea', { class: 'textarea', placeholder: f.placeholder || '', disabled: !!f.disabled, rows: f.rows || 3 });
      input.value = v ?? '';
      input.addEventListener('input', () => { values[f.key] = input.value; });
      ctrl.appendChild(input);
    } else if (f.type === 'checkbox') {
      input = h('input', { type: 'checkbox', checked: !!v, disabled: !!f.disabled });
      input.addEventListener('change', () => { values[f.key] = input.checked; });
      ctrl.appendChild(h('label', { class: 'checkbox' }, input, f.checkboxLabel || '是'));
    } else {
      input = h('input', {
        class: 'input',
        type: f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : f.type === 'datetime' ? 'datetime-local' : 'text',
        placeholder: f.placeholder || '',
        readonly: !!f.readonly,
        disabled: !!f.disabled,
        min: f.min, max: f.max, step: f.step,
        style: f.inputStyle || null,
      });
      input.value = v ?? '';
      if (f.type === 'number') {
        input.addEventListener('input', () => {
          values[f.key] = input.value === '' ? '' : num(input.value);
          f.onInput && f.onInput(values[f.key], values, api);
        });
      } else {
        input.addEventListener('input', () => { values[f.key] = input.value; });
      }
      input.addEventListener('change', () => { f.onChange && f.onChange(values[f.key], values, api); });
      ctrl.appendChild(input);
      if (f.suffix) ctrl.appendChild(h('span', { class: 't-xs t-muted' }, f.suffix));
    }

    const err = h('div', { class: 'form-field__error' });
    item.appendChild(ctrl);
    if (f.hint) item.appendChild(h('div', { class: 'form-field__hint' }, f.hint));
    item.appendChild(err);
    el.appendChild(item);

    controls.set(f.key, input);
    errEls.set(f.key, err);
    if (values[f.key] === undefined && f.default !== undefined) values[f.key] = f.default;
  }

  const api = {
    el,
    values: () => ({ ...values }),
    raw: values,
    get: key => values[key],
    set(key, v) {
      values[key] = v;
      const c = controls.get(key);
      if (!c) return;
      if (c.type === 'checkbox') c.checked = !!v;
      else c.value = v ?? '';
    },
    setOptions(key, options, keepValue = true) {
      const c = controls.get(key);
      if (!c || c.tagName !== 'SELECT') return;
      const cur = keepValue ? c.value : '';
      clear(c);
      c.appendChild(h('option', { value: '' }, '请选择'));
      options.forEach(o => c.appendChild(h('option', { value: o.value }, o.label)));
      c.value = cur;
      values[key] = cur;
    },
    validate() {
      let ok = true;
      for (const f of fields) {
        if (f.type === 'section' || f.type === 'static') continue;
        const err = errEls.get(f.key);
        if (err) err.textContent = '';
        const ctrl = controls.get(f.key);
        if (ctrl) ctrl.classList.remove('is-error');
        const v = values[f.key];
        let msg = '';
        if (f.required) {
          const empty = v === '' || v === null || v === undefined || (f.type === 'checkbox' && v !== true);
          if (empty) msg = `${f.label}不能为空`;
        }
        if (!msg && v !== '' && v !== null && v !== undefined) {
          if (f.type === 'number') {
            const n = Number(v);
            if (!Number.isFinite(n)) msg = `${f.label}必须是数字`;
            else if (f.min !== undefined && n < f.min) msg = `${f.label}不能小于 ${f.min}`;
            else if (f.max !== undefined && n > f.max) msg = `${f.label}不能大于 ${f.max}`;
          }
          if (!msg && typeof f.validate === 'function') {
            const r = f.validate(v, values);
            if (r) msg = r;
          }
        }
        if (msg) {
          ok = false;
          if (err) err.textContent = msg;
          if (ctrl) ctrl.classList.add('is-error');
        }
      }
      return ok;
    },
  };

  return api;
}

/**
 * 在弹窗中填写表单
 * @returns {Promise<object|null>} 提交时返回 values，取消返回 null
 */
export function openFormModal({
  title, sub, fields, values = {}, okText = '确定', cancelText = '取消',
  width = 720, wide = false, notice = '', validateAll = true,
}) {
  return new Promise(resolve => {
    const form = buildForm(fields, values);
    const body = h('div', {},
      notice ? h('div', { class: 'modal__tip modal__tip--info' }, notice) : null,
      form.el,
    );

    const okBtn = h('button', { class: 'btn btn--primary' }, okText);
    const cancelBtn = h('button', { class: 'btn' }, cancelText);
    const footer = h('div', { class: 'flex items-center gap-2', style: { width: '100%' } },
      h('div', { class: 'modal__foot-right' }, cancelBtn, okBtn));

    let done = false;
    const modal = openModal({
      title, sub, body, footer, width, wide,
      onClose: () => { if (!done) resolve(null); },
    });

    cancelBtn.addEventListener('click', () => { done = true; modal.close(); resolve(null); });
    okBtn.addEventListener('click', () => {
      if (validateAll && !form.validate()) return;
      done = true;
      const v = form.values();
      modal.close();
      resolve(v);
    });

    return { form, modal };
  });
}

/** 表单内联渲染（不弹窗） */
export function inlineForm(fields, values) {
  reallyNoop();
  return buildForm(fields, values);
}

function reallyNoop() {}
