/**
 * sync.js — 云端共享数据通道（操作日志 + 增量同步）
 *
 * 工作方式：
 *   1. 包装本地 adapter：所有写操作（put / add / del / clear）在落 IndexedDB 的同时记成一条 op
 *   2. 命令结束后批量推送到 POST /api/ops，服务端成为权威副本并分配 version
 *   3. 每 3 秒轮询 GET /api/ops?since=本地version，把别人的操作应用到本地（不触发再次记录）
 *   4. 首次进入：云端有数据就直接拉全量快照；云端为空且本地有数据就反向初始化（/api/bootstrap）
 *
 * 约束：
 *   - 只有 http/https 下启用；file:// 的单文件离线版自动跳过（纯本地模式）
 *   - 冲突策略为"按行 last-write-wins"：同一行被两人同时修改时，后到的覆盖先到的
 */

import { SCHEMA } from './schema.js?v=1.0.17';
import { realKey } from './idb-adapter.js?v=1.0.17';
import { CLOUD } from '../core/config.js?v=1.0.17';

const API = '/api';
const CLIENT_KEY = 'wms_client_id';
const POLL_MS = 3000;
const PUSH_CHUNK = 600;
const APPLY_CHUNK = 400;

const keyStr = k => (Array.isArray(k) ? JSON.stringify(k) : String(k));

