/**
 * 入库预检 — 车辆到达登记 + 收货质检
 *
 * 三个工作台：
 *   ① 待入库预检  ASN(已预约)      → 录入实到数量，差异超阈值自动开异常
 *   ② 待质检      RECEIPT(已创建/质检中) → 录入合格/不合格 + 采集 IMEI
 *   ③ 异常挂起    ASN 挂起 + RECEIPT 挂起 → 引导去异常处理
 */

import { h, num } from '../../core/utils.js?v=1.0.17';
import { db, command } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openFormModal } from '../../ui/components/form.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { statusTag, toneTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateTime, pct } from '../../core/format.js?v=1.0.17';
import { TONE } from '../../core/enums.js?v=1.0.17';
import { can } from '../../core/guard.js?v=1.0.17';
import { navigate } from '../../core/router.js?v=1.0.17';
import { openArrivalForm } from './arrivalForm.js?v=1.0.17';
import { openQcForm } from './qcForm.js?v=1.0.17';

const TABS = [
  { key: 'asn', label: '待入库预检', desc: 'ASN 已预约，等待车辆到达' },
  { key: 'qc', label: '待质检', desc: '货已在暂存位，等待质检后生成上架任务' },
  { key: 'hold', label: '异常挂起', desc: '需先在异常处理中闭环，才可继续流程' },
];

/** 收货单行状态（receipt_line.status 是行级私有状态，需单独映射） */
function receiptLineStatus(code) {
  const map = {
    CREATED: ['待质检', TONE.NEUTRAL],
    QC_DONE: ['已质检', TONE.SUCCESS],
    PUTAWAY_DONE: ['已上架', TONE.SUCCESS],
    PUTAWAY_PARTIAL: ['部分上架', TONE.WARN],
    CANCELLED: ['已作废', TONE.DANGER],
  };
  const item = map[code] || [code || '-', TONE.NEUTRAL];
  return toneTag(item[0], item[1], { sm: true, noDot: true });
}

