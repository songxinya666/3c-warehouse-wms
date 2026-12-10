/**
 * 操作日志 — 系统
 *
 * 全量写操作留痕：谁、在什么模块、对哪张表哪一行、改了什么。
 * 关键点不是"能查到"，而是"能看出改了什么"——所以详情里直接做字段级 diff。
 */

import { h, num, safeJson } from '../../core/utils.js?v=1.0.17';
import { db } from '../../data/datastore.js?v=1.0.17';
import { createListPage } from '../../ui/components/listPage.js?v=1.0.17';
import { openDocDrawer } from '../../ui/components/docView.js?v=1.0.17';
import { toneTag } from '../../ui/components/tag.js?v=1.0.17';
import { dateTime, dateStr } from '../../core/format.js?v=1.0.17';
import { TONE, statusName } from '../../core/enums.js?v=1.0.17';
import { DEFAULT_ROLES } from '../../core/config.js?v=1.0.17';

const ROLE_NAME = Object.fromEntries(DEFAULT_ROLES.map(r => [r.role_code, r.role_name]));

const MODULE_DICT = {
  inbound: '入库管理', outbound: '出库管理', inventory: '在库管理',
  base: '基础档案', exception: '异常管理', system: '系统管理',
  auth: '登录鉴权', dashboard: '工作台', query: '查询统计', pda: 'PDA 作业',
};

/** 不参与 diff 展示的技术字段 */
const SKIP_FIELDS = new Set(['created_at', 'updated_at', 'id']);

/** diff 表里的字段中文名（没收录的按原样显示） */
const FIELD_DICT = {
  status: '单据状态',
  stock_status: '库存状态',
  sn_status: '序列号状态',
  qty_on_hand: '在库量',
  qty_locked: '锁定量',
  qty_frozen: '冻结量',
  qty_available: '可用量',
  qty_change: '变动量',
  qty_after: '变动后结存',
  total_qty: '总数量',
  picked_qty: '已拣数量',
  checked_qty: '已复核数量',
  shipped_qty: '已发运数量',
  actual_qty: '实际数量',
  diff_qty: '差异数量',
  owner: '处理人',
  location_code: '库位',
  batch_no: '批次',
};

