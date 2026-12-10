/**
 * 库存冻结 — 在库管理
 *
 * 冻结只动 qty_frozen：在库数量、库位占用都不变，可用量 = 在库 - 锁定 - 冻结。
 * 冻结期间该批次禁止移库、禁止分配出库，必须先解冻或走异常处理。
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openDocEditor } from '../../ui/components/docEditor.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { statusTag, toneTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateTime } from '../../core/format.js?v=1.0.17';
import { TONE } from '../../core/enums.js?v=1.0.17';

const STATUS_OPTIONS = [
  { value: '', label: '全部' },
  { value: 'ACTIVE', label: '冻结中' },
  { value: 'RELEASED', label: '已解冻' },
];

/** 有可用量的批次 */
async function loadFreezableLots() {
  const lots = (await db.all('inventory_lot'))
    .filter(l => num(l.qty_available) > 0)
    .sort((a, b) => a.location_code.localeCompare(b.location_code));
  const skus = new Map((await db.all('sku')).map(s => [s.sku_code, s]));
  return lots.map(l => {
    const sku = skus.get(l.sku_code);
    return {
      value: `${l.location_code}|${l.sku_code}|${l.batch_no}|${l.stock_status}`,
      label: `${l.location_code} · ${l.sku_code} · ${l.batch_no} · 可用 ${l.qty_available}`,
      data: {
        sku_code: l.sku_code,
        sku_name: sku ? sku.sku_name : l.sku_code,
        batch_no: l.batch_no,
        location_code: l.location_code,
        stock_status: l.stock_status,
        _avail: num(l.qty_available),
      },
    };
  });
}

export async function openFreezeForm({ onCreated } = {}) {
  const lotOptions = await loadFreezableLots();
  if (!lotOptions.length) {
    toast.warn('当前没有可冻结的存货（可用量为 0）');
    return null;
  }

  return openDocEditor({
    title: '新增库存冻结',
    sub: '冻结后该批次不可分配、不可移库；只影响可用量，不影响在库与库位占用',
    width: 1020,
    header: [
      { key: 'reason', label: '冻结原因', type: 'text', required: true, width: 420, placeholder: '如：客户投诉待检 / 质量抽检 / 法务保全' },
      { key: 'doc_ref', label: '关联单号', type: 'text', width: 220, placeholder: '选填，如客诉单号' },
    ],
    headerValues: { reason: '', doc_ref: '' },
    lines: {
      columns: [
        { key: '_src', title: '库位 · SKU · 批次', width: 360, type: 'select', required: true, options: lotOptions },
        {
          key: 'sku_name', title: '商品名称', width: 180, type: 'calc',
          display: row => row.sku_name || h('span', { class: 't-muted' }, '-'),
        },
        {
          key: '_avail', title: '可用', width: 70, type: 'calc', align: 'right',
          display: row => (row.sku_code
            ? toneTag(String(row._avail ?? 0), TONE.SUCCESS, { sm: true, noDot: true })
            : h('span', { class: 't-muted' }, '-')),
        },
        { key: 'qty', title: '冻结数量', width: 100, type: 'number', required: true, min: 1, align: 'right', placeholder: '0' },
      ],
      rows: [{}],
    },
    validate({ header, lines }) {
      const errors = [];
      if (!header.reason) errors.push('请填写冻结原因');
      const valid = lines.filter(l => l.sku_code && num(l.qty) > 0);
      if (!valid.length) errors.push('至少需要一行有效明细');
      valid.forEach((l, i) => {
        if (num(l.qty) > num(l._avail)) {
          errors.push(`第 ${i + 1} 行：冻结数量 ${l.qty} 超过可用 ${l._avail}`);
        }
      });
      return errors;
    },
    async onSubmit({ header, lines }) {
      const items = lines.filter(l => l.sku_code && num(l.qty) > 0).map(l => ({
        sku_code: l.sku_code,
        batch_no: l.batch_no,
        location_code: l.location_code,
        stock_status: l.stock_status,
        qty: num(l.qty),
      }));
      const res = await command('inventory.createFreeze', {
        items, reason: header.reason, doc_ref: header.doc_ref,
      });
      toast.ok(`已生成 ${res.count} 张冻结单`);
      if (onCreated) onCreated(res);
      return res;
    },
  });
}

