/**
 * 往来单位与用户 — 供应商 / 客户 / 承运商 / 用户 / 角色权限
 */

import { h, clear, num } from '../../core/utils.js?v=1.0.17';
import { db } from '../../data/datastore.js?v=1.0.17';
import { openFormModal, buildForm } from '../../ui/components/form.js?v=1.0.17';
import { openModal, confirmDialog, openDrawer } from '../../ui/components/modal.js?v=1.0.17';
import * as toast from '../../ui/components/toast.js?v=1.0.17';
import { toneTag } from '../../ui/components/tag.js?v=1.0.17';
import { CHANNEL_DICT, TONE } from '../../core/enums.js?v=1.0.17';
import { PERM_GROUPS, DEFAULT_ROLES } from '../../core/config.js?v=1.0.17';
import { can, assertPerm } from '../../core/guard.js?v=1.0.17';
import { log } from '../../services/auditService.js?v=1.0.17';
import { listRoles } from '../../services/authService.js?v=1.0.17';

const CHANNEL_OPTIONS = Object.entries(CHANNEL_DICT).map(([value, label]) => ({ value, label }));

const TABS = [
  { key: 'supplier', label: '供应商', table: 'supplier', keyField: 'supplier_code', nameField: 'supplier_name' },
  { key: 'customer', label: '客户', table: 'customer', keyField: 'customer_code', nameField: 'customer_name' },
  { key: 'carrier', label: '承运商', table: 'carrier', keyField: 'carrier_code', nameField: 'carrier_name' },
  { key: 'user', label: '用户', table: 'user', keyField: 'user_code', nameField: 'user_name' },
];

