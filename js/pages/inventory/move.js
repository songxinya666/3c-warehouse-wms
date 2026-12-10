/**
 * 新增移库单 — 在库管理
 *
 * 移库只改库位，不改总量：源库位出、目标库位入，两笔流水（MOVE_OUT / MOVE_IN）成对出现。
 * 校验：源库位可用量、源库存是否被冻结、目标库位剩余容量、目标是否允许混放。
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import { confirmDialog } from '../../ui/components/modal.js?v=1.0.17';
import { openDocEditor } from '../../ui/components/docEditor.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { statusTag, toneTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateTime } from '../../core/format.js?v=1.0.17';
import { TONE } from '../../core/enums.js?v=1.0.17';
import { navigate } from '../../core/router.js?v=1.0.17';

const STATUS_OPTIONS = [
  { value: '', label: '全部' },
  { value: 'DRAFT', label: '草稿' },
  { value: 'SUBMITTED', label: '已提交' },
  { value: 'EXECUTED', label: '已执行' },
  { value: 'CANCELLED', label: '已取消' },
];

/** 取有库存的批次 + 库位选项 */
async function loadLotOptions() {
  const lots = (await db.all('inventory_lot')).filter(l => num(l.qty_on_hand) > 0);
  const skus = new Map((await db.all('sku')).map(s => [s.sku_code, s]));
  return lots.map(l => {
    const sku = skus.get(l.sku_code);
    return {
      value: `${l.location_code}|${l.sku_code}|${l.batch_no}|${l.stock_status}`,
      label: `${l.location_code} · ${l.sku_code} · ${l.batch_no} · 可用 ${l.qty_available}`,
      data: {
        from_location: l.location_code,
        sku_code: l.sku_code,
        sku_name: sku ? sku.sku_name : l.sku_code,
        batch_no: l.batch_no,
        stock_status: l.stock_status,
        _avail: num(l.qty_available),
      },
    };
  }).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
}

/** 库位选项（带剩余容量） */
async function loadLocationOptions() {
  const locs = (await db.all('location')).filter(l => l.is_active !== false);
  const lots = await db.all('inventory_lot');
  const occ = new Map();
  for (const l of lots) {
    occ.set(l.location_code, (occ.get(l.location_code) || 0) + num(l.qty_on_hand));
  }
  return locs.map(l => {
    const used = occ.get(l.location_code) || 0;
    const free = num(l.capacity_qty) - used;
    return {
      value: l.location_code,
      label: `${l.location_code} · ${l.zone_code} · 余 ${free}`,
      data: { _free: free, _allowMix: l.allow_mix_sku },
    };
  }).sort((a, b) => a.value.localeCompare(b.value));
}

