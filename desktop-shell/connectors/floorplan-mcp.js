#!/usr/bin/env node
'use strict';

/**
 * 户型图矢量化 MCP（stdio）
 * 把空间工程师的 /floorplan/vectorize 服务包成 mcp__floorplan__vectorize_floorplan，
 * 结果直接落到当前项目的 library/generated，并更新 state.json 的 ontology.model / graph。
 */

const fs = require('fs');
const path = require('path');

const HOSTS = [process.env.AQARA_FLOORPLAN_HOST, 'http://172.16.200.141:8002', 'http://106.53.161.150:18002'].filter(Boolean);
const ACTIVE_FILE = path.join(__dirname, '..', '.current-project');
const projectDir = () => {
  try { const t = fs.readFileSync(ACTIVE_FILE, 'utf8').trim(); if (t) return t; } catch (_) {}
  return process.env.AQARA_PROJECT_DIR || '';
};
const PROJECT_DIR = '';

const TOOLS = [
  {
    name: 'list_spaces',
    description: '列出当前项目的所有 3D 空间（户型/模型/GLB），并标出当前激活的那个。用于回答「这个项目有哪些空间」或做意图路由前先看清单。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'switch_space',
    description: '切换当前项目激活的 3D 空间（按 id 或名称精确/包含匹配）。切换后客户端右侧会自动渲染对应空间，后续的图谱/3D 操作都以它为准。',
    inputSchema: {
      type: 'object',
      properties: { space: { type: 'string', description: '空间 id 或名称' } },
      required: ['space'],
      additionalProperties: false,
    },
  },
  {
    name: 'rename_space',
    description: '重命名当前项目里的某个空间（按 id 或名称匹配）。',
    inputSchema: { type: 'object', properties: { space: { type: 'string' }, name: { type: 'string' } }, required: ['space', 'name'], additionalProperties: false },
  },
  {
    name: 'delete_space',
    description: '把某个空间从当前项目的空间清单里移除（文件保留在资料库，可恢复）。按 id 或名称匹配。',
    inputSchema: { type: 'object', properties: { space: { type: 'string' } }, required: ['space'], additionalProperties: false },
  },
  {
    name: 'vectorize_floorplan',
    description: '把户型图（PNG/JPEG）矢量化成 mm 级空间模型：识别墙体/门窗/房间，保存模型与图谱到当前项目，并返回摘要。ratio_mm_per_pixel 为毫米/像素，缺省按 9（估算，需后续校准）。',
    inputSchema: {
      type: 'object',
      properties: {
        image_path: { type: 'string', description: '户型图本地绝对路径' },
        ratio_mm_per_pixel: { type: 'number', description: '毫米/原图像素；缺省 9' },
      },
      required: ['image_path'],
      additionalProperties: false,
    },
  },
];

const ROOM_CN = { balcony: '阳台', livingroom: '客厅', 'living room': '客厅', kitchen: '厨房', bedroom: '卧室', 'master bedroom': '主卧', bathroom: '卫生间', 'bath room': '卫生间', toilet: '卫生间', study: '书房', diningroom: '餐厅', 'dining room': '餐厅', dining: '餐厅', hallway: '玄关', corridor: '走廊', storage: '储物间', closet: '衣帽间', garage: '车库', terrace: '露台', office: '办公区', childrenroom: '儿童房', 'children room': '儿童房' };
const cnName = (n) => {
  const raw = String(n || '').trim(); if (!raw) return raw;
  const key = raw.toLowerCase().replace(/[_-]/g, ' ').replace(/\s+/g, ' ').trim();
  if (ROOM_CN[key]) return ROOM_CN[key];
  const hit = Object.keys(ROOM_CN).find((k) => key === k || key.startsWith(k + ' ') || key.endsWith(' ' + k));
  return hit ? ROOM_CN[hit] : raw;
};

async function post(host, buf, name, mime, ratio) {
  const fd = new FormData();
  fd.append('file', new Blob([buf], { type: mime }), name);
  fd.append('ratio_mm_per_pixel', String(ratio));
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 180000);
  const res = await fetch(host + '/floorplan/vectorize', { method: 'POST', body: fd, signal: ctrl.signal });
  clearTimeout(t);
  return await res.json();
}

