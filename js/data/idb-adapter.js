/**
 * idb-adapter.js — IndexedDB 实现（DataStore 接口的唯一本地实现）
 *
 * 重要纪律（事务生命周期）：
 *  1. 只有最外层 command()/transaction() 开事务，service 内部只接收 tx
 *  2. 事务函数体内禁止 await 非 IDB 的 Promise（toast / fetch / setTimeout）
 *  3. 事务结束后再调用 tx.xxx 会抛 TXN_EXPIRED，便于定位
 */

import { TABLES, SCHEMA, TABLE_NAMES } from './schema.js?v=1.0.17';
import { BizError, ERR } from '../core/errors.js?v=1.0.17';

let dbPromise = null;
let dbInstance = null;

const reqP = request => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

function upgradeDb(db, oldVersion, tx) {
  for (const t of TABLES) {
    let store;
    if (!db.objectStoreNames.contains(t.name)) {
      store = db.createObjectStore(t.name, {
        keyPath: t.keyPath,
        autoIncrement: !!t.autoIncrement,
      });
    } else {
      store = tx.objectStore(t.name);
    }
    for (const idx of t.indexes || []) {
      if (!store.indexNames.contains(idx.name)) {
        store.createIndex(idx.name, idx.keyPath, { unique: !!idx.unique });
      }
    }
  }
  // 清理已从 schema 移除的遗留表（如补货建议 replenish_task）
  const keep = new Set(TABLES.map(t => t.name));
  for (const name of Array.from(db.objectStoreNames)) {
    if (!keep.has(name)) db.deleteObjectStore(name);
  }
}

export function openDb(name, version) {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    let req;
    try {
      req = indexedDB.open(name, version);
    } catch (e) {
      reject(e);
      return;
    }
    req.onupgradeneeded = ev => {
      console.info(`[idb] 升级数据库 ${name} v${ev.oldVersion} → v${ev.newVersion}`);
      upgradeDb(req.result, ev.oldVersion, req.transaction);
    };
    req.onsuccess = () => {
      dbInstance = req.result;
      dbInstance.onversionchange = () => {
        dbInstance.close();
        dbPromise = null;
        console.warn('[idb] 数据库版本变更，连接已关闭');
      };
      resolve(dbInstance);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => console.warn('[idb] 数据库被其它标签页占用，请关闭其它页面');
  });
  return dbPromise;
}

/* ============================ 事务上下文 ============================ */
export class Tx {
  constructor(tx, label) {
    this.tx = tx;
    this.label = label || 'tx';
    this.closed = false;
  }

  _os(name) {
    if (this.closed) {
      throw new BizError(ERR.TXN_EXPIRED, `事务已结束，不能再操作 ${name}（可能在某处 await 了非数据库操作）`);
    }
    if (!SCHEMA[name]) {
      throw new BizError(ERR.NOT_FOUND, `未定义的数据表：${name}`);
    }
    return this.tx.objectStore(name);
  }

  get(name, key) {
    return reqP(this._os(name).get(key));
  }

  getAll(name) {
    return reqP(this._os(name).getAll());
  }

  getByIndex(name, index, query) {
    const os = this._os(name);
    if (!os.indexNames.contains(index)) {
      throw new BizError(ERR.NOT_FOUND, `表 ${name} 没有索引 ${index}`);
    }
    return reqP(os.index(index).getAll(query));
  }

  count(name) {
    return reqP(this._os(name).count());
  }

  put(name, row) {
    return reqP(this._os(name).put(row));
  }

  add(name, row) {
    return reqP(this._os(name).add(row));
  }

  del(name, key) {
    return reqP(this._os(name).delete(key));
  }

  /** 事务内查询（小数据量，内存过滤） */
  async query(name, spec = {}) {
    let rows = await this.getAll(name);
    rows = applySpec(rows, spec);
    return spec.fields ? project(rows, spec.fields) : rows;
  }

  /** 事务内条件删除 */
  async removeWhere(name, spec = {}) {
    const rows = await this.query(name, spec);
    for (const r of rows) {
      await this.del(name, realKey(name, r));
    }
    return rows.length;
  }
}

