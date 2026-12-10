/* verify-standalone.js — 用真实 Chromium 验证 file:// 打开单文件 WMS
 * 用法：node dev/verify-standalone.js
 */
const path = require('path');
const fs = require('fs');

const PLAYWRIGHT_DIR = 'C:/Users/song/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules';
const { chromium } = require(path.join(PLAYWRIGHT_DIR, 'playwright'));

const FILE = 'file:///C:/Users/song/Desktop/WMS/WMS-%E5%8F%8C%E5%87%BB%E6%89%93%E5%BC%80.html';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();

  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  const out = { steps: [] };
  const t0 = Date.now();

  await page.goto(FILE, { waitUntil: 'domcontentloaded' });
  out.steps.push('goto ok');

  // 等登录页（ensureBootstrap 完成后才会渲染）
  try {
    await page.waitForSelector('.role-pick__item', { timeout: 30000 });
    out.loginWaitMs = Date.now() - t0;
    out.roleCards = await page.locator('.role-pick__item').count();
  } catch (e) {
    out.fatal = '登录页未出现: ' + e.message.split('\n')[0];
    out.bodyText = (await page.textContent('body')).replace(/\s+/g, ' ').slice(0, 200);
    await page.screenshot({ path: 'C:/Users/song/Desktop/WMS/.build/sa-fail.png' });
    console.log(JSON.stringify(out, null, 1));
    await browser.close();
    process.exit(1);
  }

  // 登录第一个账号
  await page.locator('.role-pick__item').first().click();
  await page.getByRole('button', { name: '进入系统' }).click();
  await page.waitForTimeout(2500);
  out.hash = new URL(page.url()).hash;
  out.kpiCards = await page.locator('.kpi-card').count();
  out.menuItems = await page.locator('.menu-item').count();
  await page.screenshot({ path: 'C:/Users/song/Desktop/WMS/.build/sa-dashboard.png' });

  // 关键：IndexedDB 在 file:// 下持久可用性 —— 刷新后会话还在
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  out.afterReloadHash = new URL(page.url()).hash;
  out.afterReloadUser = await page.locator('#hdr-username').textContent().catch(() => '-');

  // 走查几个页面
  for (const p of ['#/inbound/po', '#/outbound/order', '#/query/kpi', '#/pda']) {
    await page.evaluate(h => { location.hash = h; }, p);
    await page.waitForTimeout(1800);
    const errNow = await page.evaluate(() => (window.__WMS_ERRORS__ || []).length);
    out.steps.push(`${p} err=${errNow}`);
  }
  out.totalErrors = errors.length;
  out.errorsSample = errors.slice(0, 5);

  console.log(JSON.stringify(out, null, 1));
  await browser.close();
})();
