#!/bin/bash
export PATH="/c/Users/song/.workbuddy/binaries/node/versions/22.22.2-6:$PATH"
cd /c/Users/song/Desktop/WMS || exit 1

playwright-cli open http://127.0.0.1:5173/ >/dev/null 2>&1
playwright-cli eval "() => { localStorage.setItem('wms:userCode', JSON.stringify('U001')); return 1; }" >/dev/null 2>&1
playwright-cli reload >/dev/null 2>&1
sleep 2
playwright-cli eval "async () => { const m = await import('/dev/verify-m3.js'); return await m.run(); }" 2>&1 | sed -n '/### Result/,/### Ran/p'
