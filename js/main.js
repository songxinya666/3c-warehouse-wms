/**
 * main.js — 应用引导
 * 协议自检（另见 index.html 内联脚本）→ 初始化数据库 → 首次基础数据 → 恢复会话 → 启动路由
 */

import { APP } from './core/config.js?v=1.0.17';
import { store } from './core/store.js?v=1.0.17';
import { db, sync, cloud, command } from './data/datastore.js?v=1.0.17';
import { ensureBootstrap } from './services/seedService.js?v=1.0.17';
import { restoreSession } from './services/authService.js?v=1.0.17';
/* 业务命令注册（side-effect import）：页面只调用 command(name)，由这里统一保证命令已就绪 */
import './services/inboundService.js?v=1.0.17';
import './services/outboundService.js?v=1.0.17';
import './services/inventoryOpsService.js?v=1.0.17';
import './services/exceptionCommands.js?v=1.0.17';
import './services/returnService.js?v=1.0.17';
import './services/alertService.js?v=1.0.17';
import './services/systemService.js?v=1.0.17';
import { initShell, renderMenu, updateUserChip, setTodoCounts } from './ui/shell.js?v=1.0.17';
import { startRouter, setStatus, refresh as refreshRoute } from './core/router.js?v=1.0.17';
import { refreshTodos } from './services/statsService.js?v=1.0.17';
import { on } from './core/eventBus.js?v=1.0.17';
import { debounce } from './core/utils.js?v=1.0.17';
import { toast } from './ui/components/toast.js?v=1.0.17';

/* ============================ 云端同步状态展示 ============================ */

function renderSyncBadge() {
  const el = document.getElementById('sb-sync');
  if (!el) return;
  // 云端（WorkBuddy 云服务）优先级：LAN 同步在线时显示 LAN 状态，否则显示云端快照状态
  const c = cloud.status();
  if (!sync.status().online && c.active) {
    if (c.busy) {
      el.textContent = '云同步中…';
      el.className = 'statusbar__sync is-busy';
      el.title = '正在与 WorkBuddy 云服务同步整库快照';
    } else {
      el.textContent = `云同步 v${c.version}`;
      el.className = 'statusbar__sync is-online';
      el.title = '数据已保存到 WorkBuddy 云服务；换设备打开同一链接即可继续使用'
        + (c.error ? `（最近一次异常：${c.error}）` : '');
    }
    return;
  }
  const s = sync.status();
  if (!s.enabled) {
    el.textContent = '本地模式';
    el.className = 'statusbar__sync';
    el.title = '当前未连接后端服务，数据只保存在这台电脑的浏览器里';
    return;
  }
  if (!s.online) {
    el.textContent = s.pending ? `离线 · 待同步 ${s.pending}` : '离线';
    el.className = 'statusbar__sync is-offline';
    el.title = `连不上后端服务${s.error ? `（${s.error}）` : ''}，正在重试；本地操作不受影响`;
    return;
  }
  if (s.pending) {
    el.textContent = `同步中 · ${s.pending}`;
    el.className = 'statusbar__sync is-busy';
    el.title = '正在把本地改动推送到云端';
    return;
  }
  el.textContent = `云端已同步 v${s.version}`;
  el.className = 'statusbar__sync is-online';
  el.title = '所有人共享同一份数据；其他人在别的电脑上看到的也是这份';
}

/* ============================ 启动 ============================ */

