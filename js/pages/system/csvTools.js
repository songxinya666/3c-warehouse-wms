/**
 * csvTools.js — 数据工具里的「主数据 CSV」卡片
 *
 * 演示系统自带种子档案，但真实用法是"把台账里的 SKU / 库位导进来"。
 * 这里给每张可写表提供：下载带表头的模板 → 填好 → 导回来自动 upsert。
 * 主键缺失的行会被跳过并计数，不做半截写入。
 */

import { h } from '../../core/utils.js?v=1.0.17';
import { db } from '../../data/datastore.js?v=1.0.17';
import { SCHEMA, READONLY_TABLES, TABLE_CN } from '../../data/schema.js?v=1.0.17';
import { parseCsv, toCsv, pickFile } from '../../core/csv.js?v=1.0.17';
import { downloadText } from '../../core/utils.js?v=1.0.17';
import { ok, err, info } from '../../ui/components/toast.js?v=1.0.17';

/** 主数据 8 张表：演示/答辩时最可能被替换成"自己的数据" */
export const MASTER_TABLES = ['zone', 'location', 'sku', 'supplier', 'customer', 'carrier', 'user', 'role'];

const NUMERIC_FIELD = /^(qty|.*_qty|.*_price|unit_cost|amount|capacity_max|level|rack|bin|sort_no|seq|weight|volume|.*_rate|min_qty|max_qty)$/;
const BOOL_FIELD = /^(is_|allow_|can_)/;

const keyFieldsOf = table => {
  const kp = SCHEMA[table].keyPath;
  return Array.isArray(kp) ? kp : [kp];
};

function coerce(field, raw, sampleRow) {
  const v = String(raw ?? '').trim();
  const sample = sampleRow ? sampleRow[field] : undefined;
  if (typeof sample === 'number') return v === '' ? 0 : Number(v);
  if (typeof sample === 'boolean') return v === 'true' || v === '1' || v === '是';
  if (v === '') return '';
  if (NUMERIC_FIELD.test(field) && /^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (BOOL_FIELD.test(field) && /^(true|false|1|0|是|否)$/i.test(v)) {
    return /^(true|1|是)$/i.test(v);
  }
  return v;
}

/** 生成某个表的 CSV 文本（表头 + 最多 1 条现有数据做样例） */
export async function buildTemplate(table, { withSample = true } = {}) {
  const meta = SCHEMA[table];
  const columns = meta.fields.map(f => ({ key: f, title: f }));
  const rows = withSample ? (await db.all(table)).slice(0, 1) : [];
  return '\uFEFF' + toCsv(rows, columns);
}

/** 解析并 upsert 一份 CSV */
export async function importCsv(table, text) {
  const meta = SCHEMA[table];
  const { header, rows } = parseCsv(text);
  if (!header.length) throw new Error('文件为空或缺少表头行');

  const known = new Set(meta.fields);
  const unknown = header.filter(k => !known.has(k));
  const keys = keyFieldsOf(table);
  const missingKeys = keys.filter(k => !header.includes(k));
  if (missingKeys.length) throw new Error(`表头缺少主键列：${missingKeys.join('、')}`);

  const sampleRow = (await db.all(table))[0] || null;
  let created = 0;
  let updated = 0;
  const skipped = [];

  for (let i = 0; i < rows.length; i += 1) {
    const raw = rows[i];
    const row = {};
    for (const f of meta.fields) {
      if (header.includes(f)) row[f] = coerce(f, raw[f], sampleRow);
    }
    const blank = keys.some(k => row[k] === undefined || row[k] === '' || row[k] === null);
    if (blank) { skipped.push(i + 2); continue; }   // +2：跳过表头并转成 1-based 行号

    const key = keys.length === 1 ? row[keys[0]] : keys.map(k => row[k]);
    const existed = await db.get(table, key);
    await db.upsert(table, row);
    if (existed) updated += 1; else created += 1;
  }

  return { table, created, updated, skipped, unknown, total: rows.length };
}

export function createCsvCard({ onDone } = {}) {
  const editable = Object.keys(SCHEMA).filter(t => !READONLY_TABLES.includes(t));

  const select = h('select', { class: 'select', style: { minWidth: '210px' } },
    editable.map(t => h('option', { value: t }, `${t} · ${TABLE_CN[t] || ''}`)));

  const fileInput = h('input', {
    type: 'file', accept: '.csv,text/csv', style: { display: 'none' },
  });

  const download = async () => {
    const table = select.value;
    try {
      const text = await buildTemplate(table);
      downloadText(`模板_${table}_${TABLE_CN[table] || ''}.csv`, text, 'text/csv;charset=utf-8');
      ok('已下载模板', { detail: `模板_${table}.csv · 表头 ${SCHEMA[table].fields.length} 列` });
    } catch (e) {
      err('下载失败', { detail: String(e && e.message || e) });
    }
  };

  fileInput.addEventListener('change', async e => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const table = select.value;
    try {
      const text = await f.text();
      const r = await importCsv(table, text);
      const bits = [`文件 ${r.total} 行`, `新增 ${r.created}`, `更新 ${r.updated}`];
      if (r.skipped.length) bits.push(`跳过 ${r.skipped.length}（缺主键：第 ${r.skipped.slice(0, 5).join('、')} 行）`);
      if (r.unknown.length) bits.push(`忽略未知列 ${r.unknown.join('、')}`);
      ok(`已导入到 ${table}`, { detail: bits.join(' · '), timeout: 6000 });
      onDone && onDone();
    } catch (e2) {
      err('导入失败', { detail: String(e2 && e2.message || e2) });
    }
  });

  const downloadMasters = async () => {
    info('开始下载 8 张主数据模板…', { timeout: 2000 });
    for (const t of MASTER_TABLES) {
      const text = await buildTemplate(t);
      downloadText(`模板_${t}_${TABLE_CN[t] || ''}.csv`, text, 'text/csv;charset=utf-8');
      await new Promise(r => setTimeout(r, 320));   // 连续下载太快会被浏览器吞掉
    }
    ok('8 张主数据模板已下载', { detail: MASTER_TABLES.join('、') });
  };

  return h('div', { class: 'card' },
    h('div', { class: 'card__head' }, h('div', { class: 'card__title' }, '主数据 CSV 模板 / 导入')),
    h('div', { class: 'card__body' },
      h('div', { class: 't-xs t-muted', style: { lineHeight: 1.8, marginBottom: '10px' } },
        '选择一张表下载模板（带完整表头，若已有数据会附 1 行样例）→ 在 Excel 里填好另存为 CSV → 导回来自动按主键新增或覆盖。',
        h('br'),
        '适合把课程作业里的 SKU、库位台账直接搬进来；导入只写选中这张表，不动其它数据。'),
      h('div', { class: 'flex gap-2 items-center', style: { flexWrap: 'wrap' } },
        select,
        h('button', { class: 'btn btn--sm', on: { click: download } }, '下载模板'),
        h('button', { class: 'btn btn--sm btn--primary', on: { click: () => fileInput.click() } }, '导入 CSV'),
        fileInput,
      ),
      h('div', { class: 'flex gap-2', style: { marginTop: '10px', flexWrap: 'wrap' } },
        h('button', { class: 'btn btn--sm', on: { click: downloadMasters } }, '下载 8 张主数据模板'),
        h('span', { class: 't-xs t-muted', style: { alignSelf: 'center' } },
          '主数据：库区 / 库位 / SKU / 供应商 / 客户 / 承运商 / 用户 / 角色'),
      ),
    ),
  );
}

export default { createCsvCard, buildTemplate, importCsv };
