#!/usr/bin/env bash
# 回归：M3 出库主链路 / M4 在库管理 / M5 异常与预警 三套自动验收
set -u
export PATH="/c/Users/song/.workbuddy/binaries/node/versions/22.22.2-6:$PATH"
cd /c/Users/song/Desktop/WMS || exit 1

playwright-cli open http://127.0.0.1:5173/ >/dev/null 2>&1
playwright-cli eval "() => { localStorage.setItem('wms:userCode', JSON.stringify('U001')); return 1; }" >/dev/null 2>&1
playwright-cli reload >/dev/null 2>&1
sleep 3

for m in m3 m4 m5; do
  echo -n "VERIFY $m -> "
  playwright-cli eval "async () => { const mod = await import('/dev/verify-$m.js?t=' + Date.now()); const r = await mod.run(); const fails = (r.checks||[]).filter(c=>!c.pass); return JSON.stringify({ passed: r.passed, total: r.total, fails: fails.slice(0,5).map(f=>f.name + ' :: ' + (f.detail||'')) }); }" 2>&1 | sed -n '/### Result/,+1p' | tail -1
done

echo -n "ERRORS: "
playwright-cli eval "() => JSON.stringify((window.__WMS_ERRORS__||[]).slice(0,5))" 2>&1 | sed -n '/### Result/,+1p' | tail -1