function readClientId() {
  try {
    let id = localStorage.getItem(CLIENT_KEY);
    if (!id) {
      id = `c_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
      localStorage.setItem(CLIENT_KEY, id);
    }
    return id;
  } catch {
    return `c_${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function createSyncLayer(base) {
  // 线上发布站（域名即 WorkBuddy 云服务 endpoint）不会有 node 后端，跳过探测避免 404 噪音
  let lanHost = '';
  try { lanHost = CLOUD && CLOUD.endpoint ? new URL(CLOUD.endpoint).host : ''; } catch { /* ignore */ }
  const enabled = typeof location !== 'undefined'
    && /^https?:$/.test(location.protocol)
    && location.host !== lanHost;
  const clientId = enabled ? readClientId() : 'local';

  let recording = true;
  let pending = [];
  let pushing = false;
  let pollTimer = null;
  let retryTimer = null;
  let online = false;
  let version = 0;
  let epoch = 0;
  let lastSyncAt = 0;
  let lastRemoteAt = 0;
  let lastError = '';
  let bootstrapped = false;
  let started = false;
  const listeners = new Set();

  /* ---------------------------- 状态通知 ---------------------------- */

  function status() {
    return {
      enabled,
      online,
      version,
      epoch,
      pending: pending.length,
      lastSyncAt,
      lastRemoteAt,
      error: lastError,
      clientId,
    };
  }

  function notify() {
    const s = status();
    for (const fn of Array.from(listeners)) {
      try { fn(s); } catch (e) { console.error('[sync] listener error', e); }
    }
  }

  const subscribe = fn => { listeners.add(fn); fn(status()); return () => listeners.delete(fn); };

  /* ---------------------------- 记录写操作 ---------------------------- */

  function record(op) {
    if (!recording || !enabled) return;
    pending.push(op);
    scheduleFlush();
  }

  const recordPut = (t, row) => { if (row) record({ t, k: realKey(t, row), v: { ...row } }); };
  const recordDel = (t, k) => record({ t, k, d: 1 });

  let flushTimer = null;
  function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flush();
    }, 400);
  }

  /* ---------------------------- 事务代理 ---------------------------- */

  function proxyTx(tx) {
    return new Proxy(tx, {
      get(target, prop, receiver) {
        if (prop === 'put' || prop === 'add') {
          return async (name, row) => {
            const r = await target[prop](name, row);
            recordPut(name, row);
            return r;
          };
        }
        if (prop === 'del') {
          return async (name, key) => {
            const r = await target.del(name, key);
            recordDel(name, key);
            return r;
          };
        }
        const v = Reflect.get(target, prop, receiver);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
  }

  /* ---------------------------- 包装后的适配器 ---------------------------- */

  const adapter = {
    init: () => base.init(),

    transaction(tables, mode, fn, label) {
      return base.transaction(tables, mode, tx => fn(proxyTx(tx)), label);
    },

    transactionAll(fn, label) {
      return base.transactionAll(tx => fn(proxyTx(tx)), label);
    },

    get: (t, k) => base.get(t, k),
    getMany: (t, ks) => base.getMany(t, ks),
    all: (t, spec) => base.all(t, spec),
    query: (t, spec) => base.query(t, spec),
    count: (t, spec) => base.count(t, spec),
    stats: () => base.stats(),
    exportAll: () => base.exportAll(),
    close: () => base.close(),

    async insert(t, row) {
      const r = await base.insert(t, row);
      recordPut(t, row);
      return r;
    },

    async insertMany(t, rows, chunk) {
      const r = await base.insertMany(t, rows, chunk);
      for (const row of rows) recordPut(t, row);
      return r;
    },

    async update(t, k, patch) {
      const r = await base.update(t, k, patch);
      if (r) recordPut(t, r);
      return r;
    },

    async upsert(t, row) {
      const r = await base.upsert(t, row);
      recordPut(t, row);
      return r;
    },

    async remove(t, k) {
      const r = await base.remove(t, k);
      recordDel(t, k);
      return r;
    },

    async removeWhere(t, spec) {
      const rows = await base.all(t, { where: spec && spec.where });
      const r = await base.removeWhere(t, spec);
      for (const row of rows) recordDel(t, realKey(t, row));
      return r;
    },

    async clear(tables) {
      const list = tables && tables.length ? tables : Object.keys(SCHEMA);
      await base.clear(tables);
      for (const t of list) record({ t, clear: 1 });
    },

    async importAll(dump, opts) {
      const r = await base.importAll(dump, opts);
      if (!recording || !enabled) return r;
      const data = (dump && dump.data) || {};
      if (!opts || opts.mode !== 'merge') {
        for (const t of Object.keys(SCHEMA)) record({ t, clear: 1 });
      }
      for (const [t, rows] of Object.entries(data)) {
        if (!SCHEMA[t]) continue;
        for (const row of rows || []) recordPut(t, row);
      }
      return r;
    },
  };

  /* ---------------------------- 网络 ---------------------------- */

  async function api(pathname, init) {
    const res = await fetch(API + pathname, init);
    if (!res.ok && res.status !== 409) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  const postJSON = (pathname, body) => api(pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  function markOnline() {
    if (!online) {
      online = true;
      lastError = '';
      notify();
    }
  }

  function markOffline(e) {
    online = false;
    lastError = String((e && e.message) || e || 'network');
    notify();
    if (!retryTimer) {
      retryTimer = setTimeout(() => {
        retryTimer = null;
        reconnect();
      }, 8000);
    }
  }

  /* ---------------------------- 推送 ---------------------------- */

  async function flush() {
    if (!enabled || !online || pushing || !pending.length) return;
    pushing = true;
    try {
      while (pending.length) {
        const batch = pending.splice(0, PUSH_CHUNK);
        let res;
        try {
          res = await postJSON('/ops', { c: clientId, epoch, ops: batch });
        } catch (e) {
          pending.unshift(...batch);
          throw e;
        }
        if (res.needReset) {
          pending.unshift(...batch);
          await fullResync();
          break;
        }
        version = res.version;
        epoch = res.epoch;
        lastSyncAt = Date.now();
      }
      notify();
    } catch (e) {
      markOffline(e);
    } finally {
      pushing = false;
    }
  }

  /* ---------------------------- 应用他人操作 ---------------------------- */

  async function applyRemote(ops) {
    const prev = recording;
    recording = false;
    try {
      for (let i = 0; i < ops.length; i += APPLY_CHUNK) {
        const chunk = ops.slice(i, i + APPLY_CHUNK);
        await base.transactionAll(async tx => {
          for (const op of chunk) {
            if (!op || !op.t || !SCHEMA[op.t]) continue;
            if (op.clear) {
              const rows = await tx.getAll(op.t);
              for (const r of rows) await tx.del(op.t, realKey(op.t, r));
            } else if (op.d) {
              await tx.del(op.t, op.k);
            } else if (op.v !== undefined) {
              await tx.put(op.t, op.v);
            }
          }
        }, 'sync:apply');
      }
    } finally {
      recording = prev;
    }
  }

  /* ---------------------------- 拉取 ---------------------------- */

  async function pull() {
    if (!enabled || !online) return;
    const q = `?since=${version}&epoch=${epoch}&c=${encodeURIComponent(clientId)}`;
    const res = await api('/ops' + q);
    if (res.reset) {
      await fullResync();
      return;
    }
    if (Array.isArray(res.ops) && res.ops.length) {
      await applyRemote(res.ops);
      version = res.version;
      epoch = res.epoch;
      lastSyncAt = Date.now();
      lastRemoteAt = Date.now();
      notify();
      emitRemote(res.ops.length);
      return;
    }
    if (res.version !== version) {
      version = res.version;
      notify();
    }
  }

  /* ---------------------------- 全量重载 ---------------------------- */

  function dumpFromSnapshot(tables) {
    const dump = { _meta: { exportedAt: new Date().toISOString(), source: 'cloud' }, data: {} };
    for (const t of Object.keys(SCHEMA)) dump.data[t] = [];
    for (const [t, list] of Object.entries(tables || {})) {
      if (!SCHEMA[t]) continue;
      dump.data[t] = (list || []).map(item => item.v);
    }
    return dump;
  }

  async function fullResync() {
    const snap = await api('/snapshot');
    const prev = recording;
    recording = false;
    try {
      await base.importAll(dumpFromSnapshot(snap.tables), { mode: 'replace' });
    } finally {
      recording = prev;
    }
    pending = [];
    version = snap.version;
    epoch = snap.epoch;
    lastSyncAt = Date.now();
    notify();
    emitRemote(-1);
  }

  /* ---------------------------- 事件 ---------------------------- */

  const remoteHandlers = new Set();
  function emitRemote(count) {
    for (const fn of Array.from(remoteHandlers)) {
      try { fn(count); } catch (e) { console.error('[sync] remote handler error', e); }
    }
  }
  const onRemote = fn => { remoteHandlers.add(fn); return () => remoteHandlers.delete(fn); };

  /* ---------------------------- 初始化 ---------------------------- */

  async function init() {
    started = true;
    if (!enabled) {
      notify();
      return { enabled: false };
    }
    try {
      const health = await api('/health');
      online = true;
      version = health.version;
      epoch = health.epoch;
      if (health.rows > 0) {
        // 云端有数据：以云端为准，覆盖本地
        const snap = await api('/snapshot');
        const prev = recording;
        recording = false;
        try {
          await base.importAll(dumpFromSnapshot(snap.tables), { mode: 'replace' });
        } finally {
          recording = prev;
        }
        version = snap.version;
        epoch = snap.epoch;
        bootstrapped = true;
      }
      notify();
      startPolling();
      return { enabled: true, online: true, rows: health.rows };
    } catch (e) {
      markOffline(e);
      return { enabled: true, online: false, error: String(e && e.message || e) };
    }
  }

  /** 基础档案初始化后调用：云端为空时把本地数据推上去，成为公共数据 */
  async function afterBootstrap() {
    if (!enabled || !online || bootstrapped) return;
    bootstrapped = true;
    try {
      const prev = recording;
      recording = false;
      const dump = await base.exportAll();
      recording = prev;
      const tables = {};
      for (const [t, rows] of Object.entries(dump.data || {})) {
        if (!rows.length) continue;
        tables[t] = rows.map(v => ({ k: realKey(t, v), v }));
      }
      const res = await postJSON('/bootstrap', { tables });
      if (res.ok) {
        version = res.version;
        epoch = res.epoch;
        lastSyncAt = Date.now();
        console.info('[sync] 已把本地数据初始化为云端共享数据：%d 行', res.rows);
      } else {
        await fullResync();
      }
      notify();
    } catch (e) {
      markOffline(e);
    }
  }

  function startPolling() {
    if (pollTimer || !enabled) return;
    pollTimer = setInterval(async () => {
      if (pushing) return;
      try {
        await flush();
        await pull();
        markOnline();
      } catch (e) {
        markOffline(e);
      }
    }, POLL_MS);
  }

  async function reconnect() {
    if (!enabled) return;
    try {
      const health = await api('/health');
      if (health.epoch !== epoch && started) {
        epoch = health.epoch;
        await fullResync();
      }
      markOnline();
      startPolling();
      await flush();
      await pull();
    } catch (e) {
      markOffline(e);
    }
  }

  /** 手动立即同步（数据工具页「立即同步」按钮） */
  async function syncNow() {
    if (!enabled) return { ok: false, reason: 'LOCAL_ONLY' };
    if (!online) await reconnect();
    await flush();
    await pull();
    return { ok: online, version };
  }

  return {
    adapter,
    init,
    afterBootstrap,
    syncNow,
    flush,
    pull,
    status,
    subscribe,
    onRemote,
    get online() { return online; },
  };
}
