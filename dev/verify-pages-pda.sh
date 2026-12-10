#!/usr/bin/env bash
# 走查 M8 PDA 手持视图（6 页 + 收货主链路点击验证）
set -u
export PATH="/c/Users/song/.workbuddy/binaries/node/versions/22.22.2-6:$PATH"
cd /c/Users/song/Desktop/WMS || exit 1
rm -f shot-pda-*.png

playwright-cli open http://127.0.0.1:5173/ >/dev/null 2>&1
playwright-cli eval "() => { localStorage.setItem('wms:userCode', JSON.stringify('U001')); return 1; }" >/dev/null 2>&1
playwright-cli reload >/dev/null 2>&1
sleep 3

echo "=== SEED ==="
playwright-cli eval "async () => {
  const demo = await import('/js/services/demoDataService.js?t=' + Date.now());
  const r = await demo.generateDemo({ orders: 10 });
  return JSON.stringify({ summary: r.summary });
}" 2>&1 | sed -n '/### Result/,+2p'

PAGES="pda pda/receive pda/putaway pda/pick pda/check pda/stocktake"

echo "=== PDA PAGES ==="
for p in $PAGES; do
  out=$(playwright-cli eval "async () => {
    location.hash = '#/__x';
    await new Promise(r=>setTimeout(r,200));
    location.hash = '#/$p';
    await new Promise(r=>setTimeout(r,1500));
    const body = document.body.innerText || '';
    return JSON.stringify({
      page: !!document.querySelector('.pda-page'),
      sidebarHidden: document.body.dataset.view === 'pda',
      cards: document.querySelectorAll('.pda-body .pda-card').length,
      nav: (document.querySelector('.pda-nav__title')||{}).textContent || '',
      err: (window.__WMS_ERRORS__||[]).length,
      broken: /页面渲染出错|页面建设中|数据加载失败/.test(body),
      txt: body.replace(/\s+/g,' ').slice(0, 90)
    });
  }" 2>&1 | sed -n '/### Result/,+1p' | tail -1)
  echo "PAGE $p -> $out"
  playwright-cli screenshot >/dev/null 2>&1
  f=$(ls -t .playwright-cli/*.png | head -1)
  mv "$f" "shot-$(echo $p | tr '/' '-').png"
done

echo "=== 收货链路点击 ==="
playwright-cli eval "async () => {
  const sleep = ms => new Promise(r=>setTimeout(r,ms));
  location.hash = '#/pda/receive'; await sleep(1200);
  const log = [];

  // 1) 打开第一张 ASN
  const first = document.querySelector('.pda-body .pda-card');
  log.push('list:' + (first ? first.innerText.replace(/\s+/g,' ').slice(0,40) : 'EMPTY'));
  first.click(); await sleep(500);
  log.push('step1:' + (document.body.innerText.includes('合计应到') ? 'OK' : 'FAIL') + ':' + document.querySelectorAll('.pda-num__input').length);

  // 2) 提交到货
  [...document.querySelectorAll('.pda-foot .btn')].find(b=>/提交到货/.test(b.textContent)).click();
  await sleep(1500);
  log.push('step2:' + (document.body.innerText.includes('质检') ? 'OK' : 'FAIL'));

  // 3) 全部合格 + 提交质检
  [...document.querySelectorAll('.pda-foot .btn')].find(b=>/全部合格/.test(b.textContent)).click();
  await sleep(300);
  [...document.querySelectorAll('.pda-foot .btn')].find(b=>/提交质检/.test(b.textContent)).click();
  await sleep(2000);
  log.push('step3:' + (document.body.innerText.match(/PUT-\d+|上架任务/g) ? 'OK' : 'FAIL'));
  return JSON.stringify({ log, txt: document.body.innerText.replace(/\s+/g,' ').slice(0,200), err: (window.__WMS_ERRORS__||[]).length });
}" 2>&1 | sed -n '/### Result/,+2p'
playwright-cli screenshot >/dev/null 2>&1
f=$(ls -t .playwright-cli/*.png | head -1); mv "$f" shot-pda-receive-flow.png

echo "=== 上架链路点击 ==="
playwright-cli eval "async () => {
  const sleep = ms => new Promise(r=>setTimeout(r,ms));
  location.hash = '#/pda'; await sleep(600);
  location.hash = '#/pda/putaway'; await sleep(1200);
  const log = [];
  const first = document.querySelector('.pda-body .pda-card');
  if (!first) return JSON.stringify({ log: ['EMPTY task list'] });
  first.click(); await sleep(600);
  log.push('open:' + document.querySelectorAll('.pda-num__input').length + '行');
  [...document.querySelectorAll('.pda-foot .btn')].find(b=>/全部按推荐上架/.test(b.textContent)).click();
  await sleep(1800);
  return JSON.stringify({ log, txt: document.body.innerText.replace(/\s+/g,' ').slice(0,160), err: (window.__WMS_ERRORS__||[]).length });
}" 2>&1 | sed -n '/### Result/,+2p'
playwright-cli screenshot >/dev/null 2>&1
f=$(ls -t .playwright-cli/*.png | head -1); mv "$f" shot-pda-putaway-flow.png

echo "=== 拣货链路点击 ==="
playwright-cli eval "async () => {
  const sleep = ms => new Promise(r=>setTimeout(r,ms));
  location.hash = '#/pda/pick'; await sleep(1300);
  const log = [];
  const first = document.querySelector('.pda-body .pda-card');
  if (!first) return JSON.stringify({ log: ['EMPTY picking list'] });
  first.click(); await sleep(700);
  log.push('open:' + document.querySelectorAll('.pda-num__input').length + '行');
  const btns = [...document.querySelectorAll('.pda-foot .btn')].map(b=>b.textContent);
  log.push('foot:' + btns.join('/'));
  return JSON.stringify({ log, txt: document.body.innerText.replace(/\s+/g,' ').slice(0,180), err: (window.__WMS_ERRORS__||[]).length });
}" 2>&1 | sed -n '/### Result/,+2p'
playwright-cli screenshot >/dev/null 2>&1
f=$(ls -t .playwright-cli/*.png | head -1); mv "$f" shot-pda-pick-flow.png

echo "=== 复核 / 盘点 详情 ==="
playwright-cli eval "async () => {
  const sleep = ms => new Promise(r=>setTimeout(r,ms));
  const out = {};
  for (const p of ['check','stocktake']) {
    location.hash = '#/pda/' + p; await sleep(1300);
    const first = document.querySelector('.pda-body .pda-card');
    if (!first) { out[p] = 'EMPTY'; continue; }
    first.click(); await sleep(700);
    out[p] = { inputs: document.querySelectorAll('.pda-num__input').length, txt: document.body.innerText.replace(/\s+/g,' ').slice(0,120) };
  }
  out.err = (window.__WMS_ERRORS__||[]).length;
  return JSON.stringify(out);
}" 2>&1 | sed -n '/### Result/,+2p'

echo "=== 数据核对 ==="
playwright-cli eval "async () => {
  const { db } = await import('/js/data/datastore.js');
  const asn = await db.all('asn');
  const pu = await db.all('putaway_task');
  const picking = await db.all('picking_task');
  return JSON.stringify({
    asnStatus: asn.map(a=>a.status),
    putaway: pu.map(t=>t.status + ':' + t.done_qty + '/' + t.total_qty),
    picking: picking.map(t=>t.status),
    receipts: (await db.all('receipt')).length,
  });
}" 2>&1 | sed -n '/### Result/,+2p'

echo -n "ERRORS: "
playwright-cli eval "() => JSON.stringify((window.__WMS_ERRORS__||[]).slice(0,6))" 2>&1 | sed -n '/### Result/,+1p' | tail -1
