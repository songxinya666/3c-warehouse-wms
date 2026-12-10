/**
 * build-standalone.js — 组装"双击即开"的单文件 WMS
 *
 * 流程（一步完成，不再需要手动跑 esbuild）：
 *   1. 把 js/ 复制到 .build/src/ 并去掉 ?v= 版本参数（esbuild 的 glob 打包需要干净的 .js 结尾）
 *   2. esbuild 打 IIFE bundle
 *   3. 组装单文件 HTML
 *
 * 运行：node dev/build-standalone.js
 * 产物：WMS-双击打开.html
 */

import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, statSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import { execSync } from 'child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, '.build/src');
const bundlePath = path.join(root, '.build/wms-bundle.js');
const OUT = path.join(root, 'WMS-双击打开.html');

/* ---------- 1. 复制 js/ 到 .build/src/ 并剥离 ?v= ---------- */
rmSync(srcDir, { recursive: true, force: true });
mkdirSync(srcDir, { recursive: true });

function copyStrip(fromDir, toDir) {
  mkdirSync(toDir, { recursive: true });
  for (const name of readdirSync(fromDir)) {
    const from = path.join(fromDir, name);
    const to = path.join(toDir, name);
    if (statSync(from).isDirectory()) copyStrip(from, to);
    else if (name.endsWith('.js')) {
      const code = readFileSync(from, 'utf8').replace(/(\.js)\?v=[\w.\-]+/g, '$1');
      writeFileSync(to, code);
    }
  }
}
copyStrip(path.join(root, 'js'), path.join(srcDir, 'js'));

/* ---------- 2. esbuild 打包 ---------- */
execSync(
  `npx --yes esbuild ${JSON.stringify(path.join(srcDir, 'js/main.js'))} --bundle --format=iife ` +
  '--target=chrome100,firefox100,safari15 --charset=utf8 --legal-comments=none ' +
  `--outfile=${JSON.stringify(bundlePath)}`,
  { stdio: 'inherit', cwd: root },
);

const js = readFileSync(bundlePath, 'utf8');

const cssFiles = ['tokens', 'base', 'layout', 'components', 'pages', 'pda', 'responsive']
  .map(n => readFileSync(path.join(root, `css/${n}.css`), 'utf8'));
const css = cssFiles.join('\n\n');

let html = readFileSync(path.join(root, 'index.html'), 'utf8');

// 6 个 <link rel="stylesheet"> → 一段内联 <style>
html = html.replace(/<link rel="stylesheet" href="css\/[^"]*(\?v=[\w.\-]+)?" \/>\s*/g, '');
html = html.replace('</head>', `<style>\n${css}\n</style>\n</head>`);

// 移除 file:// 拦截脚本（单文件版本身支持 file:// 打开）
html = html.replace(/<script>\s*if \(location\.protocol === 'file:'\)[\s\S]*?<\/script>/, '<!-- 单文件版：支持 file:// 直接打开 -->');

// module 入口 → 打包产物（兼容带 ?v= 版本参数的写法）
html = html.replace(/<script type="module" src="\.\/js\/main\.js(\?v=[\w.\-]+)?"><\/script>/, `<script>\n${js}\n</script>`);

// WorkBuddy 云 SDK（本地 vendor）→ 内联，保证单文件版零外部依赖
const sdk = readFileSync(path.join(root, 'vendor/workbuddy-cloud-sdk.global.js'), 'utf8');
html = html.replace(/<script src="\.\/vendor\/workbuddy-cloud-sdk\.global\.js(\?v=[\w.\-]+)?"><\/script>/, `<script>\n${sdk}\n</script>`);

if (/<script type="module"/.test(html)) throw new Error('module 入口替换失败');
if (html.includes('vendor/workbuddy-cloud-sdk')) throw new Error('云 SDK 内联失败');
if (/href="css\//.test(html)) throw new Error('CSS 替换失败');
if (html.includes("location.protocol === 'file:'")) throw new Error('file:// 拦截脚本未移除');

writeFileSync(OUT, html, 'utf8');
console.log(`完成：WMS-双击打开.html = ${(html.length / 1024).toFixed(0)} KB（bundle ${(js.length / 1024).toFixed(0)} KB）`);
