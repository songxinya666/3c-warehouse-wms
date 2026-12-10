/**
 * datastore.js — 数据访问门面（业务代码唯一入口）
 *
 *  - 业务代码只 import { db, command, registerCommand } from 'data/datastore.js'
 *  - 禁止页面直接 import idb-adapter.js
 *  - command(name, payload)：把"改库存 + 写流水 + 改单据 + 写日志"收敛为一次原子事务
 *    未来接后端时，只需在此处替换为 fetch('/api/command/'+name)，业务代码零改动
 */

import { createIdbAdapter } from './idb-adapter.js?v=1.0.17';
import { createSyncLayer } from './sync.js?v=1.0.17';
import { createCloudSync } from './cloud.js?v=1.0.17';
import { APP } from '../core/config.js?v=1.0.17';
import { BizError, ERR } from '../core/errors.js?v=1.0.17';
import { emit } from '../core/eventBus.js?v=1.0.17';

/**
 * 数据层组合：IndexedDB（本地缓存 + 唯一读写入口） + 同步层（操作日志 ↔ 云端权威副本）
 * 所有写操作经 sync.adapter 落到 IndexedDB 的同时被记成 op，再由同步层推送到后端。
 * 纯本地（file:// 单文件版）环境下同步层自动禁用，退化为原来的行为。
 * cloud：WorkBuddy 云服务快照通道（线上发布站的数据落点；LAN 在线时只作手动备份）。
 */
const baseAdapter = createIdbAdapter({ name: APP.db.name, version: APP.db.version });
export const sync = createSyncLayer(baseAdapter);
const adapter = sync.adapter;
export const cloud = createCloudSync({ base: baseAdapter, isLanOnline: () => sync.online });

/* ============================ 业务命令注册表 ============================ */
const commands = new Map();

export function registerCommand(name, fn) {
  if (commands.has(name)) console.warn(`[datastore] 命令重复注册：${name}`);
  commands.set(name, fn);
}

export const hasCommand = name => commands.has(name);

/**
 * 执行一个业务原子命令
 * @param {string} name 命令名，如 'inbound.putaway'
 * @param {object} payload 业务参数
 */
export async function command(name, payload = {}) {
  const fn = commands.get(name);
  if (!fn) throw new BizError('NO_COMMAND', `未注册的业务命令：${name}`);
  const started = performance.now();
  const result = await adapter.transactionAll(tx => fn(payload, tx), name);
  // 事务提交后再派发事件（避免事务内做非 DB 操作）
  if (result && Array.isArray(result.events)) {
    for (const [evt, data] of result.events) emit(evt, data);
  }
  // 命令已落本地，后台推送到云端（失败不影响业务结果，由同步层重试）
  sync.flush().catch(() => {});
  cloud.markDirty();
  if (APP.devMode && performance.now() - started > 800) {
    console.debug(`[cmd] ${name} 耗时 ${Math.round(performance.now() - started)}ms`);
  }
  return result;
}

/* ============================ 只读门面 ============================ */
export const db = {
  init: () => adapter.init(),

  get: (t, k) => adapter.get(t, k),
  getMany: (t, ks) => adapter.getMany(t, ks),
  all: (t, spec) => adapter.all(t, spec),
  query: (t, spec) => adapter.query(t, spec),
  count: (t, spec) => adapter.count(t, spec),

  insert: (t, row) => adapter.insert(t, row),
  insertMany: (t, rows, chunk) => adapter.insertMany(t, rows, chunk),
  update: (t, k, patch) => adapter.update(t, k, patch),
  upsert: (t, row) => adapter.upsert(t, row),
  remove: (t, k) => adapter.remove(t, k),
  removeWhere: (t, spec) => adapter.removeWhere(t, spec),

  clear: tables => adapter.clear(tables),
  stats: () => adapter.stats(),
  exportAll: () => adapter.exportAll(),
  importAll: (dump, opts) => adapter.importAll(dump, opts),

  /** 只读事务（多个读取需要一致快照时使用） */
  transaction: (tables, mode, fn) => adapter.transaction(tables, mode, fn, 'readonly'),

  /** 配置读取（带默认值） */
  async config(key, def = null) {
    const row = await adapter.get('system_config', key);
    return row ? row.config_value : def;
  },

  /** 配置写入 */
  async setConfig(key, value, group = 'THRESHOLD', description = '') {
    const old = await adapter.get('system_config', key);
    const row = {
      config_key: key,
      config_value: value,
      value_type: typeof value,
      group: old ? old.group : group,
      description: old ? old.description : description,
      updated_at: new Date().toISOString(),
      updated_by: 'system',
    };
    await adapter.upsert('system_config', row);
    return value;
  },
};

export { adapter };
export { BizError, ERR };
