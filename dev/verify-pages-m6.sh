#!/usr/bin/env bash
# 走查 M6 查询统计（8 页）+ 系统（3 页）
set -u
export PATH="/c/Users/song/.workbuddy/binaries/node/versions/22.22.2-6:$PATH"
cd /c/Users/song/Desktop/WMS || exit 1
rm -f shot-q-*.png shot-sys-*.png

playwright-cli open http://127.0.0.1:5173/ >/dev/null 2>&1
playwright-cli eval "() => { localStorage.setItem('wms:userCode', JSON.stringify('U001')); return 1; }" >/dev/null 2>&1
playwright-cli reload >/dev/null 2>&1
sleep 3

echo "=== SEED ==="
playwright-cli eval "async () => { const m = await import('/js/services/demoDataService.js?t=' + Date.now()); const r = await m.generateDemo({ orders: 10 }); return JSON.stringify({ summary: r.summary }); }" 2>&1 | sed -n '/### Result/,+2p'

PAGES="dashboard query/picking query/check query/move query/replenish query/exception query/exception-stat query/kpi query/ledger query/sn system/log system/data system/integrity"

echo "=== PAGES ==="
for p in $PAGES; do
  rows=$(playwright-cli eval "async () => {
    location.hash = '#/__x';
    await new Promise(r=>setTimeout(r,220));
    location.hash = '#/$p';
    await new Promise(r=>setTimeout(r,1600));
    const body = document.body.innerText || '';
    return JSON.stringify({
      rows: document.querySelectorAll('.dt tbody tr').length,
      kpi: document.querySelectorAll('.kpi-card').length,
      card: document.querySelectorAll('.card').length,
      err: (window.__WMS_ERRORS__||[]).length,
      ph: !!document.querySelector('.placeholder'),
      broken: /页面渲染出错|页面建设中|数据加载失败/.test(body)
    });
  }" 2>&1 | sed -n '/### Result/,+1p' | tail -1)
  echo "PAGE $p -> $rows"
  playwright-cli screenshot >/dev/null 2>&1
  f=$(ls -t .playwright-cli/*.png | head -1)
  mv "$f" "shot-$(echo $p | tr '/' '-').png"
done

echo -n "ERRORS: "
playwright-cli eval "() => JSON.stringify((window.__WMS_ERRORS__||[]).slice(0,6))" 2>&1 | sed -n '/### Result/,+1p' | tail -1