function mount(root, ctx) {
  void ctx;

  const page = createListPage(root, {
    title: '操作日志',
    desc: '全量写操作留痕，可查看字段级 before / after',
    pageSize: 30,
    filters: [
      { key: 'kw', label: '用户 / 单据', type: 'text', width: 180, placeholder: '用户姓名或单据号' },
      {
        key: 'module', label: '模块', type: 'select', width: 140,
        options: Object.entries(MODULE_DICT).map(([v, l]) => ({ value: v, label: l })),
      },
      { key: 'action', label: '动作', type: 'text', width: 150, placeholder: '如 SUBMIT / CONFIRM' },
      {
        key: 'result', label: '结果', type: 'select', width: 110,
        options: [
          { value: 'SUCCESS', label: '成功' },
          { value: 'FAIL', label: '失败' },
        ],
      },
      { key: 'range', label: '操作日期', type: 'daterange', startKey: 'range_from', endKey: 'range_to' },
    ],
    columns: [
      {
        key: 'created_at', title: '操作时间', width: 132, fixed: 'left',
        render: r => h('span', { class: 't-mono t-xs' }, dateTime(r.created_at)),
      },
      {
        key: 'user_name', title: '操作人', width: 96,
        render: r => h('div', {},
          h('div', {}, r.user_name || '系统'),
          h('div', { class: 't-xs t-muted' }, ROLE_NAME[r.role_code] || r.role_code || '')),
      },
      {
        key: 'module', title: '模块', width: 92,
        render: r => h('span', {}, MODULE_DICT[r.module] || r.module || '-'),
      },
      {
        key: 'action', title: '动作', width: 150,
        render: r => h('span', { class: 't-mono t-xs' }, r.action || '-'),
      },
      {
        key: 'table_name', title: '影响数据', width: 160,
        render: r => h('div', {},
          h('div', { class: 't-xs' }, r.table_name || '-'),
          h('div', { class: 't-xs t-muted t-mono', title: r.row_key || '' }, r.row_key || '')),
      },
      {
        key: 'doc_no', title: '关联单据', width: 140,
        render: r => (r.doc_no ? h('span', { class: 't-mono t-xs' }, r.doc_no) : h('span', { class: 't-muted' }, '-')),
      },
      {
        key: 'result', title: '结果', width: 76, align: 'center',
        render: r => (r.result === 'FAIL'
          ? toneTag('失败', TONE.DANGER, { sm: true })
          : toneTag('成功', TONE.SUCCESS, { sm: true, noDot: true })),
      },
      {
        key: 'duration_ms', title: '耗时', width: 70, align: 'right',
        render: r => (num(r.duration_ms) ? `${num(r.duration_ms)} ms` : h('span', { class: 't-muted' }, '-')),
      },
    ],
    rowKey: 'id',
    defaultSort: { field: 'created_at', dir: 'desc' },
    onRowClick: row => showDetail(row),
    empty: { title: '没有符合条件的操作日志', hint: '任何提交、审批、过账、收发操作都会在这里留痕' },
    async fetchAll(f) {
      let rows = await db.all('operation_log');

      if (f.module) rows = rows.filter(r => r.module === f.module);
      if (f.result) rows = rows.filter(r => r.result === f.result);
      if (f.action) {
        const kw = String(f.action).trim().toLowerCase();
        rows = rows.filter(r => String(r.action || '').toLowerCase().includes(kw));
      }
      if (f.kw) {
        const kw = String(f.kw).trim().toLowerCase();
        rows = rows.filter(r => String(r.user_name || '').toLowerCase().includes(kw)
          || String(r.doc_no || '').toLowerCase().includes(kw)
          || String(r.user_code || '').toLowerCase().includes(kw));
      }
      if (f.range_from || f.range_to) {
        rows = rows.filter(r => {
          const d = dateStr(r.created_at || '');
          if (f.range_from && d < f.range_from) return false;
          if (f.range_to && d > f.range_to) return false;
          return true;
        });
      }
      return rows.sort((a, b) => {
        const t = String(b.created_at || '').localeCompare(String(a.created_at || ''));
        return t !== 0 ? t : num(b.id) - num(a.id);
      });
    },
    hint: c => {
      if (!c.rows.length) return '暂无数据';
      const fail = c.rows.filter(r => r.result === 'FAIL').length;
      const users = new Set(c.rows.map(r => r.user_name)).size;
      return `本页 ${c.rows.length} 条日志，涉及 ${users} 名操作人${fail ? `，其中失败 ${fail} 条` : ''}；点击任意一行查看字段级变更`;
    },
  });

  /* ---------- 详情：字段级 diff ---------- */
  function showDetail(row) {
    const before = safeJson(row.before, null);
    const after = safeJson(row.after, null);
    const docType = String(row.row_key || '').includes(':') ? String(row.row_key).split(':')[0] : '';
    const diffRows = buildDiff(before, after, docType);

    const body = [];

    if (diffRows.length) {
      body.push(h('div', {},
        h('div', { class: 't-xs t-muted', style: { marginBottom: '6px' } },
          `共 ${diffRows.length} 个字段发生变更`),
        h('div', { class: 'table-wrap', style: { maxHeight: '360px', overflowY: 'auto' } },
          h('table', { class: 'dt', style: { width: '100%' } },
            h('thead', {}, h('tr', {},
              h('th', {}, '字段'),
              h('th', {}, '变更前'),
              h('th', {}, '变更后'))),
            h('tbody', {}, diffRows.map(d => h('tr', {},
              h('td', {}, h('span', {}, FIELD_DICT[d.key] || d.key),
                h('span', { class: 't-mono t-xs t-muted', style: { marginLeft: '4px' } }, d.key)),
              h('td', {}, h('span', { class: 't-mono t-xs', style: { color: 'var(--c-danger)' } }, d.before)),
              h('td', {}, h('span', { class: 't-mono t-xs', style: { color: 'var(--c-success)' } }, d.after)),
            )))),
        ),
      ));
    } else {
      body.push(h('div', { class: 'alert-box alert-box--info' },
        h('div', {}, before || after
          ? '本次操作只写入新记录或字段值未变化，无字段级差异。'
          : '本次操作未记录 before / after 快照（多为纯状态流转）。')));
    }

    if (row.remark) {
      body.push(h('div', { class: 'alert-box' }, h('div', {}, `备注：${row.remark}`)));
    }
    if (row.request_id) {
      body.push(h('div', { class: 't-xs t-muted' }, `请求追踪号：${row.request_id}`));
    }

    openDocDrawer({
      title: '操作日志详情',
      sub: `${row.user_name || '系统'} · ${MODULE_DICT[row.module] || row.module || '-'} · ${row.action || '-'}`,
      head: [
        { label: '操作时间', value: dateTime(row.created_at) },
        { label: '操作人', value: row.user_name || '系统' },
        { label: '角色', value: ROLE_NAME[row.role_code] || row.role_code || '-' },
        {
          label: '结果',
          value: row.result === 'FAIL'
            ? toneTag('失败', TONE.DANGER, { sm: true })
            : toneTag('成功', TONE.SUCCESS, { sm: true, noDot: true }),
        },
        { label: '模块', value: MODULE_DICT[row.module] || row.module || '-' },
        { label: '动作', value: h('span', { class: 't-mono' }, row.action || '-') },
        { label: '影响表', value: h('span', { class: 't-mono' }, row.table_name || '-') },
        { label: '影响行', value: h('span', { class: 't-mono' }, String(row.row_key || '-').split(':').pop() || '-') },
        { label: '关联单据', value: h('span', { class: 't-mono' }, row.doc_no || '-') },
        { label: '执行耗时', value: num(row.duration_ms) ? `${num(row.duration_ms)} ms` : '-' },
        row.error_msg ? { label: '错误信息', value: row.error_msg, span: 'full' } : null,
      ].filter(Boolean),
      extra: h('div', {}, body),
    });
  }

  function buildDiff(before, after, docType) {
    if (!before && !after) return [];
    const out = [];
    const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
    for (const k of keys) {
      if (SKIP_FIELDS.has(k)) continue;
      const bv = fmtVal(before ? before[k] : undefined, k, docType);
      const av = fmtVal(after ? after[k] : undefined, k, docType);
      if (bv === av) continue;
      out.push({ key: k, before: bv, after: av });
    }
    return out;
  }

  function fmtVal(v, key, docType) {
    if (v === undefined) return '（无）';
    if (v === null) return 'null';
    if (typeof v === 'object') return JSON.stringify(v);
    if (v === '') return '（空）';
    // 状态码翻译成中文，避免日志里全是 PICKED / CHECKED 这种机器码
    if ((key === 'status' || key === 'stock_status' || key === 'sn_status') && docType) {
      const name = statusName(docType, v);
      if (name && name !== v) return `${name}（${v}）`;
    }
    return String(v);
  }

  return page;
}

export default {
  title: '操作日志',
  breadcrumb: ['系统管理', '操作日志'],
  mount,
  unmount() {},
};
