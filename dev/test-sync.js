/**
 * dev/test-sync.js — 多人共享数据端到端验证
 *
 * 场景：
 *   1. A 首次进入 → 基础档案 + 一键生成演示数据
 *   2. B 全新浏览器（无本地数据）打开同一地址 → 不点生成也能看到同一份数据
 *   3. A 修改一条库位备注 → B 在 3 秒轮询内自动收到并显示
 *
 * 运行：node dev/test-sync.js   （需先 node server.js，端口默认 8090）
 */

const path = require('path');
const PW = 'C:/Users/song/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules';
const { chromium } = require(path.join(PW, 'playwright'));

const BASE = process.env.WMS_BASE || 'http://127.0.0.1:8090/';
const API = BASE.replace(/\/$/, '') + '/api';
const SHOT = 'C:/Users/song/Desktop/WMS/.build/';

const health = () => fetch(`${API}/health`).then(r => r.json());

const TABLES = ['sku', 'location', 'inventory_lot', 'asn', 'sales_order'];

async function snapshot(page) {
  return page.evaluate(async tables => {
    const out = {};
    for (const t of tables) out[t] = await window.__WMS_DB__.count(t);
    out.sync = window.__WMS_SYNC__.status();
    return out;
  }, TABLES);
}

async function login(page) {
  await page.waitForSelector('.role-pick__item', { timeout: 40000 });
  await page.locator('.role-pick__item').first().click();
  await page.getByRole('button', { name: '进入系统' }).click();
  await page.waitForTimeout(1200);
}

const same = (a, b) => TABLES.every(t => a[t] === b[t]);

(async () => {
  const browser = await chromium.launch({ headless: true });
  const result = { steps: [] };
  const step = (name, ok, extra = {}) => {
    result.steps.push({ name, ok, ...extra });
    console.log(`${ok ? '✓' : '✗'} ${name}${Object.keys(extra).length ? ' ' + JSON.stringify(extra) : ''}`);
  };

  /* ---------------- A：第一个用户 ---------------- */
  const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const a = await ctxA.newPage();
  const errA = [];
  a.on('pageerror', e => errA.push('pageerror: ' + e.message));
  a.on('console', m => { if (m.type() === 'error') errA.push('console: ' + m.text()); });

  await a.goto(BASE, { waitUntil: 'domcontentloaded' });
  await login(a);

  const guideVisible = await a.locator('.empty-guide__actions .btn--primary').count();
  if (guideVisible) {
    await a.locator('.empty-guide__actions .btn--primary').click();
    await a.waitForTimeout(400);
    await a.getByRole('button', { name: '开始生成' }).click();
    await a.waitForSelector('.empty-guide', { state: 'detached', timeout: 180000 }).catch(() => {});
  }
  await a.waitForTimeout(4000);

  const a1 = await snapshot(a);
  const h1 = await health();
  step('A 生成数据后云端已持久化', h1.rows > 0, { cloudRows: h1.rows, version: h1.version, A: a1 });
  step('A 本地状态为"云端已同步"', a1.sync.online === true, { pending: a1.sync.pending });

  /* ---------------- B：第二个用户（全新浏览器） ---------------- */
  const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const b = await ctxB.newPage();
  const errB = [];
  b.on('pageerror', e => errB.push('pageerror: ' + e.message));
  b.on('console', m => { if (m.type() === 'error') errB.push('console: ' + m.text()); });

  await b.goto(BASE, { waitUntil: 'domcontentloaded' });
  await login(b);
  await b.waitForTimeout(2000);

  const b1 = await snapshot(b);
  step('B 未操作即看到与 A 相同的行数', same(a1, b1), { A: pick(a1), B: pick(b1) });

  const badge = await b.locator('#sb-sync').textContent();
  step('B 状态栏显示云端同步', /云端已同步/.test(badge || ''), { badge });
  await b.screenshot({ path: SHOT + 'sync-b.png' });

  /* ---------------- A 改一条数据 → B 自动收到 ---------------- */
  const stamp = '同步验证-' + new Date().toLocaleTimeString('zh-CN');
  const written = await a.evaluate(async remark => {
    const loc = await window.__WMS_DB__.get('location', 'A-01-1');
    await window.__WMS_DB__.upsert('location', { ...loc, remark });
    await window.__WMS_SYNC__.flush();
    return remark;
  }, stamp);

  let seen = '';
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    seen = await b.evaluate(async () => {
      const loc = await window.__WMS_DB__.get('location', 'A-01-1');
      return (loc && loc.remark) || '';
    });
    if (seen === written) break;
    await b.waitForTimeout(1000);
  }
  step('A 的修改在 B 端自动出现（无需刷新页面）', seen === written, { written, seenOnB: seen });

  /* ---------------- 反向：B 改 → A 收到 ---------------- */
  const stamp2 = '反向验证-' + new Date().toLocaleTimeString('zh-CN');
  await b.evaluate(async remark => {
    const loc = await window.__WMS_DB__.get('location', 'A-01-2');
    await window.__WMS_DB__.upsert('location', { ...loc, remark });
    await window.__WMS_SYNC__.flush();
  }, stamp2);

  let seenA = '';
  const deadline2 = Date.now() + 20000;
  while (Date.now() < deadline2) {
    seenA = await a.evaluate(async () => {
      const loc = await window.__WMS_DB__.get('location', 'A-01-2');
      return (loc && loc.remark) || '';
    });
    if (seenA === stamp2) break;
    await a.waitForTimeout(1000);
  }
  step('B 的修改在 A 端自动出现', seenA === stamp2, { written: stamp2, seenOnA: seenA });

  result.errors = { A: errA.slice(0, 5), B: errB.slice(0, 5) };
  step('两端均无 JS 报错', errA.length === 0 && errB.length === 0, result.errors);

  console.log('\n===== 汇总 =====');
  const failed = result.steps.filter(s => !s.ok);
  console.log(failed.length ? `失败 ${failed.length} 项` : '全部通过');
  await browser.close();
  process.exit(failed.length ? 1 : 0);
})();

function pick(o) {
  const out = {};
  for (const t of TABLES) out[t] = o[t];
  return out;
}
