/**
 * qcForm.js — 收货质检表单（含 IMEI 序列号采集）
 *
 * 质检是本系统库存状态转移的关键节点：
 *   待上架(PENDING_PUTAWAY) --合格--> 良品(GOOD)
 *                            --不合格--> 不良品(DAMAGED) + 自动异常工单
 * 质检通过后自动生成上架任务并推荐存储库位。
 *
 * 手机 / 智能手表（is_serial = true）需要逐台采集 15 位 IMEI，
 * 采集框会实时做 Luhn 校验、去重、数量比对。
 */

import { h, clear, num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { openModal, confirmDialog } from '../../ui/components/modal.js?v=1.0.17';
import { lineEditor } from '../../ui/components/lineEditor.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { pct, dateTime } from '../../core/format.js?v=1.0.17';
import { assertPerm } from '../../core/guard.js?v=1.0.17';
import { checkImei } from '../../services/serialService.js?v=1.0.17';
import { makeImei } from '../../core/idGen.js?v=1.0.17';
import { toneTag } from '../../ui/components/tag.js?v=1.0.17';
import { TONE } from '../../core/enums.js?v=1.0.17';

const parseSns = text => String(text || '').split(/[\s,;，、]+/).map(s => s.trim()).filter(Boolean);

export async function openQcForm(receiptNo) {
  assertPerm('inbound.arrival.write');

  const receipt = await db.get('receipt', receiptNo);
  if (!receipt) { toast.err('收货单不存在'); return null; }
  if (!['IN_QC', 'CREATED'].includes(receipt.status)) {
    toast.err(`收货单状态为「${receipt.status}」，不能质检`);
    return null;
  }

  const [lines, skuList] = await Promise.all([
    db.all('receipt_line', { where: { receipt_no: receiptNo }, orderBy: [{ field: 'line_no', dir: 'asc' }] }),
    db.all('sku'),
  ]);
  const skuMap = new Map(skuList.map(s => [s.sku_code, s]));

  /* ---------------- 明细行 ---------------- */
  const editor = lineEditor({
    columns: [
      { key: 'sku_code', title: 'SKU', width: 110, type: 'text', disabled: true },
      { key: 'sku_name', title: '商品名称', width: 190, type: 'text', disabled: true },
      { key: 'batch_no', title: '批次号', width: 120, type: 'text', disabled: true },
      { key: 'actual_qty', title: '实到', width: 70, type: 'calc', align: 'right', calc: r => String(num(r.actual_qty)) },
      { key: 'qc_qty_ok', title: '合格数', width: 88, type: 'number', required: true, min: 0, align: 'right' },
      { key: 'qc_qty_ng', title: '不合格数', width: 88, type: 'number', min: 0, align: 'right' },
      {
        key: '_result', title: '结论', width: 84, type: 'calc', align: 'center',
        calc: r => {
          const ok = num(r.qc_qty_ok), ng = num(r.qc_qty_ng), act = num(r.actual_qty);
          if (ok + ng !== act) return toneTag('数量不符', TONE.DANGER, { sm: true, noDot: true });
          if (ng === 0) return toneTag('全合格', TONE.SUCCESS, { sm: true, noDot: true });
          if (ok === 0) return toneTag('全拒收', TONE.DANGER, { sm: true, noDot: true });
          return toneTag('部分合格', TONE.WARN, { sm: true, noDot: true });
        },
      },
      { key: 'qc_reason', title: '不合格原因', width: 160, type: 'text', placeholder: '如：屏幕划痕 / 包装破损' },
    ],
    rows: lines.map(l => ({
      line_no: l.line_no,
      sku_code: l.sku_code,
      sku_name: l.sku_name,
      batch_no: l.batch_no,
      actual_qty: num(l.actual_qty),
      qc_qty_ok: num(l.actual_qty),
      qc_qty_ng: 0,
      qc_reason: '',
    })),
    minRows: 0,
    onChange: () => { renderSnBlocks(); renderSummary(); },
    summary: rows => [
      { label: '实到合计', value: rows.reduce((a, r) => a + num(r.actual_qty), 0) },
      { label: '合格合计', value: rows.reduce((a, r) => a + num(r.qc_qty_ok), 0) },
      { label: '不合格合计', value: rows.reduce((a, r) => a + num(r.qc_qty_ng), 0) },
    ],
  });

  /* ---------------- 序列号采集区 ---------------- */
  const snHost = h('div', { class: 'sn-collect__list' });
  const snAreas = new Map(); // line_no -> { textarea, statusEl, line }

  function renderSnBlocks() {
    const rows = editor.rows();
    const serialRows = rows.filter(r => skuMap.get(r.sku_code)?.is_serial);
    const keep = new Set(serialRows.map(r => r.line_no));

    // 移除不再需要的块
    for (const [lineNo, item] of Array.from(snAreas.entries())) {
      if (!keep.has(lineNo)) { item.card.remove(); snAreas.delete(lineNo); }
    }

    if (!serialRows.length) {
      clear(snHost);
      snHost.appendChild(h('div', { class: 't-xs t-muted' }, '本次到货没有需要采集序列号的商品（仅手机 / 智能手表需要一物一码）。'));
      return;
    }

    clear(snHost);
    for (const r of serialRows) {
      let item = snAreas.get(r.line_no);
      if (!item) {
        const textarea = h('textarea', {
          class: 'textarea sn-input', rows: 4,
          placeholder: '每行一个 15 位 IMEI，也可用空格 / 逗号分隔。示例：\n' + makeImei(skuMap.get(r.sku_code)?.category, r.line_no * 1000 + 1),
        });
        const statusEl = h('div', { class: 'sn-collect__status' });
        const demoBtn = h('button', { class: 'btn btn--text btn--sm', type: 'button' }, '填充演示 IMEI');
        const card = h('div', { class: 'sn-collect__card' },
          h('div', { class: 'sn-collect__head' },
            h('div', { class: 'sn-collect__title' }, `${r.sku_code} · ${r.sku_name}`),
            h('div', { class: 'sn-collect__need' }, '需采集 ', h('b', {}, '0'), ' 台'),
          ),
          textarea,
          h('div', { class: 'sn-collect__foot' }, statusEl, demoBtn),
        );
        textarea.addEventListener('input', () => refreshSnStatus(r.line_no));
        demoBtn.addEventListener('click', () => {
          const sku = skuMap.get(r.sku_code);
          const need = num(editor.rows().find(x => x.line_no === r.line_no)?.qc_qty_ok);
          const exist = parseSns(textarea.value).length;
          const add = [];
          for (let i = exist; i < need; i += 1) {
            add.push(makeImei(sku?.category, Date.now() % 900000 + i * 7 + r.line_no));
          }
          textarea.value = [...parseSns(textarea.value), ...add].join('\n');
          refreshSnStatus(r.line_no);
          toast.info(`已填充 ${add.length} 个演示 IMEI（Luhn 校验通过）`);
        });
        item = { card, textarea, statusEl, needEl: card.querySelector('.sn-collect__need b') };
        snAreas.set(r.line_no, item);
      }
      item.line = r;
      item.needEl.textContent = String(num(r.qc_qty_ok));
      snHost.appendChild(item.card);
      refreshSnStatus(r.line_no);
    }
  }

  function readSn(lineNo) {
    const item = snAreas.get(lineNo);
    if (!item) return { valid: [], bad: [], dup: [] };
    const raw = parseSns(item.textarea.value);
    const seen = new Set();
    const valid = []; const bad = []; const dup = [];
    for (const s of raw) {
      const c = checkImei(s);
      if (!c.ok) { bad.push(s); continue; }
      if (seen.has(s)) { dup.push(s); continue; }
      seen.add(s); valid.push(s);
    }
    return { valid, bad, dup };
  }

  function refreshSnStatus(lineNo) {
    const item = snAreas.get(lineNo);
    if (!item) return;
    const line = editor.rows().find(x => x.line_no === lineNo);
    const need = num(line?.qc_qty_ok);
    const { valid, bad, dup } = readSn(lineNo);
    const tone = bad.length || dup.length ? 'is-bad' : (valid.length === need ? 'is-ok' : '');
    item.statusEl.className = 'sn-collect__status ' + tone;
    const parts = [`已采集 ${valid.length} / ${need}`];
    if (bad.length) parts.push(`格式非法 ${bad.length}`);
    if (dup.length) parts.push(`重复 ${dup.length}`);
    if (!bad.length && !dup.length && valid.length === need) parts.push('✓ 数量吻合');
    item.statusEl.textContent = parts.join(' · ');
  }

  /* ---------------- 汇总条 ---------------- */
  const summaryBar = h('div', { class: 'doc-editor__preview' });
  function renderSummary() {
    const rows = editor.rows();
    const act = rows.reduce((a, r) => a + num(r.actual_qty), 0);
    const ok = rows.reduce((a, r) => a + num(r.qc_qty_ok), 0);
    const ng = rows.reduce((a, r) => a + num(r.qc_qty_ng), 0);
    clear(summaryBar);
    summaryBar.appendChild(h('div', { class: 'kv-inline' },
      h('span', {}, '实到 ', h('b', {}, String(act))),
      h('span', {}, '合格 ', h('b', { class: 't-success' }, String(ok))),
      h('span', {}, '不合格 ', h('b', { class: ng ? 't-danger' : '' }, String(ng))),
      h('span', {}, '合格率 ', h('b', {}, act ? pct(ok / act) : '-')),
      h('span', { class: 't-muted' }, ng > 0 ? '不合格行会自动生成质检异常工单，不良品进入 DAMAGED 库存状态' : '全部合格，质检后自动生成上架任务'),
    ));
  }

  /* ---------------- 弹窗 ---------------- */
  const errBox = h('div', { class: 'alert-box alert-box--danger', style: { display: 'none' } });
  const body = h('div', { class: 'doc-editor' },
    h('div', { class: 'modal__tip modal__tip--info' },
      `收货单 ${receipt.receipt_no} · ${receipt.supplier_name} · 实到 ${receipt.actual_qty} 件 · 到货时间 ${dateTime(receipt.arrive_at)}`),
    h('div', { class: 'doc-editor__lines' },
      h('div', { class: 'doc-editor__lines-title' }, '质检明细（合格数 + 不合格数 必须等于实到数）'),
      editor.el),
    summaryBar,
    h('div', { class: 'sn-collect' },
      h('div', { class: 'doc-editor__lines-title' }, '序列号采集（一物一码）'),
      snHost),
    errBox,
  );

  const okBtn = h('button', { class: 'btn btn--primary' }, '提交质检');
  const cancelBtn = h('button', { class: 'btn' }, '取消');
  const footer = h('div', { class: 'flex items-center gap-2', style: { width: '100%' } },
    h('div', { class: 't-xs t-muted' }, '提交后：合格品转良品，不合格品转不良品并生成异常，同时自动生成上架任务'),
    h('div', { class: 'modal__foot-right' }, cancelBtn, okBtn));

  const result = await new Promise(resolve => {
    let settled = false;
    const modal = openModal({
      title: `收货质检 · ${receipt.receipt_no}`,
      sub: '质检结论直接决定库存状态流转，请如实录入',
      body, footer, width: 1080,
      onClose: () => { if (!settled) resolve(null); },
    });

    cancelBtn.addEventListener('click', () => { settled = true; modal.close(); resolve(null); });

    okBtn.addEventListener('click', async () => {
      clear(errBox);
      errBox.style.display = 'none';
      const errs = [...editor.validate()];

      const rows = editor.rows();
      for (const r of rows) {
        const act = num(r.actual_qty), ok = num(r.qc_qty_ok), ng = num(r.qc_qty_ng);
        if (ok + ng !== act) errs.push(`${r.sku_name}：合格 ${ok} + 不合格 ${ng} ≠ 实到 ${act}`);
        if (num(r.qc_qty_ng) > 0 && !r.qc_reason) errs.push(`${r.sku_name}：有不合格品必须填写原因`);
        if (skuMap.get(r.sku_code)?.is_serial) {
          const { valid, bad, dup } = readSn(r.line_no);
          if (bad.length) errs.push(`${r.sku_name}：${bad.length} 个 IMEI 校验不通过（示例 ${bad[0]}）`);
          if (dup.length) errs.push(`${r.sku_name}：${dup.length} 个 IMEI 重复（示例 ${dup[0]}）`);
          if (valid.length > num(r.qc_qty_ok)) errs.push(`${r.sku_name}：采集 ${valid.length} 个 IMEI 超过合格数 ${r.qc_qty_ok}`);
        }
      }

      if (errs.length) {
        errBox.style.display = '';
        clear(errBox);
        errs.slice(0, 10).forEach(e => errBox.appendChild(h('div', {}, '· ' + e)));
        return;
      }

      okBtn.disabled = true;
      okBtn.textContent = '提交中…';
      try {
        const res = await command('inbound.qc', {
          receipt_no: receipt.receipt_no,
          lines: rows.map(r => ({
            line_no: r.line_no,
            qc_qty_ok: num(r.qc_qty_ok),
            qc_qty_ng: num(r.qc_qty_ng),
            qc_reason: r.qc_reason || '',
            inspector: '',
            sns: skuMap.get(r.sku_code)?.is_serial ? readSn(r.line_no).valid : [],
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
        okBtn.textContent = '提交质检';
      }
    });
  });

  if (!result) return null;

  if (result.snErrors && result.snErrors.length) {
    toast.warn('部分 IMEI 未写入台账', { detail: result.snErrors.join('；') });
  }

  const go = await confirmDialog({
    title: '质检完成',
    message: result.putawayNo
      ? `已自动生成上架任务 ${result.putawayNo}`
      : '质检完成，但没有合格品，未生成上架任务',
    detail: result.putawayNo
      ? '上架任务已按「同类就近 + 重下轻上」推荐了目标库位。\n确认上架后库存才正式计入良品（GOOD）并生成入库流水。'
      : '所有到货均为不合格品，请到「异常处理执行」中处理后续（拒收退回 / 报损）。',
    okText: result.putawayNo ? '去确认上架' : '知道了',
    cancelText: '返回列表',
    type: 'success',
  });
  return { ...result, gotoPutaway: go };
}
