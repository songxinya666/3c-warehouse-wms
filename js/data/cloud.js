/**
 * cloud.js — WorkBuddy 云服务接入（快照式云同步）
 *
 * 工作方式：
 *   1. SDK 走 CDN <script> 全局 WorkBuddyCloud（纯 HTML 项目，无构建步骤）
 *   2. 云端两张表：wms_snapshot（整库快照，version 递增）、wms_sync_log（上传/拉取审计）
 *   3. 启动时对账：云端版本更新 → 拉取整库快照覆盖本地；本地更新 → 由 afterBootstrap / 手动推送
 *   4. 业务命令执行后自动推送（10 秒防抖）；局域网 op-log 同步在线时云端只做手动备份，避免双通道打架
 *
 * 与 sync.js（局域网操作日志同步）的关系：
 *   - 两条通道互补：LAN 在线（node server.js）→ 增量实时同步为主，云端作备份；
 *     LAN 不在线（线上发布站 / 纯静态）→ 云端快照自动接管
 *   - 冲突策略：整库快照 last-write-wins（后上传者覆盖）
 */

import { CLOUD } from '../core/config.js?v=1.0.17';

const KEEP_SNAPSHOTS = 3;      // 云端保留最近 N 份快照
const AUTO_PUSH_DELAY = 10000; // 命令后自动推送防抖
const POLL_MS = 30000;         // 云端版本对账周期