/** 取真实主键值（复合主键时返回数组） */
export function realKey(tableName, row) {
  const kp = SCHEMA[tableName].keyPath;
  return Array.isArray(kp) ? kp.map(k => row[k]) : row[kp];
}

/* ============================ 查询规格 ============================ */

function looseEq(a, b) {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined) return false;
  if (typeof a === 'number' || typeof b === 'number') {
    const na = Number(a), nb = Number(b);
    if (Number.isFinite(na) && Number.isFinite(nb)) return na === nb;
  }
  return String(a) === String(b);
}

function matchCond(value, cond) {
  if (cond === null || cond === undefined) return true;
  if (typeof cond !== 'object' || Array.isArray(cond)) return looseEq(value, cond);
  if ('in' in cond) return (cond.in || []).some(v => looseEq(value, v));
  if ('nin' in cond) return !(cond.nin || []).some(v => looseEq(value, v));
  if ('ne' in cond) return !looseEq(value, cond.ne);
  if ('gte' in cond && !(value >= cond.gte)) return false;
  if ('gt' in cond && !(value > cond.gt)) return false;
  if ('lte' in cond && !(value <= cond.lte)) return false;
  if ('lt' in cond && !(value < cond.lt)) return false;
  if ('like' in cond) {
    const s = String(value ?? '').toLowerCase();
    return s.includes(String(cond.like).toLowerCase());
  }
  if ('startsWith' in cond) {
    return String(value ?? '').toLowerCase().startsWith(String(cond.startsWith).toLowerCase());
  }
  return true;
}

function matchWhere(row, where) {
  if (!where) return true;
  for (const [k, cond] of Object.entries(where)) {
    if (cond === undefined) continue;
    if (k === '$or') {
      if (!(cond || []).some(sub => matchWhere(row, sub))) return false;
      continue;
    }
    if (k === '$and') {
      if (!(cond || []).every(sub => matchWhere(row, sub))) return false;
      continue;
    }
    if (!matchCond(row[k], cond)) return false;
  }
  return true;
}

export function applySpec(rows, spec = {}) {
  let out = rows;
  if (spec.where) out = out.filter(r => matchWhere(r, spec.where));
  if (spec.orderBy && spec.orderBy.length) {
    const arr = Array.isArray(spec.orderBy) ? spec.orderBy : [spec.orderBy];
    out = [...out].sort((a, b) => {
      for (const o of arr) {
        const { field, dir = 'asc' } = o;
        const va = a[field], vb = b[field];
        if (va === vb) continue;
        if (va === null || va === undefined) return 1;
        if (vb === null || vb === undefined) return -1;
        const sign = dir === 'desc' ? -1 : 1;
        if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * sign;
        return String(va).localeCompare(String(vb), 'zh-CN') * sign;
      }
      return 0;
    });
  }
  const total = out.length;
  if (spec.offset) out = out.slice(spec.offset);
  if (spec.limit !== undefined && spec.limit !== null) out = out.slice(0, spec.limit);
  if (spec.fields) out = project(out, spec.fields);
  out.total = total;
  return out;
}

function project(rows, fields) {
  return rows.map(r => {
    const o = {};
    for (const f of fields) o[f] = r[f];
    return o;
  });
}

