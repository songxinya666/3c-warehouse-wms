/**
  * bump-version.js — 缓存击穿：给所有相对导入的 js / css 加 ?v= 版本参数
 * 用法：node dev/bump-version.js 1.0.1
 * 说明：线上静态资源没有 Cache-Control，浏览器启发式缓存会导致普通刷新拿不到新模块。
 *       每次发版改一次版本号，所有资源 URL 变化，普通 F5 即可拿到新版。
 */

import { readFileSync, writeFileSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';

const VER = process.argv[2];
if (!VER) {
  console.error('用法：node dev/bump-version.js <版本号>  例：node dev/bump-version.js 1.0.1');
  process.exit(1);
}
const ROOT = join(import.meta.dirname, '..');

/* ---------- 收集 js 文件 ---------- */
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith('.js')) out.push(full);
  }
  return out;
}
const jsFiles = walk(join(ROOT, 'js'));

let changed = 0;
for (const file of jsFiles) {
  const src = readFileSync(file, 'utf8');
  let out = src;
  let n = 0;

  // 静态导入：from './x.js' / from "../x.js"
  out = out.replace(/(from\s+['"])(\.\.?\/[^'"]+?\.js)(\?v=[\w.\-]+)?(['"])/g,
    (m, pre, path, q, quote) => { n++; return `${pre}${path}?v=${VER}${quote}`; });

  // 动态导入：import('./x.js')
  out = out.replace(/(import\(\s*['"])(\.\.?\/[^'"]+?\.js)(\?v=[\w.\-]+)?(['"])/g,
    (m, pre, path, q, quote) => { n++; return `${pre}${path}?v=${VER}${quote}`; });

  // 副作用导入：import './x.js';
  out = out.replace(/(^|[;\n]\s*)(import\s+['"])(\.\.?\/[^'"]+?\.js)(\?v=[\w.\-]+)?(['"])/g,
    (m, pre, kw, path, q, quote) => { n++; return `${pre}${kw}${path}?v=${VER}${quote}`; });

  // 模板字符串动态导入（routes.js）：import(`../pages/${m}.js`)
  out = out.replace(/(import\(\s*`)([^`]*?\.js)(\?v=[\w.\-]+)?(`\s*\))/g,
    (m, pre, path, q, post) => { n++; return `${pre}${path}?v=${VER}${post}`; });

  if (out !== src) {
    writeFileSync(file, out);
    changed++;
    console.log(`  ${relative(ROOT, file)}  (${n} 处)`);
  }
}

/* ---------- index.html：css / 入口脚本 / vendor ---------- */
const htmlPath = join(ROOT, 'index.html');
const html = readFileSync(htmlPath, 'utf8');
let hn = 0;
const out = html
  .replace(/(href=")(css\/[^"?]+?\.css)(\?v=[\w.\-]+)?(")/g,
    (m, pre, path, q, post) => { hn++; return `${pre}${path}?v=${VER}${post}`; })
  .replace(/(src=")(\.?\/?(?:js|vendor)\/[^"?]+?\.js)(\?v=[\w.\-]+)?(")/g,
    (m, pre, path, q, post) => { hn++; return `${pre}${path}?v=${VER}${post}`; });
if (out !== html) writeFileSync(htmlPath, out);

console.log(`\n完成：${changed} 个 js 文件，index.html ${hn} 处资源 → v${VER}`);
