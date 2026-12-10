/**
 * 库存解冻 — 在库管理
 *
 * 解冻把 qty_frozen 减回 0，可用量恢复，重新参与订单分配。
 * 支持部分解冻：只释放指定数量，冻结单继续保留剩余部分。
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openFormModal } from '../../ui/components/form.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { statusTag, toneTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateTime } from '../../core/format.js?v=1.0.17';
import { TONE } from '../../core/enums.js?v=1.0.17';

function mount(root, ctx) {
  void ctx;
  const page = createListPage(root, {
    title: '库存解冻',
    desc: '解冻后恢复可用状态，重新参与订单分配；支持按数量部分解冻',
    filters: [
      { key: 'kw', label: '冻结单 / SKU', type: 'text', width: 180, placeholder: '输入冻结单号或 SKU' },
      { key: 'scope', label: '范围', type: 'select', options: [{ value: 'active', label: '仅冻结中' }, { value: 'all', label: '全部' }] },
    ],
    columns: [
      { key: 'freeze_no', title: '冻结单号', width: 138, fixed: 'left', render: r => h('span', { class: 'dt__link t-mono', on: { click: () => showDetail(r.freeze_no) } }, r.freeze_no) },
      { key: 'sku_code', title: 'SKU', width: 96 },
      { key: 'sku_name', title: '商品名称', width: 128 },
      { key: 'location_code', title: '库位', width: 84 },
      { key: 'freeze_qty', title: '冻结', width: 56, align: 'right' },
      { key: 'released_qty', title: '已解冻', width: 64, align: 'right' },
      {
        key: '_remain', title: '待解冻', width: 60, align: 'right',
        render: r => {
          const left = num(r.freeze_qty) - num(r.released_qty);
          return left > 0
            ? toneTag(String(left), TONE.DANGER, { sm: true, noDot: true })
            : h('span', { class: 't-muted' }, '0');
        },
      },
      { key: 'status', title: '状态', width: 80, align: 'center', render: r => statusTag('FREEZE', r.status) },
      { key: 'freeze_at', title: '冻结时间', width: 120, render: r => dateTime(r.freeze_at) },
      {
        key: '_op', title: '操作', width: 116, fixed: 'right',
        render: row => {
          const box = h('div', { class: 'dt__ops' });
          const v = h('button', { class: 'btn btn--text btn--sm' }, '查看');
          v.addEventListener('click', e => { e.stopPropagation(); showDetail(row.freeze_no); });
          box.appendChild(v);
          if (row.status === 'ACTIVE') {
            const b = h('button', { class: 'btn btn--text btn--sm' }, '解冻');
            b.addEventListener('click', e => { e.stopPropagation(); doRelease(row); });
            box.appendChild(b);
          }
          return box;
        },
      },
    ],
    rowKey: 'freeze_no',
    defaultSort: { field: 'freeze_at', dir: 'desc' },
    selectable: 'multi',
    empty: { title: '没有待解冻的记录', hint: '当前所有冻结单都已释放，或还没有冻结过库存' },
    async fetchAll(f) {
      let rows = await db.all('stock_freeze');
      if (f.scope !== 'all') rows = rows.filter(r => r.status === 'ACTIVE');
      if (f.kw) {
        const kw = String(f.kw).trim().toLowerCase();
        rows = rows.filter(r => String(r.freeze_no).toLowerCase().includes(kw)
          || String(r.sku_code).toLowerCase().includes(kw));
      }
      return rows.sort((a, b) => String(b.freeze_at).localeCompare(String(a.freeze_at)));
    },
    primaryActions: c => [
      {
        text: '全部解冻选中', type: 'primary',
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
          toast.ok(`已全部解冻 ${n} 张`);
          c.selected.clear();
          c.refresh();
        },
      },
      {
        text: '按数量解冻', type: 'success',
        disabled: () => c.selection.length !== 1,
        disabledTitle: '请只勾选一张冻结单',
        onClick: async () => {
          const pick = c.rows.find(r => c.selected.has(r.freeze_no));
          if (pick) await doRelease(pick);
        },
      },
    ],
    hint: () => '解冻只释放冻结量，不动在库；解冻后可重新被订单分配锁定',
  });

  async function doRelease(row) {
    const remain = num(row.freeze_qty) - num(row.released_qty);
    const v = await openFormModal({
      title: `解冻 ${row.freeze_no}`,
      sub: `${row.sku_name} @ ${row.location_code} · 批次 ${row.batch_no}`,
      notice: `冻结 ${row.freeze_qty} 件，已解冻 ${row.released_qty} 件，本次最多可解冻 ${remain} 件。`,
      fields: [
        { key: 'qty', label: '解冻数量', type: 'number', required: true, min: 1, max: remain, value: remain },
      ],
      okText: '执行解冻',
    });
    if (!v) return;
    try {
      const r = await command('inventory.releaseFreeze', { freeze_no: row.freeze_no, qty: num(v.qty) });
      toast.ok(`已解冻 ${r.released_qty} 件${r.status === 'RELEASED' ? '，冻结单已全部释放' : ''}`);
      page.refresh();
    } catch (e) { toast.err(e.message); }
  }

  async function showDetail(freezeNo) {
    const row = await db.get('stock_freeze', freezeNo);
    openDocDrawer({
      title: `冻结单 ${freezeNo}`,
      subtitle: `${row.sku_name} @ ${row.location_code} · 批次 ${row.batch_no}`,
      head: [
        { label: '状态', value: statusTag('FREEZE', row.status) },
        { label: '冻结数量', value: String(row.freeze_qty) },
        { label: '已解冻', value: String(row.released_qty) },
        { label: '冻结原因', value: row.reason || '-' },
        { label: '关联单号', value: row.doc_ref || '-' },
        { label: '冻结人', value: row.operator || '-' },
        { label: '冻结时间', value: dateTime(row.freeze_at) },
        { label: '解冻时间', value: row.release_at ? dateTime(row.release_at) : '-' },
      ],
      columns: [
        { key: 'location_code', title: '库位', width: 100 },
        { key: 'sku_code', title: 'SKU', width: 110 },
        { key: 'batch_no', title: '批次', width: 120 },
        { key: 'freeze_qty', title: '冻结', width: 70, align: 'right' },
        { key: 'released_qty', title: '已解冻', width: 80, align: 'right' },
      ],
      rows: [row],
      notes: ['冻结期间该批次不参与分配、不允许移库；解冻按钮按 remaining 数量递减释放。'],
    });
  }

  return page;
}

export default {
  title: '库存解冻',
  breadcrumb: ['在库管理', '库存解冻'],
  mount,
  unmount() {},
};
