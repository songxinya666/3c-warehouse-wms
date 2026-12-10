/**
 * 循环盘点执行（审核 / 过账） — 在库管理
 *
 * 过账规则：
 *   1. 只有「已提交实盘(COUNTED)」的盘点单可以过账
 *   2. 重大差异已自动开异常工单，工单未闭环前禁止过账（先走异常处理）
 *   3. 过账按行生成 STOCKTAKE_IN / STOCKTAKE_OUT 流水，台账以实盘为准
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import { confirmDialog } from '../../ui/components/modal.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { statusTag, toneTag, abcTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateStr, dateTime, pct } from '../../core/format.js?v=1.0.17';
import { TONE } from '../../core/enums.js?v=1.0.17';
import { navigate } from '../../core/router.js?v=1.0.17';

const TAKE_TYPE = { CYCLE: '循环盘点', FULL: '全盘', SAMPLE: '抽盘' };

function mount(root, ctx) {
  void ctx;
  const page = createListPage(root, {
    title: '循环盘点执行',
    desc: '按 ABC 分级审核差异，通过后过账并重算盘点准确率',
    filters: [
      { key: 'kw', label: '盘点单号', type: 'text', width: 180, placeholder: '输入盘点单号' },
      {
        key: 'scope', label: '范围', type: 'select',
        options: [
          { value: 'todo', label: '待过账' },
          { value: 'done', label: '已过账' },
          { value: 'all', label: '全部' },
        ],
      },
    ],
    columns: [
      {
        key: 'stocktake_no', title: '盘点单号', width: 134, fixed: 'left',
        render: r => h('span', { class: 'dt__link t-mono', on: { click: () => showDetail(r.stocktake_no) } }, r.stocktake_no),
      },
      {
        key: 'take_type', title: '类型', width: 88, align: 'center',
        render: r => toneTag(TAKE_TYPE[r.take_type] || r.take_type, TONE.INFO, { sm: true, noDot: true }),
      },
      { key: 'scope_value', title: '范围', width: 140, render: r => r.scope_value || '全部库存' },
      { key: 'line_count', title: '行数', width: 56, align: 'right' },
      {
        key: 'diff_count', title: '差异行', width: 76, align: 'right',
        tooltip: '本单账实不符的行数（结果，不是待办）；过账后仍保留作为历史记录',
        render: r => (num(r.diff_count) ? h('span', { class: 't-danger' }, String(r.diff_count)) : h('span', { class: 't-muted' }, '0')),
      },
      {
        key: 'gain_qty', title: '盘盈', width: 68, align: 'right',
        render: r => (num(r.gain_qty) ? h('span', { class: 't-success' }, `+${r.gain_qty}`) : h('span', { class: 't-muted' }, '-')),
      },
      {
        key: 'loss_qty', title: '盘亏', width: 68, align: 'right',
        render: r => (num(r.loss_qty) ? h('span', { class: 't-danger' }, `-${r.loss_qty}`) : h('span', { class: 't-muted' }, '-')),
      },
      {
        key: 'diff_rate', title: '差异率', width: 70, align: 'right',
        render: r => (num(r.diff_rate) ? h('span', { class: 't-danger' }, pct(r.diff_rate)) : h('span', { class: 't-muted' }, '-')),
      },
      { key: 'status', title: '状态', width: 96, align: 'center', render: r => statusTag('STOCKTAKE', r.status) },
      {
        key: '_op', title: '操作', width: 140, fixed: 'right',
        render: row => {
          const box = h('div', { class: 'dt__ops' });
          const v = h('button', { class: 'btn btn--text btn--sm' }, '差异');
          v.addEventListener('click', e => { e.stopPropagation(); showDetail(row.stocktake_no); });
          box.appendChild(v);
          if (row.status === 'COUNTED') {
            const b = h('button', { class: 'btn btn--text btn--sm' }, '审核过账');
            b.addEventListener('click', e => { e.stopPropagation(); doPost(row); });
            box.appendChild(b);
          }
          if (row.status === 'ADJUSTED') {
            const b = h('button', { class: 'btn btn--text btn--sm' }, '关闭');
            b.addEventListener('click', e => { e.stopPropagation(); doClose(row.stocktake_no); });
            box.appendChild(b);
          }
          return box;
        },
      },
    ],
    rowKey: 'stocktake_no',
    defaultSort: { field: 'created_at', dir: 'desc' },
    empty: { title: '没有待过账的盘点单', hint: '先到「盘点单录入」提交实盘数量' },
    async fetchAll(f) {
      let rows = await db.all('stocktake_task');
      if (f.scope === 'todo') rows = rows.filter(r => ['COUNTED', 'REVIEWED'].includes(r.status));
      else if (f.scope === 'done') rows = rows.filter(r => ['ADJUSTED', 'CLOSED'].includes(r.status));
      if (f.kw) rows = rows.filter(r => String(r.stocktake_no).toLowerCase().includes(String(f.kw).toLowerCase()));
      return rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    },
    primaryActions: c => [
      {
        text: '审核并过账', type: 'primary',
        disabled: () => c.selection.length === 0,
        disabledTitle: '请先勾选盘点单',
        onClick: async () => {
          const picks = c.rows.filter(r => c.selected.has(r.stocktake_no) && r.status === 'COUNTED');
          if (!picks.length) { toast.warn('所选单据中没有待过账的盘点单'); return; }
          for (const p of picks) await doPost(p, true);
          c.selected.clear();
          c.refresh();
        },
      },
      {
        text: '去盘点录入', type: 'default',
        onClick: () => navigate('/inventory/stocktake-count'),
      },
    ],
    hint: () => '过账后台账以实盘为准；如提示异常未闭环，先到「异常处理执行」处理该盘点单的差异工单',
  });

  async function doPost(row, silent) {
    if (!silent) {
      const ok = await confirmDialog({
        title: `过账 ${row.stocktake_no}`,
        message: `将按实盘结果调整台账：差异 ${row.diff_count} 行，盘盈 +${row.gain_qty || 0}，盘亏 -${row.loss_qty || 0}。过账后不可撤销。`,
        okText: '确认过账',
      });
      if (!ok) return;
    }
    try {
      const r = await command('inventory.postStocktake', { stocktake_no: row.stocktake_no });
      toast.ok(`${row.stocktake_no} 已过账（${r.posted_lines} 行调整）`);
      page.refresh();
    } catch (e) {
      if (String(e.code) === 'EXCEPTION_OPEN') {
        toast.warn(e.message);
        const go = await confirmDialog({
          title: '异常未闭环',
          message: `${e.message}\n\n现在去异常处理页？`,
          okText: '去处理',
          cancelText: '稍后',
        });
        if (go) navigate('/exception/handle');
      } else {
        toast.err(e.message);
      }
    }
  }

  async function doClose(no) {
    const ok = await confirmDialog({ title: '关闭盘点单', message: `确认关闭 ${no}？关闭后不再参与统计。`, okText: '关闭' });
    if (!ok) return;
    try {
      await command('inventory.closeStocktake', { stocktake_no: no });
      toast.ok('已关闭');
      page.refresh();
    } catch (e) { toast.err(e.message); }
  }

  async function showDetail(no) {
    const head = await db.get('stocktake_task', no);
    const all = (await db.all('stocktake_line')).filter(l => l.stocktake_no === no)
      .sort((a, b) => num(a.line_no) - num(b.line_no));
    const diffLines = all.filter(l => num(l.diff_qty) !== 0);
    const tickets = (await db.all('exception_ticket'))
      .filter(t => t.doc_type === 'STOCKTAKE' && t.doc_no === no);

    openDocDrawer({
      title: `盘点差异 ${no}`,
      subtitle: `${TAKE_TYPE[head.take_type] || head.take_type} · ${head.scope_value || '全部'} · 差异 ${diffLines.length} 行`,
      head: [
        { label: '状态', value: statusTag('STOCKTAKE', head.status) },
        { label: '行数', value: `${head.line_count}（差异 ${head.diff_count}）` },
        { label: '盘盈', value: `+${head.gain_qty || 0}` },
        { label: '盘亏', value: `-${head.loss_qty || 0}` },
        { label: '整体差异率', value: num(head.diff_rate) ? pct(head.diff_rate) : '-' },
        { label: '关联异常', value: tickets.length ? `${tickets.length} 张（${tickets.filter(t => t.status === 'CLOSED').length} 已闭环）` : '无' },
        { label: '计划日期', value: dateStr(head.plan_date) },
        { label: '提交时间', value: head.finish_at ? dateTime(head.finish_at) : '-' },
      ],
      columns: [
        { key: 'location_code', title: '库位', width: 92 },
        { key: 'sku_code', title: 'SKU', width: 104 },
        { key: 'sku_name', title: '商品名称', width: 156 },
        { key: 'batch_no', title: '批次', width: 110 },
        { key: 'abc_class', title: 'ABC', width: 54, align: 'center', display: r => abcTag(r.abc_class) },
        { key: 'book_qty', title: '账存', width: 62, align: 'right' },
        { key: 'count_qty', title: '实盘', width: 62, align: 'right' },
        {
          key: 'diff_qty', title: '差异', width: 66, align: 'right',
          display: r => {
            const d = num(r.diff_qty);
            if (!d) return '-';
            return toneTag(`${d > 0 ? '+' : ''}${d}`, TONE.DANGER, { sm: true, noDot: true });
          },
        },
        {
          key: 'diff_level', title: '等级', width: 80, align: 'center',
          display: r => {
            if (r.diff_level === 'MAJOR') return toneTag('重大', TONE.DANGER, { sm: true, noDot: true });
            if (r.diff_level === 'MINOR') return toneTag('容差内', TONE.WARN, { sm: true, noDot: true });
            return toneTag('无差异', TONE.SUCCESS, { sm: true, noDot: true });
          },
        },
      ],
      rows: diffLines.length ? diffLines : all,
      extra: tickets.length
        ? h('div', { class: 'alert-box alert-box--warn' },
          h('div', {},
            h('b', {}, `关联异常工单 ${tickets.length} 张：`),
            tickets.map(t => `${t.exception_no}(${t.status === 'CLOSED' ? '已闭环' : '处理中'})`).join('、'),
            '　— 未闭环的工单会阻止过账。'))
        : null,
      notes: ['过账生成 STOCKTAKE_IN / STOCKTAKE_OUT 流水；盘点准确率 = 无差异行数 / 盘点行数。'],
    });
  }

  return page;
}

export default {
  title: '循环盘点执行',
  breadcrumb: ['在库管理', '循环盘点执行'],
  mount,
  unmount() {},
};
