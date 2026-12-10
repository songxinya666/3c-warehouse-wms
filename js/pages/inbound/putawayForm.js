/**
 * putawayForm.js — 上架确认表单
 *
 * 上架是良品"正式入账"的动作：库存在此之前一直挂在收货暂存位（GOOD 状态），
 * 确认上架后才移入存储位并生成 PUTAWAY 入库流水，此时才算真正"可分配库存"。
 *
 * 表单会实时校验目标库位容量与混放规则，并显示推荐库位的推荐理由。
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { openDocEditor } from '../../ui/components/docEditor.js?v=1.0.17';
import { confirmDialog } from '../../ui/components/modal.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { assertPerm } from '../../core/guard.js?v=1.0.17';

export async function openPutawayForm(putawayNo) {
  assertPerm('inbound.putaway.write');

  const task = await db.get('putaway_task', putawayNo);
  if (!task) { toast.err('上架任务不存在'); return null; }
  if (!['CREATED', 'IN_PROGRESS'].includes(task.status)) {
    toast.err(`上架任务状态为「${task.status}」，不可再上架`);
    return null;
  }

  const [lines, locs, lots] = await Promise.all([
    db.all('putaway_task_line', { where: { putaway_no: putawayNo }, orderBy: [{ field: 'line_no', dir: 'asc' }] }),
    db.all('location', { where: { zone_code: 'Z-STO' }, orderBy: [{ field: 'location_code', dir: 'asc' }] }),
    db.all('inventory_lot'),
  ]);

  // 库位占用与混放信息
  const occMap = new Map();
  const locSkuMap = new Map();
  for (const l of lots) {
    if (num(l.qty_on_hand) <= 0) continue;
    occMap.set(l.location_code, (occMap.get(l.location_code) || 0) + num(l.qty_on_hand));
    if (!locSkuMap.has(l.location_code)) locSkuMap.set(l.location_code, new Set());
    locSkuMap.get(l.location_code).add(l.sku_code);
  }

  const freeOf = code => {
    const loc = locs.find(x => x.location_code === code);
    return loc ? num(loc.capacity_qty) - (occMap.get(code) || 0) : 0;
  };

  const locOptions = locs
    .filter(l => l.status === 'AVAILABLE')
    .map(l => ({
      value: l.location_code,
      label: `${l.location_code} · ${l.level}层 · 余 ${num(l.capacity_qty) - (occMap.get(l.location_code) || 0)}`,
    }));

  const editor = openDocEditor({
    title: `上架确认 · ${putawayNo}`,
    sub: `收货单 ${task.receipt_no} · 共 ${task.line_count} 行 / ${task.total_qty} 件`,
    okText: '确认上架（正式入账）',
    width: 1060,
    notice: '系统按「同类就近合并 + 重下轻上 + 容量足够」推荐目标库位。可手工改为其它存储库位，但必须满足容量与混放规则。',
    header: [
      { key: 'assignee', label: '上架作业员', type: 'static', format: () => task.assignee || '（提交时记录为当前登录人）' },
      { key: 'created_at', label: '任务创建', type: 'static', format: () => task.created_at ? String(task.created_at).slice(0, 16).replace('T', ' ') : '-' },
      { key: 'from', label: '源库位', type: 'static', format: () => lines[0]?.from_location || '-' },
      { key: 'tip', label: '校验规则', type: 'static', format: () => '容量 + 混放 + 库位状态' },
    ],
    lines: {
      columns: [
        { key: 'sku_code', title: 'SKU', width: 108, type: 'text', disabled: true },
        { key: 'sku_name', title: '商品名称', width: 168, type: 'text', disabled: true },
        { key: 'batch_no', title: '批次号', width: 112, type: 'text', disabled: true },
        { key: 'qty', title: '待上架', width: 76, type: 'calc', align: 'right', calc: r => String(num(r.qty)) },
        { key: 'suggest_location', title: '推荐库位', width: 108, type: 'calc', calc: r => h('span', { class: 't-mono t-xs' }, r.suggest_location || '-') },
        { key: 'target_location', title: '目标库位', width: 150, type: 'select', options: locOptions, required: true },
        { key: 'actual_qty', title: '实上数量', width: 92, type: 'number', required: true, min: 0, align: 'right' },
        {
          key: '_cap', title: '库位余量', width: 92, type: 'calc', align: 'right',
          calc: r => {
            const free = freeOf(r.target_location);
            const need = num(r.actual_qty);
            const bad = need > free;
            return h('span', { class: bad ? 't-danger' : 't-muted' }, String(free) + (bad ? ' ⚠' : ''));
          },
        },
        {
          key: '_reason', title: '推荐理由', width: 220, type: 'calc',
          calc: r => h('span', { class: 't-xs t-muted' }, r.remark || '-'),
        },
      ],
      rows: lines.map(l => ({
        line_no: l.line_no,
        sku_code: l.sku_code,
        sku_name: l.sku_name,
        batch_no: l.batch_no,
        qty: num(l.qty),
        suggest_location: l.suggest_location || '',
        target_location: l.target_location || l.suggest_location || '',
        actual_qty: num(l.qty),
        remark: l.remark || '',
      })),
      minRows: 0,
      addText: '+ 拆分行（一个批次分多个库位）',
      summary: rows => [
        { label: '行数', value: rows.length },
        { label: '计划上架', value: rows.reduce((a, r) => a + num(r.qty), 0) },
        { label: '实际上架', value: rows.reduce((a, r) => a + num(r.actual_qty), 0) },
      ],
      validateRow(row, i, rows) {
        if (!row.target_location) return '必须选择目标库位';
        if (num(row.actual_qty) > num(row.qty)) return `实上数量 ${row.actual_qty} 超过待上架 ${row.qty}`;
        const free = freeOf(row.target_location);
        if (num(row.actual_qty) > free) return `库位 ${row.target_location} 剩余容量 ${free}，不足 ${row.actual_qty}`;
        const loc = locs.find(x => x.location_code === row.target_location);
        if (loc && !loc.allow_mix_sku) {
          const skus = locSkuMap.get(row.target_location);
          if (skus && skus.size && !skus.has(row.sku_code)) {
            return `库位 ${row.target_location} 禁止混放，已存 ${Array.from(skus)[0]}`;
          }
        }
        // 同一批次拆到多行时不允许相同目标库位重复
        const dup = rows.findIndex((x, j) => j !== i && x.target_location === row.target_location
          && x.sku_code === row.sku_code && x.batch_no === row.batch_no);
        if (dup >= 0) return `与第 ${dup + 1} 行目标库位重复，请合并或换库位`;
        return null;
      },
    },
    linesTitle: '上架明细（可拆分库位、可改目标库位）',
    preview(header, rows) {
      const total = rows.reduce((a, r) => a + num(r.actual_qty), 0);
      const over = rows.filter(r => num(r.actual_qty) > freeOf(r.target_location)).length;
      return h('div', { class: 'kv-inline' },
        h('span', {}, '本次上架 ', h('b', {}, String(total)), ' 件'),
        h('span', {}, '涉及库位 ', h('b', {}, String(new Set(rows.map(r => r.target_location)).size))),
        over > 0
          ? h('span', { class: 't-danger' }, `${over} 行目标库位容量不足`)
          : h('span', { class: 't-success' }, '容量校验通过'),
      );
    },
    async onSubmit({ header: hd, lines: rows }) {
      const payload = rows
        .filter(r => num(r.actual_qty) > 0)
        .map(r => ({ line_no: r.line_no, target_location: r.target_location, actual_qty: num(r.actual_qty) }));
      if (!payload.length) throw new Error('本次没有可上架的数量');
      const res = await command('inbound.putaway', { putaway_no: putawayNo, lines: payload });
      toast.ok(`已上架 ${res.doneQty} 件`);
      return res;
    },
  });

  const res = await editor;
  if (!res) return null;

  const allDone = res.task && res.task.status === 'COMPLETED';
  await confirmDialog({
    title: allDone ? '上架完成' : '部分上架',
    message: allDone
      ? `上架任务 ${putawayNo} 已全部完成，${res.doneQty} 件库存正式入账`
      : `本次上架 ${res.doneQty} 件，任务仍为「上架中」`,
    detail: allDone
      ? '已生成 PUTAWAY 入库流水，可在「出入库流水总报表」核对；收货单与采购订单状态已同步推进。'
      : '剩余数量可稍后继续上架；未上架部分仍挂在收货暂存位。',
    okText: '知道了',
    cancelText: '关闭',
    type: allDone ? 'success' : 'warn',
  });

  return res;
}
