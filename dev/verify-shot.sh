#!/bin/bash
export PATH="/c/Users/song/.workbuddy/binaries/node/versions/22.22.2-6:$PATH"
cd /c/Users/song/Desktop/WMS || exit 1
mkdir -p .playwright-cli/shots

shot() {
  local name="$1"
  playwright-cli screenshot >/dev/null 2>&1
  local newest
  newest=$(ls -t .playwright-cli/*.png 2>/dev/null | head -1)
  [ -n "$newest" ] && mv "$newest" ".playwright-cli/shots/$name.png" && echo "shot $name" || echo "FAIL $name"
}

probe() {
  playwright-cli eval "() => { const t=[...document.querySelectorAll('.dt tbody .tag')].slice(0,4).map(x=>({txt:x.textContent,h:Math.round(x.getBoundingClientRect().height),w:Math.round(x.getBoundingClientRect().width)})); const tb=document.querySelector('.dt'); const sc=document.querySelector('.table-scroll'); return { tags:t, tableW: tb?Math.round(tb.getBoundingClientRect().width):0, scrollW: sc?Math.round(sc.getBoundingClientRect().width):0, rows: document.querySelectorAll('.dt tbody tr').length }; }" 2>&1 | sed -n '/### Result/,/### Ran/p' | head -20
}

playwright-cli open http://127.0.0.1:5173/ >/dev/null 2>&1
playwright-cli eval "() => { localStorage.setItem('wms:userCode', JSON.stringify('U001')); return 1; }" >/dev/null 2>&1
playwright-cli reload >/dev/null 2>&1
sleep 2
playwright-cli resize 1680 1000 >/dev/null 2>&1

playwright-cli eval "async () => { const m = await import('/dev/verify-m2.js'); const r = await m.run(); return { passed: r.passed, total: r.total }; }" 2>&1 | sed -n '/### Result/,/### Ran/p' | head -6
playwright-cli eval "async () => { const m = await import('/dev/verify-extra.js'); return await m.run(); }" 2>&1 | sed -n '/### Result/,/### Ran/p' | head -30

for p in dashboard inbound/po inbound/asn inbound/arrival inbound/putaway; do
  name=$(echo "$p" | tr '/' '-')
  playwright-cli goto "http://127.0.0.1:5173/#/$p" >/dev/null 2>&1
  sleep 2
  shot "$name"
  echo "--- probe $name"
  probe
done
