/**
 * server.js — 3C 成品仓 WMS 后端服务（零依赖，Node 18+）
 *
 * 职责：
 *   1. 静态托管前端（index.html / js / css / assets）
 *   2. 提供多人共享数据的同步接口（操作日志 + 增量下发）
 *
 * 设计取舍（与前端 datastore 的分层配合）：
 *   - 业务命令仍在浏览器执行（38 个 command 不搬到服务端），服务端只做"权威副本"
 *   - 客户端把每次写操作（put / del / clear）记成 op，批量推送到 POST /api/ops
 *   - 其他客户端按 version 增量拉取 GET /api/ops?since=N，应用到本地 IndexedDB
 *   - 冲突策略：按行 last-write-wins（同一行被两人同时改，后到的覆盖先到的）
 *   - 服务端重启后 epoch +1，旧客户端收到 reset → 全量快照重载
 *
 * 启动：node server.js  （端口取 PORT 环境变量，默认 8080）
 * 数据：data/state.json（首次写入时自动创建，已在静态托管中被拦截，外部无法下载）
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const MAX_BODY = 48 * 1024 * 1024;

/* ============================ 状态 ============================ */

/** tables: { 表名: Map(键字符串 → 行对象) } */
let tables = new Map();
/** 版本号：每应用一批操作 +1 */
let version = 0;
/** 代次：每次进程启动 +1，用于识别"服务端重启过" */
let epoch = 1;
/** 操作日志：{ v, c: clientId, ops: [...] }[] */
const log = [];

function tableOf(name) {
  let m = tables.get(name);
  if (!m) {
    m = new Map();
    tables.set(name, m);
  }
  return m;
}

const keyStr = k => (Array.isArray(k) ? JSON.stringify(k) : String(k));

function loadState() {
  if (!fs.existsSync(STATE_FILE)) {
    console.log('[wms] 新建云端数据文件：%s', STATE_FILE);
    return;
  }
  try {
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    const obj = JSON.parse(raw);
    version = Number(obj.version || 0);
    epoch = Number(obj.epoch || 0) + 1; // 重启即换 epoch
    let rows = 0;
    for (const [name, list] of Object.entries(obj.tables || {})) {
      const m = new Map();
      for (const item of list) m.set(keyStr(item.k), item.v);
      tables.set(name, m);
      rows += m.size;
    }
    console.log('[wms] 载入云端数据：version=%d，%d 张表，%d 行', version, tables.size, rows);
  } catch (e) {
    console.error('[wms] 数据文件损坏，已备份并重新开始：', e.message);
    try { fs.renameSync(STATE_FILE, `${STATE_FILE}.broken-${Date.now()}`); } catch { /* ignore */ }
  }
}

let persistTimer = null;
let persistPending = false;

function schedulePersist() {
  persistPending = true;
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistNow();
  }, 500);
}

function persistNow() {
  if (!persistPending) return;
  persistPending = false;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const out = { version, epoch, savedAt: new Date().toISOString(), tables: {} };
    for (const [name, m] of tables) {
      out.tables[name] = Array.from(m, ([k, v]) => ({ k: tryParseKey(k), v }));
    }
    const tmp = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(out), 'utf8');
    fs.renameSync(tmp, STATE_FILE);
  } catch (e) {
    console.error('[wms] 持久化失败：', e.message);
  }
}

const tryParseKey = k => {
  if (typeof k !== 'string') return k;
  if (k.startsWith('[') && k.endsWith(']')) {
    try { return JSON.parse(k); } catch { return k; }
  }
  return k;
};

/* ============================ 操作应用 ============================ */

function applyOp(op) {
  if (!op || typeof op.t !== 'string' || !op.t) return false;
  const m = tableOf(op.t);
  if (op.clear) {
    m.clear();
    return true;
  }
  if (op.d) {
    m.delete(keyStr(op.k));
    return true;
  }
  if (op.v !== undefined) {
    m.set(keyStr(op.k), op.v);
    return true;
  }
  return false;
}

function applyBatch(clientId, ops) {
  if (!Array.isArray(ops) || !ops.length) return 0;
  let n = 0;
  for (const op of ops) {
    if (applyOp(op)) n += 1;
  }
  if (!n) return 0;
  version += 1;
  log.push({ v: version, c: clientId || 'anon', ops });
  // 日志过长时压缩：保留状态文件作为唯一真相，清空日志并换 epoch，
  // 让在线客户端全量重载一次（演示规模下极少触发）
  if (log.length > 4000) {
    console.log('[wms] 操作日志超过 4000 批，压缩并换 epoch=%d', epoch + 1);
    epoch += 1;
    log.length = 0;
    version += 1;
    log.push({ v: version, c: 'system', ops: [] });
  }
  schedulePersist();
  return n;
}

