#!/usr/bin/env bash
# 运行 M7（演示数据生成器 + 序列号追溯）自动验收
set -u
export PATH="/c/Users/song/.workbuddy/binaries/node/versions/22.22.2-6:$PATH"
cd /c/Users/song/Desktop/WMS || exit 1

playwright-cli open http://127.0.0.1:5173/ >/dev/null 2>&1
playwright-cli eval "() => { localStorage.setItem('wms:userCode', JSON.stringify('U001')); return 1; }" >/dev/null 2>&1
playwright-cli reload >/dev/null 2>&1
sleep 3

playwright-cli eval "async () => { const m = await import('/dev/verify-m7.js?t=' + Date.now()); const r = await m.run(); return JSON.stringify({ passed: r.passed, total: r.total, checks: r.checks.map(c => (c.pass ? 'PASS ' : 'FAIL ') + c.name + ' | ' + c.detail) }); }" 2>&1 | sed -n '/### Result/,+1p' | tail -1