export async function openMoveForm({ onCreated } = {}) {
  const [lotOptions, locOptions] = await Promise.all([loadLotOptions(), loadLocationOptions()]);
  if (!lotOptions.length) {
    toast.warn('当前没有任何在库库存，请先完成入库上架');
    return null;
  }
  const freeOf = new Map(locOptions.map(o => [o.value, o.data._free]));

  const ed = openDocEditor({
    title: '新增移库单',
    sub: '移库只调整库位，不改变在库总量；冻结库存不允许移库',
    width: 1080,
    header: [
      {
        key: 'move_type', label: '移库类型', type: 'select', required: true, width: 160,
        options: [
          { value: 'NORMAL', label: '普通移库' },
          { value: 'CONSOLIDATE', label: '库位合并' },
          { value: 'RELOCATE', label: '库区调整' },
        ],
      },
      { key: 'remark', label: '备注', type: 'text', width: 380, placeholder: '移库原因 / 指令来源' },
    ],
    headerValues: { move_type: 'NORMAL', remark: '' },
    lines: {
      columns: [
        {
          key: '_src', title: '源库位 · SKU · 批次', width: 360, type: 'select', required: true,
          options: lotOptions,
        },
        {
          key: 'sku_name', title: '商品名称', width: 170, type: 'calc',
          display: row => row.sku_name || h('span', { class: 't-muted' }, '-'),
        },
        {
          key: '_avail', title: '可用', width: 66, type: 'calc', align: 'right',
          display: row => {
            if (!row.sku_code) return h('span', { class: 't-muted' }, '-');
            return toneTag(String(row._avail ?? 0), TONE.SUCCESS, { sm: true, noDot: true });
          },
        },
        {
          key: 'to_location', title: '目标库位', width: 220, type: 'select', required: true,
          options: locOptions,
        },
        {
          key: '_free', title: '目标余量', width: 84, type: 'calc', align: 'right',
          display: row => {
            if (!row.to_location) return h('span', { class: 't-muted' }, '-');
            const free = freeOf.get(row.to_location);
            const need = num(row.qty);
            const bad = need > free;
            return toneTag(String(free), bad ? TONE.DANGER : TONE.SUCCESS, { sm: true, noDot: true });
          },
        },
        {
          key: 'qty', title: '移库数量', width: 96, type: 'number', required: true, min: 1, align: 'right',
          placeholder: '0',
        },
      ],
      rows: [{}],
      minRows: 1,
    },
    validate({ header, lines }) {
      const errors = [];
      if (!header.move_type) errors.push('请选择移库类型');
      const valid = lines.filter(l => l.sku_code && num(l.qty) > 0);
      if (!valid.length) errors.push('至少需要一行有效明细（源库位 + 目标库位 + 数量）');

      const toCount = new Map();
      valid.forEach((l, i) => {
        const n = i + 1;
        if (!l.sku_code) errors.push(`第 ${n} 行：请选择源库位`);
        if (!l.to_location) errors.push(`第 ${n} 行：请选择目标库位`);
        if (l.from_location === l.to_location) errors.push(`第 ${n} 行：源库位与目标库位不能相同`);
        if (num(l.qty) > num(l._avail)) {
          errors.push(`第 ${n} 行：移库数量 ${l.qty} 超过源库位可用 ${l._avail}`);
        }
        const free = freeOf.get(l.to_location);
        if (free !== undefined && num(l.qty) > free) {
          errors.push(`第 ${n} 行：目标库位 ${l.to_location} 剩余容量 ${free}，不足以移入 ${l.qty}`);
        }
        const k = `${l.to_location}|${l.sku_code}|${l.batch_no}`;
        toCount.set(k, (toCount.get(k) || 0) + num(l.qty));
      });
      for (const [k, q] of toCount) {
        const [loc, sku] = k.split('|');
        if (q > (freeOf.get(loc) ?? 0)) {
          errors.push(`目标库位 ${loc} 累计移入 ${q} 件，超出剩余容量`);
        }
      }
      return errors;
    },
    async onSubmit({ header, lines }) {
      const payload = {
        move_type: header.move_type,
        remark: header.remark,
        lines: lines.filter(l => l.sku_code && num(l.qty) > 0).map(l => ({
          sku_code: l.sku_code,
          sku_name: l.sku_name,
          batch_no: l.batch_no,
          stock_status: l.stock_status,
          from_location: l.from_location,
          to_location: l.to_location,
          qty: num(l.qty),
        })),
      };
      const res = await command('inventory.createMove', payload);
      toast.ok(`移库单 ${res.move_no} 已生成（${res.total_qty} 件）`);
      if (onCreated) onCreated(res);
      return res;
    },
  });
  return ed;
}

