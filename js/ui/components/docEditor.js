/**
 * docEditor.js — 单据编辑器弹窗（表头字段 + 明细行 + 提交校验）
 *
 * 用于所有"新建单据"场景：采购订单 / ASN 预约 / 出库订单 / 移库单 / 调整单。
 * 统一三件事：表头表单、明细行编辑器、提交前的业务校验与错误汇总展示。
 */

import { h, clear } from '../../core/utils.js?v=1.0.17';
import { openModal } from './modal.js?v=1.0.17';
import { buildForm } from './form.js?v=1.0.17';
import { lineEditor } from './lineEditor.js?v=1.0.17';
import * as toast from './toast.js?v=1.0.17';

/**
 * @param {object} cfg
 *  title, sub, width, notice, okText, cancelText
 *  header: []         buildForm 字段配置
 *  headerValues: {}
 *  lines: {}          lineEditor 配置（columns / rows / summary / validateRow）
 *  validate({header, lines}) => string[] | string | null
 *  onSubmit?({header, lines}) => Promise<any>
 *  readonly: bool
 * @returns {Promise<{header:object, lines:object[]} | null>}
 */
export function openDocEditor(cfg = {}) {
  return new Promise(resolve => {
    const headerForm = buildForm(cfg.header || [], cfg.headerValues || {});
    const lines = lineEditor({
      ...(cfg.lines || {}),
      onChange: (rows, api) => {
        renderPreview();
        if (cfg.lines && cfg.lines.onChange) cfg.lines.onChange(rows, api);
      },
    });

    const errBox = h('div', { class: 'alert-box alert-box--danger', style: { display: 'none' } });
    const previewBox = h('div', { class: 'doc-editor__preview' });

    const body = h('div', { class: 'doc-editor' },
      cfg.notice ? h('div', { class: 'modal__tip modal__tip--info' }, cfg.notice) : null,
      cfg.header && cfg.header.length ? h('div', { class: 'doc-editor__head' }, headerForm.el) : null,
      h('div', { class: 'doc-editor__lines' },
        h('div', { class: 'doc-editor__lines-title' }, cfg.linesTitle || '单据明细'),
        lines.el),
      previewBox,
      errBox,
    );

    function renderPreview() {
      clear(previewBox);
      if (typeof cfg.preview !== 'function') return;
      const node = cfg.preview(headerForm.values(), lines.rows());
      if (node) previewBox.appendChild(node);
    }

    const okBtn = h('button', { class: 'btn btn--primary' }, cfg.okText || '提交');
    const cancelBtn = h('button', { class: 'btn' }, cfg.cancelText || '取消');
    const footer = h('div', { class: 'flex items-center gap-2', style: { width: '100%' } },
      h('div', { class: 't-xs t-muted' }, cfg.footerHint || ''),
      h('div', { class: 'modal__foot-right' }, cancelBtn, okBtn));

    let settled = false;
    const modal = openModal({
      title: cfg.title || '新建单据',
      sub: cfg.sub || '',
      body,
      footer,
      width: cfg.width || 980,
      wide: cfg.wide !== false,
      onClose: () => { if (!settled) resolve(null); },
    });

    cancelBtn.addEventListener('click', () => { settled = true; modal.close(); resolve(null); });

    okBtn.addEventListener('click', async () => {
      clear(errBox);
      errBox.style.display = 'none';

      const errs = [];
      if (!headerForm.validate()) errs.push('表头字段填写不完整，请检查红框项');
      errs.push(...lines.validate());

      if (typeof cfg.validate === 'function') {
        const r = cfg.validate({ header: headerForm.values(), lines: lines.rows() });
        if (Array.isArray(r)) errs.push(...r);
        else if (typeof r === 'string' && r) errs.push(r);
      }

      if (errs.length) {
        errBox.style.display = '';
        errs.slice(0, 12).forEach(e => errBox.appendChild(h('div', {}, '· ' + e)));
        if (errs.length > 12) errBox.appendChild(h('div', {}, `… 另有 ${errs.length - 12} 条问题`));
        return;
      }

      const payload = { header: headerForm.values(), lines: lines.rows() };

      if (typeof cfg.onSubmit === 'function') {
        okBtn.disabled = true;
        const oldText = okBtn.textContent;
        okBtn.textContent = '提交中…';
        try {
          const ret = await cfg.onSubmit(payload);
          settled = true;
          modal.close();
          resolve(ret === undefined ? payload : ret);
        } catch (e) {
          errBox.style.display = '';
          errBox.appendChild(h('div', {}, e && e.message ? e.message : String(e)));
          toast.err(e && e.message ? e.message : '提交失败');
        } finally {
          okBtn.disabled = false;
          okBtn.textContent = oldText;
        }
        return;
      }

      settled = true;
      modal.close();
      resolve(payload);
    });

    renderPreview();
    if (typeof cfg.onReady === 'function') {
      try { cfg.onReady({ headerForm, lines, modal, close: () => modal.close() }); }
      catch (e) { console.error('[docEditor] onReady 执行失败', e); }
    }
    return { modal, headerForm, lines };
  });
}