export function createCloudSync({ base, isLanOnline }) {
  const enabled = typeof location !== 'undefined'
    && /^https?:$/.test(location.protocol)
    && typeof window !== 'undefined'
    && !!window.WorkBuddyCloud;

  let client = null;
  let active = false;          // 云端通道是否可用
  let busy = false;
  let version = 0;
  let lastPushAt = 0;
  let lastPullAt = 0;
  let lastError = '';
  let autoTimer = null;
  const listeners = new Set();

  /* ---------------------------- 状态通知 ---------------------------- */

  function status() {
    return { enabled, active, version, busy, lastPushAt, lastPullAt, error: lastError };
  }

  function notify() {
    const s = status();
    for (const fn of Array.from(listeners)) {
      try { fn(s); } catch (e) { console.error('[cloud] listener error', e); }
    }
  }

  const subscribe = fn => { listeners.add(fn); fn(status()); return () => listeners.delete(fn); };

  /* ---------------------------- 云客户端 ---------------------------- */

  function getClient() {
    if (!client) {
      client = window.WorkBuddyCloud.createWorkBuddyCloud({
        endpoint: CLOUD.endpoint,
        oauthRelayBaseUrl: CLOUD.oauthRelayBaseUrl,
        publishableKey: CLOUD.publishableKey,
      });
    }
    return client;
  }

  const unwrap = ({ data, error }) => { if (error) throw error; return data; };

  /** 云端最新快照元信息（不带 payload，查询轻量） */
  async function remoteLatest() {
    const rows = await unwrap(await getClient().database.from('wms_snapshot')
      .select('id, version, row_count, created_at')
      .order('version', { ascending: false })
      .limit(1));
    return rows && rows[0] ? rows[0] : null;
  }

  async function localVersion() {
    const row = await base.get('system_config', 'cloud_version');
    return row ? (Number(row.config_value) || 0) : 0;
  }

  async function setLocalVersion(v) {
    await base.upsert('system_config', {
      config_key: 'cloud_version',
      config_value: v,
      value_type: 'number',
      group: 'SYSTEM',
      description: '云端快照版本',
      updated_at: new Date().toISOString(),
      updated_by: 'cloud',
    });
  }

  async function logAction(action, ver, rowCount, operator) {
    try {
      await getClient().database.from('wms_sync_log')
        .insert({ action, version: ver, row_count: rowCount, operator: operator || null });
    } catch { /* 审计失败不影响主流程 */ }
  }

  /* ---------------------------- 拉取 ---------------------------- */

  async function pull(opts = {}) {
    if (!active) return { ok: false, reason: 'OFF' };
    busy = true; notify();
    try {
      const latest = await remoteLatest();
      if (!latest) return { ok: false, reason: 'EMPTY' };
      const row = await unwrap(await getClient().database.from('wms_snapshot')
        .select('payload')
        .eq('id', latest.id)
        .maybeSingle());
      const payload = row && row.payload;
      if (!payload || !Object.keys(payload).length) return { ok: false, reason: 'EMPTY' };
      await base.importAll(
        { _meta: { exportedAt: latest.created_at, source: 'workbuddy-cloud' }, data: payload },
        { mode: 'replace' },
      );
      version = latest.version;
      await setLocalVersion(version);
      lastPullAt = Date.now();
      lastError = '';
      notify();
      logAction(opts.silent ? 'auto-pull' : 'pull', version, latest.row_count, opts.operator);
      emitRemote(-1);
      return { ok: true, version, rows: latest.row_count };
    } catch (e) {
      lastError = String((e && e.message) || e);
      notify();
      return { ok: false, reason: 'ERROR', error: lastError };
    } finally {
      busy = false; notify();
    }
  }

  /* ---------------------------- 推送 ---------------------------- */

  async function push(opts = {}) {
    if (!active) return { ok: false, reason: 'OFF' };
    if (busy) return { ok: false, reason: 'BUSY' };
    busy = true; notify();
    try {
      const dump = await base.exportAll();
      let rowCount = 0;
      for (const rows of Object.values(dump.data || {})) rowCount += (rows || []).length;
      const latest = await remoteLatest();
      const localV = await localVersion();
      const nextV = Math.max(latest ? latest.version : 0, localV) + 1;
      const inserted = await unwrap(await getClient().database.from('wms_snapshot')
        .insert({
          version: nextV,
          row_count: rowCount,
          payload: dump.data || {},
          created_by: opts.operator || 'wms',
        })
        .select('id, version'));
      // 只保留最近 KEEP_SNAPSHOTS 份快照
      const keepId = inserted && inserted[0] ? inserted[0].id : null;
      if (keepId != null) {
        await getClient().database.from('wms_snapshot')
          .delete()
          .neq('id', keepId)
          .lt('version', nextV - KEEP_SNAPSHOTS + 1);
      }
      version = nextV;
      await setLocalVersion(nextV);
      lastPushAt = Date.now();
      lastError = '';
      notify();
      logAction('push', nextV, rowCount, opts.operator);
      return { ok: true, version: nextV, rows: rowCount };
    } catch (e) {
      lastError = String((e && e.message) || e);
      notify();
      return { ok: false, reason: 'ERROR', error: lastError };
    } finally {
      busy = false; notify();
    }
  }

  /* ---------------------------- 自动推送 ---------------------------- */

  /** 业务命令落库后调用（防抖自动推送；LAN 在线时跳过，避免双通道重复） */
  function markDirty() {
    if (!active) return;
    if (autoTimer) clearTimeout(autoTimer);
    autoTimer = setTimeout(() => {
      autoTimer = null;
      if (!isLanOnline || !isLanOnline()) push({ operator: 'auto' });
    }, AUTO_PUSH_DELAY);
  }

  /* ---------------------------- 远端更新事件 ---------------------------- */

  const remoteHandlers = new Set();
  function emitRemote(count) {
    for (const fn of Array.from(remoteHandlers)) {
      try { fn(count); } catch (e) { console.error('[cloud] remote handler error', e); }
    }
  }
  const onRemote = fn => { remoteHandlers.add(fn); return () => remoteHandlers.delete(fn); };

  let pollTimer = null;
  function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(async () => {
      if (busy || !active) return;
      if (isLanOnline && isLanOnline()) return; // LAN 实时同步在线时不重复对账
      try {
        const latest = await remoteLatest();
        if (latest && latest.version > version) await pull({ silent: true });
      } catch { /* 网络抖动忽略，下轮再试 */ }
    }, POLL_MS);
  }

  /* ---------------------------- 初始化 ---------------------------- */

  async function init() {
    if (!enabled) return { active: false };
    try {
      const latest = await remoteLatest();
      active = true;
      lastError = '';
      const localV = await localVersion();
      if (latest && latest.version > localV) {
        // 云端版本更新：以云端为准覆盖本地
        const r = await pull({ silent: true });
        if (!r.ok && r.reason === 'ERROR') active = false; // 云端拒绝（如跨域/凭据）→ 退回本地模式
      } else {
        version = Math.max(latest ? latest.version : 0, localV);
      }
      notify();
      startPolling();
      return { active, version };
    } catch (e) {
      lastError = String((e && e.message) || e);
      notify();
      return { active: false, error: lastError };
    }
  }

  /** 基础档案就绪后调用：云端还没有快照时，把本地数据推上去成为公共数据 */
  async function afterBootstrap() {
    if (!active) return;
    try {
      const latest = await remoteLatest();
      if (!latest) await push({ operator: 'bootstrap' });
    } catch { /* 忽略，用户可手动推送 */ }
  }

  /** 手动立即推送（数据工具页按钮） */
  async function syncNow(operator) {
    if (!active) return { ok: false, reason: 'OFF' };
    return push({ operator: operator || 'manual' });
  }

  return {
    init,
    afterBootstrap,
    pull,
    push,
    syncNow,
    markDirty,
    status,
    subscribe,
    onRemote,
    get active() { return active; },
  };
}
