#!/usr/bin/env bash
# 走查 M4 在库管理 8 个页面：造数据 → 逐页渲染 → 收集错误
set -u
export PATH="/c/Users/song/.workbuddy/binaries/node/versions/22.22.2-6:$PATH"
cd /c/Users/song/Desktop/WMS || exit 1
rm -f shot-inv-*.png

playwright-cli open http://127.0.0.1:5173/ >/dev/null 2>&1
playwright-cli eval "() => { localStorage.setItem('wms:userCode', JSON.stringify('U001')); return 1; }" >/dev/null 2>&1
playwright-cli reload >/dev/null 2>&1
sleep 3

# 造数据（跑一遍 M4 验收，留下各状态单据）
playwright-cli eval "async () => { const m = await import('/dev/verify-m4.js?t=' + Date.now()); const r = await m.run(); return JSON.stringify({p:r.passed,t:r.total}); }" 2>&1 | sed -n '/### Result/,+1p' | tail -1

# 额外造一张「已生成未录入」的盘点单，便于走查录入页
playwright-cli eval "async () => { const { command } = await import('/js/data/datastore.js'); const r = await command('inventory.generateStocktake', { take_type: 'CYCLE', plan_date: '2026-10-26' }); return r.stocktake_no; }" 2>&1 | sed -n '/### Result/,+1p' | tail -1

for n in move stocktake-generate stocktake-count stocktake-exec freeze unfreeze adjust replenish; do
  rows=$(playwright-cli eval "async () => { location.hash = '#/__x'; await new Promise(r=>setTimeout(r,200)); location.hash = '#/inventory/$n'; await new Promise(r=>setTimeout(r,1700)); const errs = window.__WMS_ERRORS__ || []; const ph = document.querySelector('.placeholder, .page-frag'); return JSON.stringify({ rows: document.querySelectorAll('.dt tbody tr').length, err: errs.length, ph: !!document.querySelector('.placeholder') }); }" 2>&1 | sed -n '/### Result/,+1p' | tail -1)
  echo "PAGE $n -> $rows"
  playwright-cli screenshot >/dev/null 2>&1
  f=$(ls -t .playwright-cli/*.png | head -1)
  mv "$f" "shot-inv-$n.png"
done

echo -n "ERRORS: "
playwright-cli eval "() => JSON.stringify(window.__WMS_ERRORS__ || [])" 2>&1 | sed -n '/### Result/,+1p' | tail -1