/** 尝试用索引缩小扫描范围 */
function pickIndex(tableName, where) {
  const t = SCHEMA[tableName];
  if (!t || !where) return null;
  const keys = Object.keys(where).filter(k => !k.startsWith('$'));
  // 优先复合索引全等
  for (const idx of t.indexes || []) {
    if (!Array.isArray(idx.keyPath)) continue;
    if (idx.keyPath.every(k => keys.includes(k) && isScalar(where[k]))) {
      return { index: idx.name, query: idx.keyPath.map(k => where[k]) };
    }
  }
  for (const idx of t.indexes || []) {
    if (Array.isArray(idx.keyPath)) continue;
    const f = idx.keyPath;
    if (!keys.includes(f)) continue;
    const cond = where[f];
    if (isScalar(cond)) return { index: idx.name, query: cond };
    if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
      const { gte, gt, lte, lt } = cond;
      const hasLower = gte !== undefined || gt !== undefined;
      const hasUpper = lte !== undefined || lt !== undefined;
      if ((hasLower || hasUpper) && (gte === undefined || gt === undefined)
        && (lte === undefined || lt === undefined)) {
        try {
          if (hasLower && hasUpper) {
            return { index: idx.name, query: IDBKeyRange.bound(gte ?? lt, lt ?? lte, gte === undefined, lt === undefined) };
          }
          if (hasLower) return { index: idx.name, query: IDBKeyRange.lowerBound(gte ?? gt, gte === undefined) };
          return { index: idx.name, query: IDBKeyRange.upperBound(lte ?? lt, lt === undefined) };
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

const isScalar = v => v === null || ['string', 'number', 'boolean'].includes(typeof v);

/* ============================ 适配器 ============================ */
export function createIdbAdapter({ name, version }) {
  const withDb = async () => {
    if (!dbInstance) await openDb(name, version);
    return dbInstance;
  };

  /** 开一个事务并执行；fn 抛错则整体回滚 */
  async function runTransaction(tables, mode, fn, label) {
    const db = await withDb();
    const names = tables && tables.length ? tables : TABLE_NAMES;
    const idbTx = db.transaction(names, mode);
    const ctx = new Tx(idbTx, label);
    const done = new Promise((resolve, reject) => {
      idbTx.oncomplete = () => resolve(true);
      idbTx.onerror = () => reject(idbTx.error);
      idbTx.onabort = () => reject(idbTx.error || new BizError('ABORTED', '操作已回滚'));
    });
    let result;
    try {
      result = await fn(ctx);
    } catch (e) {
      ctx.closed = true;
      // 主动回滚：done 永远不会被 await，先吞掉它，否则会冒出一条未处理的 rejection
      done.catch(() => {});
      try { idbTx.abort(); } catch { /* 已结束 */ }
      throw e;
    }
    ctx.closed = true;
    await done;
    return result;
  }

  const adapter = {
    async init() {
      await withDb();
      return true;
    },

    transaction(tables, mode, fn, label) {
      return runTransaction(tables, mode, fn, label);
    },

    /** 全表读写事务：业务命令专用 */
    transactionAll(fn, label) {
      return runTransaction(null, 'readwrite', fn, label);
    },

    async get(table, key) {
      const db = await withDb();
      const tx = db.transaction([table], 'readonly');
      return reqP(tx.objectStore(table).get(key));
    },

    async getMany(table, keys) {
      const db = await withDb();
      const tx = db.transaction([table], 'readonly');
      const os = tx.objectStore(table);
      const out = [];
      for (const k of keys) {
        const v = await reqP(os.get(k));
        if (v !== undefined) out.push(v);
      }
      return out;
    },

    async all(table, spec = {}) {
      const db = await withDb();
      const plan = pickIndex(table, spec.where);
      let rows;
      if (plan) {
        const tx = db.transaction([table], 'readonly');
        rows = await reqP(tx.objectStore(table).index(plan.index).getAll(plan.query));
      } else {
        const tx = db.transaction([table], 'readonly');
        rows = await reqP(tx.objectStore(table).getAll());
      }
      return applySpec(rows, spec);
    },

    async query(table, spec = {}) {
      const rows = await adapter.all(table, spec);
      return { rows, total: rows.total ?? rows.length };
    },

    async count(table, spec = {}) {
      if (!spec.where) {
        const db = await withDb();
        const tx = db.transaction([table], 'readonly');
        return reqP(tx.objectStore(table).count());
      }
      const rows = await adapter.all(table, { where: spec.where });
      return rows.length;
    },

    async insert(table, row) {
      const db = await withDb();
      const tx = db.transaction([table], 'readwrite');
      await reqP(tx.objectStore(table).add(row));
      return row;
    },

    async insertMany(table, rows, chunk = 500) {
      const db = await withDb();
      for (let i = 0; i < rows.length; i += chunk) {
        const slice = rows.slice(i, i + chunk);
        const tx = db.transaction([table], 'readwrite');
        const os = tx.objectStore(table);
        for (const r of slice) os.put(r);
        await new Promise((res, rej) => {
          tx.oncomplete = () => res(true);
          tx.onerror = () => rej(tx.error);
          tx.onabort = () => rej(tx.error);
        });
      }
      return rows.length;
    },

    async update(table, key, patch) {
      const db = await withDb();
      const tx = db.transaction([table], 'readwrite');
      const os = tx.objectStore(table);
      const cur = await reqP(os.get(key));
      if (!cur) return null;
      const next = { ...cur, ...patch };
      await reqP(os.put(next));
      return next;
    },

    async upsert(table, row) {
      const db = await withDb();
      const tx = db.transaction([table], 'readwrite');
      await reqP(tx.objectStore(table).put(row));
      return row;
    },

    async remove(table, key) {
      const db = await withDb();
      const tx = db.transaction([table], 'readwrite');
      await reqP(tx.objectStore(table).delete(key));
      return true;
    },

    async removeWhere(table, spec) {
      const rows = await adapter.all(table, { where: spec.where });
      if (!rows.length) return 0;
      const db = await withDb();
      const tx = db.transaction([table], 'readwrite');
      const os = tx.objectStore(table);
      for (const r of rows) os.delete(realKey(table, r));
      await new Promise((res, rej) => {
        tx.oncomplete = () => res(true);
        tx.onerror = () => rej(tx.error);
        tx.onabort = () => rej(tx.error);
      });
      return rows.length;
    },

    async clear(tables) {
      const db = await withDb();
      const list = tables && tables.length ? tables : TABLE_NAMES;
      const tx = db.transaction(list, 'readwrite');
      for (const t of list) tx.objectStore(t).clear();
      await new Promise((res, rej) => {
        tx.oncomplete = () => res(true);
        tx.onerror = () => rej(tx.error);
        tx.onabort = () => rej(tx.error);
      });
    },

    async stats() {
      const db = await withDb();
      const out = [];
      for (const t of TABLES) {
        const tx = db.transaction([t.name], 'readonly');
        const n = await reqP(tx.objectStore(t.name).count());
        out.push({ table: t.name, cn: t.cn, rows: n });
      }
      return out;
    },

    async exportAll() {
      const dump = { _meta: { exportedAt: new Date().toISOString(), version, tables: TABLE_NAMES.length }, data: {} };
      const db = await withDb();
      for (const t of TABLES) {
        const tx = db.transaction([t.name], 'readonly');
        dump.data[t.name] = await reqP(tx.objectStore(t.name).getAll());
      }
      return dump;
    },

    async importAll(dump, { mode = 'replace' } = {}) {
      const db = await withDb();
      const stats = {};
      const list = TABLE_NAMES;
      if (mode === 'replace') {
        const tx = db.transaction(list, 'readwrite');
        for (const t of list) tx.objectStore(t).clear();
        await new Promise((res, rej) => {
          tx.oncomplete = () => res(true);
          tx.onerror = () => rej(tx.error);
          tx.onabort = () => rej(tx.error);
        });
      }
      for (const t of list) {
        const rows = (dump.data && dump.data[t]) || [];
        if (!rows.length) { stats[t] = 0; continue; }
        const tx = db.transaction([t], 'readwrite');
        const os = tx.objectStore(t);
        for (const r of rows) os.put(r);
        await new Promise((res, rej) => {
          tx.oncomplete = () => res(true);
          tx.onerror = () => rej(tx.error);
          tx.onabort = () => rej(tx.error);
        });
        stats[t] = rows.length;
      }
      return stats;
    },

    async close() {
      if (dbInstance) {
        dbInstance.close();
        dbInstance = null;
        dbPromise = null;
      }
    },

    get raw() { return dbInstance; },
  };

  return adapter;
}
