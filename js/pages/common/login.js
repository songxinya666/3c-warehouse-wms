/**
 * 登录页 — 选择角色进入（演示用）
 */

import { h, clear } from '../../core/utils.js?v=1.0.17';
import { listLoginUsers, login } from '../../services/authService.js?v=1.0.17';
import { renderMenu, updateUserChip, setTodoCounts } from '../../ui/shell.js?v=1.0.17';
import { refreshTodos } from '../../services/statsService.js?v=1.0.17';
import { navigate } from '../../core/router.js?v=1.0.17';
import { err as toastErr } from '../../ui/components/toast.js?v=1.0.17';
import { store } from '../../core/store.js?v=1.0.17';

export default {
  title: '选择角色登录',

  async mount(root) {
    clear(root);
    const card = h('div', { class: 'login-card' });
    root.appendChild(card);

    card.appendChild(h('div', { class: 'login-card__logo' },
      h('div', { class: 'login-card__logo-mark' }, 'WMS'),
      h('div', { class: 'login-card__logo-txt' },
        h('b', {}, '3C 成品仓仓储管理系统'),
        h('span', {}, '苏州仓 SUZ-01 · 演示环境'),
      ),
    ));

    card.appendChild(h('div', { class: 'login-card__title' }, '选择登录角色'));
    card.appendChild(h('div', { class: 'login-card__desc' },
      '不同角色的菜单、按钮与可访问页面不同。切换角色可直观演示 WMS 的权限控制。'));

    const listBox = h('div', { class: 'role-pick' });
    card.appendChild(listBox);

    const btn = h('button', { class: 'btn btn--primary btn--lg btn--block' }, '进入系统');
    card.appendChild(btn);
    card.appendChild(h('div', { class: 't-xs t-muted mt-3', style: { textAlign: 'center', lineHeight: 1.7 } },
      '数据保存在本机浏览器（IndexedDB），刷新不丢；换电脑或清缓存会清空。'));

    let users = [];
    try {
      users = await listLoginUsers();
    } catch (e) {
      listBox.appendChild(h('div', { class: 'alert-box alert-box--danger' }, '加载用户失败：' + String(e && e.message || e)));
      return;
    }

    if (!users.length) {
      listBox.appendChild(h('div', { class: 'alert-box alert-box--warn' }, '尚未初始化用户数据，请打开浏览器控制台执行 location.reload() 重试。'));
      return;
    }

    const remembered = store.get('user')?.user_code;
    let chosen = remembered || users[0].user_code;

    users.forEach(u => {
      const item = h('div', { class: 'role-pick__item' + (u.user_code === chosen ? ' is-active' : ''), dataset: { code: u.user_code } },
        h('div', { class: 'role-pick__avatar' }, u.user_name.slice(0, 1)),
        h('div', { class: 'role-pick__meta' },
          h('div', { class: 'role-pick__name' }, u.user_name),
          h('div', { class: 'role-pick__desc' }, `${u.role ? u.role.role_name : '无角色'} · ${u.dept || ''} · ${u.role ? u.role.description || '' : ''}`),
        ),
      );
      item.addEventListener('click', () => {
        chosen = u.user_code;
        listBox.querySelectorAll('.role-pick__item').forEach(x => x.classList.toggle('is-active', x.dataset.code === chosen));
      });
      item.addEventListener('dblclick', () => { chosen = u.user_code; btn.click(); });
      listBox.appendChild(item);
    });

    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await login(chosen);
        renderMenu();
        updateUserChip();
        refreshTodos().then(setTodoCounts);
        navigate('/dashboard', { replace: true });
      } catch (e) {
        toastErr(String(e && e.message || e));
        btn.disabled = false;
      }
    });
  },

  unmount() {},
};