/* ============================ HTTP 工具 ============================ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) {
        reject(new Error('BODY_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(new Error('BAD_JSON'));
      }
    });
    req.on('error', reject);
  });
}

const BLOCKED_TOP = ['data', 'dev', 'node_modules', '.git', '.workbuddy', '.build'];

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const seg = rel.split('/').filter(Boolean);
  // 只拦截顶层目录（注意不能误伤 /js/data/*、/js/dev* 这类业务代码路径）
  if (!seg.length || BLOCKED_TOP.includes(seg[0]) || seg[0] === 'server.js'
    || seg.some(s => s.startsWith('.'))) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('403 Forbidden');
    return;
  }
  const file = path.join(ROOT, rel);
  if (!file.startsWith(ROOT + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('403 Forbidden');
    return;
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag });
      res.end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': st.size,
      ETag: etag,
      // 开发调试期不缓存 HTML，静态资源短缓存（改样式后 Ctrl+F5 也不会看到旧版）
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=60',
    });
    fs.createReadStream(file).pipe(res);
  });
}

/* ============================ 接口 ============================ */

function rowCount() {
  let n = 0;
  for (const m of tables.values()) n += m.size;
  return n;
}

function snapshot() {
  const out = {};
  for (const [name, m] of tables) {
    if (!m.size) continue;
    out[name] = Array.from(m, ([k, v]) => ({ k: tryParseKey(k), v }));
  }
  return out;
}

async function handleApi(req, res, pathname, query) {
  // GET /api/health
  if (pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      service: 'wms-sync',
      version,
      epoch,
      tables: tables.size,
      rows: rowCount(),
      serverTime: new Date().toISOString(),
    });
  }

  // GET /api/snapshot —— 全量快照
  if (pathname === '/api/snapshot') {
    return sendJson(res, 200, { version, epoch, tables: snapshot() });
  }

  // GET /api/ops?since=N&epoch=E&c=clientId —— 增量下发
  if (pathname === '/api/ops' && req.method === 'GET') {
    const since = Number(query.get('since') || 0);
    const clientEpoch = Number(query.get('epoch') || 0);
    const exclude = query.get('c') || '';
    if (clientEpoch !== epoch) {
      return sendJson(res, 200, { reset: true, version, epoch });
    }
    const ops = [];
    for (const entry of log) {
      if (entry.v <= since) continue;
      if (entry.c === exclude) continue;
      for (const op of entry.ops) ops.push(op);
    }
    return sendJson(res, 200, { version, epoch, ops });
  }

  // POST /api/ops —— 接收一批写操作
  if (pathname === '/api/ops' && req.method === 'POST') {
    const body = await readBody(req);
    const clientEpoch = Number(body.epoch || 0);
    if (clientEpoch && clientEpoch !== epoch) {
      return sendJson(res, 409, { needReset: true, version, epoch });
    }
    const n = applyBatch(body.c || 'anon', body.ops || []);
    return sendJson(res, 200, { ok: true, applied: n, version, epoch });
  }

  // POST /api/bootstrap —— 首次初始化：仅当云端为空时接受全量数据
  if (pathname === '/api/bootstrap' && req.method === 'POST') {
    const body = await readBody(req);
    if (rowCount() > 0) {
      return sendJson(res, 409, { ok: false, reason: 'ALREADY_INITIALIZED', version, epoch });
    }
    let n = 0;
    for (const [name, list] of Object.entries(body.tables || {})) {
      const m = tableOf(name);
      for (const item of list) {
        m.set(keyStr(item.k), item.v);
        n += 1;
      }
    }
    version += 1;
    schedulePersist();
    console.log('[wms] 云端初始化完成：%d 行，version=%d', n, version);
    return sendJson(res, 200, { ok: true, rows: n, version, epoch });
  }

  return sendJson(res, 404, { ok: false, error: 'NO_SUCH_API' });
}

/* ============================ 服务器 ============================ */

loadState();

const server = http.createServer((req, res) => {
  let parsed;
  try {
    parsed = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  const { pathname, searchParams } = parsed;

  if (pathname.startsWith('/api/')) {
    handleApi(req, res, pathname, searchParams).catch(err => {
      const msg = String(err && err.message || err);
      if (msg === 'BODY_TOO_LARGE') return sendJson(res, 413, { ok: false, error: msg });
      if (msg === 'BAD_JSON') return sendJson(res, 400, { ok: false, error: msg });
      console.error('[wms] 接口异常 %s: %s', pathname, msg);
      sendJson(res, 500, { ok: false, error: msg });
    });
    return;
  }

  serveStatic(req, res, pathname);
});

server.listen(PORT, HOST, () => {
  const shown = HOST === '0.0.0.0' ? 'localhost' : HOST;
  console.log('');
  console.log('  ┌─────────────────────────────────────────────┐');
  console.log('  │  3C 成品仓 WMS · 云端共享模式已启动         │');
  console.log('  └─────────────────────────────────────────────┘');
  console.log('  本机访问：http://%s:%d', shown, PORT);
  console.log('  云端数据：version=%d，%d 张表，%d 行', version, tables.size, rowCount());
  console.log('  数据文件：%s', STATE_FILE);
  console.log('  局域网其他人访问：http://<你的电脑IP>:%d', PORT);
  console.log('  停止服务：Ctrl + C（数据已落盘，重启不丢）');
  console.log('');
});

function shutdown(sig) {
  console.log('\n[wms] 收到 %s，保存数据后退出…', sig);
  persistNow();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', e => {
  console.error('[wms] 未捕获异常：', e);
  persistNow();
});
