/**
 * roleSwitch.js — 角色切换（演示"权限变化"的关键入口）
 */

import { listLoginUsers, login } from '../services/authService.js?v=1.0.17';
import { openModal } from './components/modal.js?v=1.0.17';
import { h, clear } from '../core/utils.js?v=1.0.17';
import { store } from '../core/store.js?v=1.0.17';
import { renderMenu, updateUserChip } from './shell.js?v=1.0.17';
import { navigate, render as rerender } from '../core/router.js?v=1.0.17';
import { ok } from './components/toast.js?v=1.0.17';
import { ALL_PERMS } from '../core/config.js?v=1.0.17';

function expandPerms(perms) {
  if (perms.includes('*')) return ALL_PERMS.length;
  const { hasPerm } = { hasPerm: null };
  return null;
}

export async function showRolePicker() {
  const users = await listLoginUsers();
  const current = store.get('user');
  const listEl = h('div', { class: 'role-pick' });

  let chosen = current ? current.user_code : (users[0] && users[0].user_code);

  for (const u of users) {
    const role = u.role;
    const item = h('div', {
      class: 'role-pick__item' + (u.user_code === chosen ? ' is-active' : ''),
      dataset: { code: u.user_code },
    },
    h('div', { class: 'role-pick__avatar' }, u.user_name.slice(0, 1)),
    h('div', { class: 'role-pick__meta' },
      h('div', { class: 'role-pick__name' }, `${u.user_name}  ·  ${role ? role.role_name : '无角色'}`),
      h('div', { class: 'role-pick__desc' }, `${u.user_code} · ${u.dept || ''} · ${role ? role.description || '' : ''}`),
    ),
    h('div', { class: 't-xs t-muted' }, u.user_code === (current && current.user_code) ? '当前' : ''),
    );
    item.addEventListener('click', () => {
      chosen = u.user_code;
      listEl.querySelectorAll('.role-pick__item').forEach(x => x.classList.toggle('is-active', x.dataset.code === chosen));
    });
    listEl.appendChild(item);
  }

  const okBtn = h('button', { class: 'btn btn--primary' }, '切换并进入');
  const cancelBtn = h('button', { class: 'btn' }, '取消');

  const footer = h('div', { class: 'flex items-center gap-2', style: { width: '100%' } },
    h('div', { class: 't-xs t-muted' }, '切换角色后，左侧菜单与页面按钮会按权限自动变化'),
    h('div', { class: 'modal__foot-right' }, cancelBtn, okBtn));

  const modal = openModal({
    title: '切换登录角色',
    sub: '演示用：不同角色的菜单、按钮与可访问页面不同',
    body: listEl,
    footer,
    width: 520,
    narrow: true,
  });

  cancelBtn.addEventListener('click', () => modal.close());
  okBtn.addEventListener('click', async () => {
    try {
      const { user, role } = await login(chosen);
      modal.close();
      renderMenu();
      updateUserChip();
      ok(`已切换为「${user.user_name} · ${role.role_name}」`);
      // 切角色后回到工作台，避免停留在无权限页面
      navigate('/dashboard', { replace: true });
      rerender();
    } catch (e) {
      import('./components/toast.js?v=1.0.17').then(t => t.err(String(e && e.message || e)));
    }
  });

  return modal;
}
