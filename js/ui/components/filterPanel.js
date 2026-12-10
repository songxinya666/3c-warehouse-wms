/**
 * filterPanel.js — 筛选条件面板（多条件组合查询）
 */

import { h, debounce } from '../../core/utils.js?v=1.0.17';
import { rangePreset } from '../../core/format.js?v=1.0.17';

/**
 * @param {object} cfg
 *  fields: [{ key, label, type:'text'|'select'|'date'|'daterange'|'number', options:[{value,label}], width, placeholder }]
 *  values: 初始值
 *  onChange(values, changedKey)
 */
export function filterPanel(cfg) {
  const state = { ...(cfg.values || {}) };
  const fields = cfg.fields || [];

  const el = h('div', { class: 'filter-panel' });
  const row = h('div', { class: 'filter-panel__row' });
  el.appendChild(row);

  const controls = new Map();
  const emitChange = debounce(key => {
    if (cfg.onChange) cfg.onChange({ ...state }, key);
  }, cfg.debounce ?? 320);

  for (const f of fields) {
    const item = h('div', { class: 'filter-item' });
    item.appendChild(h('label', { class: 'filter-item__label' }, f.label));

    if (f.type === 'select') {
      const sel = h('select', { class: 'select', style: { width: (f.width || 130) + 'px' } },
        h('option', { value: '' }, f.placeholder || '全部'),
        (f.options || []).map(o => h('option', { value: o.value, selected: String(state[f.key] ?? '') === String(o.value) }, o.label)));
      sel.addEventListener('change', () => {
        state[f.key] = sel.value;
        emitChange(f.key);
      });
      controls.set(f.key, sel);
      item.appendChild(h('div', { class: 'filter-item__ctrl' }, sel));
    } else if (f.type === 'date') {
      const inp = h('input', { class: 'input input--date', type: 'date', value: state[f.key] || '' });
      inp.addEventListener('change', () => { state[f.key] = inp.value; emitChange(f.key); });
      controls.set(f.key, inp);
      item.appendChild(h('div', { class: 'filter-item__ctrl' }, inp));
    } else if (f.type === 'daterange') {
      const startKey = f.startKey || 'startDate';
      const endKey = f.endKey || 'endDate';
      const s = h('input', { class: 'input input--date', type: 'date', value: state[startKey] || '' });
      const e = h('input', { class: 'input input--date', type: 'date', value: state[endKey] || '' });
      s.addEventListener('change', () => { state[startKey] = s.value; emitChange(startKey); });
      e.addEventListener('change', () => { state[endKey] = e.value; emitChange(endKey); });
      controls.set(startKey, s); controls.set(endKey, e);
      const ctrl = h('div', { class: 'filter-item__ctrl' }, s, h('span', { class: 'filter-item__sep' }, '~'), e);
      if (f.presets !== false) {
        const seg = h('div', { class: 'seg', style: { marginLeft: '4px' } },
          [['today', '今日'], ['7d', '近7天'], ['30d', '近30天']].map(([k, label]) => {
            const b = h('button', { class: 'seg__item' }, label);
            b.addEventListener('click', () => {
              const r = rangePreset(k);
              s.value = r.start; e.value = r.end;
              state[startKey] = r.start; state[endKey] = r.end;
              seg.querySelectorAll('.seg__item').forEach(x => x.classList.remove('is-active'));
              b.classList.add('is-active');
              emitChange(startKey);
            });
            return b;
          }));
        ctrl.appendChild(seg);
      }
      item.appendChild(ctrl);
    } else if (f.type === 'number') {
      const inp = h('input', { class: 'input', type: 'number', value: state[f.key] ?? '', style: { width: (f.width || 90) + 'px' }, placeholder: f.placeholder || '' });
      inp.addEventListener('input', () => { state[f.key] = inp.value; emitChange(f.key); });
      controls.set(f.key, inp);
      item.appendChild(h('div', { class: 'filter-item__ctrl' }, inp));
    } else {
      const inp = h('input', {
        class: 'input input--search', type: 'text', value: state[f.key] || '',
        placeholder: f.placeholder || `输入${f.label}`, style: { width: (f.width || 150) + 'px' },
      });
      inp.addEventListener('input', () => { state[f.key] = inp.value; emitChange(f.key); });
      inp.addEventListener('keydown', e => {
        if (e.key === 'Enter') { emitChange.cancel(); cfg.onChange && cfg.onChange({ ...state }, f.key); }
      });
      controls.set(f.key, inp);
      item.appendChild(h('div', { class: 'filter-item__ctrl' }, inp));
    }
    row.appendChild(item);
  }

  const btnSearch = h('button', { class: 'btn btn--primary btn--sm' }, '查询');
  const btnReset = h('button', { class: 'btn btn--sm' }, '重置');
  btnSearch.addEventListener('click', () => {
    emitChange.cancel();
    cfg.onChange && cfg.onChange({ ...state }, null);
  });
  btnReset.addEventListener('click', () => {
    for (const f of fields) {
      if (f.type === 'daterange') {
        state[f.startKey || 'startDate'] = '';
        state[f.endKey || 'endDate'] = '';
      } else {
        state[f.key] = f.type === 'select' ? '' : '';
      }
    }
    for (const [, c] of controls) c.value = '';
    el.querySelectorAll('.seg__item').forEach(x => x.classList.remove('is-active'));
    emitChange.cancel();
    cfg.onChange && cfg.onChange({ ...state }, null);
  });

  row.appendChild(h('div', { class: 'filter-actions' }, btnSearch, btnReset));

  return {
    el,
    getValues: () => ({ ...state }),
    setValues(v) {
      Object.assign(state, v);
      for (const [k, c] of controls) {
        if (v[k] !== undefined) c.value = v[k] ?? '';
      }
    },
    reset() { btnReset.click(); },
  };
}