const boot = async () => {
  // file:// 拦截只针对开发版（存在外链 module script 时浏览器才会拦模块加载）。
  // 单文件离线版（dev/build-standalone.js 产物）所有代码已内联，file:// 下可直接启动。
  if (location.protocol === 'file:' && document.querySelector('script[type="module"]')) {
    document.getElementById('boot-guide').hidden = false;
    return;
  }

  try {
    setStatus?.('初始化数据…', 'busy');
    await db.init();
    // 云端有数据就以云端为准（先拉全量快照），再走基础档案检查（已存在则跳过）
    await sync.init();
    // WorkBuddy 云服务对账：云端快照版本更新时自动拉取覆盖本地
    await cloud.init();
    await ensureBootstrap();
    await sync.afterBootstrap();
    await cloud.afterBootstrap();
    await restoreSession();

    initShell();
    renderMenu();
    updateUserChip();

    await startRouter();

    // 待办计数
    refreshTodos().then(setTodoCounts);
    const bumpTodos = debounce(() => refreshTodos().then(setTodoCounts), 500);
    on('doc:changed', bumpTodos);
    on('exception:closed', bumpTodos);
    on('inventory:changed', bumpTodos);

    // 云端同步：状态栏指示 + 他人更新后刷新当前页
    sync.subscribe(renderSyncBadge);
    cloud.subscribe(renderSyncBadge);
    let refreshQueued = false;
    const handleRemote = count => {
      const modalOpen = (document.getElementById('modal-root')?.childElementCount || 0) > 0;
      if (count < 0) {
        toast('已从云端重新载入全部数据', 'info');
        refreshRoute();
        return;
      }
      if (modalOpen) {
        refreshQueued = true;
        toast('其他人更新了数据，关闭弹窗后自动刷新', 'info');
        return;
      }
      refreshRoute();
      if (refreshQueued) refreshQueued = false;
    };
    sync.onRemote(handleRemote);
    cloud.onRemote(handleRemote);
    // 弹窗关闭后再补一次刷新（避免打断正在填的表单）
    const modalRoot = document.getElementById('modal-root');
    if (modalRoot) {
      new MutationObserver(() => {
        if (refreshQueued && modalRoot.childElementCount === 0) {
          refreshQueued = false;
          refreshRoute();
        }
      }).observe(modalRoot, { childList: true });
    }
    // 单文件离线版没有后端，这里直接显示"本地模式"
    sync.flush().catch(() => {});
    window.__WMS_SYNC__ = sync;
    window.__WMS_CLOUD__ = cloud;
    if (APP.devMode) {
      // 调试入口：控制台可直接查数据 / 跑命令，便于排查同步与业务问题
      window.__WMS_DB__ = db;
      window.__WMS_CMD__ = command;
    }

    // 版本信息
    const ver = document.getElementById('sb-version');
    if (ver) ver.textContent = `数据版本 v${store.get('dataVersion')} · ${APP.seedVersion}`;

    if (APP.devMode) {
      const s = sync.status();
      console.info(
        `%c WMS ${APP.version} %c 3C 成品仓仓储仿真系统已就绪\n` +
        `运行方式：原生 ES Modules + IndexedDB${s.enabled ? (s.online ? ' + 云端共享同步' : '（后端未连接，本地模式）') : '（本地模式）'}\n` +
        `数据删除：控制台执行 localStorage.clear(); indexedDB.deleteDatabase('wms_db'); location.reload()`,
        'background:#1d63c9;color:#fff;padding:2px 6px;border-radius:3px',
        'color:#5b6779',
      );
    }
  } catch (e) {
    console.error('[main] 启动失败', e);
    const root = document.getElementById('page-root');
    if (root) {
      root.innerHTML = `
        <div class="forbidden">
          <div class="forbidden__code">!</div>
          <div class="forbidden__title">系统启动失败</div>
          <div class="forbidden__desc" style="font-family:var(--font-mono);font-size:12px">
            ${String(e && e.message || e).replace(/[<>]/g, '')}
          </div>
          <div class="forbidden__desc">若浏览器处于隐私模式、或禁用了 IndexedDB，请换普通窗口重试。</div>
        </div>`;
    }
  }
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}

window.addEventListener('error', e => {
  console.error('[window error]', e.error || e.message);
});
window.addEventListener('unhandledrejection', e => {
  console.error('[unhandled rejection]', e.reason);
});
