'use strict';
// 记忆提炼：后台独立调用模型，完全不进入对话（不产生消息、不占用会话上下文）。
//
// 为什么不用对话：早期实现是把提示词模拟成用户消息发进 dsh 会话，用户会看到那段系统文案，
// 而且会污染当前对话上下文、消耗会话 token。这里改成直接读本机 dsh 的模型配置调 OpenAI 兼容接口。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const yaml = require('js-yaml');

const DSH_HOME = () => process.env.DSH_HOME || path.join(os.homedir(), '.dsh');

const readYaml = (p) => {
  try { return yaml.load(fs.readFileSync(p, 'utf8')) || {}; } catch (_) { return {}; }
};

// 解析「当前默认模型」的连接信息：{ provider, model, baseURL, apiKey }
function resolveModelConfig() {
  const home = DSH_HOME();
  const settings = readYaml(path.join(home, 'settings.yaml'));
  const def = (settings && settings['agent-default-model']) || {};
  const providerId = def.provider || '';
  const modelId = def.model || '';

  // provider 定义可能挂在 llm-pi-ai / llm-* 等不同段落下
  let providers = {};
  for (const key of Object.keys(settings || {})) {
    const sec = settings[key];
    if (sec && typeof sec === 'object' && sec.providers && typeof sec.providers === 'object') {
      providers = Object.assign(providers, sec.providers);
    }
  }
  const prov = providers[providerId] || {};
  const baseURL = String(prov.baseURL || '').replace(/\/+$/, '');
  const keyEnv = prov.apiKeyEnv || '';

  // 密钥：优先 credentials 文件里的 env 名，其次 provider 内联 apiKey
  const creds = readYaml(path.join(home, '.credentials.yaml'));
  let apiKey = '';
  if (keyEnv && creds && typeof creds[keyEnv] === 'string') apiKey = creds[keyEnv].trim();
  if (!apiKey && typeof prov.apiKey === 'string') apiKey = prov.apiKey.trim();

  return { provider: providerId, model: modelId, baseURL, apiKey, ok: !!(baseURL && modelId && apiKey) };
}

const PROMPT_HEAD = '你是一个记忆整理助手。请阅读下面的对话片段，提炼出值得长期记住的项目事实、用户偏好或明确决策。\n' +
  '规则：\n' +
  '1. 只输出一个 JSON 数组，不要输出任何解释文字；没有值得记的内容就输出 []。\n' +
  '2. 每项格式：{"type":"fact|preference|pattern|decision","text":"……"}，text 用简洁中文陈述句，不超过 80 字。\n' +
  '3. 不要重复「已有记忆」里已经记录过的内容，也不要记录一次性的临时信息（如某次文件路径、某次调试细节）。\n' +
  '4. 标准双引号、单行紧凑。';

function buildUserPrompt(messages, existingSummary) {
  const lines = (messages || []).map((m, i) => `[${i + 1}] 用户：${m.text}`).join('\n');
  return '已有记忆（据此去重）：\n' + (existingSummary || '（暂无）') +
    '\n\n本次对话片段：\n' + lines;
}

// 从模型输出里抽 JSON 数组
function parseItems(content) {
  const raw = String(content || '');
  const m = raw.match(/\[\s*\{[\s\S]*?\}\s*\]/);
  if (!m) return [];
  try {
    const arr = JSON.parse(m[0]);
    if (!Array.isArray(arr)) return [];
    return arr.filter((x) => x && typeof x.text === 'string' && x.text.trim())
      .map((x) => ({
        type: ['fact', 'preference', 'pattern', 'decision'].includes(x.type) ? x.type : 'fact',
        text: String(x.text).trim().slice(0, 200),
      }));
  } catch (_) { return []; }
}

// 调用模型；超时/失败都返回 { ok:false }，调用方只记日志，不打扰用户
async function distill({ messages, existingSummary, timeoutMs = 60000 }) {
  const cfg = resolveModelConfig();
  if (!cfg.ok) return { ok: false, reason: '未找到可用的模型配置（baseURL/model/apiKey）', items: [] };
  const body = {
    model: cfg.model,
    messages: [
      { role: 'system', content: PROMPT_HEAD },
      { role: 'user', content: buildUserPrompt(messages, existingSummary) },
    ],
    temperature: 0.2,
    max_tokens: 800,
    stream: false,
  };
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, timeoutMs);
  try {
    const res = await fetch(cfg.baseURL + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status}: ${text.slice(0, 200)}`, items: [] };
    let json = null;
    try { json = JSON.parse(text); } catch (_) { return { ok: false, reason: '返回不是 JSON', items: [] }; }
    const content = json && json.choices && json.choices[0] && json.choices[0].message
      ? json.choices[0].message.content : '';
    return { ok: true, items: parseItems(content), model: cfg.model, provider: cfg.provider };
  } catch (e) {
    return { ok: false, reason: (e && e.name === 'AbortError') ? '模型调用超时' : (e && e.message), items: [] };
  } finally { clearTimeout(timer); }
}

module.exports = { distill, resolveModelConfig, parseItems };