function buildGraph(model) {
  const nodes = []; const edges = []; let n = 0;
  const nid = (p) => p + '_' + (++n);
  (model.levels || []).forEach((lv, li) => {
    const lid = nid('level');
    nodes.push({ id: lid, nodeType: 'Level', properties: { name: lv.name || ('L' + (li + 1)), elevation: lv.elevation || 0 } });
    (lv.rooms || []).forEach((r) => { const id = nid('room'); nodes.push({ id, nodeType: 'Room', properties: { name: r.name, boundary: r.boundary || [], area: r.area || 0, namePoint: r.namePoint || null } }); edges.push({ source: id, target: lid, edgeType: 'belongsTo', properties: {} }); });
    (lv.walls || []).forEach((w) => { const id = nid('wall'); nodes.push({ id, nodeType: 'Wall', properties: { startPoint: w.startPoint, endPoint: w.endPoint, thickness: w.thickness || 100, height: w.height || 2800 } }); edges.push({ source: id, target: lid, edgeType: 'belongsTo', properties: {} }); });
    (lv.doors || []).forEach((d) => { const id = nid('door'); nodes.push({ id, nodeType: 'Door', properties: { point: d.point, width: d.width || 900, height: d.height || 2100 } }); edges.push({ source: id, target: lid, edgeType: 'belongsTo', properties: {} }); });
    (lv.windows || []).forEach((w) => { const id = nid('window'); nodes.push({ id, nodeType: 'Window', properties: { point: w.point, width: w.width || 1200, height: w.height || 1500, sillHeight: w.sillHeight || 900 } }); edges.push({ source: id, target: lid, edgeType: 'belongsTo', properties: {} }); });
  });
  return { nodes, edges, meta: { version: '1.0.0', generator: 'aqara-floorplan-mcp', nodeCount: nodes.length, edgeCount: edges.length } };
}

