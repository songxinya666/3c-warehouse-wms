/**
 * 异常单登记 — 异常管理
 *
 * 人工登记与系统自动触发共用同一工单池（source = MANUAL / AUTO），
 * 登记后进入「异常处理执行」按 7 种预设方式闭环。
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openFormModal } from '../../ui/components/form.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import { confirmDialog } from '../../ui/components/modal.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { statusTag, toneTag, diffTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateTime, pct } from '../../core/format.js?v=1.0.17';
import { TONE, EXC_TYPE } from '../../core/enums.js?v=1.0.17';

const STATUS_OPTIONS = [
  { value: '', label: '全部' },
  { value: 'OPEN', label: '待处理' },
  { value: 'CLAIMED', label: '已领取' },
  { value: 'PROCESSING', label: '处理中' },
  { value: 'PENDING_VERIFY', label: '待核查' },
  { value: 'CLOSED', label: '已关闭' },
  { value: 'CANCELLED', label: '已作废' },
];

const DOC_TYPES = [
  { value: '', label: '不关联单据' },
  { value: 'ASN', label: 'ASN 预约' },
  { value: 'RECEIPT', label: '收货单' },
  { value: 'PUTAWAY', label: '上架任务' },
  { value: 'SO', label: '出库订单' },
  { value: 'PICKING', label: '拣货任务' },
  { value: 'CHECK', label: '复核单' },
  { value: 'SHIPMENT', label: '发运单' },
  { value: 'STOCKTAKE', label: '盘点单' },
  { value: 'MOVE', label: '移库单' },
  { value: 'ADJUST', label: '调整单' },
  { value: 'OTHER', label: '其他' },
];

/* 候选项惰性加载（首次打开表单时取一次并缓存）。
   不用顶层 await：IIFE 打包（单文件离线版）不支持 top-level await。 */
let SKU_OPTIONS = null;
let LOC_OPTIONS = null;
async function ensureOptions() {
  if (SKU_OPTIONS) return;
  const [SKU_ROWS, LOC_ROWS] = await Promise.all([db.all('sku'), db.all('location')]);
  SKU_OPTIONS = [
    { value: '', label: '不指定 SKU' },
    ...SKU_ROWS.map(s => ({ value: s.sku_code, label: `${s.sku_code} · ${s.sku_name}` })),
  ];
  LOC_OPTIONS = [
    { value: '', label: '不指定库位' },
    ...LOC_ROWS.map(l => ({ value: l.location_code, label: l.location_code })),
  ];
}

export async function openExceptionForm({ onCreated } = {}) {
  await ensureOptions();
  const v = await openFormModal({
    title: '登记异常单',
    sub: '人工发现的异常登记后，与系统自动触发的工单一起进入处理池',
    wide: true,
    width: 860,
    notice: '差异数量 = 期望数量 − 实际数量；填了期望/实际数量才会自动算差异率并判定等级。',
    values: { exc_type: 'OTHER', level: 'L1' },
    fields: [
      {
        key: 'exc_type', label: '异常类型', type: 'select', required: true,
        options: Object.entries(EXC_TYPE).map(([k, m]) => ({ value: k, label: `${m.name}（${m.cat}）` })),
      },
      {
        key: 'level', label: '紧急程度', type: 'select', required: true,
        options: [{ value: 'L1', label: 'L1 一般' }, { value: 'L2', label: 'L2 紧急' }],
      },
      { key: 'doc_type', label: '关联单据类型', type: 'select', options: DOC_TYPES, span: 1 },
      { key: 'doc_no', label: '关联单据号', type: 'text', placeholder: '选填，如 PK-20261026-001' },
      { key: 'sku_code', label: 'SKU', type: 'select', options: SKU_OPTIONS, span: 1 },
      { key: 'location_code', label: '库位', type: 'select', options: LOC_OPTIONS, span: 1 },
      { key: 'batch_no', label: '批次号', type: 'text', placeholder: '选填' },
      { key: 'owner', label: '指定处理人', type: 'text', placeholder: '选填，不填则进入公共池' },
      { key: 'expect_qty', label: '期望数量', type: 'number', min: 0, placeholder: '系统应有数量' },
      { key: 'actual_qty', label: '实际数量', type: 'number', min: 0, placeholder: '实际数量' },
      {
        key: 'description', label: '异常描述', type: 'textarea', required: true, span: 'full',
        placeholder: '描述清楚：在哪一步发现、现象是什么、已做了什么处置',
      },
      { key: 'remark', label: '备注', type: 'text', span: 'full', placeholder: '选填' },
    ],
    okText: '登记',
  });
  if (!v) return null;

  try {
    const r = await command('exception.register', {
      exc_type: v.exc_type,
      level: v.level,
      doc_type: v.doc_type,
      doc_no: v.doc_no,
      sku_code: v.sku_code,
      location_code: v.location_code,
      batch_no: v.batch_no,
      owner: v.owner,
      expect_qty: v.expect_qty === '' ? undefined : num(v.expect_qty),
      actual_qty: v.actual_qty === '' ? undefined : num(v.actual_qty),
      description: v.description,
      remark: v.remark,
    });
    toast.ok(`异常单 ${r.ticket.exception_no} 已登记`);
    if (onCreated) onCreated(r);
    return r;
  } catch (e) {
    toast.err(e.message);
    return null;
  }
}

