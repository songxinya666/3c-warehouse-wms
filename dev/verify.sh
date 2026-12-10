#!/bin/bash
# 一次性浏览器验证脚本（playwright-cli 会话随进程存在，必须单次执行完）
export PATH="/c/Users/song/.workbuddy/binaries/node/versions/22.22.2-6:$PATH"
cd /c/Users/song/Desktop/WMS || exit 1

OUT=.playwright-cli/verify.log
: > "$OUT"

log() { echo "===== $* =====" | tee -a "$OUT"; }

run() { "$@" >>"$OUT" 2>&1; }

log "open"
run playwright-cli open http://127.0.0.1:5173/

log "set-login"
run playwright-cli eval "() => { localStorage.setItem('wms:userCode', JSON.stringify('U001')); return localStorage.getItem('wms:userCode'); }"

log "reload"
run playwright-cli reload
sleep 3

log "state-after-reload"
run playwright-cli eval "() => ({ hash: location.hash, menu: document.querySelectorAll('.menu-item').length, errs: window.__WMS_ERRORS__, status: document.getElementById('sb-status') && document.getElementById('sb-status').textContent })"

PAGES="/dashboard /base/sku /base/location /base/partner /inbound/po /inbound/asn /inbound/arrival /inbound/putaway"
for p in $PAGES; do
  log "goto $p"
  run playwright-cli goto "http://127.0.0.1:5173/#$p"
  sleep 2
  run playwright-cli eval "() => ({ path: location.hash, title: document.querySelector('.page-head__title') && document.querySelector('.page-head__title').textContent, rows: document.querySelectorAll('.dt tbody tr').length, cells: document.querySelectorAll('.dt tbody td').length, err: document.querySelector('.alert-box--danger') ? document.querySelector('.alert-box--danger').textContent.slice(0,200) : '', errs: window.__WMS_ERRORS__.length })"
done

log "console"
playwright-cli eval "() => 'noop'" >>"$OUT" 2>&1

log "done"
echo "---- LOG SIZE ----"
wc -c "$OUT"
