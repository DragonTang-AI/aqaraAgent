#!/usr/bin/env node
'use strict';

/**
 * Aqara Studio MCP 服务器（stdio）
 * ---------------------------------------------------------------
 * 让 Agent 通过 mcp__studio__* 工具直接查询/控制 Studio。
 *  - 读工具：studio_devices / studio_scenes / studio_automations / studio_device_state
 *  - 写工具：studio_control / studio_create_scene / studio_space_graph_import
 *            （一律要求参数 confirm:true，否则拒绝执行）
 *
 * 凭据：从 AQARA_STUDIO_CRED_FILE 指向的 JSON 读取 { baseUrl, token }（本地、不入库）。
 */

const fs = require('node:fs');
const crypto = require('node:crypto');

const CRED_FILE = process.env.AQARA_STUDIO_CRED_FILE || '';
let cred = { baseUrl: '', token: '' };
try {
  if (CRED_FILE && fs.existsSync(CRED_FILE)) cred = Object.assign(cred, JSON.parse(fs.readFileSync(CRED_FILE, 'utf8')));
} catch (_) {}

const BASE = String(cred.baseUrl || process.env.AQARA_STUDIO_BASE_URL || '').replace(/\/+$/, '');
const TOKEN = cred.token || process.env.AQARA_STUDIO_TOKEN || '';

const headers = () => ({
  'Content-Type': 'application/json',
  'Authorization': 'Bearer ' + TOKEN,
  'ClientId': 'aqara-desktop',
  'Device-Unique-Id': 'aqara-desktop',
  'Time': String(Date.now()),
  'Nonce': crypto.randomBytes(8).toString('hex'),
  'Lang': 'zh',
});

async function req(method, path, body) {
  if (!BASE || !TOKEN) throw new Error('未配置 Studio 凭据（AQARA_STUDIO_CRED_FILE）');
  const res = await fetch(BASE + path, { method, headers: headers(), body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch (_) { data = text; }
  if (!res.ok) throw new Error('HTTP ' + res.status + (data && data.message ? (': ' + data.message) : ''));
  return (data && typeof data === 'object' && 'data' in data) ? data.data : data;
}
const unwrapList = (b) => Array.isArray(b) ? b : ((b && (b.data || b.list)) || []);

const TOOLS = [
  { name: 'studio_devices', description: '列出 Studio 中的设备（只读）。', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'studio_scenes', description: '列出 Studio 中的场景（只读）。', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'studio_automations', description: '列出 Studio 中的自动化（只读）。', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  {
    name: 'studio_control',
    description: '控制 Studio 设备（写操作，需 confirm:true）。',
    inputSchema: { type: 'object', properties: {
      deviceId: { type: 'string' }, endpointId: { type: 'number' }, functionCode: { type: 'string' },
      traitCode: { type: 'string' }, value: {}, confirm: { type: 'boolean' },
    }, required: ['deviceId', 'endpointId', 'functionCode', 'traitCode', 'confirm'], additionalProperties: false },
  },
  {
    name: 'studio_create_scene',
    description: '在 Studio 创建场景（写操作，需 confirm:true）。',
    inputSchema: { type: 'object', properties: { name: { type: 'string' }, actions: { type: 'array' }, confirm: { type: 'boolean' } }, required: ['name', 'confirm'], additionalProperties: false },
  },
  {
    name: 'studio_space_graph_import',
    description: '导入空间图到 Studio（写操作，需 confirm:true）。',
    inputSchema: { type: 'object', properties: { ontology: { type: 'object' }, mode: { type: 'string' }, confirm: { type: 'boolean' } }, required: ['ontology', 'confirm'], additionalProperties: false },
  },
];

async function callTool(name, a) {
  a = a || {};
  if (name === 'studio_devices') return { devices: unwrapList(await req('GET', '/open/api/v1/devices')) };
  if (name === 'studio_scenes') return { scenes: unwrapList(await req('GET', '/open/api/v1/scenes?pageNum=1&pageSize=200&orderBy=createTime%20desc')) };
  if (name === 'studio_automations') return { automations: unwrapList(await req('GET', '/open/api/v1/automations?pageNum=1&pageSize=200&orderBy=createTime%20desc')) };
  if (name === 'studio_control') {
    if (!a.confirm) throw new Error('写操作被拦：请显式传 confirm:true');
    const r = await req('POST', '/open/api/v1/devices/trait/execute', { data: [{ deviceId: a.deviceId, endpointId: a.endpointId, functionCode: a.functionCode, traitCode: a.traitCode, value: a.value }] });
    const failures = Array.isArray(r) ? r : [];
    return { ok: failures.length === 0, failures };
  }
  if (name === 'studio_create_scene') {
    if (!a.confirm) throw new Error('写操作被拦：请显式传 confirm:true');
    const id = await req('POST', '/open/api/v1/scenes', { name: a.name, config: { actions: a.actions || [] } });
    return { sceneId: id };
  }
  if (name === 'studio_space_graph_import') {
    if (!a.confirm) throw new Error('写操作被拦：请显式传 confirm:true');
    const m = a.mode || 'replace_conflicts';
    return { result: await req('POST', '/open/api/v1/space-graph/import?mode=' + encodeURIComponent(m), a.ontology) };
  }
  throw new Error('unknown tool: ' + name);
}

function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }

async function handle(msg) {
  const id = msg.id, method = msg.method;
  if (id === undefined || id === null) return;
  if (method === 'initialize') { send({ jsonrpc: '2.0', id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'aqara-studio', version: '1.0.0' } } }); return; }
  if (method === 'ping') { send({ jsonrpc: '2.0', id, result: {} }); return; }
  if (method === 'tools/list') { send({ jsonrpc: '2.0', id, result: { tools: TOOLS } }); return; }
  if (method === 'tools/call') {
    try {
      const data = await callTool((msg.params || {}).name, (msg.params || {}).arguments);
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(data) }] } });
    } catch (e) {
      send({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: 'Studio 调用失败：' + (e && e.message) }] } });
    }
    return;
  }
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found: ' + method } });
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => {
  buf += c; let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let m = null; try { m = JSON.parse(line); } catch (_) { continue; }
    Promise.resolve(handle(m)).catch(() => {});
  }
});
// stdin 关闭后不要立刻退出：等待进行中的请求返回（生产环境由 dsh 持有 stdin，不受影响）
process.stdin.on('end', () => setTimeout(() => process.exit(0), 1500));