function mount(root, ctx) {
  void ctx;
  const page = createListPage(root, {
    title: '库存冻结',
    desc: '按 SKU + 批次 + 库位冻结，只扣可用库存，不动在库与库位占用',
    filters: [
      { key: 'kw', label: '冻结单 / SKU', type: 'text', width: 180, placeholder: '输入冻结单号或 SKU' },
      { key: 'status', label: '状态', type: 'select', options: STATUS_OPTIONS },
    ],
    columns: [
      { key: 'freeze_no', title: '冻结单号', width: 138, fixed: 'left', render: r => h('span', { class: 't-mono' }, r.freeze_no) },
      { key: 'sku_code', title: 'SKU', width: 100 },
      { key: 'sku_name', title: '商品名称', width: 130 },
      { key: 'location_code', title: '库位', width: 84 },
      { key: 'freeze_qty', title: '冻结', width: 56, align: 'right' },
      { key: 'released_qty', title: '已解冻', width: 64, align: 'right' },
      {
        key: '_remain', title: '剩余', width: 56, align: 'right',
        render: r => {
          const left = num(r.freeze_qty) - num(r.released_qty);
          return left > 0 ? h('span', { class: 't-danger' }, String(left)) : h('span', { class: 't-muted' }, '0');
        },
      },
      { key: 'status', title: '状态', width: 80, align: 'center', render: r => statusTag('FREEZE', r.status) },
      { key: 'reason', title: '原因', width: 110, render: r => r.reason || h('span', { class: 't-muted' }, '-') },
      { key: 'freeze_at', title: '冻结时间', width: 124, render: r => dateTime(r.freeze_at) },
    ],
    rowKey: 'freeze_no',
    defaultSort: { field: 'freeze_at', dir: 'desc' },
    selectable: 'multi',
    empty: { title: '暂无冻结记录', hint: '点击底部「新增冻结」按批次冻结库存' },
    async fetchAll(f) {
      let rows = await db.all('stock_freeze');
      if (f.status) rows = rows.filter(r => r.status === f.status);
      if (f.kw) {
        const kw = String(f.kw).trim().toLowerCase();
        rows = rows.filter(r => String(r.freeze_no).toLowerCase().includes(kw)
          || String(r.sku_code).toLowerCase().includes(kw));
      }
      return rows.sort((a, b) => String(b.freeze_at).localeCompare(String(a.freeze_at)));
    },
    primaryActions: c => [
      {
        text: '新增冻结', type: 'primary',
        onClick: async () => { await openFreezeForm({ onCreated: () => c.refresh() }); },
      },
      {
        text: '解冻选中', type: 'success',
        disabled: () => !c.selection.length,
        disabledTitle: '请先勾选冻结单',
        onClick: async () => {
          const picks = c.rows.filter(r => c.selected.has(r.freeze_no) && r.status === 'ACTIVE');
          if (!picks.length) { toast.warn('所选记录中没有冻结中的单据'); return; }
          let n = 0;
          for (const p of picks) {
            try { await command('inventory.releaseFreeze', { freeze_no: p.freeze_no }); n += 1; }
            catch (e) { toast.err(`${p.freeze_no}：${e.message}`); }
          }
          toast.ok(`已解冻 ${n} 张冻结单`);
          c.selected.clear();
          c.refresh();
        },
      },
    ],
    hint: () => '冻结数量会从「可用库存」中扣除，但库存仍在库位上一件不少',
  });
  return page;
}

export default {
  title: '库存冻结',
  breadcrumb: ['在库管理', '库存冻结'],
  mount,
  unmount() {},
};
