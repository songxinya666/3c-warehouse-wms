#!/bin/bash
export PATH="/c/Users/song/.workbuddy/binaries/node/versions/22.22.2-6:$PATH"
cd /c/Users/song/Desktop/WMS || exit 1
mkdir -p .playwright-cli/shots

playwright-cli open http://127.0.0.1:5173/ >/dev/null 2>&1
playwright-cli eval "() => { localStorage.setItem('wms:userCode', JSON.stringify('U001')); return 1; }" >/dev/null 2>&1
playwright-cli reload >/dev/null 2>&1
sleep 2
playwright-cli resize 1680 1000 >/dev/null 2>&1

# 造数据（同一会话内）
playwright-cli eval "async () => { const m = await import('/dev/verify-m2.js'); await m.run(); const e = await import('/dev/verify-extra.js'); return await e.run(); }" 2>&1 | sed -n '/### Result/,/### Ran/p' | head -20

playwright-cli goto "http://127.0.0.1:5173/#/inbound/arrival" >/dev/null 2>&1
sleep 2

echo "--- classes before"
playwright-cli eval "() => [...document.querySelectorAll('.seg__item')].map(b => b.textContent + '=' + b.className)" 2>&1 | sed -n '/### Result/,/### Ran/p' | head -10

playwright-cli eval "() => { [...document.querySelectorAll('.seg__item')].find(x=>x.textContent.includes('待质检')).click(); return 1; }" >/dev/null 2>&1
sleep 2

echo "--- classes after"
playwright-cli eval "() => [...document.querySelectorAll('.seg__item')].map(b => b.textContent + '=' + b.className)" 2>&1 | sed -n '/### Result/,/### Ran/p' | head -10

echo "--- rows"
playwright-cli eval "() => ({ n: document.querySelectorAll('.dt tbody tr').length, txt: (document.querySelector('.dt tbody tr')||{}).innerText })" 2>&1 | sed -n '/### Result/,/### Ran/p' | head -12

playwright-cli screenshot ".seg" 2>&1 | tail -3
newest=$(ls -t .playwright-cli/*.png 2>/dev/null | head -1)
[ -n "$newest" ] && mv "$newest" .playwright-cli/shots/seg.png && echo "seg shot ok"
