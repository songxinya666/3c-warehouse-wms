/**
 * pickingForm.js — 拣货完成确认（录入实拣数量 + 采集 IMEI）
 *
 * 拣货是库存第一次真正"离开货位"：
 *   qty_on_hand 减、qty_locked 减（货从货架进入发货区）
 * 实拣 ≠ 应拣 → 自动生成 PICK_DIFF 异常工单并锁定订单，禁止进入复核。
 */

import { h, clear, num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { openModal, confirmDialog } from '../../ui/components/modal.js?v=1.0.17';
import { lineEditor } from '../../ui/components/lineEditor.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { pct } from '../../core/format.js?v=1.0.17';
import { assertPerm } from '../../core/guard.js?v=1.0.17';
import { diffTag } from '../../ui/components/tag.js?v=1.0.17';

const parseSns = text => String(text || '').split(/[\s,;，、]+/).map(s => s.trim()).filter(Boolean);

export async function openPickingForm(pickingNo) {
  assertPerm('outbound.picking.write');

  const task = await db.get('picking_task', pickingNo);
  if (!task) { toast.err('拣货任务不存在'); return null; }
  if (!['CREATED', 'ASSIGNED', 'PICKING', 'SHORT_PICKED'].includes(task.status)) {
    toast.err(`拣货任务状态为「${task.status}」，不能继续拣货`);
    return null;
  }

  const [lines, skus, allSerials] = await Promise.all([
    db.all('picking_task_line', { where: { picking_no: pickingNo }, orderBy: [{ field: 'line_no', dir: 'asc' }] }),
    db.all('sku'),
    db.all('serial_number'),
  ]);
  const skuMap = new Map(skus.map(s => [s.sku_code, s]));

  /** 某库位上某 SKU/批次的在库序列号（按入库时间升序） */
  function availSns(sku, batch, location, limit) {
    return allSerials
      .filter(s => s.sn && s.sn_status === 'IN_STOCK' && s.sku_code === sku
        && s.location_code === location && (!batch || s.batch_no === batch))
      .sort((a, b) => String(a.inbound_at || '').localeCompare(String(b.inbound_at || '')))
      .slice(0, limit)
      .map(s => s.sn);
  }

  /* ---------------- 明细行 ---------------- */
  const editor = lineEditor({
    columns: [
      { key: 'pick_seq', title: '序', width: 46, type: 'text', disabled: true, align: 'center' },
      { key: 'location_code', title: '拣货库位', width: 100, type: 'text', disabled: true },
      { key: 'sku_code', title: 'SKU', width: 106, type: 'text', disabled: true },
      { key: 'sku_name', title: '商品名称', width: 168, type: 'text', disabled: true },
      { key: 'batch_no', title: '批次号', width: 114, type: 'text', disabled: true },
      { key: 'order_no', title: '所属订单', width: 130, type: 'text', disabled: true },
      { key: 'require_qty', title: '应拣', width: 66, type: 'calc', align: 'right', calc: r => String(num(r.require_qty)) },
      { key: 'actual_qty', title: '实拣', width: 80, type: 'number', required: true, min: 0, align: 'right' },
      {
        key: '_diff', title: '差异', width: 66, type: 'calc', align: 'right',
        calc: r => diffTag(num(r.actual_qty) - num(r.require_qty)),
      },
      {
        key: 'sn_text', title: '序列号（IMEI）', width: 210, type: 'text',
        placeholder: '留空 = 自动取该库位在库机器',
      },
    ],
    rows: lines.map(l => ({
      line_no: l.line_no,
      pick_seq: String(l.pick_seq),
      location_code: l.location_code,
      sku_code: l.sku_code,
      sku_name: l.sku_name,
      batch_no: l.batch_no,
      order_no: l.order_no,
      require_qty: num(l.require_qty),
      actual_qty: num(l.require_qty),
      sn_text: '',
      is_serial: !!skuMap.get(l.sku_code)?.is_serial,
    })),
    minRows: 0,
    onChange: () => renderSummary(),
    summary: rows => [
      { label: '行数', value: rows.length },
      { label: '应拣合计', value: rows.reduce((a, r) => a + num(r.require_qty), 0) },
      { label: '实拣合计', value: rows.reduce((a, r) => a + num(r.actual_qty), 0) },
    ],
  });

  /* ---------------- 汇总条 ---------------- */
  const summaryBar = h('div', { class: 'doc-editor__preview' });
  function renderSummary() {
    const rows = editor.rows();
    const req = rows.reduce((a, r) => a + num(r.require_qty), 0);
    const act = rows.reduce((a, r) => a + num(r.actual_qty), 0);
    const diffLines = rows.filter(r => num(r.actual_qty) !== num(r.require_qty));
    const short = rows.filter(r => num(r.actual_qty) < num(r.require_qty));
    clear(summaryBar);
    summaryBar.appendChild(h('div', { class: 'kv-inline' },
      h('span', {}, '应拣 ', h('b', {}, String(req))),
      h('span', {}, '实拣 ', h('b', { class: act === req ? 't-success' : 't-danger' }, String(act))),
      h('span', {}, '差异行 ', h('b', { class: diffLines.length ? 't-danger' : '' }, String(diffLines.length))),
      h('span', {}, '准确率 ', h('b', {}, req ? pct(Math.min(act, req) / req) : '-')),
      h('span', { class: 't-muted' }, diffLines.length
        ? `存在 ${diffLines.length} 行差异（短拣 ${short.length} 行），提交后将自动生成异常工单并锁定相关订单`
        : '数量完全吻合，提交后订单进入「已拣货」，可继续复核'),
    ));
  }

  /* ---------------- 工具条 ---------------- */
  const autoBtn = h('button', { class: 'btn btn--sm', type: 'button' }, '自动带出在库 IMEI');
  autoBtn.addEventListener('click', () => {
    const rows = editor.rows();
    let filled = 0;
    const next = rows.map(r => {
      if (!r.is_serial) return r;
      const need = num(r.actual_qty);
      if (!need) return { ...r, sn_text: '' };
      const sns = availSns(r.sku_code, r.batch_no, r.location_code, need);
      filled += sns.length;
      return { ...r, sn_text: sns.join(' ') };
    });
    editor.setRows(next);
    toast.info(`已带出 ${filled} 个在库 IMEI（按入库时间 FIFO 取用）`);
  });

  const resetBtn = h('button', { class: 'btn btn--sm', type: 'button' }, '实拣 = 应拣');
  resetBtn.addEventListener('click', () => {
    editor.setRows(editor.rows().map(r => ({ ...r, actual_qty: num(r.require_qty) })));
  });

  /* ---------------- 弹窗 ---------------- */
  const errBox = h('div', { class: 'alert-box alert-box--danger', style: { display: 'none' } });
  const body = h('div', { class: 'doc-editor' },
    h('div', { class: 'modal__tip modal__tip--info' },
      `拣货任务 ${task.picking_no} · 波次 ${task.wave_no} · ${task.line_count} 行 / 应拣 ${task.total_qty} 件 · 按库位顺序排列`),
    h('div', { class: 'toolbar', style: { border: 'none', padding: '0 0 8px' } },
      h('div', { class: 'toolbar__left' }, autoBtn, resetBtn),
      h('div', { class: 'toolbar__right' }, h('div', { class: 't-xs t-muted' }, '序列号留空时，系统按该库位入库时间自动取用'))),
    h('div', { class: 'doc-editor__lines' },
      h('div', { class: 'doc-editor__lines-title' }, '拣货明细（实拣数量必须 ≤ 应拣数量）'),
      editor.el),
    summaryBar,
    errBox,
  );

  const okBtn = h('button', { class: 'btn btn--primary' }, '提交拣货');
  const cancelBtn = h('button', { class: 'btn' }, '取消');
  const footer = h('div', { class: 'flex items-center gap-2', style: { width: '100%' } },
    h('div', { class: 't-xs t-muted' }, '提交后：库存出库位（在库量-、锁定量-），差异行自动开异常并锁单'),
    h('div', { class: 'modal__foot-right' }, cancelBtn, okBtn));

  const result = await new Promise(resolve => {
    let settled = false;
    const modal = openModal({
      title: `拣货确认 · ${task.picking_no}`,
      sub: '按库位顺序依次拣货，逐行录入实拣数量',
      body, footer, width: 1180,
      onClose: () => { if (!settled) resolve(null); },
    });

    cancelBtn.addEventListener('click', () => { settled = true; modal.close(); resolve(null); });

    okBtn.addEventListener('click', async () => {
      clear(errBox);
      errBox.style.display = 'none';
      const errs = [...editor.validate()];
      const rows = editor.rows();

      let any = 0;
      for (const r of rows) {
        const act = num(r.actual_qty);
        any += act;
        if (act < 0) errs.push(`${r.sku_name}：实拣数量不能为负`);
        if (act > num(r.require_qty)) errs.push(`${r.sku_name}：实拣 ${act} 超过应拣 ${r.require_qty}`);
        const sns = parseSns(r.sn_text);
        if (r.is_serial && sns.length && sns.length > act) {
          errs.push(`${r.sku_name}：采集 ${sns.length} 个 IMEI 多于实拣 ${act}`);
        }
      }
      if (!any) errs.push('本次没有拣任何数量，无法提交');

      if (errs.length) {
        errBox.style.display = '';
        errs.slice(0, 10).forEach(e => errBox.appendChild(h('div', {}, '· ' + e)));
        return;
      }

      okBtn.disabled = true;
      okBtn.textContent = '提交中…';
      try {
        const res = await command('outbound.confirmPicking', {
          picking_no: task.picking_no,
          lines: rows.map(r => ({
            line_no: r.line_no,
            actual_qty: num(r.actual_qty),
            sns: r.is_serial ? parseSns(r.sn_text) : [],
          })),
        });
        settled = true;
        modal.close();
        resolve(res);
      } catch (e) {
        errBox.style.display = '';
        clear(errBox);
        errBox.appendChild(h('div', {}, e && e.message ? e.message : String(e)));
        okBtn.disabled = false;
        okBtn.textContent = '提交拣货';
      }
    });
  });

  if (!result) return null;

  if (result.diffs && result.diffs.length) {
    await confirmDialog({
      title: '拣货存在差异',
      message: `实拣 ${result.pickedQty} 件，差异 ${result.diffQty} 件`,
      detail: `${result.diffs.map(d => `订单 ${d.orderNo} 第 ${d.line} 行差异 ${d.diff} → 异常单 ${d.exception}`).join('\n')}\n\n`
        + '差异已自动生成异常工单，相关订单被锁定，无法进入复核。\n请到「异常处理执行」闭环后再继续。',
      okText: '去处理异常',
      cancelText: '留在本页',
      type: 'danger',
    });
  } else {
    toast.ok(`拣货完成 ${result.pickedQty} 件，无差异`);
  }

  return { ...result, gotoException: !!(result.diffs && result.diffs.length) };
}
