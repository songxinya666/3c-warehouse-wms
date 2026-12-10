/**
 * arrivalForm.js — 入库预检表单
 *
 * 车辆到达后登记实到数量。差异率超过阈值（默认 ±5%）时：
 *   · 收货单自动挂起（SUSPENDED）
 *   · 每行超差自动生成一张入库异常工单
 *   · 不生成上架任务，必须先在「异常处理执行」闭环
 * 这是本系统"业务联动"最能体现的一环，表单里会实时提示是否会触发异常。
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { openDocEditor } from '../../ui/components/docEditor.js?v=1.0.17';
import { openModal, confirmDialog } from '../../ui/components/modal.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { pct, nowBiz } from '../../core/format.js?v=1.0.17';
import { THRESHOLDS } from '../../core/config.js?v=1.0.17';
import { assertPerm } from '../../core/guard.js?v=1.0.17';
import { diffTag } from '../../ui/components/tag.js?v=1.0.17';

export async function openArrivalForm(asnNo) {
  assertPerm('inbound.arrival.write');

  const asn = await db.get('asn', asnNo);
  if (!asn) { toast.err('ASN 不存在'); return null; }
  if (asn.status !== 'SUBMITTED') {
    toast.err(`ASN 当前状态为「${asn.status}」，只有「已预约」才能登记到货`);
    return null;
  }

  const asnLines = await db.all('asn_line', { where: { asn_no: asnNo }, orderBy: [{ field: 'line_no', dir: 'asc' }] });
  const threshold = THRESHOLDS.inboundDiffRate;

  const diffSummary = h('div', { class: 'diff-hint is-ok' }, '-');

  function refreshDiff(rows) {
    const exp = rows.reduce((a, r) => a + num(r.expected_qty), 0);
    const act = rows.reduce((a, r) => a + num(r.actual_qty), 0);
    const d = act - exp;
    const rate = exp ? Math.abs(d) / exp : 0;
    diffSummary.className = 'diff-hint ' + (rate > threshold ? 'is-bad' : 'is-ok');
    diffSummary.textContent = rate > threshold
      ? `整体差异 ${pct(rate)} 已超过阈值 ${pct(threshold)} → 提交后收货单将挂起并自动生成异常工单`
      : `整体差异 ${pct(rate)}（阈值 ${pct(threshold)}）· 在允许范围内，将通过并进入质检`;
  }

  const ret = await openDocEditor({
    title: `入库预检 · ${asn.asn_no}`,
    sub: `${asn.supplier_name} · 预约 ${asn.total_qty} 件 · 预计到货 ${asn.expected_arrival_at}`,
    okText: '确认到货',
    width: 980,
    notice: `实到数量与预约数量差异超过 ±${pct(threshold)} 时，系统会自动生成入库异常工单，并暂停上架流程，需先在「异常处理执行」中闭环。`,
    header: [
      { key: 'arrive_at', label: '实际到货时间', type: 'datetime', required: true, default: nowBiz().replace(' ', 'T').slice(0, 16) },
      {
        key: 'dock_no', label: '卸货月台', type: 'static', format: () => asn.dock_no || '未指定',
      },
      { key: 'staging', label: '暂存库位', type: 'static', format: () => asn.staging_location || '提交时分配' },
      { key: 'plate_no', label: '车牌', type: 'static', format: () => asn.plate_no || '-' },
      { key: 'remark', label: '收货备注', type: 'textarea', span: 'full', rows: 2, placeholder: '如：外箱完好 / 有 2 箱受潮' },
    ],
    lines: {
      columns: [
        { key: 'sku_code', title: 'SKU', width: 110, type: 'text', disabled: true },
        { key: 'sku_name', title: '商品名称', width: 200, type: 'text', disabled: true },
        { key: 'batch_no', title: '批次号', width: 130, type: 'text', disabled: true },
        { key: 'expected_qty', title: '预约数量', width: 90, type: 'calc', align: 'right', calc: r => String(num(r.expected_qty)) },
        { key: 'actual_qty', title: '实到数量', width: 100, type: 'number', required: true, min: 0, align: 'right' },
        {
          key: '_diff', title: '差异', width: 80, type: 'calc', align: 'right',
          calc: r => diffTag(num(r.actual_qty) - num(r.expected_qty)),
        },
        {
          key: '_rate', title: '差异率', width: 90, type: 'calc', align: 'right',
          calc: r => {
            const e = num(r.expected_qty);
            if (!e) return '-';
            const rate = Math.abs(num(r.actual_qty) - e) / e;
            const bad = rate > threshold;
            return h('span', { class: bad ? 't-danger' : 't-muted' }, pct(rate) + (bad ? ' ⚠' : ''));
          },
        },
      ],
      rows: asnLines.map(l => ({
        line_no: l.line_no,
        sku_code: l.sku_code,
        sku_name: l.sku_name,
        batch_no: l.batch_no,
        expected_qty: num(l.expected_qty),
        actual_qty: num(l.expected_qty),
      })),
      minRows: 0,
      onChange: rows => refreshDiff(rows),
      summary: rows => [
        { label: '行数', value: rows.length },
        { label: '预约', value: rows.reduce((a, r) => a + num(r.expected_qty), 0) },
        { label: '实到', value: rows.reduce((a, r) => a + num(r.actual_qty), 0) },
      ],
    },
    linesTitle: '到货明细（录入实到数量）',
    preview: () => diffSummary,
    async onSubmit({ header: hd, lines }) {
      if (!lines.length) throw new Error('没有可登记的明细行');
      const res = await command('inbound.arrive', {
        asn_no: asn.asn_no,
        arrive_at: (hd.arrive_at || '').replace('T', ' '),
        lines: lines.map(l => ({ line_no: l.line_no, actual_qty: num(l.actual_qty) })),
      });
      return res;
    },
  });

  if (!ret) return null;

  if (ret.exceptionCount > 0) {
    // 展示自动生成的异常工单
    const excs = await db.getMany('exception_ticket', ret.exceptions);
    const body = h('div', {},
      h('div', { class: 'modal__tip modal__tip--danger' },
        `差异率 ${pct(ret.diffRate)} 超过阈值，已自动生成 ${ret.exceptionCount} 张入库异常工单，收货单已挂起。`),
      h('div', { class: 'check-list' },
        excs.filter(Boolean).map(e => h('div', { class: 'check-item is-bad' },
          `${e.exception_no} · ${e.sku_name} · 应到 ${e.expect_qty} / 实到 ${e.actual_qty} · ${e.status}`))),
      h('div', { class: 't-sm t-sec mt-3' },
        '后续动作：到「异常管理 → 异常处理执行」领取并选择处理方式（按实收上架 / 拒收退回 / 待核查…）。异常闭环前，本收货单不会生成上架任务。'),
    );
    await new Promise(resolve => {
      const okBtn = h('button', { class: 'btn btn--primary' }, '我知道了');
      const wrap = h('div', { class: 'flex items-center gap-2', style: { width: '100%' } },
        h('div', { class: 'modal__foot-right' }, okBtn));
      okBtn.onclick = () => { api.close(); resolve(); };
      const api = openModal({ title: '已触发入库异常', body, footer: wrap, width: 720, onClose: resolve });
    });
    return ret;
  }

  const go = await confirmDialog({
    title: '入库预检完成',
    message: `收货单 ${ret.receiptNo} 已创建，状态进入「质检中」`,
    detail: `差异率 ${pct(ret.diffRate)}，未超过阈值，无需异常处理。\n下一步：录入质检结果（合格 / 不合格数量），质检完成后系统自动生成上架任务并推荐库位。`,
    okText: '立即质检',
    cancelText: '返回列表',
    type: 'success',
  });
  return { ...ret, gotoQc: go };
}
