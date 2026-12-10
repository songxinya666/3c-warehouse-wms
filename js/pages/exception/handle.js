/**
 * 异常处理执行 — 异常管理
 *
 * 8 种预设处理方式（按异常大类过滤），执行后按方式同步库存，并在关联单据全部异常闭环后自动放行。
 * 顶部同时承担「库存预警」的扫描与查看。
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openFormModal } from '../../ui/components/form.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import { openDrawer } from '../../ui/components/modal.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { statusTag, toneTag, diffTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateTime, minutesBetween } from '../../core/format.js?v=1.0.17';
import { TONE } from '../../core/enums.js?v=1.0.17';
import { HANDLE_TYPES } from '../../core/config.js?v=1.0.17';
import { navigate } from '../../core/router.js?v=1.0.17';

const TABS = [
  { key: 'todo', label: '待处理', statuses: ['OPEN'] },
  { key: 'doing', label: '处理中', statuses: ['CLAIMED', 'PROCESSING', 'PENDING_VERIFY'] },
  { key: 'done', label: '已闭环', statuses: ['CLOSED', 'CANCELLED'] },
  { key: 'all', label: '全部', statuses: null },
];

function mount(root, ctx) {
  void ctx;
  let activeTab = 'todo';

  const tabBar = h('div', { class: 'seg seg--page' });
  const alertBar = h('div', { class: 'toolbar__info', style: { display: 'flex', alignItems: 'center', gap: '8px' } });

  function renderTabs() {
    tabBar.innerHTML = '';
    for (const t of TABS) {
      const b = h('button', { class: `seg__item ${activeTab === t.key ? 'is-active' : ''}` }, t.label);
      b.addEventListener('click', () => {
        if (activeTab === t.key) return;
        activeTab = t.key;
        renderTabs();
        page.refresh();
      });
      tabBar.appendChild(b);
    }
  }
  renderTabs();

  const page = createListPage(root, {
    title: '异常处理执行',
    desc: '8 种预设处理方式（按异常大类过滤），执行后自动解锁关联单据并同步库存',
    headExtra: h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } }, alertBar, tabBar),
    filters: [
      { key: 'kw', label: '工单 / 单据 / SKU', type: 'text', width: 190, placeholder: '输入工单号、单据号或 SKU' },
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
        key: 'level', label: '等级', type: 'select',
        options: [{ value: '', label: '全部' }, { value: 'L2', label: 'L2 紧急' }, { value: 'L1', label: 'L1 一般' }],
      },
    ],
    columns: [
      {
        key: 'exception_no', title: '工单号', width: 138, fixed: 'left',
        render: r => h('span', { class: 'dt__link t-mono', on: { click: () => showDetail(r.exception_no) } }, r.exception_no),
      },
      {
        key: 'exc_sub', title: '异常类型', width: 118,
        render: r => toneTag(r.exc_sub || r.exc_type, r.level === 'L2' ? TONE.DANGER : TONE.WARN, { sm: true, noDot: true }),
      },
      {
        key: 'doc_no', title: '关联单据', width: 140,
        render: r => (r.doc_no ? h('span', { class: 't-mono t-xs' }, r.doc_no) : h('span', { class: 't-muted' }, '-')),
      },
      { key: 'sku_code', title: 'SKU', width: 96, render: r => r.sku_code || h('span', { class: 't-muted' }, '-') },
      {
        key: 'diff_qty', title: '差异', width: 66, align: 'right',
        render: r => {
          const d = num(r.diff_qty);
          if (!d) return h('span', { class: 't-muted' }, '-');
          // 质检不合格工单的差异 = 不良数量，不显示正负号，避免误读为多收
          if (r.exc_type === 'QC_NG') return h('span', { class: 't-danger' }, `不良 ${Math.abs(d)}`);
          return diffTag(d);
        },
      },
      { key: 'status', title: '状态', width: 84, align: 'center', render: r => statusTag('EXCEPTION', r.status) },
      { key: 'owner', title: '处理人', width: 76, render: r => r.owner || h('span', { class: 't-muted' }, '未领取') },
      {
        key: '_age', title: '挂起时长', width: 92, align: 'right',
        render: r => {
          if (['CLOSED', 'CANCELLED'].includes(r.status)) {
            return h('span', { class: 't-muted' }, r.duration_min ? `${r.duration_min}分` : '-');
          }
          const mins = minutesBetween(r.created_at, new Date());
          const bad = mins >= 24 * 60;
          return h('span', { class: bad ? 't-danger' : '' }, mins >= 60 ? `${Math.floor(mins / 60)}小时` : `${mins}分`);
        },
      },
      { key: 'created_at', title: '登记时间', width: 132, render: r => dateTime(r.created_at) },
      {
        key: '_op', title: '操作', width: 130, fixed: 'right',
        render: row => {
          const box = h('div', { class: 'dt__ops' });
          const v = h('button', { class: 'btn btn--text btn--sm' }, '详情');
          v.addEventListener('click', e => { e.stopPropagation(); showDetail(row.exception_no); });
          box.appendChild(v);
          if (row.status === 'OPEN') {
            const b = h('button', { class: 'btn btn--text btn--sm' }, '处理');
            b.addEventListener('click', e => { e.stopPropagation(); doHandle(row); });
            box.appendChild(b);
          } else if (['CLAIMED', 'PROCESSING', 'PENDING_VERIFY'].includes(row.status)) {
            const b = h('button', { class: 'btn btn--text btn--sm' }, '跟进处理');
            b.addEventListener('click', e => { e.stopPropagation(); doHandle(row); });
            box.appendChild(b);
          }
          return box;
        },
      },
    ],
    rowKey: 'exception_no',
    defaultSort: { field: 'created_at', dir: 'asc' },
    selectable: 'multi',
    empty: { title: '当前页签没有工单', hint: '切换上方页签查看其他状态，或到「异常单登记」手工建单' },
    async fetchAll(f) {
      let rows = await db.all('exception_ticket');
      const tab = TABS.find(t => t.key === activeTab);
      if (tab && tab.statuses) rows = rows.filter(r => tab.statuses.includes(r.status));
      if (f.cat) rows = rows.filter(r => r.exc_cat === f.cat);
      if (f.level) rows = rows.filter(r => r.level === f.level);
      if (f.kw) {
        const kw = String(f.kw).trim().toLowerCase();
        rows = rows.filter(r => [r.exception_no, r.doc_no, r.sku_code]
          .some(x => String(x || '').toLowerCase().includes(kw)));
      }
      /* 待处理按紧急程度 + 时间排序，其余按时间倒序 */
      if (activeTab === 'todo') {
        return rows.sort((a, b) => {
          if (a.level !== b.level) return a.level === 'L2' ? -1 : 1;
          return String(a.created_at).localeCompare(String(b.created_at));
        });
      }
      return rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    },
    primaryActions: c => [
      {
        text: '处理选中工单', type: 'primary',
        disabled: () => c.selection.length === 0,
        disabledTitle: '请先勾选工单',
        onClick: async () => {
          const picks = c.rows.filter(r => c.selected.has(r.exception_no) && r.status !== 'CLOSED' && r.status !== 'CANCELLED');
          if (!picks.length) { toast.warn('所选工单均已闭环'); return; }
          await doHandle(picks[0]);
          c.selected.clear();
        },
      },
      {
        text: '去登记异常', type: 'default',
        onClick: () => navigate('/exception/register'),
      },
      {
        text: '扫描库存预警', type: 'default',
        onClick: async () => {
          try {
            const r = await command('alert.scan', {});
            toast.ok(`扫描完成：命中 ${r.total} 项，新增 ${r.created} 条预警`);
            refreshAlertBar();
          } catch (e) { toast.err(e.message); }
        },
      },
    ],
    hint: c => {
      const doing = c.rows.filter(r => r.status !== 'CLOSED' && r.status !== 'CANCELLED').length;
      return doing
        ? `当前页签 ${c.rows.length} 张，未闭环 ${doing} 张 — 工单闭环后关联单据会自动放行`
        : '全部工单已闭环';
    },
  });

  /* ---------------- 预警条 ---------------- */
  async function refreshAlertBar() {
    const rows = (await db.all('alert_record')).filter(r => r.status === 'OPEN');
    alertBar.innerHTML = '';
    if (!rows.length) {
      alertBar.appendChild(h('span', { class: 't-xs t-muted' }, '库存预警：暂无'));
      return;
    }
    const l2 = rows.filter(r => r.level === 'L2').length;
    const btn = h('button', { class: 'btn btn--text btn--sm' },
      `库存预警 ${rows.length} 条${l2 ? `（紧急 ${l2}）` : ''}`);
    btn.addEventListener('click', () => showAlerts(rows));
    alertBar.appendChild(btn);
  }
  refreshAlertBar();

  function showAlerts(rows) {
    openDrawer({
      title: '库存与作业预警',
      sub: `未处理 ${rows.length} 条`,
      wide: true,
      body: h('div', {},
        rows.map(r => h('div', { class: 'alert-box alert-box--warn', style: { marginBottom: '8px' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
            toneTag(r.alert_type === 'LOW_STOCK' ? '低库存'
              : r.alert_type === 'LOCATION_FULL' ? '库位将满'
                : r.alert_type === 'EXC_TIMEOUT' ? '异常超时' : '呆滞库存',
            r.level === 'L2' ? TONE.DANGER : TONE.WARN, { sm: true }),
            h('b', {}, r.object_name),
            h('span', { class: 't-xs t-muted', style: { marginLeft: 'auto' } }, dateTime(r.created_at))),
          h('div', { style: { marginTop: '4px' } }, r.message),
          h('div', { style: { marginTop: '6px', display: 'flex', gap: '6px' } },
            (() => {
              const b = h('button', { class: 'btn btn--sm' }, '忽略');
              b.addEventListener('click', async () => {
                await command('alert.ignore', { alert_no: r.alert_no });
                toast.ok('已忽略');
                showAlerts(rows.filter(x => x.alert_no !== r.alert_no));
              });
              return b;
            })()))),
      ),
    });
  }

  /* ---------------- 处理工单 ---------------- */
  async function doHandle(row) {
    const t = await db.get('exception_ticket', row.exception_no);
    const diffQty = Math.abs(num(t.diff_qty) || num(t.expect_qty) - num(t.actual_qty) || 0);

    // 异常大类：入库类工单不出现"补拣/订单改量"，出库类不出现"退换"
    const cat = t.exc_cat || 'INVENTORY';
    const usable = HANDLE_TYPES.filter(x => !x.cat || x.cat === 'BOTH' || x.cat === cat);

    // 该工单对应 SKU+批次+库位在各库存状态下的现有量，用于限制可扣数量
    let available = 0;
    let damaged = 0;
    if (t.sku_code && t.batch_no && t.location_code) {
      const lots = (await db.all('inventory_lot'))
        .filter(l => l.sku_code === t.sku_code && l.batch_no === t.batch_no && l.location_code === t.location_code);
      available = lots.reduce((s, l) => s + num(l.qty_on_hand), 0);
      damaged = lots.filter(l => l.stock_status === 'DAMAGED').reduce((s, l) => s + num(l.qty_on_hand), 0);
    }

    const fields = [
      {
        key: 'handle_type', label: '处理方式', type: 'select', required: true, span: 'full',
        options: usable.map(x => ({ value: x.code, label: `${x.name} — ${x.desc}` })),
        hint: cat === 'INBOUND'
          ? '只列出适用于该类异常的方式；退换会生成退货单，供应商补发到货后已到货量自动补回'
          : '只列出适用于该类异常的方式',
      },
      {
        key: 'qty', label: '处理数量', type: 'number',
        min: 0, max: available || undefined,
        placeholder: diffQty ? `默认 ${diffQty}` : '按需填写',
        hint: `${usable.filter(x => x.needQty).map(x => x.name.split('（')[0]).join(' / ')} 需要填写`
          + (available
            ? `；本单 ${t.location_code || '-'} 现有 ${available} 件${cat === 'INBOUND' ? `（其中不良品 ${damaged} 件，退换只退不良品）` : ''}`
            : ''),
      },
      {
        key: 'remark', label: '处理说明', type: 'textarea', required: true, span: 'full', rows: 3,
        placeholder: '写清处置动作与依据，会记入工单动作轨迹',
      },
    ];

    const v = await openFormModal({
      title: `处理工单 ${t.exception_no}`,
      sub: `${t.exc_sub || t.exc_type} · ${t.doc_no ? `关联 ${t.doc_type} ${t.doc_no}` : '无关联单据'}`,
      width: 760,
      notice: `${t.description || ''}${diffQty ? `　｜　差异数量 ${diffQty}` : ''}${available ? `　｜　本单现有 ${available} 件（不良 ${damaged}）` : ''}`,
      values: { handle_type: (usable.find(x => x.code === 'ACCEPT_AS_IS') || usable[0]).code },
      fields,
      okText: '执行处理',
    });
    if (!v) return;

    try {
      const r = await command('exception.handle', {
        exception_no: t.exception_no,
        handle_type: v.handle_type,
        qty: v.qty === '' ? undefined : num(v.qty),
        remark: v.remark,
      });

      const ht = HANDLE_TYPES.find(x => x.code === v.handle_type);
      const eff = r.effect || {};
      if (eff.returnNo) {
        toast.ok(`已生成退货单 ${eff.returnNo}，${t.location_code} 不良品已出库，供应商待补发 ${eff.qty} 件`);
      } else if (r.closed) {
        const unlocked = (r.unlocked || []).map(u => `${u.doc_type} ${u.doc_no} → ${u.to}`).join('；');
        const picked = (eff.picking && eff.picking.length)
          ? `，拣货任务 ${eff.picking.map(p => `${p.picking_no} 已拣 ${p.picked_qty} 件`).join('、')} 已收口`
          : '';
        toast.ok(`工单已闭环（${ht ? ht.name : v.handle_type}）${eff.lossAmount ? `，损失 ¥${eff.lossAmount}` : ''}${unlocked ? `，自动放行：${unlocked}` : ''}${picked}`);
      } else {
        toast.info('已转人工核查，工单保持未闭环状态');
      }
      page.refresh();
      refreshAlertBar();
    } catch (e) {
      toast.err(e.message);
    }
  }

  /* ---------------- 详情 ---------------- */
  async function showDetail(no) {
    const t = await db.get('exception_ticket', no);
    const acts = (await db.all('exception_action')).filter(a => a.exception_no === no)
      .sort((a, b) => num(a.seq) - num(b.seq));
    const htName = (code) => (HANDLE_TYPES.find(x => x.code === code)?.name || code || '-');
    // 质检不合格工单：expect=到货数、actual=合格数，差异即不良数，不能读成"只到货 N 台"
    const qtyHead = t.exc_type === 'QC_NG'
      ? { label: '到货 / 合格 / 不良', value: `${t.expect_qty ?? '-'} / ${t.actual_qty ?? '-'} / ${Math.abs(num(t.diff_qty)) || '-'}` }
      : { label: '期望 / 实际', value: `${t.expect_qty ?? '-'} / ${t.actual_qty ?? '-'}` };
    openDocDrawer({
      title: `异常工单 ${no}`,
      subtitle: `${t.exc_sub || t.exc_type} · ${t.source === 'MANUAL' ? '人工登记' : '系统自动'} · ${t.level}`,
      head: [
        { label: '状态', value: statusTag('EXCEPTION', t.status) },
        { label: '关联单据', value: t.doc_no ? `${t.doc_type} ${t.doc_no}` : '-' },
        { label: 'SKU', value: t.sku_code || '-' },
        { label: '库位', value: t.location_code || '-' },
        qtyHead,
        { label: '处理方式', value: htName(t.handle_type) },
        ...(t.rtv_no ? [{ label: '退货单', value: t.rtv_no }, { label: '待补发', value: `${num(t.pending_replace_qty)} 件` }] : []),
        { label: '处理人', value: t.owner || '未领取' },
        { label: '挂起时长', value: t.duration_min ? `${t.duration_min} 分钟` : '-' },
      ],
      columns: [
        { key: 'action', title: '动作', width: 92 },
        { key: 'handle_type', title: '处理方式', width: 130, render: r => htName(r.handle_type) },
        { key: 'operator', title: '操作人', width: 84 },
        { key: 'created_at', title: '时间', width: 136, render: r => dateTime(r.created_at) },
        { key: 'inventory_effect', title: '库存影响', width: 240, render: r => r.inventory_effect || '-' },
      ],
      rows: acts,
      extra: h('div', { class: 'alert-box alert-box--info' },
        h('div', {}, h('b', {}, '异常描述：'), t.description || '-'),
        t.handle_remark ? h('div', {}, h('b', {}, '处理说明：'), t.handle_remark) : null),
      footer: (() => {
        if (['CLOSED', 'CANCELLED'].includes(t.status)) return null;
        const b = h('button', { class: 'btn btn--primary' }, '处理工单');
        b.addEventListener('click', () => { doHandle(t); });
        return h('div', { class: 'modal__foot-right' }, b);
      })(),
    });
  }

  return page;
}

export default {
  title: '异常处理执行',
  breadcrumb: ['异常管理', '异常处理执行'],
  mount,
  unmount() {},
};