async function vectorize(args) {
  const abs = String(args.image_path || '');
  if (!abs || !fs.existsSync(abs)) throw new Error('找不到图片：' + abs);
  const PROJECT_DIR = projectDir();
  if (!PROJECT_DIR) throw new Error('未配置项目目录（请先在客户端切换/打开项目）');
  const ratio = Number(args.ratio_mm_per_pixel) > 0 ? Number(args.ratio_mm_per_pixel) : 9;
  const buf = fs.readFileSync(abs);
  const ext = path.extname(abs).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : 'image/jpeg';
  let data = null; let lastErr = '';
  for (const host of HOSTS) {
    try {
      const j = await post(host, buf, path.basename(abs), mime, ratio);
      if (j && j.status === 'success' && j.data) { data = j.data; break; }
      lastErr = (j && j.message) || 'unknown';
      if (j && j.error_code === 1001) break;
    } catch (e) { lastErr = (e && e.message) || String(e); }
  }
  if (!data) throw new Error('矢量化失败：' + lastErr);

  const meta = data.meta || {};
  const levels = Array.isArray(data.levels) ? data.levels : [];
  const h = (meta.imageSize && meta.imageSize[1]) || 0;
  if (meta.axis && meta.axis.y === 'down') {
    const fy = (v) => (typeof v === 'number' ? Math.round((h - v) * 1000) / 1000 : v);
    levels.forEach((lv) => {
      (lv.walls || []).forEach((w) => { if (w.startPoint) w.startPoint.y = fy(w.startPoint.y); if (w.endPoint) w.endPoint.y = fy(w.endPoint.y); });
      (lv.doors || []).forEach((d) => { if (d.point) d.point.y = fy(d.point.y); });
      (lv.windows || []).forEach((d) => { if (d.point) d.point.y = fy(d.point.y); });
      (lv.rooms || []).forEach((r) => { if (Array.isArray(r.boundary)) r.boundary = r.boundary.map((pt) => [pt[0], fy(pt[1])]); });
      (lv.zones || []).forEach((r) => { if (Array.isArray(r.boundary)) r.boundary = r.boundary.map((pt) => [pt[0], fy(pt[1])]); });
    });
  }
  const seen = {};
  levels.forEach((lv) => [...(lv.rooms || []), ...(lv.zones || [])].forEach((r) => { const cn = cnName(r.name); seen[cn] = (seen[cn] || 0) + 1; r.name = seen[cn] > 1 ? cn + ' ' + seen[cn] : cn; }));

  const model = { meta: Object.assign({}, meta, { version: '2.0.0', units: { length: 'mm' } }), levels, devices: data.devices || [] };
  const dir = path.join(PROJECT_DIR, 'library', 'generated');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  const mf = 'floorplan_' + stamp + '.json';
  fs.writeFileSync(path.join(dir, mf), JSON.stringify(model, null, 2));
  const graph = buildGraph(model);
  const gf = 'floorplan_' + stamp + '_graph.json';
  fs.writeFileSync(path.join(dir, gf), JSON.stringify(graph, null, 2));

  const stPath = path.join(PROJECT_DIR, 'state.json');
  let st = {};
  try { st = JSON.parse(fs.readFileSync(stPath, 'utf8')); } catch (_) {}
  const lv0 = levels[0] || {};
  st.ontology = Object.assign({}, st.ontology, {
    model: { file: 'generated/' + mf, units: 'mm', projectName: '户型图矢量化', source: path.basename(abs), sourcePath: abs, ratioEstimated: !(Number(args.ratio_mm_per_pixel) > 0), ratio, levels: [{ rooms: lv0.rooms || [] }] },
    graph: { file: 'generated/' + gf, nodeCount: graph.nodes.length, edgeCount: graph.edges.length },
  });
  st.rooms = (lv0.rooms || []).map((r, i) => ({ name: r.name || ('房间 ' + (i + 1)), kind: 'Room' }));
  const spName = '户型 ' + stamp.slice(8, 10) + ':' + stamp.slice(10, 12) + ':' + stamp.slice(12, 14);
  st.spaces = (st.spaces || []).filter((x) => x.modelFile !== 'generated/' + mf);
  const spId = 'sp_' + Math.random().toString(36).slice(2, 8);
  st.spaces.push({ id: spId, name: spName, modelFile: 'generated/' + mf, graphFile: 'generated/' + gf, kind: 'model', ratioEstimated: !(Number(args.ratio_mm_per_pixel) > 0), ratio, sourceImage: abs });
  st.activeSpace = spId;
  fs.writeFileSync(stPath, JSON.stringify(st, null, 2));

  return {
    ok: true,
    modelFile: 'generated/' + mf,
    graphFile: 'generated/' + gf,
    rooms: (lv0.rooms || []).map((r) => r.name),
    counts: { walls: (lv0.walls || []).length, doors: (lv0.doors || []).length, windows: (lv0.windows || []).length },
    mmPerPixel: (meta.scale && meta.scale.mm_per_pixel) || ratio,
    estimatedRatio: !(Number(args.ratio_mm_per_pixel) > 0),
  };
}

function readState() {
  const dir = projectDir();
  if (!dir) throw new Error('未配置项目目录（请先在客户端切换/打开项目）');
  const p = path.join(dir, 'state.json');
  return { dir, path: p, st: JSON.parse(fs.readFileSync(p, 'utf8')) };
}
function listSpaces() {
  const { st } = readState();
  const spaces = (st.spaces || []).map((x) => ({ id: x.id, name: x.name, kind: x.kind || 'model', modelFile: x.modelFile, graphFile: x.graphFile || '' }));
  return { ok: true, active: st.activeSpace || '', activeName: ((st.spaces || []).find((x) => x.id === st.activeSpace) || {}).name || '', spaces };
}
function switchSpace(q) {
  const { path: sp, st } = readState();
  const key = String(q || '').trim();
  const list = st.spaces || [];
  if (!list.length) throw new Error('当前项目还没有空间（先粘贴户型图或导入模型）');
  let hit = list.find((x) => x.id === key)
    || list.find((x) => (x.name || '') === key)
    || list.find((x) => (x.name || '').includes(key) || key.includes(x.name || ''));
  if (!hit) throw new Error('找不到空间：' + key + '（可选：' + list.map((x) => x.name).join(' / ') + '）');
  st.activeSpace = hit.id;
  st.ontology = Object.assign({}, st.ontology, { model: { file: hit.modelFile, units: 'mm', projectName: hit.name } });
  if (hit.graphFile) st.ontology.graph = { file: hit.graphFile };
  else delete st.ontology.graph;
  fs.writeFileSync(sp, JSON.stringify(st, null, 2));
  return { ok: true, active: hit.id, name: hit.name, modelFile: hit.modelFile, graphFile: hit.graphFile || '' };
}