function mount(root, ctx) {
  void ctx;
  const page = createListPage(root, {
    title: '异常单登记',
    desc: '手动登记异常，与系统自动触发共用同一工单池',
    filters: [
      { key: 'kw', label: '工单 / 单据 / SKU', type: 'text', width: 190, placeholder: '输入工单号、单据号或 SKU' },
      { key: 'status', label: '状态', type: 'select', options: STATUS_OPTIONS },
      {
        key: 'cat', label: '异常分类', type: 'select',
        options: [
          { value: '', label: '全部' },
          { value: 'INBOUND', label: '入库异常' },
          { value: 'OUTBOUND', label: '出库异常' },
          { value: 'INVENTORY', label: '库存异常' },
        ],
      },
      {
        key: 'source', label: '来源', type: 'select',
        options: [{ value: '', label: '全部' }, { value: 'AUTO', label: '系统自动' }, { value: 'MANUAL', label: '人工登记' }],
      },
    ],
    columns: [
      {
        key: 'exception_no', title: '异常单号', width: 130, fixed: 'left',
        render: r => h('span', { class: 'dt__link t-mono', on: { click: () => showDetail(r.exception_no) } }, r.exception_no),
      },
      {
        key: 'exc_sub', title: '异常类型', width: 104,
        render: r => {
          const t = r.level === 'L2' ? TONE.DANGER : TONE.WARN;
          return toneTag(r.exc_sub || r.exc_type, t, { sm: true, noDot: true });
        },
      },
      {
        key: 'source', title: '来源', width: 78, align: 'center',
        render: r => (r.source === 'MANUAL'
          ? toneTag('人工', TONE.INFO, { sm: true, noDot: true })
          : toneTag('自动', TONE.NEUTRAL, { sm: true, noDot: true })),
      },
      {
        key: 'doc_no', title: '关联单据', width: 140,
        render: r => (r.doc_no ? h('span', { class: 't-mono t-xs' }, r.doc_no) : h('span', { class: 't-muted' }, '-')),
      },
      { key: 'sku_code', title: 'SKU', width: 96, render: r => r.sku_code || h('span', { class: 't-muted' }, '-') },
      {
        key: 'diff_qty', title: '差异', width: 62, align: 'right',
        render: r => {
          const d = num(r.diff_qty);
          if (!d) return h('span', { class: 't-muted' }, '-');
          return diffTag(d);
        },
      },
      { key: 'status', title: '状态', width: 78, align: 'center', render: r => statusTag('EXCEPTION', r.status) },
      { key: 'created_at', title: '登记时间', width: 124, render: r => dateTime(r.created_at) },
      {
        key: '_op', title: '操作', width: 110, fixed: 'right',
        render: row => {
          const box = h('div', { class: 'dt__ops' });
          const v = h('button', { class: 'btn btn--text btn--sm' }, '详情');
          v.addEventListener('click', e => { e.stopPropagation(); showDetail(row.exception_no); });
          box.appendChild(v);
          if (row.status === 'OPEN') {
            const c = h('button', { class: 'btn btn--text btn--sm t-danger' }, '作废');
            c.addEventListener('click', e => { e.stopPropagation(); doCancel(row.exception_no); });
            box.appendChild(c);
          }
          return box;
        },
      },
    ],
    rowKey: 'exception_no',
    defaultSort: { field: 'created_at', dir: 'desc' },
    selectable: 'multi',
    empty: { title: '暂无异常工单', hint: '点击底部「登记异常」手工建单，系统在收货差异、拣货差异、盘点重大差异时也会自动建单' },
    async fetchAll(f) {
      let rows = await db.all('exception_ticket');
      if (f.status) rows = rows.filter(r => r.status === f.status);
      if (f.cat) rows = rows.filter(r => r.exc_cat === f.cat);
      if (f.source) rows = rows.filter(r => r.source === f.source);
      if (f.kw) {
        const kw = String(f.kw).trim().toLowerCase();
        rows = rows.filter(r => [r.exception_no, r.doc_no, r.sku_code]
          .some(x => String(x || '').toLowerCase().includes(kw)));
      }
      return rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    },
    primaryActions: c => [
      {
        text: '登记异常', type: 'primary',
        onClick: async () => { await openExceptionForm({ onCreated: () => c.refresh() }); },
      },
      {
        text: '批量作废', type: 'danger',
        disabled: () => !c.selection.length,
        disabledTitle: '请先勾选工单',
        onClick: async () => {
          const picks = c.rows.filter(r => c.selected.has(r.exception_no) && r.status === 'OPEN');
          if (!picks.length) { toast.warn('所选工单中没有待处理状态'); return; }
          const ok = await confirmDialog({
            title: '批量作废', message: `确认作废 ${picks.length} 张待处理工单？作废仅用于误报。`, okText: '作废', danger: true,
          });
          if (!ok) return;
          for (const p of picks) {
            try { await command('exception.cancel', { exception_no: p.exception_no, reason: '批量作废（误报）' }); } catch (e) { toast.err(e.message); }
          }
          toast.ok(`已作废 ${picks.length} 张`);
          c.selected.clear();
          c.refresh();
        },
      },
    ],
    hint: c => {
      const n = c.rows.filter(r => r.status !== 'CLOSED' && r.status !== 'CANCELLED').length;
      return n ? `当前有 ${n} 张未闭环工单，未闭环会阻塞关联单据向下流转` : '全部工单已闭环';
    },
  });

  async function doCancel(no) {
    const ok = await confirmDialog({ title: '作废工单', message: `确认作废 ${no}？仅用于误报场景。`, okText: '作废', danger: true });
    if (!ok) return;
    try { await command('exception.cancel', { exception_no: no, reason: '误报作废' }); toast.ok('已作废'); page.refresh(); }
    catch (e) { toast.err(e.message); }
  }

  async function showDetail(no) {
    const t = await db.get('exception_ticket', no);
    const acts = (await db.all('exception_action')).filter(a => a.exception_no === no)
      .sort((a, b) => num(a.seq) - num(b.seq));
    openDocDrawer({
      title: `异常工单 ${no}`,
      subtitle: `${t.exc_sub || t.exc_type} · ${t.source === 'MANUAL' ? '人工登记' : '系统自动'} · ${t.level}`,
      head: [
        { label: '状态', value: statusTag('EXCEPTION', t.status) },
        { label: '异常分类', value: t.exc_cat || '-' },
        { label: '关联单据', value: t.doc_no ? `${t.doc_type} ${t.doc_no}` : '-' },
        { label: 'SKU', value: t.sku_code || '-' },
        { label: '批次', value: t.batch_no || '-' },
        { label: '库位', value: t.location_code || '-' },
        { label: '期望 / 实际', value: `${t.expect_qty ?? '-'} / ${t.actual_qty ?? '-'}` },
        { label: '差异', value: num(t.diff_qty) ? `${t.diff_qty}（${pct(t.diff_rate)}）` : '-' },
        { label: '处理人', value: t.owner || '未指派' },
        { label: '登记时间', value: dateTime(t.created_at) },
        { label: '关闭时间', value: t.closed_at ? dateTime(t.closed_at) : '-' },
        { label: '处理用时', value: t.duration_min ? `${t.duration_min} 分钟` : '-' },
      ],
      columns: [
        { key: 'action', title: '动作', width: 96 },
        { key: 'handle_type', title: '处理方式', width: 130, render: r => r.handle_type || '-' },
        { key: 'operator', title: '操作人', width: 88 },
        { key: 'created_at', title: '时间', width: 140, render: r => dateTime(r.created_at) },
        { key: 'inventory_effect', title: '库存影响', width: 220, render: r => r.inventory_effect || '-' },
      ],
      rows: acts,
      extra: h('div', { class: 'alert-box alert-box--warn' },
        h('div', {}, h('b', {}, '异常描述：'), t.description || '-'),
        t.handle_remark ? h('div', {}, h('b', {}, '处理说明：'), t.handle_remark) : null),
      notes: ['工单闭环后系统会自动检查关联单据是否还有其他未闭环异常，全部干净才放行流转。'],
    });
  }

  return page;
}

export default {
  title: '异常单登记',
  breadcrumb: ['异常管理', '异常单登记'],
  mount,
  unmount() {},
};
