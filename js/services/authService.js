/**
 * authService.js — 模拟登录与角色权限
 * 说明：这是演示用的"选择角色"登录，不做真实鉴权（README 已列为已知限制）
 */

import { db } from '../data/datastore.js?v=1.0.17';
import { store, persist } from '../core/store.js?v=1.0.17';
import { BizError, ERR } from '../core/errors.js?v=1.0.17';
import { emit } from '../core/eventBus.js?v=1.0.17';

/** 登录列表的角色展示顺序：主管 → 理货 → 收货 → 拣货 → 复核 → 访客（同角色按工号排） */
const ROLE_LOGIN_ORDER = { SUPERVISOR: 0, KEEPER: 1, RECEIVER: 2, PICKER: 3, CHECKER: 4, VIEWER: 5 };

export async function listLoginUsers() {
  const users = await db.all('user', { where: { status: 'ACTIVE' } });
  const roles = await db.all('role');
  const roleMap = new Map(roles.map(r => [r.role_code, r]));
  return users
    .map(u => ({ ...u, role: roleMap.get(u.role_code) || null }))
    .sort((a, b) =>
      ((ROLE_LOGIN_ORDER[a.role_code] ?? 9) - (ROLE_LOGIN_ORDER[b.role_code] ?? 9))
      || String(a.user_code).localeCompare(String(b.user_code)));
}

export async function listRoles() {
  return db.all('role');
}

/** 展开角色权限（保留通配符） */
export function permsOf(role) {
  if (!role) return [];
  const p = role.perms;
  if (Array.isArray(p)) return p;
  if (typeof p === 'string') {
    try { return JSON.parse(p); } catch { return []; }
  }
  return [];
}

export async function login(userCode) {
  const user = await db.get('user', userCode);
  if (!user) throw new BizError(ERR.NOT_FOUND, `用户不存在：${userCode}`);
  if (user.status !== 'ACTIVE') throw new BizError(ERR.VALIDATION, '该账号已停用');
  const role = await db.get('role', user.role_code);
  if (!role) throw new BizError(ERR.NOT_FOUND, `角色不存在：${user.role_code}`);

  const perms = permsOf(role);
  store.set({ user, role, perms });
  persist.set('userCode', userCode);
  persist.set('roleCode', role.role_code);

  // 记录登录时间（非关键路径，失败不影响登录）
  try {
    await db.update('user', userCode, { last_login_at: new Date().toISOString() });
  } catch (e) {
    console.warn('[auth] 更新登录时间失败', e);
  }

  emit('user:switched', { user, role });
  return { user, role, perms };
}

export async function restoreSession() {
  const code = persist.get('userCode');
  if (!code) return null;
  try {
    return await login(code);
  } catch (e) {
    console.warn('[auth] 恢复会话失败', e);
    persist.del('userCode');
    return null;
  }
}

export function logout() {
  store.set({ user: null, role: null, perms: [] });
  persist.del('userCode');
  persist.del('roleCode');
  emit('user:switched', { user: null, role: null });
}

export const currentUser = () => store.get('user');
export const currentRole = () => store.get('role');

/** 当前操作人显示名 */
export function operatorName() {
  const u = store.get('user');
  return u ? u.user_name : '系统';
}

export function operatorCode() {
  const u = store.get('user');
  return u ? u.user_code : 'SYSTEM';
}