function findSpace(st, q) {
  const key = String(q || '').trim();
  const list = st.spaces || [];
  return list.find((x) => x.id === key)
    || list.find((x) => (x.name || '') === key)
    || list.find((x) => (x.name || '').includes(key) || key.includes(x.name || '')) || null;
}
function renameSpace(args) {
  const { path: sp, st } = readState();
  const hit = findSpace(st, args.space);
  if (!hit) throw new Error('找不到空间：' + args.space);
  const name = String(args.name || '').trim();
  if (!name) throw new Error('名称不能为空');
  hit.name = name.slice(0, 40);
  if (st.activeSpace === hit.id && st.ontology && st.ontology.model) st.ontology.model.projectName = hit.name;
  fs.writeFileSync(sp, JSON.stringify(st, null, 2));
  return { ok: true, id: hit.id, name: hit.name };
}
function deleteSpace(args) {
  const { path: sp, st } = readState();
  const hit = findSpace(st, args.space);
  if (!hit) throw new Error('找不到空间：' + args.space);
  st.spaces = (st.spaces || []).filter((x) => x.id !== hit.id);
  st.hiddenSpaces = Array.from(new Set([...(st.hiddenSpaces || []), hit.modelFile].filter(Boolean)));
  if (st.activeSpace === hit.id) {
    const next = st.spaces[0];
    st.activeSpace = next ? next.id : '';
    if (next) { st.ontology = Object.assign({}, st.ontology, { model: { file: next.modelFile, units: 'mm', projectName: next.name } }); if (next.graphFile) st.ontology.graph = { file: next.graphFile }; else delete st.ontology.graph; }
    else st.ontology = {};
  }
  fs.writeFileSync(sp, JSON.stringify(st, null, 2));
  return { ok: true, removed: hit.name, left: st.spaces.map((x) => x.name), active: st.activeSpace };
}

function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }

async function handle(msg) {
  const id = msg.id; const method = msg.method;
  if (id === undefined || id === null) return;
  if (method === 'initialize') { send({ jsonrpc: '2.0', id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'aqara-floorplan', version: '1.0.0' } } }); return; }
  if (method === 'ping') { send({ jsonrpc: '2.0', id, result: {} }); return; }
  if (method === 'tools/list') { send({ jsonrpc: '2.0', id, result: { tools: TOOLS } }); return; }
  if (method === 'tools/call') {
    const name = msg.params && msg.params.name;
    const args = (msg.params && msg.params.arguments) || {};
    try {
      let data;
      if (name === 'list_spaces') data = listSpaces();
      else if (name === 'switch_space') data = switchSpace(args.space);
      else if (name === 'rename_space') data = renameSpace(args);
      else if (name === 'delete_space') data = deleteSpace(args);
      else if (name === 'vectorize_floorplan') data = await vectorize(args);
      else throw new Error('unknown tool: ' + name);
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(data) }] } });
    } catch (e) {
      send({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: '户型图矢量化失败：' + (e && e.message) }] } });
    }
    return;
  }
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found: ' + method } });
}

let buf = '';
let pending = 0;
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => {
  buf += c; let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg = null; try { msg = JSON.parse(line); } catch (_) { continue; }
    pending++;
    Promise.resolve(handle(msg)).catch(() => {}).finally(() => { pending--; });
  }
});
// stdin 关闭后不要立刻退出：等正在处理的调用把结果写完
process.stdin.on('end', () => {
  const t0 = Date.now();
  const wait = () => {
    if (pending === 0 || Date.now() - t0 > 200000) process.exit(0);
    setTimeout(wait, 100);
  };
  wait();
});
