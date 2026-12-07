#!/usr/bin/env node
/* 构建「Aqara 骨架引擎」单文件 HTML：
 *   1) 读 designer-skeleton/dist/index.html，把 <script type=module src=...> 的 JS 内联
 *   2) 从当前装修设计器 HTML 提取 __PRESET__.spec 注入 window.__AQARA_SPEC__
 *   3) 输出 library/generated/<名>-骨架引擎.html（离线可开）
 * 用法：node build-skeleton.mjs <designer.html> <projectDir> [outHtml]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = process.argv[2];
const projectDir = process.argv[3];
if (!src || !projectDir) { console.error('usage: build-skeleton.mjs <designer.html> <projectDir> [outHtml]'); process.exit(2); }
const here = path.dirname(fileURLToPath(import.meta.url)); // designer-skeleton/
const distHtml = path.join(here, 'dist', 'index.html');

// 1) extract HouseSpec from designer HTML
let spec = null;
try {
  const s = fs.readFileSync(src, 'utf8');
  const start = s.indexOf('window.__PRESET__=');
  if (start >= 0) {
    const from = start + 'window.__PRESET__='.length;
    // balanced-brace extraction
    let depth = 0, end = -1, instr = null, esc = false;
    for (let p = from; p < s.length; p++) {
      const c = s[p];
      if (instr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === instr) instr = null; continue; }
      if (c === '"' || c === "'") { instr = c; continue; }
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) { end = p + 1; break; } }
    }
    if (end > 0) {
      const preset = JSON.parse(s.slice(from, end));
      spec = preset.spec || preset.plan || null;
    }
  }
} catch (e) { console.error('extract spec failed:', e.message); }
if (!spec) { console.error('no HouseSpec found in designer HTML'); process.exit(3); }

// 2) inline dist JS into a single HTML
let html = fs.readFileSync(distHtml, 'utf8');
const m = html.match(/<script type="module"[^>]*src="([^"]+)"[^>]*><\/script>/);
if (!m) { console.error('module script not found in dist/index.html'); process.exit(4); }
const jsPath = path.join(here, 'dist', m[1].replace(/^\.?\//, ''));
const js = fs.readFileSync(jsPath, 'utf8');
const safe = js.replace(/<\/script/gi, '<\\/script');
html = html.replace(m[0], () => '<script type="module">' + safe + '</script>');

const specJson = JSON.stringify(spec).replace(/</g, '\\u003c');
html = html.replace('</head>', `<script>window.__AQARA_SPEC__=${specJson};</script></head>`);

const name = (spec.name || '户型').replace(/[\\/:*?"<>|·\s]+/g, '_').slice(0, 40);
const defaultOut = path.join(projectDir, 'library', 'generated', name + '-骨架引擎.html');
const out = process.argv[5] || defaultOut;
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, html, 'utf8');
console.log(JSON.stringify({ ok: true, out, name: spec.name, walls: (spec.walls||[]).length, rooms: (spec.rooms||[]).length, bytes: Buffer.byteLength(html) }));
