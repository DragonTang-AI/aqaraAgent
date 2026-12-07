#!/usr/bin/env node
/* 把一个装修设计器 HTML 变成「Aqara 增强版」：在原文件 </body> 前注入
 *   <script id="aqara-data">...</script>  +  <script src="aqara-designer-plugin.js"></script>
 * 用法：node inject-aqara.js <designer.html> <projectDir> [outHtml]
 * 设备/真机状态来自 <projectDir>/state.json 与 <projectDir>/studio-state.json（可选）。
 */
const fs = require('fs');
const path = require('path');

const src = process.argv[2];
const projectDir = process.argv[3];
const out = process.argv[4] || src.replace(/\.html$/, '-aqara.html');
if (!src || !projectDir) { console.error('usage: inject-aqara.js <designer.html> <projectDir> [outHtml]'); process.exit(2); }

let html = fs.readFileSync(src, 'utf8');
const state = JSON.parse(fs.readFileSync(path.join(projectDir, 'state.json'), 'utf8'));

// 设备 + 图谱/清单里的坐标（若 state.devices[].pos/position 缺失，尝试从 twin-overrides 补）
const devices = (state.devices || []).filter(d => d && (d.deviceId || d.name)).map(d => ({
  deviceId: d.deviceId || d.name,
  name: d.name || d.deviceId,
  room: d.room || '',
  pos: d.pos || d.position || null,
}));

let studioState = {};
try {
  const p = path.join(projectDir, 'studio-state.json');
  if (fs.existsSync(p)) studioState = JSON.parse(fs.readFileSync(p, 'utf8'));
} catch (_) {}

const data = JSON.stringify({ devices, studioState }).replace(/</g, '\\u003c');
const pluginRel = 'aqara-designer-plugin.js';
const inject = `<script id="aqara-data" type="application/json">${data}</script>\n<script src="${pluginRel}"></script>\n</body>`;

if (html.includes('id="aqara-data"')) {
  // 已注入过：替换 data
  html = html.replace(/<script id="aqara-data" type="application\/json">[\s\S]*?<\/script>/, `<script id="aqara-data" type="application/json">${data}</script>`);
} else {
  html = html.replace('</body>', inject);
}
fs.writeFileSync(out, html, 'utf8');
// 把插件脚本复制到输出目录
const pluginSrc = path.join(__dirname, 'aqara-designer-plugin.js');
const pluginDst = path.join(path.dirname(out), pluginRel);
if (fs.existsSync(pluginSrc) && path.resolve(pluginSrc) !== path.resolve(pluginDst)) fs.copyFileSync(pluginSrc, pluginDst);
console.log(JSON.stringify({ ok: true, out, devices: devices.length, withPos: devices.filter(d => d.pos).length }));
