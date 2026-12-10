/**
 * 库存调整单 — 在库管理
 *
 * 报损 / 报溢 / 纠错三类，走「草稿 → 提交 → 审批 → 执行」。
 * 执行时才真正动台账（ADJUST_IN / ADJUST_OUT 流水），未审批一律不碰库存。
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openDocEditor } from '../../ui/components/docEditor.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import { confirmDialog } from '../../ui/components/modal.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { statusTag, toneTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateTime, money } from '../../core/format.js?v=1.0.17';
import { TONE } from '../../core/enums.js?v=1.0.17';

const ADJUST_TYPE = {
  LOSS: ['报损', TONE.DANGER],
  GAIN: ['报溢', TONE.SUCCESS],
  CORRECT: ['纠错', TONE.WARN],
};

const STATUS_OPTIONS = [
  { value: '', label: '全部' },
  { value: 'DRAFT', label: '草稿' },
  { value: 'SUBMITTED', label: '待审批' },
  { value: 'APPROVED', label: '已审批' },
  { value: 'EXECUTED', label: '已执行' },
  { value: 'REJECTED', label: '已驳回' },
];

async function loadLotOptions() {
  const lots = (await db.all('inventory_lot')).filter(l => num(l.qty_on_hand) > 0);
  const skus = new Map((await db.all('sku')).map(s => [s.sku_code, s]));
  return lots.map(l => {
    const sku = skus.get(l.sku_code);
    return {
      value: `${l.location_code}|${l.sku_code}|${l.batch_no}|${l.stock_status}`,
      label: `${l.location_code} · ${l.sku_code} · ${l.batch_no} · 在库 ${l.qty_on_hand}`,
      data: {
        sku_code: l.sku_code,
        sku_name: sku ? sku.sku_name : l.sku_code,
        batch_no: l.batch_no,
        location_code: l.location_code,
        stock_status: l.stock_status,
        book_qty: num(l.qty_on_hand),
        unit_cost: num(sku ? sku.unit_cost : 0),
      },
    };
  }).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
}

export async function openAdjustForm({ onCreated } = {}) {
  const lotOptions = await loadLotOptions();
  if (!lotOptions.length) {
    toast.warn('当前没有在库库存，无法创建调整单');
    return null;
  }
  return openDocEditor({
    title: '新增库存调整单',
    sub: '审批通过并执行后才动台账；未执行的调整单不影响库存',
    width: 1120,
    header: [
      {
        key: 'adjust_type', label: '调整类型', type: 'select', required: true, width: 150,
        options: [
          { value: 'LOSS', label: '报损（减少）' },
          { value: 'GAIN', label: '报溢（增加）' },
          { value: 'CORRECT', label: '纠错（双向）' },
        ],
      },
      { key: 'reason_code', label: '原因', type: 'select', width: 190, options: [
        { value: 'DAMAGE', label: '搬运破损' },
        { value: 'LOST', label: '盘亏核销' },
        { value: 'THEFT', label: '失窃' },
        { value: 'SYSTEM', label: '系统纠错' },
        { value: 'OTHER', label: '其他' },
      ] },
      { key: 'remark', label: '备注', type: 'text', width: 320, placeholder: '审批依据 / 说明' },
    ],
    headerValues: { adjust_type: 'LOSS', reason_code: 'DAMAGE', remark: '' },
    lines: {
      columns: [
        { key: '_src', title: '库位 · SKU · 批次', width: 352, type: 'select', required: true, options: lotOptions },
        {
          key: 'sku_name', title: '商品名称', width: 160, type: 'calc',
          display: row => row.sku_name || h('span', { class: 't-muted' }, '-'),
        },
        { key: 'book_qty', title: '账存', width: 64, type: 'calc', align: 'right', display: row => String(row.book_qty ?? '-') },
        { key: 'actual_qty', title: '实存', width: 92, type: 'number', min: 0, required: true, align: 'right', placeholder: '0' },
        {
          key: '_diff', title: '差异', width: 74, type: 'calc', align: 'right',
          display: row => {
            if (row.book_qty === undefined) return h('span', { class: 't-muted' }, '-');
            const d = num(row.actual_qty) - num(row.book_qty);
            if (d === 0) return h('span', { class: 't-muted' }, '0');
            return toneTag(`${d > 0 ? '+' : ''}${d}`, d > 0 ? TONE.SUCCESS : TONE.DANGER, { sm: true, noDot: true });
          },
        },
        {
          key: '_amount', title: '金额', width: 92, type: 'calc', align: 'right',
          display: row => {
            if (row.book_qty === undefined) return h('span', { class: 't-muted' }, '-');
            const d = Math.abs(num(row.actual_qty) - num(row.book_qty));
            return money(d * num(row.unit_cost));
          },
        },
        { key: 'reason', title: '行原因', width: 180, type: 'text', placeholder: '具体说明' },
      ],
      rows: [{}],
    },
    validate({ header, lines }) {
      const errors = [];
      if (!header.adjust_type) errors.push('请选择调整类型');
      const valid = lines.filter(l => l.sku_code && l.actual_qty !== '' && l.actual_qty !== undefined);
      if (!valid.length) errors.push('至少需要一行有效明细（选择库存 + 填写实存数量）');
      valid.forEach((l, i) => {
        if (num(l.actual_qty) === num(l.book_qty)) {
          errors.push(`第 ${i + 1} 行：实存与账存相同，无需调整`);
        }
        if (num(l.actual_qty) < 0) errors.push(`第 ${i + 1} 行：实存不能为负数`);
      });
      const type = header.adjust_type;
      if (type === 'LOSS' && valid.some(l => num(l.actual_qty) > num(l.book_qty))) {
        errors.push('报损单的实存数量不能大于账存');
      }
      if (type === 'GAIN' && valid.some(l => num(l.actual_qty) < num(l.book_qty))) {
        errors.push('报溢单的实存数量不能小于账存');
      }
      return errors;
    },
    async onSubmit({ header, lines }) {
      const payload = {
        adjust_type: header.adjust_type,
        reason_code: header.reason_code,
        remark: header.remark,
        lines: lines.filter(l => l.sku_code && num(l.actual_qty) !== num(l.book_qty)).map(l => ({
          sku_code: l.sku_code,
          sku_name: l.sku_name,
          batch_no: l.batch_no,
          location_code: l.location_code,
          stock_status: l.stock_status,
          book_qty: num(l.book_qty),
          actual_qty: num(l.actual_qty),
          unit_cost: num(l.unit_cost),
          reason: l.reason || '',
        })),
      };
      const res = await command('inventory.createAdjust', payload);
      toast.ok(`调整单 ${res.adjust_no} 已生成（${res.line_count} 行，${money(res.amount)}）`);
      if (onCreated) onCreated(res);
      return res;
    },
  });
}

function mount(root, ctx) {
  void ctx;
  const page = createListPage(root, {
    title: '库存调整单',
    desc: '报损 / 报溢 / 纠错，审批通过后执行并生成调整流水',
    filters: [
      { key: 'kw', label: '调整单 / SKU', type: 'text', width: 180, placeholder: '输入调整单号或 SKU' },
      { key: 'status', label: '状态', type: 'select', options: STATUS_OPTIONS },
      {
        key: 'adjust_type', label: '类型', type: 'select',
        options: [{ value: '', label: '全部' }, { value: 'LOSS', label: '报损' }, { value: 'GAIN', label: '报溢' }, { value: 'CORRECT', label: '纠错' }],
      },
    ],
    columns: [
      {
        key: 'adjust_no', title: '调整单号', width: 148, fixed: 'left',
        render: r => h('span', { class: 'dt__link t-mono', on: { click: () => showDetail(r.adjust_no) } }, r.adjust_no),
      },
      {
        key: 'adjust_type', title: '类型', width: 84, align: 'center',
        render: r => {
          const t = ADJUST_TYPE[r.adjust_type] || ['其他', TONE.INFO];
          return toneTag(t[0], t[1], { sm: true, noDot: true });
        },
      },
      { key: 'reason_code', title: '原因', width: 100, render: r => REASON_MAP[r.reason_code] || r.reason_code || '-' },
      { key: 'total_qty', title: '数量', width: 64, align: 'right' },
      { key: 'amount', title: '金额', width: 96, align: 'right', render: r => money(r.amount) },
      { key: 'status', title: '状态', width: 92, align: 'center', render: r => statusTag('ADJUST', r.status) },
      { key: 'applicant', title: '申请人', width: 84 },
      { key: 'apply_at', title: '申请时间', width: 138, render: r => dateTime(r.apply_at) },
      {
        key: '_op', title: '操作', width: 140, fixed: 'right',
        render: row => {
          const box = h('div', { class: 'dt__ops' });
          const v = h('button', { class: 'btn btn--text btn--sm' }, '查看');
          v.addEventListener('click', e => { e.stopPropagation(); showDetail(row.adjust_no); });
          box.appendChild(v);
          if (row.status === 'DRAFT') {
            box.appendChild(opBtn('提交', () => doSubmit(row.adjust_no)));
          } else if (row.status === 'SUBMITTED') {
            box.appendChild(opBtn('通过', () => doApprove(row.adjust_no, true)));
            box.appendChild(opBtn('驳回', () => doApprove(row.adjust_no, false), 't-danger'));
          } else if (row.status === 'APPROVED') {
            box.appendChild(opBtn('执行', () => doExecute(row.adjust_no)));
          }
          return box;
        },
      },
    ],
    rowKey: 'adjust_no',
    defaultSort: { field: 'apply_at', dir: 'desc' },
    selectable: 'multi',
    empty: { title: '还没有调整单', hint: '点击底部「新增调整单」创建报损 / 报溢 / 纠错单' },
    async fetchAll(f) {
      let rows = await db.all('adjust_order');
      if (f.status) rows = rows.filter(r => r.status === f.status);
      if (f.adjust_type) rows = rows.filter(r => r.adjust_type === f.adjust_type);
      if (f.kw) {
        const kw = String(f.kw).trim().toLowerCase();
        rows = rows.filter(r => String(r.adjust_no).toLowerCase().includes(kw));
      }
      return rows.sort((a, b) => String(b.apply_at).localeCompare(String(a.apply_at)));
    },
    primaryActions: c => [
      {
        text: '新增调整单', type: 'primary',
        onClick: async () => { await openAdjustForm({ onCreated: () => c.refresh() }); },
      },
      {
        text: '批量提交审批', type: 'default',
        disabled: () => !c.selection.length,
        disabledTitle: '请先勾选调整单',
        onClick: async () => {
          const picks = c.rows.filter(r => c.selected.has(r.adjust_no) && r.status === 'DRAFT');
          if (!picks.length) { toast.warn('所选单据中没有草稿状态的调整单'); return; }
          for (const p of picks) {
            try { await command('inventory.submitAdjust', { adjust_no: p.adjust_no }); } catch (e) { toast.err(e.message); }
          }
          toast.ok(`已提交 ${picks.length} 张`);
          c.selected.clear();
          c.refresh();
        },
      },
      {
        text: '批量审批通过', type: 'success',
        disabled: () => !c.selection.length,
        disabledTitle: '请先勾选调整单',
        onClick: async () => {
          const picks = c.rows.filter(r => c.selected.has(r.adjust_no) && r.status === 'SUBMITTED');
          if (!picks.length) { toast.warn('所选单据中没有待审批的调整单'); return; }
          for (const p of picks) {
            try { await command('inventory.approveAdjust', { adjust_no: p.adjust_no, approved: true }); } catch (e) { toast.err(e.message); }
          }
          toast.ok(`已审批 ${picks.length} 张`);
          c.selected.clear();
          c.refresh();
        },
      },
    ],
    hint: () => '调整单执行后才会生成 ADJUST_IN / ADJUST_OUT 流水并改动台账',
  });

  function opBtn(text, fn, cls) {
    const b = h('button', { class: `btn btn--text btn--sm ${cls || ''}` }, text);
    b.addEventListener('click', e => { e.stopPropagation(); fn(); });
    return b;
  }

  async function doSubmit(no) {
    try { await command('inventory.submitAdjust', { adjust_no: no }); toast.ok('已提交审批'); page.refresh(); }
    catch (e) { toast.err(e.message); }
  }

  async function doApprove(no, approved) {
    const ok = await confirmDialog({
      title: approved ? '审批通过' : '驳回调整单',
      message: approved ? `确认通过 ${no}？通过后还需执行才动库存。` : `确认驳回 ${no}？`,
      okText: approved ? '通过' : '驳回',
      danger: !approved,
    });
    if (!ok) return;
    try {
      await command('inventory.approveAdjust', { adjust_no: no, approved });
      toast.ok(approved ? '已通过' : '已驳回');
      page.refresh();
    } catch (e) { toast.err(e.message); }
  }

  async function doExecute(no) {
    const ok = await confirmDialog({
      title: '执行调整',
      message: `确认执行 ${no}？执行后按差异调整台账并生成流水，不可撤销。`,
      okText: '执行',
    });
    if (!ok) return;
    try {
      const r = await command('inventory.executeAdjust', { adjust_no: no });
      toast.ok(`已执行，${r.posted_lines} 行过账`);
      page.refresh();
    } catch (e) { toast.err(e.message); }
  }

  async function showDetail(no) {
    const head = await db.get('adjust_order', no);
    const lines = (await db.all('adjust_order_line')).filter(l => l.adjust_no === no)
      .sort((a, b) => num(a.line_no) - num(b.line_no));
    const t = ADJUST_TYPE[head.adjust_type] || ['其他', TONE.INFO];
    openDocDrawer({
      title: `调整单 ${no}`,
      subtitle: `${t[0]} · ${REASON_MAP[head.reason_code] || head.reason_code || ''} · ${lines.length} 行`,
      head: [
        { label: '状态', value: statusTag('ADJUST', head.status) },
        { label: '调整数量', value: String(head.total_qty) },
        { label: '调整金额', value: money(head.amount) },
        { label: '申请人', value: head.applicant || '-' },
        { label: '审批人', value: head.approver || '-' },
        { label: '申请时间', value: dateTime(head.apply_at) },
        { label: '审批时间', value: head.approve_at ? dateTime(head.approve_at) : '-' },
        { label: '执行时间', value: head.execute_at ? dateTime(head.execute_at) : '未执行' },
      ],
      columns: [
        { key: 'location_code', title: '库位', width: 92 },
        { key: 'sku_code', title: 'SKU', width: 104 },
        { key: 'sku_name', title: '商品名称', width: 150 },
        { key: 'batch_no', title: '批次', width: 110 },
        { key: 'book_qty', title: '账存', width: 62, align: 'right' },
        { key: 'actual_qty', title: '实存', width: 62, align: 'right' },
        {
          key: 'diff_qty', title: '差异', width: 64, align: 'right',
          display: r => (num(r.diff_qty)
            ? toneTag(`${num(r.diff_qty) > 0 ? '+' : ''}${r.diff_qty}`, num(r.diff_qty) > 0 ? TONE.SUCCESS : TONE.DANGER, { sm: true, noDot: true })
            : '-'),
        },
        { key: 'amount', title: '金额', width: 88, align: 'right', display: r => money(r.amount) },
        { key: 'reason', title: '原因', width: 150, display: r => r.reason || '-' },
      ],
      rows: lines,
      notes: ['执行后按 diff_qty 生成 ADJUST_IN（盘盈）/ ADJUST_OUT（盘亏）流水，台账以调整后数量为准。'],
    });
  }

  return page;
}

const REASON_MAP = {
  DAMAGE: '搬运破损',
  LOST: '盘亏核销',
  THEFT: '失窃',
  SYSTEM: '系统纠错',
  OTHER: '其他',
};

export default {
  title: '库存调整单',
  breadcrumb: ['在库管理', '库存调整单'],
  mount,
  unmount() {},
};
