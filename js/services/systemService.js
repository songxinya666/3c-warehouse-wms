/**
 * systemService.js — 系统级业务命令
 *
 * 清空业务数据（保留基础档案）：
 *   - 业务表 = 全部表 - 主数据白名单（与 demoDataService 的 MASTER_TABLES 口径一致）
 *   - 在事务内逐行删除：事务原子性 + 局域网同步层按行记录 op（其他端自动同步清空）
 *   - 命令执行后由 datastore 统一触发 sync.flush() + cloud.markDirty()（云端约 10 秒后更新为空快照）
 */

import { registerCommand } from '../data/datastore.js?v=1.0.17';
import { TABLES } from '../data/schema.js?v=1.0.17';

/** 基础档案白名单：清空业务数据时保留 */
const MASTER_TABLES = new Set([
  'zone', 'location', 'sku', 'supplier', 'customer', 'carrier', 'user', 'role', 'system_config',
]);

/** 待清空的业务表清单（含 KPI 快照与各类日志流水） */
const BUSINESS_TABLES = TABLES.map(t => t.name).filter(n => !MASTER_TABLES.has(n));

registerCommand('system.clearBusinessData', async (_payload, tx) => {
  let cleared = 0;
  const perTable = {};
  for (const name of BUSINESS_TABLES) {
    const schema = TABLES.find(t => t.name === name);
    const kp = schema.keyPath;
    const rows = await tx.getAll(name);
    for (const row of rows) {
      const key = Array.isArray(kp) ? kp.map(k => row[k]) : row[kp];
      await tx.del(name, key);
    }
    perTable[name] = rows.length;
    cleared += rows.length;
  }
  return { cleared, tables: BUSINESS_TABLES.length, perTable, events: [] };
});
