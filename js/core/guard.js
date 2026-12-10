/**
 * guard.js — 权限判定
 * 权限点形如 inbound.po.write；角色的 perms 支持通配：
 *   '*'           全部
 *   'inbound.*'   入库全部
 *   'inbound.*.view' 入库所有查看
 *   'inventory.stocktake.write' 精确
 */

import { store } from './store.js?v=1.0.17';
import { BizError, ERR } from './errors.js?v=1.0.17';

/**
 * 通配匹配：'*' 允许跨段。
 * 'query.*' 要能匹配 'query.kpi.view'（不是只匹配两段），
 * 否则按模块授权的角色（收货员/拣货员…）会连自己的菜单都看不到。
 */
function matchOne(pattern, perm) {
  if (pattern === '*') return true;
  if (pattern === perm) return true;
  if (!pattern.includes('*')) return false;

  const pp = pattern.split('.');
  const tp = perm.split('.');

  let i = 0;
  let j = 0;
  while (i < pp.length && j < tp.length) {
    if (pp[i] === '*') {
      if (i === pp.length - 1) return true;          // 末尾通配 → 吃掉剩余全部
      for (let k = j; k <= tp.length; k += 1) {      // 中间通配 → 逐个位置回溯
        if (matchOne(pp.slice(i + 1).join('.'), tp.slice(k).join('.'))) return true;
      }
      return false;
    }
    if (pp[i] !== tp[j]) return false;
    i += 1;
    j += 1;
  }
  return i === pp.length && j === tp.length;
}

export function hasPerm(perms, perm) {
  if (!perm) return true;
  const list = perms || store.get('perms') || [];
  if (list.includes('*')) return true;
  return list.some(p => matchOne(p, perm));
}

/** 当前登录用户是否有权限 */
export const can = perm => hasPerm(store.get('perms'), perm);

/** 断言权限，无权限抛业务错误 */
export function assertPerm(perm) {
  if (!can(perm)) {
    throw new BizError(ERR.PERMISSION, `当前角色无此操作权限（需要 ${perm}）`);
  }
}

/** 生成"无权限"提示文案 */
export function permDeniedText(perm) {
  const role = store.get('role');
  return `当前角色「${role ? role.role_name : '未登录'}」无该操作权限`;
}