export default {
  title: '往来单位与用户',

  async mount(root) {
    let active = 'supplier';

    const head = h('div', { class: 'page-head' },
      h('div', { class: 'page-head__title' }, '往来单位与用户'),
      h('div', { class: 'page-head__desc' }, '供应商 / 客户 / 承运商档案，用户与角色权限'),
      h('div', { class: 'page-head__right' },
        h('button', { class: 'btn btn--sm', on: { click: () => showRoleMatrix() } }, '角色权限矩阵'),
      ),
    );
    root.appendChild(head);

    const seg = h('div', { class: 'seg', style: { margin: '0 16px 12px' } },
      TABS.map(t => {
        const b = h('button', { class: `seg__item ${t.key === active ? 'is-active' : ''}` }, t.label);
        b.addEventListener('click', () => {
          active = t.key;
          seg.querySelectorAll('.seg__item').forEach(x => x.classList.remove('is-active'));
          b.classList.add('is-active');
          renderTab();
        });
        return b;
      }));
    root.appendChild(seg);

    const bodyWrap = h('div', { class: 'body-wrap', style: { marginBottom: '16px' } });
    root.appendChild(bodyWrap);

    const footer = h('div', { class: 'footer-bar' });
    root.appendChild(footer);

    let rows = [];
    let selected = null;

    async function renderTab() {
      const def = TABS.find(t => t.key === active);
      clear(bodyWrap);
      clear(footer);

      rows = await db.all(def.table);
      selected = null;

      const scroll = h('div', { class: 'table-scroll' });
      const table = h('table', { class: 'dt' });
      scroll.appendChild(table);
      bodyWrap.appendChild(scroll);

      const cols = getColumns(def);
      table.appendChild(h('colgroup', {}, cols.map(c => h('col', { style: { width: (c.width || 120) + 'px' } }))));

      table.appendChild(h('thead', {}, h('tr', {}, cols.map(c => h('th', {}, c.title)))));

      const tbody = h('tbody');
      if (!rows.length) {
        tbody.appendChild(h('tr', {}, h('td', { colspan: cols.length, style: { height: 'auto' } },
          h('div', { class: 'empty' },
            h('div', { class: 'empty__title' }, '暂无数据'),
            h('div', { class: 'empty__hint' }, '点击底部「新增」创建第一条记录')))));
      } else {
        rows.forEach((r, i) => {
          const tr = h('tr', {
            style: { cursor: 'pointer' },
            on: {
              click: () => {
                selected = r;
                tbody.querySelectorAll('tr').forEach(x => x.classList.remove('is-selected'));
                tr.classList.add('is-selected');
              },
              dblclick: () => editRow(def, r),
            },
          });
          tr.appendChild(h('td', { class: 'dt__idx' }, String(i + 1)));
          cols.forEach(c => tr.appendChild(h('td', { class: c.align === 'right' ? 't-right' : '' }, c.render ? c.render(r) : String(r[c.key] ?? '-'))));
          tbody.appendChild(tr);
        });
      }
      table.appendChild(tbody);

      // 底部按钮
      const acts = [
        { text: '新增', type: 'primary', perm: `${def.table === 'user' ? 'base.user' : 'base.sku'}.write`, onClick: () => editRow(def, null) },
        { text: '编辑', perm: `${def.table === 'user' ? 'base.user' : 'base.sku'}.write`, onClick: () => (selected ? editRow(def, selected) : toast.warn('请先点击选中一条记录')) },
        { text: '停用', type: 'danger', perm: `${def.table === 'user' ? 'base.user' : 'base.sku'}.write`, onClick: () => disableRow(def, selected) },
      ];
      acts.forEach(a => {
        if (a.perm && !can(a.perm)) return;
        const b = h('button', { class: `btn ${a.type === 'primary' ? 'btn--primary' : a.type === 'danger' ? 'btn--danger' : ''}` }, a.text);
        b.addEventListener('click', a.onClick);
        footer.appendChild(b);
      });
      footer.appendChild(h('div', { class: 'footer-bar__hint' }, `共 ${rows.length} 条记录 · 双击行可直接编辑`));

      if (def.table === 'user') {
        const rb = h('button', { class: 'btn' }, '查看角色');
        rb.addEventListener('click', () => (selected ? showRoleDetail(selected) : toast.warn('请先选中一个用户')));
        footer.appendChild(rb);
      }
    }

    function getColumns(def) {
      if (def.key === 'supplier') {
        return [
          { title: '供应商编码', key: 'supplier_code', width: 110, render: r => h('span', { class: 't-mono' }, r.supplier_code) },
          { title: '供应商名称', key: 'supplier_name', width: 260 },
          { title: '联系人', key: 'contact', width: 90 },
          { title: '电话', key: 'phone', width: 140 },
          { title: '提前期(天)', key: 'lead_time_days', width: 100, align: 'right' },
          { title: '状态', key: 'status', width: 80, render: r => toneTag(r.status === 'ACTIVE' ? '合作中' : '停用', r.status === 'ACTIVE' ? TONE.SUCCESS : TONE.NEUTRAL, { noDot: true }) },
        ];
      }
      if (def.key === 'customer') {
        return [
          { title: '客户编码', key: 'customer_code', width: 110, render: r => h('span', { class: 't-mono' }, r.customer_code) },
          { title: '客户名称', key: 'customer_name', width: 220 },
          { title: '渠道', key: 'channel', width: 80, render: r => CHANNEL_DICT[r.channel] || r.channel },
          { title: '地址', key: 'address', width: 260 },
          { title: '优先级', key: 'priority', width: 80, align: 'right' },
          { title: '状态', key: 'status', width: 80, render: r => toneTag(r.status === 'ACTIVE' ? '启用' : '停用', r.status === 'ACTIVE' ? TONE.SUCCESS : TONE.NEUTRAL, { noDot: true }) },
        ];
      }
      if (def.key === 'carrier') {
        return [
          { title: '承运商编码', key: 'carrier_code', width: 110, render: r => h('span', { class: 't-mono' }, r.carrier_code) },
          { title: '承运商名称', key: 'carrier_name', width: 200 },
          { title: '服务类型', key: 'service_type', width: 100 },
          { title: '截单时间', key: 'cutoff_time', width: 100 },
          { title: '平均时效(小时)', key: 'avg_lead_hours', width: 120, align: 'right' },
          { title: '状态', key: 'status', width: 80, render: r => toneTag(r.status === 'ACTIVE' ? '启用' : '停用', r.status === 'ACTIVE' ? TONE.SUCCESS : TONE.NEUTRAL, { noDot: true }) },
        ];
      }
      return [
        { title: '工号', key: 'user_code', width: 90, render: r => h('span', { class: 't-mono' }, r.user_code) },
        { title: '姓名', key: 'user_name', width: 110 },
        { title: '角色', key: 'role_code', width: 140 },
        { title: '部门', key: 'dept', width: 110 },
        { title: '最后登录', key: 'last_login_at', width: 160, render: r => (r.last_login_at ? String(r.last_login_at).replace('T', ' ').slice(0, 16) : '—') },
        { title: '状态', key: 'status', width: 80, render: r => toneTag(r.status === 'ACTIVE' ? '启用' : '停用', r.status === 'ACTIVE' ? TONE.SUCCESS : TONE.NEUTRAL, { noDot: true }) },
      ];
    }

    async function editRow(def, row) {
      try { assertPerm(def.table === 'user' ? 'base.user.write' : 'base.sku.write'); } catch (e) { toast.err(e.message); return; }
      const isNew = !row;
      let fields;

      if (def.key === 'supplier') {
        fields = [
          { key: 'supplier_code', label: '供应商编码', required: true, readonly: !isNew },
          { key: 'supplier_name', label: '供应商名称', required: true },
          { key: 'contact', label: '联系人' },
          { key: 'phone', label: '联系电话' },
          { key: 'lead_time_days', label: '提前期（天）', type: 'number', min: 0, default: 3 },
          { key: 'status', label: '状态', type: 'select', options: [{ value: 'ACTIVE', label: '合作中' }, { value: 'DISABLED', label: '停用' }], default: 'ACTIVE' },
        ];
      } else if (def.key === 'customer') {
        fields = [
          { key: 'customer_code', label: '客户编码', required: true, readonly: !isNew },
          { key: 'customer_name', label: '客户名称', required: true },
          { key: 'channel', label: '渠道', type: 'select', options: CHANNEL_OPTIONS, required: true, default: 'ECOM' },
          { key: 'priority', label: '优先级(1 最高)', type: 'number', min: 1, max: 9, default: 3 },
          { key: 'address', label: '收货地址', span: 'full' },
          { key: 'status', label: '状态', type: 'select', options: [{ value: 'ACTIVE', label: '启用' }, { value: 'DISABLED', label: '停用' }], default: 'ACTIVE' },
        ];
      } else if (def.key === 'carrier') {
        fields = [
          { key: 'carrier_code', label: '承运商编码', required: true, readonly: !isNew },
          { key: 'carrier_name', label: '承运商名称', required: true },
          { key: 'service_type', label: '服务类型', placeholder: '快递 / 零担 / 自营配送' },
          { key: 'cutoff_time', label: '截单时间', placeholder: '如 18:00' },
          { key: 'avg_lead_hours', label: '平均时效（小时）', type: 'number', min: 0, default: 24 },
          { key: 'status', label: '状态', type: 'select', options: [{ value: 'ACTIVE', label: '启用' }, { value: 'DISABLED', label: '停用' }], default: 'ACTIVE' },
        ];
      } else {
        const roles = await listRoles();
        fields = [
          { key: 'user_code', label: '工号', required: true, readonly: !isNew },
          { key: 'user_name', label: '姓名', required: true },
          { key: 'role_code', label: '角色', type: 'select', required: true, options: roles.map(r => ({ value: r.role_code, label: r.role_name })) },
          { key: 'dept', label: '部门' },
          { key: 'phone', label: '手机号' },
          { key: 'status', label: '状态', type: 'select', options: [{ value: 'ACTIVE', label: '启用' }, { value: 'DISABLED', label: '停用' }], default: 'ACTIVE' },
        ];
      }

      const vals = await openFormModal({
        title: isNew ? `新增${def.label}` : `编辑${def.label} · ${row[def.keyField]}`,
        fields,
        values: row ? { ...row } : {},
        width: 700,
      });
      if (!vals) return;

      if (isNew && await db.get(def.table, vals[def.keyField === 'supplier_code' ? 'supplier_code' : def.keyField])) {
        toast.err('编码已存在'); return;
      }

      const rec = { ...vals };
      if ('lead_time_days' in rec) rec.lead_time_days = Number(rec.lead_time_days) || 0;
      if ('priority' in rec) rec.priority = Number(rec.priority) || 3;
      if ('avg_lead_hours' in rec) rec.avg_lead_hours = Number(rec.avg_lead_hours) || 24;

      await db.transaction([def.table, 'operation_log'], 'readwrite', async tx => {
        const before = isNew ? null : await tx.get(def.table, rec[def.keyField]);
        await tx.put(def.table, rec);
        await log(tx, { module: '基础资料', action: `${isNew ? '新增' : '编辑'}${def.label}`, tableName: def.table, rowKey: rec[def.keyField], before, after: rec });
      });
      toast.ok(isNew ? '已创建' : '已保存');
      renderTab();
    }

    async function disableRow(def, row) {
      if (!row) { toast.warn('请先点击选中一条记录'); return; }
      try { assertPerm(def.table === 'user' ? 'base.user.write' : 'base.sku.write'); } catch (e) { toast.err(e.message); return; }
      const turningOff = row.status === 'ACTIVE';
      const okT = await confirmDialog({
        title: turningOff ? '确认停用' : '确认启用',
        message: `${turningOff ? '停用' : '启用'}「${row[def.nameField]}」？`,
        detail: turningOff ? '停用后不可用于新建单据' : '',
        type: turningOff ? 'warn' : 'info',
      });
      if (!okT) return;
      const next = { ...row, status: turningOff ? 'DISABLED' : 'ACTIVE' };
      await db.transaction([def.table, 'operation_log'], 'readwrite', async tx => {
        await tx.put(def.table, next);
        await log(tx, { module: '基础资料', action: `${turningOff ? '停用' : '启用'}${def.label}`, tableName: def.table, rowKey: row[def.keyField], before: row, after: next });
      });
      toast.ok(turningOff ? '已停用' : '已启用');
      renderTab();
    }

    async function showRoleDetail(userRow) {
      const role = await db.get('role', userRow.role_code);
      const perms = Array.isArray(role?.perms) ? role.perms : [];
      openDrawer({
        title: `角色详情 · ${role ? role.role_name : userRow.role_code}`,
        sub: userRow.user_name,
        body: h('div', {},
          h('div', { class: 'desc-list mb-3' },
            h('div', { class: 'desc-item' }, h('span', { class: 'desc-item__k' }, '角色编码'), h('span', { class: 'desc-item__v' }, role?.role_code || '-')),
            h('div', { class: 'desc-item' }, h('span', { class: 'desc-item__k' }, '说明'), h('span', { class: 'desc-item__v' }, role?.description || '-')),
            h('div', { class: 'desc-item desc-item--full' }, h('span', { class: 'desc-item__k' }, '权限点'), h('span', { class: 'desc-item__v', style: { fontFamily: 'var(--font-mono)', fontSize: '11px' } }, perms.join('、') || '-')),
          ),
        ),
      });
    }

    async function showRoleMatrix() {
      const roles = await listRoles();
      const editable = can('base.user.write');

      const table = h('table', {});
      const thead = h('thead', {}, h('tr', {},
        h('th', {}, '功能 / 权限点'),
        roles.map(r => h('th', {}, r.role_name)),
      ));
      table.appendChild(thead);
      const tbody = h('tbody');

      // 状态矩阵：rolePerms[roleCode] = Set(perm)
      const rolePerms = new Map(roles.map(r => {
        const p = Array.isArray(r.perms) ? r.perms : [];
        return [r.role_code, new Set(p)];
      }));
      const isAll = code => rolePerms.get(code)?.has('*');

      for (const g of PERM_GROUPS) {
        tbody.appendChild(h('tr', { class: 'perm-matrix__group' },
          h('td', { colspan: roles.length + 1 }, g.name)));
        for (const p of g.perms) {
          const tr = h('tr', {}, h('td', {}, p.name, h('div', { class: 't-xs t-muted', style: { fontFamily: 'var(--font-mono)' } }, p.code)));
          for (const r of roles) {
            const checked = isAll(r.role_code) || rolePerms.get(r.role_code).has(p.code);
            const cb = h('input', { type: 'checkbox', checked, disabled: !editable || isAll(r.role_code) });
            cb.addEventListener('change', () => {
              const set = rolePerms.get(r.role_code);
              if (cb.checked) set.add(p.code);
              else set.delete(p.code);
            });
            tr.appendChild(h('td', {}, cb));
          }
          tbody.appendChild(tr);
        }
      }
      table.appendChild(tbody);

      const body = h('div', { class: 'perm-matrix' }, table);

      const saveBtn = h('button', { class: 'btn btn--primary' }, '保存权限');
      const closeBtn = h('button', { class: 'btn' }, '关闭');
      const footer = h('div', { class: 'flex items-center gap-2', style: { width: '100%' } },
        h('div', { class: 't-xs t-muted' }, '主管角色为超级权限（*），不可取消'),
        h('div', { class: 'modal__foot-right' }, closeBtn, editable ? saveBtn : null));

      const modal = openModal({
        title: '角色权限矩阵',
        sub: `共 ${roles.length} 个角色 · ${PERM_GROUPS.reduce((a, g) => a + g.perms.length, 0)} 个权限点`,
        body, footer, wide: true,
      });
      closeBtn.addEventListener('click', () => modal.close());
      saveBtn.addEventListener('click', async () => {
        await db.transaction(['role', 'operation_log'], 'readwrite', async tx => {
          for (const r of roles) {
            if (isAll(r.role_code)) continue;
            const before = await tx.get('role', r.role_code);
            const next = { ...before, perms: Array.from(rolePerms.get(r.role_code)) };
            await tx.put('role', next);
            await log(tx, { module: '基础资料', action: '保存角色权限', tableName: 'role', rowKey: r.role_code, before, after: next });
          }
        });
        modal.close();
        toast.ok('权限已保存。重新登录后生效（或点击右上角切换角色）');
      });
    }

    await renderTab();
  },

  unmount() {},
};
