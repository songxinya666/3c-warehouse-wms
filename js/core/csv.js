/**
 * csv.js — 极简 CSV 读写（不带任何依赖）
 */

/** 解析 CSV 文本为对象数组（第一行为表头） */
export function parseCsv(text) {
  let s = String(text || '');
  if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);

  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i += 1; }
        else inQuotes = false;
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (c === '\r') {
      // 忽略，等 \n
    } else {
      field += c;
    }
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }

  const nonEmpty = rows.filter(r => r.some(x => String(x).trim() !== ''));
  if (!nonEmpty.length) return { header: [], rows: [] };

  const header = nonEmpty[0].map(x => String(x).trim());
  const out = nonEmpty.slice(1).map(r => {
    const o = {};
    header.forEach((k, i) => { o[k] = r[i] === undefined ? '' : String(r[i]).trim(); });
    return o;
  });
  return { header, rows: out };
}

/** 对象数组 → CSV 文本 */
export function toCsv(rows, columns) {
  const head = columns.map(c => c.title || c.key);
  const lines = [head.map(csvCell).join(',')];
  for (const r of rows) {
    lines.push(columns.map(c => {
      const v = c.exportValue ? c.exportValue(r) : r[c.key];
      return csvCell(v);
    }).join(','));
  }
  return lines.join('\r\n');
}

function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (/^[=+\-@]/.test(s)) s = "'" + s; // 防 CSV 注入
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** 弹出文件选择并读取文本 */
export function pickFile({ accept = '.csv,text/csv', multiple = false } = {}) {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = 'none';
    input.addEventListener('change', () => {
      const files = Array.from(input.files || []);
      if (!files.length) { resolve([]); return; }
      Promise.all(files.map(f => new Promise(res => {
        const fr = new FileReader();
        fr.onload = () => res({ name: f.name, size: f.size, text: String(fr.result || '') });
        fr.onerror = () => res({ name: f.name, size: f.size, text: '', error: '读取失败' });
        fr.readAsText(f, 'UTF-8');
      }))).then(list => {
        resolve(list);
        input.remove();
      });
    });
    document.body.appendChild(input);
    input.click();
  });
}
