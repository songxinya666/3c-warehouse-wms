#!/usr/bin/env bash
# 走查盘点录入弹窗（必须在单次会话内完成：造数据 → 打开弹窗 → 截图）
set -u
export PATH="/c/Users/song/.workbuddy/binaries/node/versions/22.22.2-6:$PATH"
cd /c/Users/song/Desktop/WMS || exit 1

playwright-cli open http://127.0.0.1:5173/ >/dev/null 2>&1
playwright-cli eval "() => { localStorage.setItem('wms:userCode', JSON.stringify('U001')); return 1; }" >/dev/null 2>&1
playwright-cli reload >/dev/null 2>&1
sleep 3

# 造库存 + 生成一张待录入盘点单
playwright-cli eval "async () => { const m = await import('/dev/verify-m4.js?t=' + Date.now()); await m.run(); const { command } = await import('/js/data/datastore.js'); const r = await command('inventory.generateStocktake', { take_type: 'CYCLE', plan_date: '2026-10-26' }); return r.stocktake_no; }" 2>&1 | sed -n '/### Result/,+1p' | tail -1

# 打开录入弹窗
playwright-cli eval "async () => { location.hash = '#/__x'; await new Promise(r=>setTimeout(r,200)); location.hash = '#/inventory/stocktake-count'; await new Promise(r=>setTimeout(r,1800)); const btns = [...document.querySelectorAll('.dt__ops button')]; const t = btns.find(b => b.textContent.includes('录入')); if (t) t.click(); return btns.map(b=>b.textContent).join('|') || 'NO_BUTTON'; }" 2>&1 | sed -n '/### Result/,+1p' | tail -1
sleep 2
playwright-cli screenshot >/dev/null 2>&1
f=$(ls -t .playwright-cli/*.png | head -1); mv "$f" shot-inv-count-modal.png

# 改一行数量看联动（第一行实盘 -1），再截图
playwright-cli eval "async () => { const inputs = [...document.querySelectorAll('.modal input[type=number]')]; if (!inputs.length) return 'NO_INPUT'; const el = inputs[0]; const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; setter.call(el, String(Number(el.value) - 1)); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); await new Promise(r=>setTimeout(r,600)); return JSON.stringify({ n: inputs.length, v: el.value, err: (window.__WMS_ERRORS__||[]).length }); }" 2>&1 | sed -n '/### Result/,+1p' | tail -1
sleep 1
playwright-cli screenshot >/dev/null 2>&1
f=$(ls -t .playwright-cli/*.png | head -1); mv "$f" shot-inv-count-modal2.png
echo DONE

# 点击「提交实盘」验证 UI 提交链路
playwright-cli eval "async () => { const btn = [...document.querySelectorAll('.modal .btn--primary')].find(b => b.textContent.includes('提交实盘')); if (!btn) return 'NO_SUBMIT'; btn.click(); await new Promise(r=>setTimeout(r,2500)); const { db } = await import('/js/data/datastore.js'); const tasks = await db.all('stocktake_task'); const latest = tasks.sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)))[0]; const exc = await db.all('exception_ticket'); const open = document.querySelector('.modal'); return JSON.stringify({ status: latest.status, diff: latest.diff_count, modalClosed: !open, tickets: exc.length, err: (window.__WMS_ERRORS__||[]).length }); }" 2>&1 | sed -n '/### Result/,+1p' | tail -1
sleep 1
playwright-cli screenshot >/dev/null 2>&1
f=$(ls -t .playwright-cli/*.png | head -1); mv "$f" shot-inv-count-submit.png
echo SUBMIT_DONE