export default {
  title: '入库预检',

  async mount(root) {
    let tab = 'asn';
    let inst = null;

    /* ---------------- Tab 切换 ---------------- */
    const tabBar = h('div', { class: 'seg seg--page' });
    const tabBtns = new Map();
    for (const t of TABS) {
      const b = h('button', { class: 'seg__item', title: t.desc }, t.label);
      b.addEventListener('click', () => switchTab(t.key));
      tabBtns.set(t.key, b);
      tabBar.appendChild(b);
    }
    function paintTabs() {
      for (const [k, b] of tabBtns) b.classList.toggle('is-active', k === tab);
    }

    /* ---------------- 行归一化 ---------------- */
    function normAsn(a) {
      return {
        key: a.asn_no,
        doc_no: a.asn_no,
        doc_type: 'ASN',
        supplier_name: a.supplier_name,
        po_no: a.po_no,
        qty_text: `${a.total_qty} 件` + (a.carton_qty ? ` / ${a.carton_qty} 箱` : ''),
        time_text: a.expected_arrival_at || '-',
        staging_location: a.staging_location || '',
        statusType: 'ASN',
        status: a.status,
        raw: a,
      };
    }

    function normReceipt(r) {
      const diffRate = num(r.diff_rate);
      return {
        key: r.receipt_no,
        doc_no: r.receipt_no,
        doc_type: 'RECEIPT',
        supplier_name: r.supplier_name,
        po_no: r.po_no,
        qty_text: `应 ${r.expected_qty} / 实 ${r.actual_qty}`,
        time_text: dateTime(r.arrive_at),
        staging_location: r.staging_location || '',
        statusType: 'RECEIPT',
        status: r.status,
        diff_rate: diffRate,
        reason: r.suspended_reason || '',
        raw: r,
      };
    }

    /* ---------------- 列表 ---------------- */
    const pageCfg = {
      title: '入库预检',
      desc: '登记实到数量并完成收货质检 · 差异超过 ±5% 自动生成异常工单并暂停上架',
      pageSize: 20,
      rowKey: 'key',
      selectable: 'none',
      defaultSort: { field: 'time_text', dir: 'desc' },
      headExtra: tabBar,

      filters: [
        { key: 'kw', label: '单号 / 采购单 / 供应商', type: 'text', width: 190, placeholder: '输入任意单号或名称' },
        { key: 'kwSku', label: 'SKU', type: 'text', width: 130, placeholder: '如 PH-XM-SN-STD-001' },
      ],

      columns: [
        {
          key: 'doc_no', title: '单据号', width: 146, fixed: 'left',
          // 阻止冒泡：否则链接点击 + 行点击会各开一次抽屉，出现两层详情叠加
          render: r => h('span', { class: 'dt__link t-mono', on: { click: e => { e.stopPropagation(); showDetail(r); } } }, r.doc_no),
        },
        {
          key: 'doc_type', title: '类型', width: 82, align: 'center',
          render: r => toneTag(r.doc_type === 'ASN' ? '预约单' : '收货单', r.doc_type === 'ASN' ? TONE.INFO : TONE.WARN, { sm: true, noDot: true }),
        },
        { key: 'supplier_name', title: '供应商', width: 160 },
        { key: 'po_no', title: '采购订单', width: 134, render: r => h('span', { class: 't-mono t-xs' }, r.po_no) },
        { key: 'qty_text', title: '数量', width: 130, align: 'right' },
        { key: 'time_text', title: '预计 / 实际到货', width: 160 },
        {
          key: 'staging_location', title: '暂存位', width: 94,
          render: r => r.staging_location ? h('span', { class: 't-mono' }, r.staging_location) : h('span', { class: 't-muted' }, '-'),
        },
        {
          key: 'diff', title: '差异率', width: 84, align: 'right',
          render: r => {
            if (r.diff_rate === undefined) return h('span', { class: 't-muted' }, '-');
            return h('span', { class: r.diff_rate > 0.05 ? 't-danger' : 't-muted' }, pct(r.diff_rate));
          },
        },
        { key: 'status', title: '状态', width: 104, align: 'center', render: r => statusTag(r.statusType, r.status) },
        {
          key: '_op', title: '操作', width: 196, fixed: 'right',
          render: row => {
            const box = h('div', { class: 'dt__ops' });
            const view = h('button', { class: 'btn btn--text btn--sm' }, '详情');
            view.addEventListener('click', e => { e.stopPropagation(); showDetail(row); });
            box.appendChild(view);

            if (row.doc_type === 'ASN' && row.status === 'SUBMITTED') {
              const b = h('button', { class: 'btn btn--text btn--sm' }, '登记到货');
              b.addEventListener('click', e => { e.stopPropagation(); doArrive(row.doc_no); });
              box.appendChild(b);
            }
            if (row.doc_type === 'RECEIPT' && ['CREATED', 'IN_QC'].includes(row.status)) {
              const b = h('button', { class: 'btn btn--text btn--sm' }, '质检');
              b.addEventListener('click', e => { e.stopPropagation(); doQc(row.doc_no); });
              box.appendChild(b);
            }
            // 反审核作废：未上架阶段可直接在列表操作，入口与详情抽屉一致
            if (row.doc_type === 'RECEIPT' && ['CREATED', 'IN_QC', 'QC_DONE', 'SUSPENDED'].includes(row.status) && can('inbound.arrival.write')) {
              const v = h('button', { class: 'btn btn--text btn--sm t-danger' }, '作废');
              v.addEventListener('click', e => { e.stopPropagation(); doCancelReceipt(row.raw || row, null); });
              box.appendChild(v);
            }
            if (tab === 'hold') {
              const b = h('button', { class: 'btn btn--text btn--sm' }, '去处理');
              b.addEventListener('click', e => { e.stopPropagation(); navigate('/exception/handle'); });
              box.appendChild(b);
            }
            return box;
          },
        },
      ],

      empty: { title: '当前没有待处理单据', hint: '切换上方标签查看其它环节，或到「新增 ASN 预约单」创建到货预约' },

      async fetchAll(f) {
        const kw = (f.kw || '').trim().toLowerCase();
        const kwSku = (f.kwSku || '').trim().toUpperCase();

        if (tab === 'asn') {
          const rows = await db.all('asn', { where: { status: 'SUBMITTED' }, orderBy: [{ field: 'expected_arrival_at', dir: 'asc' }] });
          let list = rows.map(normAsn);
          if (kw) list = list.filter(r => `${r.doc_no}${r.po_no}${r.supplier_name}`.toLowerCase().includes(kw));
          if (kwSku) list = await filterAsnBySku(list, kwSku);
          return list;
        }

        if (tab === 'qc') {
          const rows = await db.all('receipt', { where: { status: { in: ['CREATED', 'IN_QC'] } } });
          let list = rows.map(normReceipt);
          if (kw) list = list.filter(r => `${r.doc_no}${r.po_no}${r.supplier_name}`.toLowerCase().includes(kw));
          if (kwSku) list = await filterReceiptBySku(list, kwSku);
          return list;
        }

        // hold
        const [asns, receipts] = await Promise.all([
          db.all('asn', { where: { status: 'EXCEPTION_HOLD' } }),
          db.all('receipt', { where: { status: 'SUSPENDED' } }),
        ]);
        let list = [...asns.map(normAsn), ...receipts.map(normReceipt)];
        if (kw) list = list.filter(r => `${r.doc_no}${r.po_no}${r.supplier_name}`.toLowerCase().includes(kw));
        if (kwSku) list = await filterReceiptBySku(list, kwSku);
        return list;
      },

      primaryActions: () => {
        if (tab === 'qc') {
          return [
            { text: '去上架作业', type: 'primary', perm: 'inbound.putaway.view', onClick: () => navigate('/inbound/putaway') },
            { text: '刷新', onClick: ctx => ctx.refresh() },
          ];
        }
        if (tab === 'hold') {
          return [
            { text: '去异常处理', type: 'primary', perm: 'exception.ticket.view', onClick: () => navigate('/exception/handle') },
            { text: '刷新', onClick: ctx => ctx.refresh() },
          ];
        }
        return [
          { text: '新增 ASN 预约', perm: 'inbound.asn.write', onClick: () => navigate('/inbound/asn') },
          { text: '刷新', onClick: ctx => ctx.refresh() },
        ];
      },

      hint: ctx => {
        if (tab === 'asn') return `共 ${ctx.rows.length} 张待登记 ASN · 差异率超过 5% 会自动生成异常工单`;
        if (tab === 'qc') return `共 ${ctx.rows.length} 张待质检收货单 · 质检完成后自动生成上架任务并推荐库位 · 数量填错可点行尾「作废」反审核重录`;
        return `共 ${ctx.rows.length} 张挂起单据 · 异常闭环前不会生成上架任务`;
      },

      onRowClick: row => showDetail(row),
    };

    async function filterAsnBySku(list, kwSku) {
      const lines = await db.all('asn_line', { where: { sku_code: { like: kwSku } } });
      const hit = new Set(lines.map(l => l.asn_no));
      return list.filter(r => hit.has(r.doc_no));
    }

    async function filterReceiptBySku(list, kwSku) {
      // 挂起 tab 里混了 ASN 行，SKU 过滤只作用于收货单
      const lines = await db.all('receipt_line', { where: { sku_code: { like: kwSku } } });
      const hit = new Set(lines.map(l => l.receipt_no));
      return list.filter(r => r.doc_type === 'ASN' || hit.has(r.doc_no));
    }

    inst = createListPage(root, pageCfg);
    paintTabs();

    function switchTab(key) {
      if (key === tab) return;
      tab = key;
      paintTabs();
      inst.ctx.table.update({ rows: [], loading: true });
      inst.reload();
    }

    /* ---------------- 动作 ---------------- */
    async function doArrive(asnNo) {
      try {
        const ret = await openArrivalForm(asnNo);
        inst.refresh();
        if (ret && ret.gotoQc) switchTab('qc');
      } catch (e) { toast.err(e.message || '登记失败'); }
    }

    async function doQc(receiptNo) {
      try {
        const ret = await openQcForm(receiptNo);
        inst.refresh();
        if (ret && ret.gotoPutaway) navigate('/inbound/putaway');
      } catch (e) { toast.err(e.message || '质检失败'); }
    }

    /* ---------------- 详情 ---------------- */
    async function showDetail(row) {
      if (row.doc_type === 'ASN') return showAsnDetail(row.doc_no);
      return showReceiptDetail(row.doc_no);
    }

    /* ---------------- 作废收货单（反审核） ---------------- */
    async function doCancelReceipt(receipt, drawer) {
      const vals = await openFormModal({
        title: '作废收货单',
        sub: `${receipt.receipt_no} · ${receipt.supplier_name} · 应到 ${receipt.expected_qty} / 实到 ${receipt.actual_qty} 件`,
        notice: '作废会回滚暂存位库存、预约单已收量与采购单已到货量，并联动关闭未闭环的异常工单。货退回后需重新登记到货；作废原因会写入状态流水与操作日志。',
        okText: '确认作废',
        width: 620,
        fields: [
          {
            key: 'reason', label: '作废原因', type: 'textarea', rows: 4, required: true, span: 'full',
            placeholder: '如：实到数量登记错误，实际为 490 件（AirPods 20 / Anker 170），需重新预检',
            hint: '不少于 4 个字，作为反审核留痕',
          },
        ],
      });
      if (!vals) return;

      try {
        const r = await command('inbound.cancelReceipt', {
          receipt_no: receipt.receipt_no, reason: vals.reason,
        });
        toast.ok(`已作废 ${receipt.receipt_no}：退回 ${r.rolledQty} 件，预约单回到「待入库预检」`);
        if (drawer && drawer.close) drawer.close();
        if (inst) {
          if (tab !== 'asn') switchTab('asn'); else inst.reload();
        }
      } catch (e) {
        toast.err(e.message || '作废失败');
      }
    }

    async function showAsnDetail(asnNo) {
      const asn = await db.get('asn', asnNo);
      if (!asn) return toast.err('单据不存在');
      const lines = await db.all('asn_line', { where: { asn_no: asnNo }, orderBy: [{ field: 'line_no', dir: 'asc' }] });
      openDocDrawer({
        title: `ASN ${asn.asn_no}`,
        sub: `${asn.supplier_name} · 预计到货 ${asn.expected_arrival_at}`,
        head: [
          { label: '采购订单', value: asn.po_no },
          { label: '供应商', value: asn.supplier_name },
          { label: '预计到货', value: asn.expected_arrival_at },
          { label: '暂存库位', value: asn.staging_location || '待分配' },
          { label: '箱数', value: `${asn.carton_qty} 箱` },
          { label: '预约数量', value: `${asn.total_qty} 件` },
          { label: '状态', value: statusTag('ASN', asn.status) },
          { label: '备注', value: asn.remark || '-' },
        ],
        columns: [
          { key: 'sku_code', title: 'SKU', width: 110 },
          { key: 'sku_name', title: '商品名称', width: 200 },
          { key: 'batch_no', title: '批次号', width: 130 },
          { key: 'expected_qty', title: '预约数量', width: 90, align: 'right' },
          { key: 'carton_qty', title: '箱数', width: 70, align: 'right' },
        ],
        rows: lines,
        summary: rows => [
          { label: '行数', value: rows.length },
          { label: '预约合计', value: rows.reduce((a, r) => a + num(r.expected_qty), 0) },
        ],
        notes: ['车辆到达后点击「登记到货」录入实到数量。'],
      });
    }

    async function showReceiptDetail(receiptNo) {
      const receipt = await db.get('receipt', receiptNo);
      if (!receipt) return toast.err('单据不存在');
      const lines = await db.all('receipt_line', { where: { receipt_no: receiptNo }, orderBy: [{ field: 'line_no', dir: 'asc' }] });
      const excs = await db.all('exception_ticket', { where: { doc_no: receiptNo } });

      const excBox = excs.length
        ? h('div', {},
          h('div', { class: 'doc-editor__lines-title' }, `关联异常工单（${excs.length}）`),
          h('div', { class: 'check-list' }, excs.map(e => h('div', { class: `check-item ${e.status === 'CLOSED' ? 'is-ok' : 'is-bad'}` },
            `${e.exception_no} · ${e.sku_name} · ${e.description}`))))
        : null;

      // 未上架阶段允许反审核作废；一旦上架，只能走库存调整或采购退货
      const voidable = ['CREATED', 'IN_QC', 'QC_DONE', 'SUSPENDED'].includes(receipt.status)
        && can('inbound.arrival.write');

      const drawer = openDocDrawer({
        title: `收货单 ${receipt.receipt_no}`,
        sub: `${receipt.supplier_name} · 到货 ${dateTime(receipt.arrive_at)}`,
        head: [
          { label: 'ASN', value: receipt.asn_no },
          { label: '采购订单', value: receipt.po_no },
          { label: '供应商', value: receipt.supplier_name },
          { label: '到货时间', value: dateTime(receipt.arrive_at) },
          { label: '暂存库位', value: receipt.staging_location },
          { label: '应到数量', value: `${receipt.expected_qty} 件` },
          { label: '实到数量', value: `${receipt.actual_qty} 件` },
          { label: '差异', value: `${receipt.diff_qty}（${pct(receipt.diff_rate)}）` },
          { label: '质检状态', value: receipt.qc_status || '未质检' },
          { label: '单据状态', value: statusTag('RECEIPT', receipt.status) },
        ],
        columns: [
          { key: 'sku_code', title: 'SKU', width: 108 },
          { key: 'sku_name', title: '商品名称', width: 176 },
          { key: 'batch_no', title: '批次号', width: 120 },
          { key: 'expected_qty', title: '应到', width: 70, align: 'right' },
          { key: 'actual_qty', title: '实到', width: 70, align: 'right' },
          { key: 'qc_qty_ok', title: '合格', width: 70, align: 'right' },
          { key: 'qc_qty_ng', title: '不合格', width: 74, align: 'right' },
          { key: 'serial_collected', title: 'IMEI', width: 70, align: 'right' },
          { key: 'status', title: '行状态', width: 100, align: 'center', display: r => receiptLineStatus(r.status) },
        ],
        rows: lines,
        summary: rows => [
          { label: '应到', value: rows.reduce((a, r) => a + num(r.expected_qty), 0) },
          { label: '实到', value: rows.reduce((a, r) => a + num(r.actual_qty), 0) },
          { label: '合格', value: rows.reduce((a, r) => a + num(r.qc_qty_ok), 0) },
          { label: '不合格', value: rows.reduce((a, r) => a + num(r.qc_qty_ng), 0) },
        ],
        extra: excBox,
        notes: [
          receipt.suspended_reason ? `挂起原因：${receipt.suspended_reason}` : '本收货单无挂起。',
          '质检通过后自动生成上架任务；不合格品进入不良品库存并生成质检异常。',
        ],
        footer: voidable
          ? h('div', { class: 'flex items-center gap-2', style: { width: '100%' } },
            h('span', { class: 't-xs t-muted' }, '作废后货退回暂存位、预约单回到「待入库预检」，需重新登记到货'),
            h('div', { style: { marginLeft: 'auto' } },
              h('button', {
                class: 'btn btn--danger',
                on: { click: () => doCancelReceipt(receipt, drawer) },
              }, '作废收货单')))
          : null,
      });
      return drawer;
    }

    return () => { if (inst) inst.destroy(); };
  },

  unmount() {},
};
