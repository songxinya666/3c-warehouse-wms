#!/bin/bash
# 单会话：造演示数据 → 逐页走查（同名会话内 IndexedDB 才连续）
export PATH="/c/Users/song/.workbuddy/binaries/node/versions/22.22.2-6:$PATH"
cd /c/Users/song/Desktop/WMS || exit 1

playwright-cli open http://127.0.0.1:5173/ >/dev/null 2>&1
playwright-cli eval "() => { localStorage.setItem('wms:userCode', JSON.stringify('U001')); return 1; }" >/dev/null 2>&1
playwright-cli reload >/dev/null 2>&1
sleep 2

echo "=== 造演示数据 ==="
playwright-cli eval "async () => { const m = await import('/dev/seed-m3-demo.js'); return JSON.stringify(await m.run()); }" 2>&1 | sed -n '/### Result/,+1p' | tail -1

for p in /outbound/order /outbound/wave /outbound/picking /outbound/check /outbound/pack /outbound/ship; do
  playwright-cli eval "async () => { location.hash = '#$p'; await new Promise(r => setTimeout(r, 1500)); return 1; }" >/dev/null 2>&1
  echo "--- $p"
  playwright-cli eval "() => JSON.stringify({
    title: (document.querySelector('.page-head__title')||{}).textContent || '',
    rows: document.querySelectorAll('.dt tbody tr').length,
    footer: (document.querySelector('.footer-bar__hint')||{}).textContent || '',
    errs: (window.__WMS_ERRORS__||[]).length
  })" 2>&1 | sed -n '/### Result/,+1p' | tail -1
done
