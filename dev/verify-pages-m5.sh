#!/usr/bin/env bash
# 走查 M5 异常管理 2 个页面
set -u
export PATH="/c/Users/song/.workbuddy/binaries/node/versions/22.22.2-6:$PATH"
cd /c/Users/song/Desktop/WMS || exit 1
rm -f shot-exc-*.png

playwright-cli open http://127.0.0.1:5173/ >/dev/null 2>&1
playwright-cli eval "() => { localStorage.setItem('wms:userCode', JSON.stringify('U001')); return 1; }" >/dev/null 2>&1
playwright-cli reload >/dev/null 2>&1
sleep 3

playwright-cli eval "async () => { const m = await import('/dev/verify-m5.js?t=' + Date.now()); const r = await m.run(); return JSON.stringify({p:r.passed,t:r.total}); }" 2>&1 | sed -n '/### Result/,+1p' | tail -1

# 再造几张未闭环工单，便于走查待处理页签
playwright-cli eval "async () => { const { command } = await import('/js/data/datastore.js'); const out = []; out.push(await command('exception.register', { exc_type: 'PICK_DIFF', level: 'L2', doc_type: 'PICKING', doc_no: 'PK-20261026-001', sku_code: 'SKUPH001', expect_qty: 3, actual_qty: 2, description: '拣货时发现货架数量少于账面，实拣少 1 台' })); out.push(await command('exception.register', { exc_type: 'LOC_OVERFLOW', level: 'L1', doc_type: 'PUTAWAY', doc_no: 'PUT-20261026-001', sku_code: 'SKUEP015', description: '上架时目标库位剩余容量不足，需人工指定库位' })); out.push(await command('exception.register', { exc_type: 'OTHER', level: 'L1', description: '叉车作业时撞到货架横梁，已报修，暂不影响存储' })); await command('alert.scan', {}); return out.map(r => r.ticket.exception_no).join(','); }" 2>&1 | sed -n '/### Result/,+1p' | tail -1

for n in register handle; do
  rows=$(playwright-cli eval "async () => { location.hash = '#/__x'; await new Promise(r=>setTimeout(r,200)); location.hash = '#/exception/$n'; await new Promise(r=>setTimeout(r,1800)); return JSON.stringify({ rows: document.querySelectorAll('.dt tbody tr').length, err: (window.__WMS_ERRORS__||[]).length, ph: !!document.querySelector('.placeholder') }); }" 2>&1 | sed -n '/### Result/,+1p' | tail -1)
  echo "PAGE $n -> $rows"
  playwright-cli screenshot >/dev/null 2>&1
  f=$(ls -t .playwright-cli/*.png | head -1); mv "$f" "shot-exc-$n.png"
done

echo -n "ERRORS: "
playwright-cli eval "() => JSON.stringify(window.__WMS_ERRORS__ || [])" 2>&1 | sed -n '/### Result/,+1p' | tail -1