function mount(root, ctx) {
  void ctx;
  const page = createListPage(root, {
    title: '新增移库单',
    desc: '移库只改库位不改总量：源库位出、目标库位入，两笔流水成对出现',
    filters: [
      { key: 'kw', label: '移库单 / SKU', type: 'text', width: 180, placeholder: '输入移库单号或 SKU' },
      { key: 'status', label: '状态', type: 'select', options: STATUS_OPTIONS },
    ],
    columns: [
      {
        key: 'move_no', title: '移库单号', width: 150, fixed: 'left',
        render: r => h('span', { class: 'dt__link t-mono', on: { click: () => showDetail(r.move_no) } }, r.move_no),
      },
      {
        key: 'move_type', title: '类型', width: 92, align: 'center',
        render: r => toneTag(TYPE_MAP[r.move_type] || r.move_type || '普通', TONE.INFO, { sm: true, noDot: true }),
      },
      { key: 'line_count', title: '行数', width: 56, align: 'right' },
      { key: 'total_qty', title: '数量', width: 68, align: 'right' },
      { key: 'status', title: '状态', width: 92, align: 'center', render: r => statusTag('MOVE', r.status) },
      { key: 'applicant', title: '申请人', width: 88 },
      {
        key: 'apply_at', title: '申请时间', width: 140,
        render: r => r.apply_at ? dateTime(r.apply_at) : h('span', { class: 't-muted' }, '-'),
      },
      {
        key: 'execute_at', title: '执行时间', width: 140,
        render: r => r.execute_at ? dateTime(r.execute_at) : h('span', { class: 't-muted' }, '未执行'),
      },
      {
        key: '_op', title: '操作', width: 148, fixed: 'right',
        render: row => {
          const box = h('div', { class: 'dt__ops' });
          const view = h('button', { class: 'btn btn--text btn--sm' }, '查看');
          view.addEventListener('click', e => { e.stopPropagation(); showDetail(row.move_no); });
          box.appendChild(view);
          if (['DRAFT', 'SUBMITTED'].includes(row.status)) {
            const b = h('button', { class: 'btn btn--text btn--sm' }, '执行');
            b.addEventListener('click', e => { e.stopPropagation(); doExecute(row.move_no); });
            box.appendChild(b);
            const c = h('button', { class: 'btn btn--text btn--sm t-danger' }, '取消');
            c.addEventListener('click', e => { e.stopPropagation(); doCancel(row.move_no); });
            box.appendChild(c);
          }
          return box;
        },
      },
    ],
    selectable: 'multi',
    rowKey: 'move_no',
    defaultSort: { field: 'apply_at', dir: 'desc' },
    empty: { title: '还没有移库单', hint: '点击底部「新增移库单」创建，移库不影响在库总量' },
    async fetchAll(f) {
      let rows = await db.all('move_order');
      if (f.status) rows = rows.filter(r => r.status === f.status);
      if (f.kw) {
        const kw = String(f.kw).trim().toLowerCase();
        rows = rows.filter(r => String(r.move_no).toLowerCase().includes(kw));
        if (!rows.length) {
          const lineHits = (await db.all('move_order_line'))
            .filter(l => String(l.sku_code).toLowerCase().includes(kw))
            .map(l => l.move_no);
          const set = new Set(lineHits);
          rows = (await db.all('move_order')).filter(r => set.has(r.move_no));
        }
      }
      return rows.sort((a, b) => String(b.apply_at).localeCompare(String(a.apply_at)));
    },
    primaryActions: c => [
      {
        text: '新增移库单', type: 'primary',
        onClick: async () => { await openMoveForm({ onCreated: () => c.refresh() }); },
      },
      {
        text: '执行选中', type: 'success',
        disabled: () => !c.selection.length,
        disabledTitle: '请先勾选移库单',
        onClick: async () => {
          const picks = c.rows.filter(r => c.selected.has(r.move_no) && ['DRAFT', 'SUBMITTED'].includes(r.status));
          if (!picks.length) { toast.warn('所选单据中没有可执行的移库单'); return; }
          const ok = await confirmDialog({
            title: '确认执行移库',
            message: `将对 ${picks.length} 张移库单执行移库，库存将立即按库位结转。`,
            okText: '执行',
          });
          if (!ok) return;
          let done = 0; let sn = 0;
          for (const p of picks) {
            try {
              const r = await command('inventory.executeMove', { move_no: p.move_no });
              done += r.moved_qty; sn += r.sn_moved;
            } catch (e) { toast.err(`${p.move_no}：${e.message}`); }
          }
          toast.ok(`移库完成 ${done} 件，序列号随移 ${sn} 台`);
          c.selected.clear();
          c.refresh();
        },
      },
      {
        text: '取消选中', type: 'danger',
        disabled: () => !c.selection.length,
        onClick: async () => {
          const picks = c.rows.filter(r => c.selected.has(r.move_no) && ['DRAFT', 'SUBMITTED'].includes(r.status));
          if (!picks.length) { toast.warn('所选单据中没有可取消的移库单'); return; }
          const ok = await confirmDialog({
            title: '取消移库单', message: `确认取消 ${picks.length} 张未执行的移库单？`, okText: '取消单据', danger: true,
          });
          if (!ok) return;
          for (const p of picks) {
            try { await command('inventory.cancelMove', { move_no: p.move_no, reason: '人工取消' }); } catch (e) { toast.err(e.message); }
          }
          toast.ok('已取消');
          c.selected.clear();
          c.refresh();
        },
      },
    ],
    hint: () => '移库执行后源库位与目标库位各生成一笔流水，台账总量不变',
  });

  async function doExecute(moveNo) {
    const ok = await confirmDialog({
      title: '执行移库',
      message: `确认执行移库单 ${moveNo}？执行后库位库存立即结转。`,
      okText: '执行',
    });
    if (!ok) return;
    try {
      const r = await command('inventory.executeMove', { move_no: moveNo });
      if (r.failed && r.failed.length) toast.warn(`部分行失败：${r.failed.map(f => `第${f.line_no}行 ${f.reason}`).join('；')}`);
      else toast.ok(`移库完成 ${r.moved_qty} 件，序列号 ${r.sn_moved} 台`);
      page.refresh();
    } catch (e) { toast.err(e.message); }
  }

  async function doCancel(moveNo) {
    const ok = await confirmDialog({ title: '取消移库单', message: `确认取消 ${moveNo}？`, okText: '取消单据', danger: true });
    if (!ok) return;
    try { await command('inventory.cancelMove', { move_no: moveNo, reason: '人工取消' }); toast.ok('已取消'); page.refresh(); }
    catch (e) { toast.err(e.message); }
  }

  async function showDetail(moveNo) {
    const head = await db.get('move_order', moveNo);
    const lines = (await db.all('move_order_line')).filter(l => l.move_no === moveNo)
      .sort((a, b) => num(a.line_no) - num(b.line_no));
    openDocDrawer({
      title: `移库单 ${moveNo}`,
      subtitle: `${TYPE_MAP[head.move_type] || head.move_type} · ${lines.length} 行 · 合计 ${head.total_qty} 件`,
      head: [
        { label: '状态', value: statusTag('MOVE', head.status) },
        { label: '申请人', value: head.applicant || '-' },
        { label: '申请时间', value: head.apply_at ? dateTime(head.apply_at) : '-' },
        { label: '执行时间', value: head.execute_at ? dateTime(head.execute_at) : '未执行' },
        { label: '备注', value: head.remark || '-' },
      ],
      columns: [
        { key: 'sku_code', title: 'SKU', width: 106 },
        { key: 'sku_name', title: '商品名称', width: 176 },
        { key: 'batch_no', title: '批次', width: 118 },
        { key: 'from_location', title: '源库位', width: 96 },
        { key: 'to_location', title: '目标库位', width: 96 },
        { key: 'qty', title: '数量', width: 68, align: 'right' },
        { key: 'actual_qty', title: '实移', width: 68, align: 'right' },
        {
          key: 'status', title: '行状态', width: 88, align: 'center',
          display: r => {
            const map = { DONE: ['已执行', TONE.SUCCESS], FAILED: ['失败', TONE.DANGER], PENDING: ['待执行', TONE.WARN] };
            const m = map[r.status] || map.PENDING;
            return toneTag(m[0], m[1], { sm: true, noDot: true });
          },
        },
      ],
      rows: lines,
      notes: ['移库执行会在 inventory_ledger 生成 MOVE_OUT / MOVE_IN 成对流水，库位占用随之变化，在库总量不变。'],
    });
  }
}

const TYPE_MAP = {
  NORMAL: '普通移库',
  CONSOLIDATE: '库位合并',
  RELOCATE: '库区调整',
};

export default {
  title: '新增移库单',
  breadcrumb: ['在库管理', '新增移库单'],
  mount,
  unmount() {},
};
