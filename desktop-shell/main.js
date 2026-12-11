'use strict';

/**
 * Aqara 空间智能桌面端 —— Electron 外壳（主进程）
 * ---------------------------------------------------------------
 * 布局：左「dsh 智能体对话」 + 右「Aqara 空间工作台（3D 数字孪生）」，两栏并排。
 * 能力：
 *   - 启动画面 → 拉起本地 dsh → 双栏窗口
 *   - 品牌注入（把 dsh UI 的 DeepSeek 品牌换成 Aqara）
 *   - persona 覆盖（dsh --patch）
 *   - 系统托盘 + 原生菜单（垂直行业入口）
 *
 * 关键约束（见 README.md）：
 *   - 必须用「真 Node」（/usr/local/bin/node），不能用 Electron 内核 node
 *   - dsh 必须用「源码模式」（tsx + apps/cli/src/bin.ts）
 * ---------------------------------------------------------------------------
 */

const { app, BrowserWindow, WebContentsView, dialog, shell, Tray, Menu, nativeImage, ipcMain, screen, safeStorage } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const floorplanVectorLib = require('./lib/floorplan-vector');
const memoryDistill = require('./lib/memory-distill');

app.setName('Aqara 空间智能');

// ---------- 配置（可用环境变量覆盖）----------
// 打包模式：harness 随 App 打进 Resources，用 Electron 自带二进制当 Node（免外部依赖）。
// 开发模式：沿用本机 deepseek-harness + /usr/local/bin/node。
const PACKAGED = app.isPackaged;
const BUNDLED_HARNESS = path.join(process.resourcesPath || '', 'harness');
const DSH_REPO = process.env.AQARA_DSH_REPO
  || (PACKAGED ? BUNDLED_HARNESS : path.resolve(__dirname, '../../deepseek-harness'));
const REAL_NODE = process.env.AQARA_NODE || (PACKAGED ? path.join(process.resourcesPath || '', 'node') : '/usr/local/bin/node');
const NODE_AS_ELECTRON = false; // 打包版用内嵌真实 node（tsx 路径解析需要真 node，Electron-as-Node 不兼容）
const HOST = '127.0.0.1';
const WINDOW_TITLE = 'Aqara 空间智能';
const STARTUP_TIMEOUT_MS = 120_000;
const npmRegistry = process.env.AQARA_NPM_REGISTRY || 'https://registry.npmmirror.com';
const PANEL_MIN = 300, PANEL_MAX = 520, PANEL_RATIO = 0.30;
const SPLIT_W = 8; // 左右两栏之间的可拖拽分隔条宽度
const RAIL_W = 46; // 收起预览区后保留的窄条宽度（带「展开」入口）

const ICON_PNG = path.join(__dirname, 'build', 'icon.png');
const TRAY_ICON = path.join(__dirname, 'build', 'trayTemplate.png');
const SPLASH_HTML = path.join(__dirname, 'splash.html');
const BRAND_SCRIPT = path.join(__dirname, 'branding', 'aqara-brand.js');
const DSH_PRELOAD = path.join(__dirname, 'branding', 'dsh-preload.js');
const WORDMARK_PNG = path.join(__dirname, 'build', 'aqara-wordmark.png');
const MARK_PNG = path.join(__dirname, 'build', 'aqara-logo.png');
const PERSONA_YML = path.join(__dirname, 'branding', 'aqara-persona.yml');
const PANEL_HTML = path.join(__dirname, 'workspace', 'index.html');
const PANEL_PRELOAD = path.join(__dirname, 'workspace', 'preload.js');
const SPLITTER_HTML = path.join(__dirname, 'workspace', 'splitter.html');
// 独立页面（整窗覆盖对话区，如「搭子·技能·连接器」）
const PARTNERS_HTML = path.join(__dirname, 'workspace', 'partners.html');
const PARTNERS_PRELOAD = path.join(__dirname, 'workspace', 'partners-preload.js');
const SPLITTER_PRELOAD = path.join(__dirname, 'workspace', 'splitter-preload.js');
// 多项目：每个项目 = projects/<name>/ 目录（= dsh 工作区），state.json 在项目目录内
// 打包版：可写数据放到 userData（app.asar 只读），首次启动从内置示例复制
const USER_DATA_DIR = PACKAGED ? app.getPath('userData') : __dirname;
const PROJECTS_ROOT = path.join(USER_DATA_DIR, 'projects');
const BUNDLED_PROJECTS_ROOT = path.join(process.resourcesPath || '', 'projects');
const PARTNERS_FILE = path.join(USER_DATA_DIR, 'partners.json'); // 搭子数据（打包版可写）
const BUNDLED_PARTNERS_FILE = path.join(__dirname, 'partners.json');
// dsh 技能目录（技能写在这里 → dsh 会实时发现并供 Agent 调用）
// 打包版用独立配置目录（userData/.dsh），与开发版的 ~/.dsh 隔离：
// 开发版保持公司 key（aqara-maas），打包版用内置新 key（DeepSeek 官方），互不覆盖
function packagedDshHome() { try { return path.join(app.getPath('userData'), '.dsh'); } catch (_) { return path.join(os.homedir(), '.dsh'); } }
const DSH_HOME_DIR = process.env.DSH_HOME || (PACKAGED ? packagedDshHome() : path.join(os.homedir(), '.dsh'));
const SKILLS_DIR = path.join(DSH_HOME_DIR, 'skills');
const SKILLS_DISABLED_DIR = path.join(SKILLS_DIR, '.disabled');
// 连接器（MCP）注册表 + 写入 dsh 的真实 patch 配置
// 跨作用域持有（户型图监听/项目标记）
let __readMemory = null;
let __writeMemory = null;
let __memoryPath = null;
let __consolidateMemory = null;
let __watchFloorplan = null;
let __syncActiveProject = null;
const CONNECTORS_FILE = path.join(USER_DATA_DIR, 'connectors.json');
const BUNDLED_CONNECTORS_FILE = path.join(__dirname, 'connectors.json');
const MCP_PATCH_FILE = path.join(DSH_HOME_DIR, 'profiles', 'web', 'cordis.patch.yml');
// 资料库（真实文件目录）
const LIB_IMG_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.heic']);
const LIB_DOC_EXT = new Set(['.pdf', '.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx', '.txt', '.md', '.json', '.csv']);
// 资料库按项目独立：<projectDir>/library
const LEGACY_LIBRARY_DIR = path.join(__dirname, 'library');
const libraryDir = (name) => path.join(projectDirOf(name), 'library');
function migrateLegacyLibrary() {  try {
    if (!fs.existsSync(LEGACY_LIBRARY_DIR)) return;
    const names = fs.readdirSync(LEGACY_LIBRARY_DIR).filter((n) => !n.startsWith('.'));
    if (!names.length) return;
    const dst = libraryDir();
    fs.mkdirSync(dst, { recursive: true });
    for (const n of names) {
      const s = path.join(LEGACY_LIBRARY_DIR, n);
      const d = path.join(dst, n);
      if (fs.existsSync(d)) continue;
      try { fs.renameSync(s, d); } catch (_) { try { fs.copyFileSync(s, d); } catch (_) {} }
    }
    console.log('[shell] 旧资料库已迁移到项目：', dst);
  } catch (_) {}
}

// 安装随应用内置的技能到 ~/.dsh/skills（不覆盖已有，避免覆盖用户修改）
function installBundledSkills() {
  try {
    const srcRoot = path.join(__dirname, 'skills');
    if (!fs.existsSync(srcRoot)) return;
    fs.mkdirSync(SKILLS_DIR, { recursive: true });
    for (const d of fs.readdirSync(srcRoot, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const src = path.join(srcRoot, d.name);
      if (!fs.existsSync(path.join(src, 'SKILL.md'))) continue;
      const dest = path.join(SKILLS_DIR, d.name);
      // 同步覆盖：内置技能随产品迭代，旧安装机器也要能拿到更新（曾因跳过已存在目录导致升级不生效）
      const existed = fs.existsSync(dest);
      fs.cpSync(src, dest, { recursive: true, force: true });
      console.log('[shell] 内置技能' + (existed ? '已同步 →' : '已安装 →'), d.name);
    }
  } catch (e) { console.error('[shell] 安装内置技能失败:', e && e.message); }
}
// 凭据中心（系统加密存储）—— 打包版放 userData
const SECURE_DIR = path.join(USER_DATA_DIR, 'secure');
const CRED_FILE = path.join(SECURE_DIR, 'credentials.enc');
// Blender 连接器
const BLENDER_SUPPORT = path.join(os.homedir(), 'Library', 'Application Support', 'Blender');
const BLENDER_ADDON_SRC = path.join(__dirname, 'connectors', 'blender-addon');
const BLENDER_MCP_SCRIPT = path.join(__dirname, 'connectors', 'blender-mcp.js');
let currentProject = restoreCurrentProject();
function projectDirOf(name) { return path.join(PROJECTS_ROOT, name || currentProject); }
function statePathOf(name) { return path.join(PROJECTS_ROOT, name || currentProject, 'state.json'); }
// 启动时恢复上次项目（旧代码硬编码 '示例户型'，导致右栏总停在示例项目，与左栏实际工作区错位）
function restoreCurrentProject() {
  const ok = (n) => !!n && fs.existsSync(path.join(PROJECTS_ROOT, n, 'state.json'));
  let saved = '';
  try {
    const f = path.join(USER_DATA_DIR, '.current-project');
    if (fs.existsSync(f)) saved = path.basename(fs.readFileSync(f, 'utf8').trim());
  } catch (_) {}
  const env = process.env.AQARA_PROJECT || '';
  if (ok(saved)) return saved;
  if (ok(env)) return env;
  try {
    const first = fs.readdirSync(PROJECTS_ROOT, { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(PROJECTS_ROOT, d.name, 'state.json')))
      .map((d) => d.name)[0];
    if (first) return first;
  } catch (_) {}
  return saved || env || '示例户型';
}

// ---------- 工作区数据（多项目 · state.json 驱动 + 实时监听）----------
function readState(name) {
  try { return JSON.parse(fs.readFileSync(statePathOf(name), 'utf8')); } catch (_) { return null; }
}
function listProjects() {
  try {
    return fs.readdirSync(PROJECTS_ROOT, { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(PROJECTS_ROOT, d.name, 'state.json')))
      .map((d) => d.name);
  } catch (_) { return []; }
}
function defaultState(name) {
  return {
    project: { name: name, area: 0, updatedAt: new Date().toISOString().slice(0, 10) },
    rooms: [
      { name: '客厅', c: [0, 1], w: 6, d: 4 },
      { name: '主卧', c: [-1.5, -2.5], w: 3, d: 3 },
      { name: '厨房', c: [1.5, -2.5], w: 3, d: 3 },
    ],
    devices: [
      { name: '客厅主灯', room: '客厅', status: 'ON', pos: [0, 1.2, 1] },
      { name: '人体存在传感器', room: '主卧', status: 'OK', pos: [-1.5, 1.0, -2.5] },
    ],
    // 不预置任何场景：标准场景/自动化属于「产物」，只有真正生成后才出现
    scenes: [],
    automations: [],
    files: [],
    board: { todo: [], doing: [], done: [] },
    tasks: [],
  };
}
// 让 dsh 的工作区表严格对齐桌面端项目列表。
// 两套数据原本各自独立（左栏是 dsh 自己的工作区表，右栏读 projects/ 目录），
// 导致左栏混入 Downloads 下的孤岛工作区，与右栏项目数量/名称对不上。
// 本函数只调整「工作区表」，不删除任何会话；原表整体备份，移出的项另存 orphans 文件可恢复。
let wsSyncInited = false;
// dsh 前端按会话 identity.cwd 匹配工作区；工作区 path 重绑时必须同步会话 cwd，
// 否则会话会掉进「未分组」（曾因只改 path 未改 cwd 导致历史对话"消失"）。
function syncSessionCwd(srcRoot, dstRoot) {
  try {
    const sp = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'storages', 'session_projcache.json');
    if (!fs.existsSync(sp)) return 0;
    const sd = JSON.parse(fs.readFileSync(sp, 'utf8'));
    const sessions = (sd.tables && sd.tables.sessions) || {};
    const srcAbs = path.resolve(srcRoot);
    let n = 0;
    for (const s of Object.values(sessions)) {
      const idn = s && s.identity;
      if (!idn || !idn.cwd) continue;
      if (path.resolve(idn.cwd) === srcAbs) { idn.cwd = dstRoot; n++; }
    }
    if (n) { try { fs.copyFileSync(sp, sp + '.bak-cwd-' + Date.now()); } catch (_) {} fs.writeFileSync(sp, JSON.stringify(sd, null, 2)); }
    if (n) console.log('[shell] 已同步会话 cwd →', dstRoot, '(' + n + ' 条)');
    return n;
  } catch (e) { console.error('[shell] 同步会话 cwd 失败:', e && e.message); return 0; }
}
// 全局对账：dsh 前端按 workspace.sessionIds 展示会话；若会话的 cwd 已指向某工作区
// 但未被登记进 sessionIds，就会掉进「未分组」（表现为"历史对话消失"）。
// 本函数按 cwd 严格匹配补齐登记，不抢别的项目的会话。
function reconcileWorkspaceSessions() {
  try {
    const base = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'storages');
    const wpath = path.join(base, 'workspace.json');
    const spath = path.join(base, 'session_projcache.json');
    if (!fs.existsSync(wpath) || !fs.existsSync(spath)) return;
    const wd = JSON.parse(fs.readFileSync(wpath, 'utf8'));
    const sd = JSON.parse(fs.readFileSync(spath, 'utf8'));
    const sessions = (sd.tables && sd.tables.sessions) || {};
    const byCwd = new Map();
    for (const [sid, s] of Object.entries(sessions)) {
      const cwd = s && s.identity && s.identity.cwd;
      if (!cwd) continue;
      const k = path.resolve(cwd);
      if (!byCwd.has(k)) byCwd.set(k, []);
      byCwd.get(k).push(sid);
    }
    let changed = 0;
    for (const w of Object.values((wd.tables && wd.tables.workspaces) || {})) {
      if (!w || !w.path) continue;
      const want = byCwd.get(path.resolve(w.path)) || [];
      const have = new Set(w.sessionIds || []);
      for (const sid of want) {
        if (have.has(sid)) continue;
        (w.sessionIds = w.sessionIds || []).push(sid);
        have.add(sid);
        changed++;
      }
    }
    if (changed) {
      try { fs.copyFileSync(wpath, wpath + '.bak-reconcile-' + Date.now()); } catch (_) {}
      fs.writeFileSync(wpath, JSON.stringify(wd, null, 2));
      console.log('[shell] 会话归位对账：补登记', changed, '条');
    }
  } catch (e) { console.error('[shell] 会话归位对账失败:', e && e.message); }
}
// ---------- 区外工作区 → 正式项目（接管）----------
// 左栏「+」新建的工作区会落在项目区外（常见于 ~/Downloads 或其它目录）。
// 这里把它复制进 projects/ 并重绑路径（保留历史会话），使其成为一等项目。
// 同名项目已存在时不再复制，直接重绑到已有项目 —— 否则每次接管都会产生 -2/-3 副本。
const ADOPT_MAX_BYTES = 100 * 1024 * 1024;
function dirSizeLimited(dir, limit) {
  let total = 0;
  const walk = (p2) => {
    if (total > limit) return;
    let ents = [];
    try { ents = fs.readdirSync(p2, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      if (total > limit) return;
      const fp = path.join(p2, e.name);
      if (e.isDirectory()) walk(fp);
      else { try { total += fs.statSync(fp).size; } catch (_) {} }
    }
  };
  walk(dir);
  return total;
}
// 返回接管的项目名；不需要/无法接管时返回 ''
function adoptWorkspaceEntry(w) {
  try {
    if (!w || !w.path) return '';
    const src = path.resolve(w.path);
    const base = path.resolve(PROJECTS_ROOT);
    if (path.dirname(src) === base) return '';           // 已经在项目区
    if (src === base || src.startsWith(base + path.sep)) return '';   // 别把项目区自己复制一遍
    if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) return '';
    const nm = path.basename(src) || '导入项目';
    const existing = path.join(base, nm);
    if (fs.existsSync(path.join(existing, 'state.json'))) {
      if (path.resolve(existing) === src) return '';
      w.path = existing; w.title = nm; w.updatedAt = new Date().toISOString();
      syncSessionCwd(src, existing);
      console.log('[shell] 区外工作区重绑到已有项目 →', nm, '（原目录：' + src + '）');
      return nm;
    }
    if (dirSizeLimited(src, ADOPT_MAX_BYTES + 1) > ADOPT_MAX_BYTES) return '';   // 太大 → 交给手动导入
    let name = nm, i = 2;
    while (fs.existsSync(path.join(base, name))) name = nm + '-' + i++;
    const dst = path.join(base, name);
    fs.mkdirSync(dst, { recursive: true });
    try { fs.cpSync(src, dst, { recursive: true, force: false, errorOnExist: false }); } catch (_) {}
    if (!fs.existsSync(path.join(dst, 'state.json'))) {
      fs.writeFileSync(path.join(dst, 'state.json'), JSON.stringify(defaultState(name), null, 2));
    }
    w.path = dst; w.title = name; w.updatedAt = new Date().toISOString();
    syncSessionCwd(src, dst);
    console.log('[shell] 区外工作区已接管为项目 →', name, '（原目录保留：' + src + '）');
    return name;
  } catch (e) { console.error('[shell] 接管工作区失败:', e && e.message); return ''; }
}

function syncDshWorkspaces() {
  try {
    const p = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'storages', 'workspace.json');
    if (!fs.existsSync(p)) return;
    try { fs.copyFileSync(p, p + '.bak-sync-' + Date.now()); } catch (_) {}
    const d = JSON.parse(fs.readFileSync(p, 'utf8'));
    d.tables = d.tables || {};
    const ws = d.tables.workspaces || (d.tables.workspaces = {});
    d.global = d.global || {};
    d.global.workspaceIds = Array.isArray(d.global.workspaceIds) ? d.global.workspaceIds : [];
    const names = listProjects();
    const want = new Set(names.map((n) => path.resolve(projectDirOf(n))));
    // 1) 不在项目区的工作区：小目录自动「接管」为正式项目（复制 + 重绑，保留会话），
    //    大目录才移出到 orphans 等用户手动导入。这样左栏「+」建到 Downloads 也不会再跑偏。
    // 接管逻辑见模块级 adoptWorkspaceEntry（运行期新建工作区也复用它）
    const adoptExternal = (w) => !!adoptWorkspaceEntry(w);
    const orphans = {};
    for (const [id, w] of Object.entries(ws)) {
      const wp = w && w.path ? path.resolve(w.path) : '';
      if (want.has(wp)) continue;
      if (adoptExternal(w)) continue;
      orphans[id] = w;
      delete ws[id];
      d.global.workspaceIds = d.global.workspaceIds.filter((x) => x !== id);
    }
    if (Object.keys(orphans).length) {
      const op = path.join(path.dirname(p), 'workspace.orphans.json');
      let old = {};
      try { old = JSON.parse(fs.readFileSync(op, 'utf8')); } catch (_) {}
      fs.writeFileSync(op, JSON.stringify(Object.assign({}, old, orphans), null, 2));
      console.log('[shell] dsh 工作区移出（已存 workspace.orphans.json）:', Object.keys(orphans).length, '个');
    }
    // 2) 补上桌面端有、dsh 表里缺的项目
    for (const n of names) {
      const wp = path.resolve(projectDirOf(n));
      if (Object.values(ws).some((w) => w && w.path && path.resolve(w.path) === wp)) continue;
      const id = require('node:crypto').randomUUID();
      const now = new Date().toISOString();
      ws[id] = { path: wp, title: n, sessionIds: [], createdAt: now, updatedAt: now };
      d.global.workspaceIds.push(id);
    }
    // 3) 标题跟随项目名
    for (const w of Object.values(ws)) { if (w && w.path) w.title = path.basename(w.path); }
    fs.writeFileSync(p, JSON.stringify(d, null, 2));
    wsSyncInited = false;   // 体积/时间戳变了，让联动轮询重新取基线
    console.log('[shell] dsh 工作区已对齐项目列表:', names.length, '个');
  } catch (e) { console.error('[shell] 同步 dsh 工作区失败:', e && e.message); }
}
function registerDshWorkspace(dir, title) {
  try {
    const p = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'storages', 'workspace.json');
    const d = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (Object.values(d.tables.workspaces).some((w) => w.path === dir)) return;
    const wid = require('node:crypto').randomUUID();
    const now = new Date().toISOString();
    d.tables.workspaces[wid] = { path: dir, title: title, sessionIds: [], createdAt: now, updatedAt: now };
    d.global.workspaceIds.push(wid);
    fs.writeFileSync(p, JSON.stringify(d, null, 2));
  } catch (e) { console.error('[shell] 注册 dsh 工作区失败:', e && e.message); }
}
// 从 dsh 工作区注册表里移除一个已删项目的目录（只移除登记，不动任何会话数据）
function unregisterDshWorkspace(dir) {
  try {
    const p = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'storages', 'workspace.json');
    if (!fs.existsSync(p)) return;
    const d = JSON.parse(fs.readFileSync(p, 'utf8'));
    const dead = Object.entries(d.tables.workspaces).filter(([, w]) => w && w.path === dir).map(([id]) => id);
    if (!dead.length) return;
    for (const id of dead) delete d.tables.workspaces[id];
    if (Array.isArray(d.global.workspaceIds)) d.global.workspaceIds = d.global.workspaceIds.filter((id) => !dead.includes(id));
    fs.writeFileSync(p, JSON.stringify(d, null, 2));
  } catch (e) { console.error('[shell] 注销 dsh 工作区失败:', e && e.message); }
}
function switchDshWorkspace(title) {
  if (!dshView || dshView.webContents.isDestroyed()) return;
  const namesJson = JSON.stringify(['选择工作区', ...listProjects(), title]);
  const code = `(async () => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const names = ${namesJson};
    const picker = [...document.querySelectorAll('button')].find(b => !b.disabled && names.includes((b.textContent||'').trim()));
    if (!picker) return 'no-picker';
    picker.click();
    await sleep(350);
    const menu = document.querySelector('[role="menu"]');
    if (!menu) return 'no-menu';
    const item = [...menu.querySelectorAll('[role="menuitem"]')].find(x => (x.textContent||'').includes(${JSON.stringify(title)}));
    if (!item) { document.body.click(); return 'no-item'; }
    item.click();
    await sleep(250);
    return 'switched';
  })()`;
  dshView.webContents.executeJavaScript(code)
    .then((r) => console.log('[shell] dsh 工作区切换:', title, '→', r))
    .catch((e) => console.error('[shell] 切换工作区失败:', e && e.message));
}
function sendState(name) {
  const s = readState(name);
  if (s && panelView && !panelView.webContents.isDestroyed()) {
    panelView.webContents.send('aqara:state', s);
    return true;
  }
  return false;
}

function startStateSync() {
  ipcMain.handle('aqara:get-state', () => readState());
  // ---------- 项目记忆（按项目隔离） ----------
  const memoryPath = () => path.join(projectDirOf(), 'memory.json');
  const memoryDefaults = () => ({ version: 1, updatedAt: '', flags: { read: true, write: true, consolidate: true }, items: [] });
  const readMemory = () => {
    try {
      const m = JSON.parse(fs.readFileSync(memoryPath(), 'utf8'));
      return Object.assign(memoryDefaults(), m, { flags: Object.assign(memoryDefaults().flags, m.flags || {}) });
    } catch (_) { return memoryDefaults(); }
  };
  __readMemory = readMemory;
  const writeMemory = (m) => {
    m.updatedAt = new Date().toISOString();
    fs.writeFileSync(memoryPath(), JSON.stringify(m, null, 2));
    return m;
  };
  const summarizeMemory = (m) => {
    const items = (m.items || []).filter((x) => x && x.text);
    if (!items.length) return '';
    const byType = { preference: '偏好', fact: '事实', pattern: '习惯', decision: '决策' };
    const lines = items.slice(0, 40).map((x) => '- [' + (byType[x.type] || '记忆') + '] ' + x.text);
    return '## 项目记忆（Agent 需遵守）\n' + lines.join('\n');
  };
  const consolidateMemory = (m) => {
    const seen = new Set(); const out = [];
    (m.items || []).forEach((x) => {
      if (!x || !x.text) return;
      const key = String(x.text).trim().toLowerCase().replace(/\s+/g, ' ');
      if (seen.has(key)) { const hit = out.find((y) => y.__k === key); if (hit) hit.hits = (hit.hits || 1) + 1; return; }
      seen.add(key); out.push(Object.assign({}, x, { __k: key, hits: x.hits || 1 }));
    });
    out.forEach((x) => delete x.__k);
    m.items = out.slice(-200);
    return m;
  };
  __writeMemory = writeMemory;
  __consolidateMemory = consolidateMemory;
  __memoryPath = memoryPath;
  ipcMain.handle('aqara:memory-get', () => {
    const m = readMemory();
    return { ok: true, flags: m.flags, items: m.items || [], summary: summarizeMemory(m), updatedAt: m.updatedAt, path: memoryPath(), project: (readProjState().project || {}).name };
  });
  ipcMain.handle('aqara:memory-set-flags', (_e, p) => {
    const m = readMemory();
    m.flags = Object.assign({}, m.flags, p || {});
    writeMemory(m);
    try { touchContext(); } catch (_) {}
    return { ok: true, flags: m.flags };
  });
  ipcMain.handle('aqara:memory-add', (_e, p) => {
    const m = readMemory();
    const text = String((p && p.text) || '').trim();
    if (!text) return { ok: false, reason: '内容不能为空' };
    m.items.push({ id: 'mm_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), type: (p && p.type) || 'fact', text: text.slice(0, 500), source: (p && p.source) || 'user', createdAt: new Date().toISOString(), hits: 1 });
    if (m.flags.consolidate) consolidateMemory(m);
    writeMemory(m);
    try { touchContext(); } catch (_) {}
    return { ok: true, items: m.items };
  });
  ipcMain.handle('aqara:memory-delete', (_e, p) => {
    const id = p && p.id != null ? p.id : p;
    if (!(p && p.confirm)) return { ok: false, reason: 'need_confirm', message: '删除记忆不可恢复，请确认' };
    const m = readMemory();
    const before = (m.items || []).length;
    m.items = (m.items || []).filter((x) => x.id !== id);
    writeMemory(m);
    try { touchContext(); } catch (_) {}
    auditLog({ method: 'memory.delete', params: { id }, ok: true, removed: before - (m.items || []).length });
    return { ok: true, items: m.items };
  });
  ipcMain.handle('aqara:memory-clear', (_e, p) => {
    if (!(p && p.confirm)) return { ok: false, reason: 'need_confirm', message: '清空记忆不可恢复，请确认' };
    const m = readMemory();
    const n = (m.items || []).length;
    m.items = [];
    writeMemory(m);
    try { touchContext(); } catch (_) {}
    auditLog({ method: 'memory.clear', params: { count: n }, ok: true });
    return { ok: true, items: [] };
  });
  ipcMain.handle('aqara:memory-consolidate', () => {
    const m = readMemory();
    consolidateMemory(m);
    writeMemory(m);
    return { ok: true, items: m.items };
  });

  // ---------- 空间（一个项目可有多个 3D 空间/户型） ----------
  const spStatePath = (name) => path.join(projectDirOf(name), 'state.json');
  const spRead = () => JSON.parse(fs.readFileSync(spStatePath(), 'utf8'));
  const spWrite = (st) => {
    fs.writeFileSync(spStatePath(), JSON.stringify(st, null, 2));
    try { fs.writeFileSync(path.join(USER_DATA_DIR, '.current-project'), projectDirOf(), 'utf8'); } catch (_) {}
  };
  const spLibDir = () => path.join(projectDirOf(), 'library', 'generated');
  const SPACE_NAME_CN = { 'spatial_model.json': '主空间', 'home.manifest.json': '主空间' };
  const guessSpaceName = (file) => {
    const base = path.basename(String(file || ''));
    if (SPACE_NAME_CN[base]) return SPACE_NAME_CN[base];
    const m = /^floorplan_(\d{8})?(\d{6})?(_graph)?\.json$/.exec(base);
    if (m && m[2]) return '户型 ' + m[2].slice(0, 2) + ':' + m[2].slice(2, 4) + ':' + m[2].slice(4, 6);
    return base.replace(/\.json$/i, '').replace(/_graph$/, '');
  };
  const modelRefOf = (sp) => ({ file: sp.modelFile, units: 'mm', projectName: sp.name, ratioEstimated: !!sp.ratioEstimated, ratio: sp.ratio || 0, sourcePath: sp.sourceImage || '' });
  const normalizeSpaces = (st) => {
    const hidden = new Set(Array.isArray(st.hiddenSpaces) ? st.hiddenSpaces : []);
    const spaces = (Array.isArray(st.spaces) ? st.spaces : []).filter((x) => !hidden.has(x.modelFile));
    const have = new Set(spaces.map((x) => x.modelFile));
    const m = (st.ontology && st.ontology.model && st.ontology.model.file) || '';
    if (m && !have.has(m)) {
      spaces.push({ id: 'sp_' + Math.random().toString(36).slice(2, 8), name: guessSpaceName(m), modelFile: m, graphFile: (st.ontology.graph && st.ontology.graph.file) || '', kind: 'model' });
      have.add(m);
    }
    // 扫描资料库 generated 里尚未登记的空间文件（models/graph）
    try {
      const dir = spLibDir();
      if (fs.existsSync(dir)) {
        fs.readdirSync(dir).filter((n) => /\.json$/i.test(n) && !/_graph\.json$/i.test(n) && /^(floorplan_|spatial_model)/i.test(n)).forEach((n) => {
          const rel = 'generated/' + n;
          if (have.has(rel) || hidden.has(rel)) return;
          const g = 'generated/' + n.replace(/\.json$/i, '_graph.json');
          spaces.push({ id: 'sp_' + Math.random().toString(36).slice(2, 8), name: guessSpaceName(n), modelFile: rel, graphFile: fs.existsSync(path.join(dir, n.replace(/\.json$/i, '_graph.json'))) ? g : '', kind: 'model' });
          have.add(rel);
        });
      }
    } catch (_) {}
    // GLB 资源也登记为空间（不可矢量化，但可加载预览）
    try {
      const roots = [path.join(projectDirOf(), 'library'), spLibDir()];
      roots.forEach((dir) => {
        if (!fs.existsSync(dir)) return;
        fs.readdirSync(dir).filter((n) => /\.glb$/i.test(n)).forEach((n) => {
          const rel = (dir === spLibDir() ? 'generated/' : '') + n;
          if (have.has(rel) || hidden.has(rel)) return;
          spaces.push({ id: 'sp_' + Math.random().toString(36).slice(2, 8), name: n.replace(/\.glb$/i, ''), modelFile: rel, graphFile: '', kind: 'glb' });
          have.add(rel);
        });
      });
    } catch (_) {}
    st.spaces = spaces;
    if (!st.activeSpace || !spaces.some((x) => x.id === st.activeSpace)) {
      st.activeSpace = m ? ((spaces.find((x) => x.modelFile === m) || {}).id || (spaces[0] && spaces[0].id) || '') : ((spaces[0] && spaces[0].id) || '');
    }
    return st;
  };
  const activeSpaceOf = (st) => (st.spaces || []).find((x) => x.id === st.activeSpace) || null;
  ipcMain.handle('aqara:list-spaces', () => {
    const st = spRead();
    const before = JSON.stringify(st.spaces || []);
    normalizeSpaces(st);
    if (JSON.stringify(st.spaces) !== before) spWrite(st);
    return { ok: true, spaces: st.spaces, activeSpace: st.activeSpace, project: (st.project || {}).name };
  });
  ipcMain.handle('aqara:rename-space', async (_e, p) => {
    try {
      const st = spRead();
      normalizeSpaces(st);
      const sp = (st.spaces || []).find((x) => x.id === (p && p.id));
      if (!sp) return { ok: false, reason: '空间不存在' };
      const name = String((p && p.name) || '').trim();
      if (!name) return { ok: false, reason: '名称不能为空' };
      sp.name = name.slice(0, 40);
      if (st.activeSpace === sp.id && st.ontology && st.ontology.model) st.ontology.model.projectName = sp.name;
      spWrite(st);
      try { touchContext(); } catch (_) {}
      if (panelView && !panelView.webContents.isDestroyed()) panelView.webContents.send('aqara:space-changed', { id: sp.id, name: sp.name });
      return { ok: true, space: { id: sp.id, name: sp.name } };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });
  ipcMain.handle('aqara:delete-space', async (_e, p) => {
    if (!(p && p.confirm)) return { ok: false, reason: 'need_confirm', message: '移除空间请确认' };
    try {
      const st = spRead();
      normalizeSpaces(st);
      const id = p && p.id;
      const idx = (st.spaces || []).findIndex((x) => x.id === id);
      if (idx < 0) return { ok: false, reason: '空间不存在' };
      const [removed] = st.spaces.splice(idx, 1);
      // 文件不删，避免误删资产；记录墓碑，避免被自动扫描重新加回
      st.hiddenSpaces = Array.from(new Set([...(st.hiddenSpaces || []), removed.modelFile].filter(Boolean)));
      const wasActive = st.activeSpace === id;
      if (wasActive) {
        const next = st.spaces[0];
        st.activeSpace = next ? next.id : '';
        if (next) {
          st.ontology = Object.assign({}, st.ontology, { model: modelRefOf(next) });
          if (next.graphFile) st.ontology.graph = { file: next.graphFile }; else delete st.ontology.graph;
        } else {
          st.ontology = {};
        }
      }
      spWrite(st);
      try { touchContext(); } catch (_) {}
      auditLog({ method: 'space.delete', params: { id, name: removed.name }, ok: true });
      if (panelView && !panelView.webContents.isDestroyed()) {
        panelView.webContents.send('aqara:space-removed', { id, wasActive });
        if (wasActive && st.activeSpace) panelView.webContents.send('aqara:space-changed', { id: st.activeSpace, name: (st.spaces[0] || {}).name || '' });
      }
      return { ok: true, removed: { id: removed.id, name: removed.name }, activeSpace: st.activeSpace, spaces: st.spaces.map((x) => ({ id: x.id, name: x.name })) };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });

  // 空间缩略图：模型类空间用房间多边形生成 SVG（GLB 无缩略图）
  const thumbCache = new Map();
  const svgThumbOf = (abs) => {
    try {
      if (!abs || !fs.existsSync(abs)) return null;
      const mt = fs.statSync(abs).mtimeMs;
      const cached = thumbCache.get(abs);
      if (cached && cached.mt === mt) return cached.svg;
      const model = JSON.parse(fs.readFileSync(abs, 'utf8'));
      const lv = (model.levels || [])[0] || {};
      const polys = []; const pts = [];
      [...(lv.rooms || []), ...(lv.zones || [])].forEach((r) => {
        const b = (r.boundary || []).map((pt) => (Array.isArray(pt) ? [pt[0], pt[1]] : [pt.x, pt.y])).filter((q) => Number.isFinite(q[0]) && Number.isFinite(q[1]));
        if (b.length >= 3) { polys.push(b); b.forEach((q) => pts.push(q)); }
      });
      (lv.walls || []).forEach((w) => { if (w.startPoint) pts.push([w.startPoint.x, w.startPoint.y]); if (w.endPoint) pts.push([w.endPoint.x, w.endPoint.y]); });
      if (!pts.length) return null;
      const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
      const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
      const pad = Math.max(50, (maxX - minX) * 0.06);
      const w = maxX - minX + pad * 2, h = maxY - minY + pad * 2;
      const fy = (y) => (maxY + minY) - y;
      const body = polys.map((b) => '<polygon points="' + b.map((q) => q[0] + ',' + fy(q[1])).join(' ') + '" fill="#efefec" stroke="#141414" stroke-width="' + Math.max(60, pad * 0.9) + '"/>').join('') +
        (lv.walls || []).filter((x) => x.startPoint && x.endPoint).map((x) => '<line x1="' + x.startPoint.x + '" y1="' + fy(x.startPoint.y) + '" x2="' + x.endPoint.x + '" y2="' + fy(x.endPoint.y) + '" stroke="#141414" stroke-width="' + Math.max(40, x.thickness || 100) + '"/>').join('');
      const svg = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + (minX - pad) + ' ' + (minY - pad) + ' ' + w + ' ' + h + '"><rect width="100%" height="100%" fill="#ffffff"/>' + body + '</svg>');
      thumbCache.set(abs, { mt, svg });
      return svg;
    } catch (_) { return null; }
  };
  ipcMain.handle('aqara:space-thumb', (_e, id) => {
    try {
      const st = spRead();
      normalizeSpaces(st);
      const sp = (st.spaces || []).find((x) => x.id === id);
      if (!sp) return { ok: false, reason: '空间不存在' };
      if (sp.kind === 'glb') return { ok: true, svg: null };
      return { ok: true, svg: svgThumbOf(path.join(projectDirOf(), 'library', sp.modelFile)) };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });
  // 项目卡缩略图：取该项目「当前空间」的平面图（GLB 项目返回 null）
  ipcMain.handle('aqara:project-thumb', (_e, name) => {
    try {
      const stPath = spStatePath(name);
      if (!fs.existsSync(stPath)) return { ok: true, svg: null };
      const st = JSON.parse(fs.readFileSync(stPath, 'utf8'));
      const spaces = Array.isArray(st.spaces) ? st.spaces : [];
      const active = spaces.find((x) => x.id === st.activeSpace) || spaces[0]
        || ((st.ontology && st.ontology.model && st.ontology.model.file) ? { modelFile: st.ontology.model.file, kind: 'model' } : null);
      if (!active || active.kind === 'glb') return { ok: true, svg: null };
      const abs = path.join(projectDirOf(name), 'library', active.modelFile);
      return { ok: true, svg: svgThumbOf(abs) };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });

  ipcMain.handle('aqara:switch-space', async (_e, q) => {
    try {
      const st = spRead();
      normalizeSpaces(st);
      const key = String(q || '').trim();
      const list = st.spaces || [];
      if (!list.length) return { ok: false, reason: '当前项目还没有空间' };
      const hit = list.find((x) => x.id === key)
        || list.find((x) => (x.name || '') === key)
        || list.find((x) => (x.name || '').includes(key) || key.includes(x.name || ''));
      if (!hit) return { ok: false, reason: '找不到空间「' + key + '」', spaces: list.map((x) => x.name) };
      st.activeSpace = hit.id;
      st.ontology = Object.assign({}, st.ontology, { model: modelRefOf(hit) });
      if (hit.graphFile) st.ontology.graph = { file: hit.graphFile }; else delete st.ontology.graph;
      spWrite(st);
      try { touchContext(); } catch (_) {}
      if (panelView && !panelView.webContents.isDestroyed()) panelView.webContents.send('aqara:space-changed', { id: hit.id, name: hit.name });
      return { ok: true, space: { id: hit.id, name: hit.name }, spaces: list.map((x) => x.name) };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });

  ipcMain.handle('aqara:set-space', async (_e, id) => {
    try {
      const st = spRead();
      normalizeSpaces(st);
      const sp = (st.spaces || []).find((x) => x.id === id);
      if (!sp) return { ok: false, reason: '空间不存在' };
      st.activeSpace = sp.id;
      st.ontology = Object.assign({}, st.ontology, {
        model: modelRefOf(sp),
        graph: sp.graphFile ? { file: sp.graphFile } : undefined,
      });
      if (!sp.graphFile) delete st.ontology.graph;
      spWrite(st);
      try { touchContext(); } catch (_) {}
      if (panelView && !panelView.webContents.isDestroyed()) panelView.webContents.send('aqara:space-changed', { id: sp.id, name: sp.name });
      return { ok: true, space: sp };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });

  ipcMain.handle('aqara:list-projects', () => ({ current: currentProject, projects: listProjects() }));
  ipcMain.handle('aqara:switch-project', (_e, name) => {
    if (!fs.existsSync(statePathOf(name))) return { ok: false, reason: 'not-found' };
    currentProject = name;
    lastMtime = -1;
    sendState(name);
    switchDshWorkspace(name);
    focusPanelForProject();
    touchContext();
    try { if (__syncActiveProject) __syncActiveProject(); } catch (_) {}
    try { if (__watchFloorplan) __watchFloorplan(); } catch (_) {}
    console.log('[shell] 切换项目 →', name);
    return { ok: true, current: name };
  });
  // 删除项目：只允许删 projects/ 下的真实项目（白名单 + 路径解析双重校验，绝不允许越界）
  ipcMain.handle('aqara:delete-project', (_e, name) => {
    const n = String(name || '').trim();
    if (!n) return { ok: false, reason: 'empty' };
    const all = listProjects();
    if (!all.includes(n)) return { ok: false, reason: 'not-found' };      // 只认列表里的项目名
    if (all.length <= 1) return { ok: false, reason: 'last-one' };         // 至少保留一个项目
    const real = path.resolve(projectDirOf(n));
    const base = path.resolve(PROJECTS_ROOT);
    // 必须直接位于 projects/ 下且不等于 projects/ 本身（防 name 带 ../ 或绝对路径）
    if (real === base || path.dirname(real) !== base) return { ok: false, reason: 'unsafe-path' };
    try {
      fs.rmSync(real, { recursive: true, force: true });
    } catch (e) { return { ok: false, reason: 'remove-failed: ' + (e && e.message) }; }
    unregisterDshWorkspace(real);
    // 删的是当前项目 → 自动切到剩下的第一个，避免右栏停留在已删项目
    let switched = false;
    if (currentProject === n) {
      const next = listProjects()[0] || '';
      if (next) {
        currentProject = next;
        lastMtime = -1;
        sendState(next);
        switchDshWorkspace(next);
        touchContext();
        try { if (__syncActiveProject) __syncActiveProject(); } catch (_) {}
        try { if (__watchFloorplan) __watchFloorplan(); } catch (_) {}
        switched = true;
      }
    }
    console.log('[shell] 删除项目 →', n, switched ? '（已切到 ' + currentProject + '）' : '');
    return { ok: true, projects: listProjects(), current: currentProject };
  });

  // 选择要导入的外部目录（文件夹选择器）
  ipcMain.handle('aqara:pick-import-dir', async () => {
    try {
      const r = await dialog.showOpenDialog({ title: '选择要导入为项目的文件夹', properties: ['openDirectory'] });
      if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
      return { ok: true, path: r.filePaths[0] };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });

  // 列出可导入的外部目录（dsh 里有、但不在项目区的目录：含同步时移出的 orphans）
  ipcMain.handle('aqara:list-importable', () => {
    try {
      const base = path.resolve(PROJECTS_ROOT);
      const wp = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'storages', 'workspace.json');
      const out = [];
      const push = (w) => {
        if (!w || !w.path) return;
        const dir = path.resolve(w.path);
        if (path.dirname(dir) === base) return;                 // 已在项目区
        if (dir === base || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return;
        if (out.some((x) => x.path === dir)) return;
        out.push({ path: dir, title: w.title || path.basename(dir), sessions: (w.sessionIds || []).length });
      };
      if (fs.existsSync(wp)) {
        const d = JSON.parse(fs.readFileSync(wp, 'utf8'));
        Object.values((d.tables && d.tables.workspaces) || {}).forEach(push);
      }
      try {
        const op = path.join(path.dirname(wp), 'workspace.orphans.json');
        if (fs.existsSync(op)) Object.values(JSON.parse(fs.readFileSync(op, 'utf8')) || {}).forEach(push);
      } catch (_) {}
      return { ok: true, items: out };
    } catch (e) { return { ok: false, reason: e && e.message, items: [] }; }
  });

  // 导入外部目录为项目：复制到 projects/<name>（不移动、不删原目录），并把 dsh 工作区指向新项目，
  // 原工作区的会话（sessionIds）一并保留，所以历史对话不丢。
  ipcMain.handle('aqara:import-project', (_e, opts) => {
    try {
      const src = path.resolve(String((opts && opts.srcPath) || ''));
      if (!src || !fs.existsSync(src) || !fs.statSync(src).isDirectory()) return { ok: false, reason: 'not-found' };
      const base = path.resolve(PROJECTS_ROOT);
      if (src === base || path.dirname(src) === base) return { ok: false, reason: 'already-inside' };
      // 自复制保护：源目录不能在新项目目录之内
      const rawName = String((opts && opts.name) || path.basename(src)).trim().replace(/[\\/:*?"<>|]/g, '-');
      let name = rawName || '导入项目';
      let final = name, i = 2;
      while (fs.existsSync(path.join(base, final))) { final = name + '-' + i; i++; }
      const dst = path.join(base, final);
      if (dst === src || src.startsWith(dst + path.sep)) return { ok: false, reason: 'unsafe-path' };
      fs.cpSync(src, dst, { recursive: true, filter: (s) => !/\.DS_Store$/.test(String(s)) });
      if (!fs.existsSync(path.join(dst, 'state.json'))) {
        fs.writeFileSync(path.join(dst, 'state.json'), JSON.stringify(defaultState(final), null, 2));
      }
      try { buildProjectContext(final); } catch (_) {}
      // 把 dsh 里指向原目录的工作区改指向新项目（保留 sessionIds → 历史会话跟着走）
      let keptSessions = 0;
      const wp = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'storages', 'workspace.json');
      if (fs.existsSync(wp)) {
        const d = JSON.parse(fs.readFileSync(wp, 'utf8'));
        d.tables = d.tables || {};
        const ws = d.tables.workspaces || (d.tables.workspaces = {});
        d.global = d.global || {};
        d.global.workspaceIds = Array.isArray(d.global.workspaceIds) ? d.global.workspaceIds : [];
        let hit = false;
        for (const w of Object.values(ws)) {
          if (w && w.path && path.resolve(w.path) === src) {
            keptSessions += (w.sessionIds || []).length;
            w.path = dst; w.title = final; w.updatedAt = new Date().toISOString();
            syncSessionCwd(src, dst);
            hit = true;
          }
        }
        if (!hit) {
          const id = require('node:crypto').randomUUID();
          const now = new Date().toISOString();
          ws[id] = { path: dst, title: final, sessionIds: [], createdAt: now, updatedAt: now };
          d.global.workspaceIds.push(id);
        }
        fs.writeFileSync(wp, JSON.stringify(d, null, 2));
        wsSyncInited = false;
      }
      console.log('[shell] 导入项目 →', final, '| 保留会话:', keptSessions);
      return { ok: true, name: final, projects: listProjects(), sessions: keptSessions };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });

  ipcMain.handle('aqara:new-project', (_e, name) => {
    const n = String(name || '').trim();
    if (!n) return { ok: false, reason: 'empty' };
    if (fs.existsSync(statePathOf(n))) return { ok: false, reason: 'exists' };
    fs.mkdirSync(projectDirOf(n), { recursive: true });
    fs.writeFileSync(statePathOf(n), JSON.stringify(defaultState(n), null, 2));
    registerDshWorkspace(projectDirOf(n), n);
    try { buildProjectContext(n); } catch (_) {}
    // 建完立刻切到新项目：否则右栏/场景卡片/Agent 上下文还停留在上一个项目，
    // 用户会看到旧项目的场景与产物（曾导致「新项目里凭空出现全屋清扫卡片」）。
    currentProject = n;
    lastMtime = -1;
    sendState(n);
    switchDshWorkspace(n);
    touchContext();
    try { if (__syncActiveProject) __syncActiveProject(); } catch (_) {}
    try { if (__watchFloorplan) __watchFloorplan(); } catch (_) {}
    console.log('[shell] 新建项目并切换 →', n);
    return { ok: true, projects: listProjects(), current: n };
  });
  // 读取本地 GLB（返回 Buffer，渲染进程转 ArrayBuffer 给 GLTFLoader.parse）
  ipcMain.handle('aqara:load-model', (_e, name) => {
    try {
      const p = path.join(__dirname, 'workspace', 'models', path.basename(String(name || '')));
      return fs.readFileSync(p);
    } catch (_) { return null; }
  });
  // 读取场景清单 JSON（34 个灯光/窗帘/开关通道）
  ipcMain.handle('aqara:load-manifest', (_e, name) => {
    try {
      const p = path.join(__dirname, 'workspace', 'models', path.basename(String(name || '')));
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch (_) { return null; }
  });

  // 搭子 · 技能 · 连接器：读取 / 新增搭子
  const readPartners = () => {
    try { return JSON.parse(fs.readFileSync(PARTNERS_FILE, 'utf8')); }
    catch (_) { return { partners: [], skills: [], connectors: [] }; }
  };
  ipcMain.handle('aqara:list-partners', () => readPartners());
  // 把「搭子」落成真实技能（写入 ~/.dsh/skills，dsh 实时发现 → Agent 真能加载）
  function ensurePartnerSkillFile(p) {
    const id = String(p.id || '').trim() || ('p-' + Date.now().toString(36));
    const slug = 'aqara-partner-' + id.replace(/[^a-zA-Z0-9_-]/g, '-');
    const dir = path.join(SKILLS_DIR, slug);
    const file = path.join(dir, 'SKILL.md');
    if (fs.existsSync(file)) return { skillId: slug, path: file, created: false };
    fs.mkdirSync(dir, { recursive: true });
    const name = p.name || id;
    const desc = String(p.intro || name).replace(/\n/g, ' ').trim();
    const when = ('当用户需要「' + name + '」相关的工作时').replace(/\n/g, ' ');
    const tags = Array.isArray(p.tags) && p.tags.length ? ('## 关注点\n- ' + p.tags.join('\n- ')) : '';
    const body = ['# ' + name, '', String(p.intro || '').trim(), '', '## 工作方式', '', String(p.prompt || ('按「' + name + '」的职责完成用户任务。')).trim(), '', tags, ''].join('\n');
    const fm = ['---', 'name: ' + slug, 'description: ' + desc, 'whenToUse: ' + when, '---', '', body].join('\n');
    fs.writeFileSync(file, fm);
    return { skillId: slug, path: file, created: true };
  }

  ipcMain.handle('aqara:create-partner', (_e, p) => {
    try {
      const d = readPartners();
      const name = String((p && p.name) || '').trim() || '未命名搭子';
      const partner = {
        id: 'p-' + Date.now().toString(36),
        name,
        mark: String((p && p.mark) || '').trim() || name.slice(0, 1),
        official: false,
        category: String((p && p.category) || '').trim() || '自定义',
        intro: String((p && p.intro) || '').trim(),
        tags: Array.isArray(p && p.tags) ? p.tags : [],
        prompt: String((p && p.prompt) || '').trim(),
      };
      d.partners = d.partners || [];
      d.partners.push(partner);
      fs.writeFileSync(PARTNERS_FILE, JSON.stringify(d, null, 2));
      // 同时落成真实技能，让 Agent 真的具备该搭子能力
      const sk = ensurePartnerSkillFile(partner);
      console.log('[shell] 新建搭子 →', name, '（技能', sk.skillId, '）');
      return { ok: true, data: d, skill: sk };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });

  // 启用搭子前，确保其技能已落到磁盘（幂等）
  ipcMain.handle('aqara:ensure-partner-skill', (_e, id) => {
    try {
      const d = readPartners();
      const p = (d.partners || []).find((x) => x.id === id);
      if (!p) return { ok: false, reason: '搭子不存在' };
      const sk = ensurePartnerSkillFile(p);
      console.log('[shell] 搭子技能就绪 →', sk.skillId);
      return { ok: true, skillId: sk.skillId, path: sk.path, created: sk.created };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });

  // 连接器（MCP）：真实写 dsh 的 patch 配置（cordis.patch.yml），dsh 会热加载
  const MCP_MARK_START = '# >>> aqara-mcp (auto-generated; do not edit inside)';
  const MCP_MARK_END = '# <<< aqara-mcp';
  // 内置工具（auto 管理）：dsh 的「选择题」工具包默认未装配，这里显式挂上，
  // 让 Agent 能用 ask_user_question 在对话里给用户出选项（配合 web-app 的 ui-user-questions 渲染）。
  const TOOLS_MARK_START = '# >>> aqara-tools (auto-generated; do not edit inside)';
  const TOOLS_MARK_END = '# <<< aqara-tools';
  const readConnectors = () => {
    try { const d = JSON.parse(fs.readFileSync(CONNECTORS_FILE, 'utf8')); return Array.isArray(d) ? d : (d.connectors || []); }
    catch (_) { return []; }
  };
  const writeConnectors = (list) => { fs.writeFileSync(CONNECTORS_FILE, JSON.stringify(list, null, 2)); };
  const buildMcpSection = (list) => {
    if (!list.length) return '';
    const blocks = list.map((c) => {
      const L = [];
      L.push('- insert:');
      L.push('    - id: mcp-' + c.serverName);
      L.push("      name: '@deepseek-ai/dsh-mcp-client'");
      L.push('      config:');
      L.push('        serverName: ' + c.serverName);
      if (c.transport === 'http') {
        L.push('        transport: streamable-http');
        L.push('        url: ' + JSON.stringify(c.url || ''));
      } else {
        L.push('        transport: stdio');
        L.push('        command: ' + JSON.stringify(c.command || ''));
        if (Array.isArray(c.args) && c.args.length) L.push('        args: [' + c.args.map((a) => JSON.stringify(String(a))).join(', ') + ']');
        if (c.env && typeof c.env === 'object' && Object.keys(c.env).length) {
          L.push('        env:');
          for (const k of Object.keys(c.env)) L.push('          ' + k + ': ' + JSON.stringify(String(c.env[k])));
        }
      }
      L.push('        failOnStartupError: false');
      return L.join('\n');
    });
    return [MCP_MARK_START, ...blocks, MCP_MARK_END].join('\n');
  };
  const buildToolsSection = () => {
    const L = [];
    L.push(TOOLS_MARK_START);
    L.push('- insert:');
    L.push('    - id: tool-ask-user');
    L.push("      name: '@deepseek-ai/dsh-tool-ask-user'");
    L.push(TOOLS_MARK_END);
    return L.join('\n');
  };
  const applyMcpPatch = (list) => {
    let txt = '';
    try { txt = fs.readFileSync(MCP_PATCH_FILE, 'utf8'); } catch (_) {}
    const stripMarks = (s) => s
      .replace(/# >>> aqara-mcp[\s\S]*?# <<< aqara-mcp\n?/g, '')
      .replace(/# >>> aqara-tools[\s\S]*?# <<< aqara-tools\n?/g, '');
    const rest = stripMarks(txt);
    const meaningful = rest.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).join('\n');
    const baseEmpty = (meaningful === '' || meaningful === '[]');
    const section = buildMcpSection(list);
    const tools = buildToolsSection();
    const blocks = [section, tools].filter(Boolean).join('\n');
    let out;
    if (baseEmpty) {
      out = '# dsh profile patch（Aqara 自动管理：连接器 + 内置工具）\n' + blocks + '\n';
    } else {
      out = rest.replace(/\n+$/, '') + '\n' + blocks + '\n';
    }
    fs.mkdirSync(path.dirname(MCP_PATCH_FILE), { recursive: true });
    fs.writeFileSync(MCP_PATCH_FILE, out);
    return out;
  };

  ipcMain.handle('aqara:list-connectors', () => {
    const list = readConnectors();
    return { ok: true, servers: list, configPath: MCP_PATCH_FILE, exists: fs.existsSync(MCP_PATCH_FILE), patch: (() => { try { return fs.readFileSync(MCP_PATCH_FILE, 'utf8'); } catch (_) { return ''; } })() };
  });
  // 输入框「连接器」菜单：列表 + 状态
  ipcMain.handle('aqara:connectors-list', async () => {
    try {
      const items = [];
      let st = null; try { st = studioInfo || null; } catch (_) {}
      const studioOn = !!(studioAdapter && studioInfo && studioInfo.connected);
      items.push({ id: 'studio', name: 'Studio', desc: '局域网空间运行时：设备状态 / 控制 / 入网', status: studioOn ? 'on' : 'off', statusText: studioOn ? '已连接' : '未连接' });
      let bl = null; try { bl = detectBlender(); } catch (_) {}
      let blBridge = false;
      try {
        const ctrl = new AbortController();
        const tid = setTimeout(() => ctrl.abort(), 1200);
        const rr = await fetch('http://127.0.0.1:9887/ping', { signal: ctrl.signal });
        clearTimeout(tid);
        const jj = await rr.json();
        blBridge = !!(jj && jj.ok);
      } catch (_) {}
      const blOn = blBridge;
      items.push({ id: 'blender', name: 'Blender', desc: '3D 数字孪生建模与导出（MCP 桥）', status: blOn ? 'on' : 'off', statusText: blOn ? '已连接' : (bl && bl.installed ? '未连接' : '未安装') });
      let cred = null; try { cred = credSummary(); } catch (_) {}
      items.push({ id: 'aqara-cloud', name: 'Aqara 云接入', desc: 'OpenAPI 凭据：查询与控制真实设备', status: (cred && cred.configured) ? 'on' : 'off', statusText: (cred && cred.configured) ? '已配置' : '未配置' });
      const builtinNames = new Set(['studio', 'blender']);
      (readConnectors() || []).filter((c) => !builtinNames.has(String(c.name || '').toLowerCase())).forEach((c) => {
        items.push({ id: 'mcp:' + (c.id || c.name), name: c.name || c.id, desc: (c.type === 'remote' ? '远程 MCP：' : '本地 MCP：') + (c.url || (Array.isArray(c.command) ? c.command.join(' ') : (c.command || ''))), status: c.enabled ? 'on' : 'off', statusText: c.enabled ? '已启用' : '未启用' });
      });
      return { ok: true, items };
    } catch (e) { return { ok: false, reason: e && e.message, items: [] }; }
  });
  ipcMain.handle('aqara:open-connector', (_e, key) => {
    try {
      // 连接器详情在独立页面里展示（不再开右栏标签）
      openPage('partners');
      setTimeout(() => { try { if (pageView && !pageView.webContents.isDestroyed()) pageView.webContents.send('aqara:focus-connector', String(key || '')); } catch (_) {} }, 600);
      return { ok: true };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });

  ipcMain.handle('aqara:add-connector', (_e, c) => {
    try {
      const list = readConnectors();
      const serverName = String((c && c.serverName) || '').trim().replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 32);
      if (!serverName) return { ok: false, reason: '请填写连接器标识（英文/数字）' };
      if (list.some((x) => x.serverName === serverName)) return { ok: false, reason: '同名连接器已存在' };
      const transport = (c && c.transport === 'http') ? 'http' : 'stdio';
      const rec = {
        id: 'cn-' + Date.now().toString(36),
        serverName,
        name: String((c && c.name) || serverName).trim(),
        transport,
        command: String((c && c.command) || '').trim(),
        args: Array.isArray(c && c.args) ? c.args : (String((c && c.args) || '').trim() ? String(c.args).trim().split(/\s+/) : []),
        url: String((c && c.url) || '').trim(),
        enabled: true,
      };
      if (transport === 'stdio' && !rec.command) return { ok: false, reason: 'stdio 连接器需要 command' };
      if (transport === 'http' && !rec.url) return { ok: false, reason: 'http 连接器需要 url' };
      list.push(rec);
      writeConnectors(list);
      applyMcpPatch(list.filter((x) => x.enabled));
      touchContext();
      console.log('[shell] 新增连接器 →', serverName, '(' + transport + ')');
      return { ok: true, servers: list, patchPath: MCP_PATCH_FILE };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });
  ipcMain.handle('aqara:remove-connector', (_e, p) => {
    const id = p && p.id != null ? p.id : p;
    if (!(p && p.confirm)) return { ok: false, reason: 'need_confirm', message: '移除连接器请确认' };
    try {
      let list = readConnectors();
      list = list.filter((x) => x.id !== id);
      writeConnectors(list);
      applyMcpPatch(list.filter((x) => x.enabled));
      touchContext();
      auditLog({ method: 'connector.delete', params: { id }, ok: true });
      console.log('[shell] 删除连接器 →', id);
      return { ok: true, servers: list };
    } catch (e) { auditLog({ method: 'connector.delete', params: { id }, ok: false, error: e && e.message }); return { ok: false, reason: e && e.message }; }
  });
  ipcMain.handle('aqara:toggle-connector', (_e, id) => {
    try {
      const list = readConnectors();
      const x = list.find((v) => v.id === id);
      if (!x) return { ok: false, reason: '未找到连接器' };
      x.enabled = !x.enabled;
      writeConnectors(list);
      applyMcpPatch(list.filter((v) => v.enabled));
      touchContext();
      console.log('[shell] 连接器', x.enabled ? '启用' : '停用', '→', x.serverName);
      return { ok: true, servers: list };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });
  ipcMain.handle('aqara:open-mcp-config', () => {
    try {
      fs.mkdirSync(path.dirname(MCP_PATCH_FILE), { recursive: true });
      if (!fs.existsSync(MCP_PATCH_FILE)) fs.writeFileSync(MCP_PATCH_FILE, '[]\n');
      shell.openPath(MCP_PATCH_FILE);
    } catch (_) {}
    return { ok: true, path: MCP_PATCH_FILE };
  });
  // ---------- 项目上下文总线（生成给 Agent 读取的清单）----------
  const contextFilePath = (name) => path.join(projectDirOf(name), '.aqara-context.md');
  function buildProjectContext(name) {
    const nm = name || currentProject;
    const st = readState(nm) || {};
    let libFiles = [];
    try { libFiles = fs.readdirSync(libraryDir(nm)).filter((n) => !n.startsWith('.')); } catch (_) {}
    const skills = scanSkills().filter((s) => !s.disabled).map((s) => s.id);
    const conns = readConnectors().filter((c) => c.enabled).map((c) => c.serverName);
    let model = null;
    try {
      const mp = path.join(__dirname, 'workspace', 'models', 'home.manifest.json');
      if (fs.existsSync(mp)) { const m = JSON.parse(fs.readFileSync(mp, 'utf8')); model = { file: 'home.glb', controls: (m.controls || []).length }; }
    } catch (_) {}
    const proj = st.project || { name: nm };
    const rooms = (st.rooms || []).length, devices = (st.devices || []).length, scenes = (st.scenes || []).length;
    const md = [
      '# Aqara 项目上下文（自动生成，供 Agent 读取）', '',
      '- 项目：' + (proj.name || nm),
      '- 更新：' + new Date().toISOString(),
      '- 房间数：' + rooms + ' ｜ 设备数：' + devices + ' ｜ 场景数：' + scenes,
      model ? ('- 数字孪生：' + model.file + '（可控通道 ' + model.controls + '）') : '- 数字孪生：（无）', '',
      '## 3D 空间（本项目）',
      (st.spaces || []).length
        ? (st.spaces || []).map((x) => '- ' + (x.id === st.activeSpace ? '**[当前]** ' : '') + x.name + '｜' + x.modelFile + (x.graphFile ? ('｜图谱 ' + x.graphFile) : '')).join('\n')
          + '\n- 切换空间可调用 mcp__floorplan__switch_space（传 id 或名称）；列出空间用 mcp__floorplan__list_spaces。'
        : '- （无）',
      '',
      '## 资料库（本项目）',
      libFiles.length ? libFiles.map((n) => '- library/' + n).join('\n') : '- （空）', '',
      (() => {
        try {
          const mem = readMemory();
          if (!mem.flags || !mem.flags.read) return '## 项目记忆\n- （读取已关闭）';
          const sum = summarizeMemory(mem);
          return sum || '## 项目记忆\n- （暂无）';
        } catch (_) { return '## 项目记忆\n- （暂无）'; }
      })(),
      '',
      '## 已启用技能',
      skills.length ? skills.map((s) => '- ' + s).join('\n') : '- （无）', '',
      '## 连接器（MCP）',
      conns.length ? conns.map((c) => '- ' + c).join('\n') : '- （无）', '',
      '## 使用说明',
      'Agent 可直接读取本文件了解当前项目的全部资料与可用能力；资料库文件位于 library/ 目录，可直接读取。', '',
    ].join('\n');
    try { fs.writeFileSync(contextFilePath(nm), md); } catch (_) {}
    return { project: proj.name || nm, rooms, devices, scenes, library: libFiles, skills, connectors: conns, model, path: contextFilePath(nm) };
  }
  const touchContext = () => { try { buildProjectContext(); } catch (_) {} };
  ipcMain.handle('aqara:get-context', (_e, name) => { try { return Object.assign({ ok: true }, buildProjectContext(name)); } catch (e) { return { ok: false, reason: e && e.message }; } });

  // ---------- 图谱 / 模型 解析（上传 → state.json）----------
  const parseGraphJson = (j) => {
    const nodes = j.nodes || [], edges = j.edges || [];
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const rooms = [], devices = [], counts = {};
    for (const n of nodes) {
      const p = n.properties || {};
      counts[n.nodeType] = (counts[n.nodeType] || 0) + 1;
      if (n.nodeType === 'Room' || n.nodeType === 'Zone') rooms.push({ name: p.name || n.nodeType, kind: n.nodeType, area: (p.area != null ? p.area : null) });
      if (n.nodeType === 'Device') devices.push({ deviceId: p.deviceId, name: p.name || p.deviceName, model: p.model || '', types: p.deviceTypesList || [], room: '' });
    }
    const devByKey = new Map(devices.map((d) => [d.deviceId || d.name, d]));
    for (const e of edges) {
      if (e.edgeType !== 'belongsTo') continue;
      const a = byId.get(e.source);
      if (a && a.nodeType === 'Device') {
        const t = byId.get(e.target);
        const d = devByKey.get((a.properties || {}).deviceId || (a.properties || {}).name);
        if (d && t) d.room = (t.properties && t.properties.name) || t.nodeType;
      }
    }
    return { kind: 'graph', meta: j.meta || {}, rooms, devices, counts, nodeCount: nodes.length, edgeCount: edges.length };
  };
  const parseModelJson = (j) => {
    const levels = (j.levels || []).map((l) => ({
      name: l.name, level: l.level, elevation: l.elevation, height: l.height,
      counts: {
        walls: (l.walls || []).length, doors: (l.doors || []).length,
        windows: (l.windows || []).length + (l.cornerWindows || []).length,
        rooms: (l.rooms || []).length, zones: (l.zones || []).length,
        furniture: (l.furniture || []).length, appliances: (l.homeAppliances || []).length,
        devices: (l.devices || []).length,
      },
    }));
    return { kind: 'model', meta: j.meta || {}, levels };
  };
  const parseOntologyFile = (absPath) => {
    const j = JSON.parse(fs.readFileSync(absPath, 'utf8'));
    if (Array.isArray(j.levels) || j._editorScene) return parseModelJson(j);
    if (Array.isArray(j.nodes) && Array.isArray(j.edges)) return parseGraphJson(j);
    return { kind: 'unknown' };
  };

  const parseOntologyNames = (names) => {
    try {
      const list = [].concat(names || []);
      if (!list.length) return { ok: false, reason: '未指定文件' };
      const sp = path.join(projectDirOf(), 'state.json');
      const st = JSON.parse(fs.readFileSync(sp, 'utf8'));
      st.ontology = st.ontology || {};
      const summary = { files: [], rooms: 0, devices: 0 };
      for (const name of list) {
        const abs = libAbs(name);
        if (!fs.existsSync(abs)) continue;
        const parsed = parseOntologyFile(abs);
        if (parsed.kind === 'graph') {
          st.ontology.graph = { file: name, nodeCount: parsed.nodeCount, edgeCount: parsed.edgeCount, counts: parsed.counts, rooms: parsed.rooms, meta: parsed.meta };
          const byName = new Map((st.rooms || []).map((r) => [r.name, r]));
          parsed.rooms.forEach((r) => byName.set(r.name, Object.assign({}, byName.get(r.name), r)));
          st.rooms = [...byName.values()];
          const devById = new Map((st.devices || []).map((d) => [d.deviceId || d.name, d]));
          parsed.devices.forEach((d) => {
            const k = d.deviceId || d.name;
            devById.set(k, Object.assign({}, devById.get(k), { deviceId: d.deviceId, name: d.name || (devById.get(k) || {}).name, room: d.room || (devById.get(k) || {}).room, model: d.model || (devById.get(k) || {}).model }));
          });
          st.devices = [...devById.values()];
          summary.rooms += parsed.rooms.length; summary.devices += parsed.devices.length;
        } else if (parsed.kind === 'model') {
          st.ontology.model = { file: name, units: parsed.meta.units, projectName: parsed.meta.projectName, levels: parsed.levels };
        }
        summary.files.push({ file: name, kind: parsed.kind });
      }
      st.ui = Object.assign({}, st.ui, { focus: 'devices' });
      fs.writeFileSync(sp, JSON.stringify(st, null, 2));
      console.log('[shell] 图谱/模型已解析 →', JSON.stringify(summary.files));
      return { ok: true, summary, rooms: (st.rooms || []).length, devices: (st.devices || []).length };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  };
  ipcMain.handle('aqara:parse-ontology', (_e, names) => parseOntologyNames(names));

  // ---------- 场景卡片：预览 / 部署 / 执行 ----------
  const syncActiveProject = () => { try { fs.writeFileSync(path.join(USER_DATA_DIR, '.current-project'), projectDirOf(), 'utf8'); } catch (_) {} };
  const readProjState = () => JSON.parse(fs.readFileSync(path.join(projectDirOf(), 'state.json'), 'utf8'));
  const writeProjState = (st) => {
    fs.writeFileSync(path.join(projectDirOf(), 'state.json'), JSON.stringify(st, null, 2));
    try { fs.writeFileSync(path.join(USER_DATA_DIR, '.current-project'), projectDirOf(), 'utf8'); } catch (_) {}
  };
  // ---------- App 面板（H5 看板）：本地产物直接渲染，不再上传远端 ----------
  // Web 时代流程：生成 → 打 zip → upload_h5_cos.py 上传 /builder/api/v1/resource/upload → 拿 cdn_url 回网页端打开。
  // 桌面端不需要这一步：产物本来就落在项目 library 下，右栏直接 iframe 渲染 <dir>/preview/index.html，更快且不依赖外网。
  const APP_ENTRY = 'preview/index.html';
  function findAppPanelDirs(root, depth, out) {
    if (depth < 0) return out;
    let ents = [];
    try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { return out; }
    for (const e of ents) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      const d = path.join(root, e.name);
      if (fs.existsSync(path.join(d, APP_ENTRY))) {
        let m = 0;
        try { m = fs.statSync(path.join(d, APP_ENTRY)).mtimeMs; } catch (_) {}
        out.push({ dir: d, mtime: m });
      } else {
        findAppPanelDirs(d, depth - 1, out);
      }
    }
    return out;
  }
  // 扫描当前项目库，发现新的 App 面板产物就登记进 state.appPanel（右栏据此渲染）
  const scanAppPanels = () => {
    try {
      const proj = projectDirOf();
      const roots = [path.join(proj, 'dashboards'), libraryDir(), path.join(proj, 'h5')];
      const hits = [];
      for (const r of roots) { try { findAppPanelDirs(r, 3, hits); } catch (_) {} }
      if (!hits.length) return;
      hits.sort((a, b) => b.mtime - a.mtime);
      const best = hits[0];
      // 相对「项目根」存，便于 apppanel-url 统一解析
      const relDir = path.relative(proj, best.dir).split(path.sep).join('/');
      let st = null;
      try { st = readProjState(); } catch (_) { return; }
      if (st.appPanel && st.appPanel.dir === relDir) return;   // 已登记，不重复写
      let name = path.basename(best.dir);
      // 展示名优先级：manifest 显式标题 → preview 入口 HTML 的 <title> → 目录名
      try {
        const mf = JSON.parse(fs.readFileSync(path.join(best.dir, 'manifest.json'), 'utf8'));
        name = mf.title || mf.name || mf.appName || mf.app_name || (mf.app && mf.app.title) || name;
      } catch (_) {}
      try {
        const html = fs.readFileSync(path.join(best.dir, APP_ENTRY), 'utf8');
        const m = /<title>([^<]{1,80})<\/title>/i.exec(html);
        if (m && m[1].trim() && (!name || name === path.basename(best.dir))) name = m[1].trim();
      } catch (_) {}
      st.appPanel = { name: String(name).slice(0, 60), dir: relDir, entry: APP_ENTRY, updatedAt: new Date().toISOString() };
      writeProjState(st);
      console.log('[app] 检测到 App 面板产物 →', relDir);
      if (panelView && !panelView.webContents.isDestroyed()) {
        panelView.webContents.send('aqara:apppanel-ready', { name: st.appPanel.name, dir: relDir });
      }
    } catch (e) { console.error('[app] 扫描 App 面板失败:', e && e.message); }
  };
  // 把 state.appPanel.dir 解析成 file:// 入口（限定在项目 library 内，防越界）
  ipcMain.handle('aqara:apppanel-url', (_e, rel) => {
    try {
      const base = path.resolve(projectDirOf());
      const t = path.resolve(base, String(rel || ''));
      if (t !== base && !t.startsWith(base + path.sep)) return { ok: false, reason: '非法路径' };
      const entry = path.join(t, APP_ENTRY);
      if (!fs.existsSync(entry)) return { ok: false, reason: 'App 面板入口不存在（preview/index.html）' };
      return { ok: true, url: 'file://' + entry, path: entry };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });
  // 在多个 App 产物之间切换（「文件」页点某个看板 → 右栏渲染它）
  ipcMain.handle('aqara:apppanel-select', (_e, rel) => {
    try {
      const base = path.resolve(projectDirOf());
      const t = path.resolve(base, String(rel || ''));
      if (t === base || !t.startsWith(base + path.sep)) return { ok: false, reason: '非法路径' };
      if (!fs.existsSync(path.join(t, APP_ENTRY))) return { ok: false, reason: '该目录没有 preview/index.html' };
      const st = readProjState();
      let name = path.basename(t);
      try {
        const html = fs.readFileSync(path.join(t, APP_ENTRY), 'utf8');
        const m = /<title>([^<]{1,80})<\/title>/i.exec(html);
        if (m && m[1].trim()) name = m[1].trim();
      } catch (_) {}
      st.appPanel = { name: String(name).slice(0, 60), dir: String(rel), entry: APP_ENTRY, updatedAt: new Date().toISOString() };
      writeProjState(st);
      if (panelView && !panelView.webContents.isDestroyed()) {
        panelView.webContents.send('aqara:apppanel-ready', { name: st.appPanel.name, dir: st.appPanel.dir });
      }
      return { ok: true, appPanel: st.appPanel };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });
  setInterval(() => { try { scanAppPanels(); } catch (_) {} }, 4000);

  const normScene = (s, i) => {
    const obj = (typeof s === 'string') ? { name: s, actions: [] } : Object.assign({}, s);
    return { index: i, name: obj.name || ('场景 ' + (i + 1)), status: obj.status || 'draft', actions: Array.isArray(obj.actions) ? obj.actions : [], studioSceneId: obj.studioSceneId || '', count: (Array.isArray(obj.actions) ? obj.actions.length : 0) };
  };
  // ---- 设备映射：图谱/虚拟 deviceId → Studio 真实（带 model）设备（纯函数见 lib/device-map.js）----
  const { buildDeviceIndex: buildIdxOf, resolveActions: resolveActsOf, findNonSceneDevices } = require('./lib/device-map');
  const buildDeviceIndex = async () => buildIdxOf(await studioAdapter.listDevices());
  const resolveActions = (idx, actions, nameMap) => resolveActsOf(idx, actions, nameMap);
  const nameMapOf = (st) => new Map((st.devices || []).map((d) => [d.deviceId || d.name, d.name]));
  ipcMain.handle('aqara:scene-resolve', async (_e, p) => {
    try {
      if (!studioAdapter) return { ok: false, reason: '未连接 Studio' };
      const st = readProjState(); const arr = st.scenes || []; const i = (p && p.index != null) ? p.index : (arr.length - 1);
      if (!arr[i]) return { ok: false, reason: '没有可解析的场景' };
      const sc = normScene(arr[i], i);
      const idx = await buildDeviceIndex();
      const res = resolveActions(idx, sc.actions, nameMapOf(st));
      return { ok: true, name: sc.name, total: sc.actions.length, resolved: res.items, unresolved: res.unresolved, studio: { total: idx.total, usable: idx.usable } };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });

  // 场景校验：把「能不能下发到 Studio」拆成可读的检查项（纯检查，不产生写操作）
  ipcMain.handle('aqara:scene-validate', async (_e, p) => {
    try {
      const st = readProjState(); const arr = st.scenes || [];
      const i = (p && p.index != null) ? p.index : (arr.length - 1);
      if (!arr[i]) return { ok: false, reason: '没有可校验的场景' };
      const sc = normScene(arr[i], i);
      const checks = [];

      // ① 动作是否为空
      checks.push({
        id: 'actions', label: '场景动作',
        ok: sc.actions.length > 0,
        detail: sc.actions.length ? (sc.actions.length + ' 条动作') : '没有动作，Studio 会拒绝空场景',
      });

      if (!studioAdapter) {
        checks.push({ id: 'studio', label: 'Studio 连接', ok: false, detail: '未连接 Studio，无法校验设备映射' });
        return { ok: true, name: sc.name, checks, canDeploy: false, status: sc.status, studioSceneId: sc.studioSceneId };
      }

      // ② 设备映射：场景里的 deviceId 能否对上 Studio 里带型号的真实设备
      let unresolved = [];
      let resolved = [];
      let mapped = 0;
      try {
        const idx = await buildDeviceIndex();
        const res = resolveActions(idx, sc.actions, nameMapOf(st));
        unresolved = res.unresolved || [];
        resolved = res.items || [];
        mapped = resolved.filter((m) => m.to !== m.from).length;
        checks.push({
          id: 'mapping', label: '设备映射',
          ok: unresolved.length === 0,
          detail: unresolved.length
            ? (unresolved.length + ' 台设备在 Studio 里找不到带型号的真实设备')
            : (resolved.length + ' 台设备全部可映射' + (mapped ? '（其中 ' + mapped + ' 台自动换绑）' : '')),
          unresolved: unresolved.slice(0, 20),
        });
      } catch (e) {
        checks.push({ id: 'mapping', label: '设备映射', ok: false, detail: '读取 Studio 设备失败：' + (e && e.message) });
      }

      // ③ 设备类型：遥控器/传感器/网关等不能用于灯控场景
      let unsupported = [];
      try {
        unsupported = findNonSceneDevices(st.devices, sc.actions);
        checks.push({
          id: 'supported', label: '设备类型',
          ok: unsupported.length === 0,
          detail: unsupported.length
            ? (unsupported.length + ' 个设备不能用于灯控场景（传感器/遥控器/网关类）')
            : '全部设备类型可用于场景',
          unsupported: unsupported.slice(0, 20),
        });
      } catch (_) {}

      const canDeploy = checks.every((c) => c.ok);
      return {
        ok: true, name: sc.name, checks, canDeploy,
        status: sc.status, studioSceneId: sc.studioSceneId,
        actions: sc.actions.length,
        devices: [...new Set(sc.actions.map((a) => a && a.deviceId).filter(Boolean))].length,
      };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });

  ipcMain.handle('aqara:scene-card', () => {
    try {
      const st = readProjState(); const arr = st.scenes || [];
      const sc = arr.length ? normScene(arr[arr.length - 1], arr.length - 1) : null;
      // 最近产物（资料库文件）：给卡片一个「打开资料库」的入口
      let artifact = null;
      try {
        const files = st.files || [];
        const f = files.find((x) => x && x.name) || null;
        if (f) artifact = { name: String(f.name).slice(0, 30), path: f.path || f.name };
      } catch (_) {}
      // 主动预警：场景里若含 Studio 不接受的设备，卡片渲染时就标黄提示，不必等点部署
      let warn = null;
      try {
        if (sc && sc.actions && sc.actions.length) {
          const bad = findNonSceneDevices(st.devices, sc.actions);
          if (bad.length) warn = { count: bad.length, devices: bad.map((b) => b.name) };
        }
      } catch (_) {}
      return { ok: true, scene: sc, total: arr.length, artifact, warn };
    }
    catch (e) { return { ok: false, reason: e && e.message }; }
  });
  ipcMain.handle('aqara:scene-preview', (_e, p) => {
    try {
      const st = readProjState(); const arr = st.scenes || []; const i = (p && p.index != null) ? p.index : (arr.length - 1);
      if (!arr[i]) return { ok: false, reason: '没有可预览的场景' };
      const sc = normScene(arr[i], i);
      if (!sc.actions.length) return { ok: false, reason: '该场景没有动作，无法预览' };
      if (panelView && !panelView.webContents.isDestroyed()) panelView.webContents.send('aqara:preview-scene', { actions: sc.actions, name: sc.name });
      return { ok: true, name: sc.name, count: sc.actions.length };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });
  ipcMain.handle('aqara:scene-preview-off', () => { try { if (panelView && !panelView.webContents.isDestroyed()) panelView.webContents.send('aqara:preview-scene-off'); } catch (_) {} return { ok: true }; });
  // ---------- Studio 场景动作形态转换 ----------
  // 实测（Studio /open/api/v1/scenes）：场景动作只接受两种形态，
  //   ① device.trait.write  { functionCode, traitCode, value, targets:[{deviceId, endpointIds:[n]}] }
  //   ② device.command.call  { functionCode, commandCode, targets:[...], args:[...] }
  // 平铺的 {deviceId, endpointId, traitCode, value} 必须按 (functionCode, traitCode, value) 归并成 targets；
  // 窗帘不是 trait 写入：位置 100/0 映射为 WindowCovering 的 GoToMax/MinPositionPercentage，
  // 直接写 TargetPositionPercentage 会被场景校验器判 400 "Invalid scene configuration"。
  const COVER_COMMANDS = { 100: 'GoToMaxPositionPercentage', 0: 'GoToMinPositionPercentage' };
  function toStudioScenePayload(name, acts) {
    const groups = new Map();
    const calls = [];
    for (const a of (acts || [])) {
      if (!a || !a.deviceId) continue;
      const ep = (a.endpointId != null) ? a.endpointId : 2;
      const target = { deviceId: a.deviceId, endpointIds: [ep] };
      const cover = ((a.traitCode === 'TargetPositionPercentage' || a.traitCode === 'CurrentPositionPercentage') && COVER_COMMANDS[a.value])
        ? COVER_COMMANDS[a.value] : null;
      if (cover) { calls.push({ type: 'device.command.call', functionCode: 'WindowCovering', commandCode: cover, targets: [target], args: [] }); continue; }
      const k = [a.functionCode || 'Output', a.traitCode || '', String(a.value)].join('|');
      if (!groups.has(k)) groups.set(k, { type: 'device.trait.write', functionCode: a.functionCode || 'Output', traitCode: a.traitCode || '', value: a.value, targets: [] });
      groups.get(k).targets.push(target);
    }
    const actions = [];
    let n = 0;
    for (const g of groups.values()) { g.id = 'action.batch_write-' + String(++n).padStart(4, '0'); actions.push(g); }
    for (const c of calls) { c.id = 'action.device_call-' + String(++n).padStart(4, '0'); actions.push(c); }
    return { name, config: { metadata: { scope: [], variables: [], name }, actions } };
  }
  // ---------- 下发自愈：Studio 校验器拒绝配置时，自动定位问题动作并修复重试 ----------
  // 背景：Studio 对场景配置有严格校验（400 Invalid scene configuration），
  // 而不同设备/形态的可接受写法不统一（例如窗帘不接受直接写 TargetPositionPercentage）。
  // 这里在首次被拒后，按「动作类型」用单目标临时场景逐类探测，剔除不被接受的类型后自动重试，
  // 并把「跳过了什么」如实回传给 UI，而不是把 400 直接甩给用户。
  const PROBE_PREFIX = '__aqara_probe_';
  const actionSig = (a) => [a.type, a.functionCode || '', a.traitCode || a.commandCode || '', String(a.value)].join('|');

  async function probeAction(action) {
    const name = PROBE_PREFIX + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    let id = null;
    try {
      id = await studioAdapter.createScene({ name, config: { metadata: { scope: [], variables: [], name }, actions: [action] } });
      return { ok: !!id };
    } catch (e) {
      return { ok: false, error: e && e.message };
    } finally {
      if (id) { try { await studioAdapter.deleteScenes([id]); } catch (e2) { console.error('[scene] 探测场景清理失败：' + (e2 && e2.message)); } }
    }
  }

  // 便利包装：给原始动作，内部转成 Studio 形态
  async function createSceneResilient(name, acts) {
    return createPayloadResilient(toStudioScenePayload(name, acts));
  }

  // 核心：接收「已转换好的 payload」（批量下发路径直接用这个，避免二次转换）
  async function createPayloadResilient(payload) {
    const name = (payload && payload.name) || '';
    // Studio 场景的动作在 payload.config.actions 下（早期误写成 payload.actions 会在自愈时崩溃）
    const actionsOf = (pl) => (pl && pl.config && Array.isArray(pl.config.actions)) ? pl.config.actions : [];
    const repairs = [];
    const dropped = [];
    try {
      const id = await studioAdapter.createScene(payload);
      return { ok: true, sceneId: id, repairs, dropped, payload };
    } catch (firstErr) {
      const msg0 = (firstErr && firstErr.message) || '';
      // 只有「校验类」错误才自愈；网络/鉴权错误直接上抛
      if (!/HTTP 4\d\d/.test(msg0)) throw firstErr;
      console.log('[scene] 首次下发被拒（' + msg0 + '）→ 开始自动诊断');

      // 按动作类型归并，每类取一个样本做探测（避免 60 个设备逐个试）
      const groups = new Map();
      for (const a of actionsOf(payload)) {
        const sig = actionSig(a);
        if (!groups.has(sig)) groups.set(sig, { sample: a, targets: 0 });
        groups.get(sig).targets += (a.targets || []).length;
      }
      const bad = new Set();
      for (const [sig, g] of groups) {
        const probe = Object.assign({}, g.sample, { id: 'probe', targets: (g.sample.targets || []).slice(0, 1) });
        const r = await probeAction(probe);
        if (!r.ok) { bad.add(sig); console.log('[scene] 动作类型被拒：' + sig + '（' + g.targets + ' 个目标）→ ' + (r.error || '')); }
      }

      // 全部通过却仍被拒：可能是整体规模/组合问题，原样再试一次
      if (!bad.size) {
        const id2 = await studioAdapter.createScene(payload);
        return { ok: true, sceneId: id2, repairs, dropped, payload };
      }

      const keep = actionsOf(payload).filter((a) => !bad.has(actionSig(a)));
      for (const a of actionsOf(payload)) {
        if (!bad.has(actionSig(a))) continue;
        dropped.push({ type: a.type, trait: a.traitCode || a.commandCode || '', count: (a.targets || []).length });
      }
      if (!keep.length) {
        const e = new Error('所有动作都被 Studio 校验器拒绝：' + (dropped.map((d) => d.trait || d.type).join('、') || msg0));
        e.diagnosis = dropped;
        throw e;
      }
      repairs.push(...dropped.map((d) => '已跳过 ' + d.count + ' 个 Studio 不接受的动作（' + (d.trait || d.type) + '）'));
      const payload2 = { name, config: { metadata: { scope: [], variables: [], name }, actions: keep } };
      const id2 = await studioAdapter.createScene(payload2);
      return { ok: true, sceneId: id2, repairs, dropped, payload: payload2 };
    }
  }

  ipcMain.handle('aqara:scene-deploy', async (_e, p) => {
    try {
      if (!studioAdapter) return { ok: false, reason: '未连接 Studio' };
      if (!(p && p.confirm)) return { ok: false, reason: 'need_confirm', message: '部署会写入 Studio，请确认' };
      const st = readProjState(); const arr = st.scenes || []; const i = (p.index != null) ? p.index : (arr.length - 1);
      if (!arr[i]) return { ok: false, reason: '没有可部署的场景' };
      const sc = normScene(arr[i], i);
      if (!sc.actions.length) return { ok: false, reason: '该场景没有动作，无法部署' };
      const idx = await buildDeviceIndex();
      const res = resolveActions(idx, sc.actions, nameMapOf(st));
      if (res.unresolved.length) {
        auditLog({ method: 'scene.deploy', params: { name: sc.name }, ok: false, error: 'unresolved devices: ' + res.unresolved.length });
        return { ok: false, reason: 'need_mapping', message: `有 ${res.unresolved.length} 个设备在 Studio 里找不到带型号的真实设备，请先修正场景`, unresolved: res.unresolved, resolved: res.items };
      }
      // 软提示：遥控器/传感器/网关等设备有型号、能映射，但 Studio 场景校验器不接受它们的 OnOff 动作，
      // 直接下发会得到难懂的 HTTP 400。提前拦下并给出可读提示。
      const nonScene = findNonSceneDevices(st.devices, sc.actions);
      if (nonScene.length) {
        auditLog({ method: 'scene.deploy', params: { name: sc.name }, ok: false, error: 'non-scene devices: ' + nonScene.length });
        return { ok: false, reason: 'unsupported_devices', message: `有 ${nonScene.length} 个设备不能用于灯控场景（Studio 会拒绝）`, unsupported: nonScene, resolved: res.items };
      }
      const toById = new Map(res.items.map((m) => [m.from, m.to]));
      const mappedActions = sc.actions.map((a) => { const to = toById.get(a.deviceId); return (to && to !== a.deviceId) ? Object.assign({}, a, { deviceId: to }) : a; });
      const r = await createSceneResilient(sc.name, mappedActions);
      const id = r.sceneId;
      arr[i] = Object.assign({}, (typeof arr[i] === 'string' ? { name: arr[i] } : arr[i]), { status: 'deployed', studioSceneId: id, deployedAt: new Date().toISOString(), deviceMap: res.items });
      st.scenes = arr; writeProjState(st);
      auditLog({ method: 'scene.deploy', params: { name: sc.name, id, repairs: r.repairs }, ok: !!id });
      return {
        ok: true, sceneId: id, name: sc.name,
        mapped: res.items.filter((m) => m.to !== m.from).length,
        resolved: res.items,
        repairs: r.repairs || [],      // 自动修正了什么（UI 展示）
        dropped: r.dropped || [],
      };
    } catch (e) { auditLog({ method: 'scene.deploy', params: p, ok: false, error: e && e.message }); return { ok: false, reason: e && e.message }; }
  });
  ipcMain.handle('aqara:scene-execute', async (_e, p) => {
    try {
      if (!studioAdapter) return { ok: false, reason: '未连接 Studio' };
      if (!(p && p.confirm)) return { ok: false, reason: 'need_confirm', message: '执行会在实景空间生效，请确认' };
      const st = readProjState(); const arr = st.scenes || []; const i = (p.index != null) ? p.index : (arr.length - 1);
      if (!arr[i]) return { ok: false, reason: '没有可执行的场景' };
      const sc = normScene(arr[i], i);
      if (!sc.studioSceneId) return { ok: false, reason: '请先部署到 Studio 再执行' };
      await studioAdapter.executeScene(sc.studioSceneId);
      arr[i] = Object.assign({}, (typeof arr[i] === 'string' ? { name: arr[i] } : arr[i]), { status: 'executed', executedAt: new Date().toISOString() });
      st.scenes = arr; writeProjState(st);
      auditLog({ method: 'scene.execute', params: { name: sc.name, id: sc.studioSceneId }, ok: true });
      // 通知工作台：高亮刚被执行的设备 + 回读真实状态（执行已生效，不是预览）
      if (panelView && !panelView.webContents.isDestroyed()) {
        try {
          panelView.webContents.send('aqara:scene-executed', {
            name: sc.name, actions: sc.actions,
            deviceIds: [...new Set((sc.actions || []).map((a) => a && a.deviceId).filter(Boolean))],
          });
        } catch (_) {}
      }
      return { ok: true, name: sc.name, devices: [...new Set((sc.actions || []).map((a) => a && a.deviceId).filter(Boolean))].length };
    } catch (e) { auditLog({ method: 'scene.execute', params: p, ok: false, error: e && e.message }); return { ok: false, reason: e && e.message }; }
  });

  // ---------- 孪生真机联动：manifest 光源 → Studio 真实设备 ----------
  const twinMeta = new Map();  // deviceId → { endpointId, model, name, caps: {on, level, ct} }
  const readTwinOverrides = () => {
    try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'workspace', 'models', 'twin-overrides.json'), 'utf8')); } catch (_) { return {}; }
  };
  const readManifestFile = () => {
    const p = path.join(__dirname, 'workspace', 'models', 'home.manifest.json');
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  };
  const parseDevMeta = (defs) => {
    for (const d of defs || []) {
      const caps = {};
      let endpointId = null;
      for (const ep of d.endpoints || []) {
        for (const fn of ep.functions || []) {
          for (const t of fn.traits || []) {
            const param = t.parameter || {};
            const code = t.traitCode;
            const rec = { traitCode: code, functionCode: fn.functionCode, endpointId: ep.endpointId, writable: !!param.writable, param, value: t.value };
            if (code === 'OnOff') { caps.on = rec; endpointId = ep.endpointId; }
            else if (code === 'CurrentLevel') { caps.level = rec; endpointId = ep.endpointId; }
            else if (code === 'ColorTemperature') { caps.ct = rec; endpointId = ep.endpointId; }
            else if (code === 'Reachable') caps.reachable = rec;
            else if (code === 'TargetPositionPercentage') { caps.pos = rec; endpointId = ep.endpointId; }
            else if (code === 'CurrentPositionPercentage') caps.cur = rec;
          }
        }
      }
      const dev = (defs || []).find((x) => x.deviceId === d.deviceId) || d;
      twinMeta.set(d.deviceId, { endpointId: endpointId == null ? 2 : endpointId, name: dev.name, model: dev.model || '', caps });
    }
  };
  ipcMain.handle('aqara:twin-bind', async () => {
    try {
      if (!studioAdapter) return { ok: false, reason: '未连接 Studio' };
      const man = readManifestFile();
      const idx = await buildDeviceIndex();
      const srcName = new Map((man.sources || []).map((x) => [x.deviceId, x.name]));
      const res = resolveActions(idx, (man.sources || []).map((x) => ({ deviceId: x.deviceId })), srcName);
      const srcToReal = new Map();
      const unresolved = [];
      const overrides = readTwinOverrides();   // { 光源名: 真实 deviceId }
      (man.sources || []).forEach((src) => {
        const manual = overrides[src.name];
        if (manual && idx.byId.get(manual)) {
          srcToReal.set(src.id, { deviceId: manual, by: 'manual', name: src.name, kind: src.kind });
          return;
        }
        const hit = res.items.find((x) => x.from === src.deviceId);
        if (hit) srcToReal.set(src.id, { deviceId: hit.to, by: hit.by, name: src.name, kind: src.kind });
        else unresolved.push({ sourceId: src.id, name: src.name, kind: src.kind, reason: (res.unresolved.find((u) => u.deviceId === src.deviceId) || {}).reason || '未找到真实设备' });
      });
      // control.id ← bindings(targetId) ← sourceId
      const ctlSrc = new Map();
      (man.bindings || []).forEach((b) => { if (b && b.targetId) ctlSrc.set(b.targetId, b.sourceId); });
      const items = [];
      (man.controls || []).forEach((c) => {
        const sid = ctlSrc.get(c.id);
        const hit = sid ? srcToReal.get(sid) : null;
        items.push({ controlId: c.id, name: c.name, kind: c.kind, sourceId: sid || null, deviceId: hit ? hit.deviceId : null, deviceName: hit ? hit.name : null, matchedBy: hit ? hit.by : null, unbound: !hit });
      });
      // 拉一次设备能力
      const ids = [...new Set(items.filter((i) => i.deviceId).map((i) => i.deviceId))];
      if (ids.length) {
        try { parseDevMeta(await studioAdapter.getDeviceDefinitions(ids)); } catch (e) { console.error('[twin] 定义拉取失败', e && e.message); }
      }
      const bound = items.filter((i) => i.deviceId);
      const out = items.map((i) => {
        const meta = i.deviceId ? twinMeta.get(i.deviceId) : null;
        return Object.assign({}, i, {
          model: meta ? meta.model : '',
          caps: meta ? { on: !!meta.caps.on, level: !!meta.caps.level, ct: !!meta.caps.ct, pos: !!meta.caps.pos } : { on: false, level: false, ct: false, pos: false },
          levelRange: meta && meta.caps.level ? [meta.caps.level.param.min, meta.caps.level.param.max] : [1, 100],
          ctRange: meta && meta.caps.ct ? [meta.caps.ct.param.min, meta.caps.ct.param.max] : [83, 555],
        });
      });
      // 记住绑定，便于审计/复用
      try {
        const st = readProjState();
        st.twinBindings = Object.fromEntries(out.filter((i) => i.deviceId).map((i) => [i.controlId, { deviceId: i.deviceId, name: i.name }]));
        writeProjState(st);
      } catch (_) {}
      return { ok: true, items: out, total: items.length, bound: bound.length, unresolved };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });
  ipcMain.handle('aqara:device-resolve', async (_e, p) => {
    try {
      if (!studioAdapter) return { ok: false, reason: '未连接 Studio' };
      const deviceId = p && p.deviceId;
      if (!deviceId) return { ok: false, reason: '缺少 deviceId' };
      const idx = await buildDeviceIndex();
      const nameMap = new Map([[deviceId, (p && p.name) || '']]);
      const res = resolveActions(idx, [{ deviceId }], nameMap);
      const hit = res.items[0];
      if (!hit) return { ok: false, reason: 'Studio 中找不到这台设备的真实对应（' + ((res.unresolved[0] || {}).reason || '未匹配') + '）' };
      let meta = twinMeta.get(hit.to);
      if (!meta) { parseDevMeta(await studioAdapter.getDeviceDefinitions([hit.to])); meta = twinMeta.get(hit.to); }
      const caps = (meta && meta.caps) || {};
      const range = (c) => (c && c.param && c.param.min != null) ? [c.param.min, c.param.max, c.param.step || 1] : null;
      return {
        ok: true,
        deviceId: hit.to,
        name: (meta && meta.name) || (p && p.name) || '',
        matchedBy: hit.by,
        caps: { on: !!caps.on, level: !!caps.level, ct: !!caps.ct, pos: !!caps.pos },
        range: { level: range(caps.level) || [1, 100, 1], ct: range(caps.ct) || [83, 555, 1], pos: range(caps.pos) || [0, 100, 1] },
      };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });

  ipcMain.handle('aqara:twin-state', async (_e, deviceIds) => {
    try {
      if (!studioAdapter) return { ok: false, reason: '未连接 Studio' };
      const ids = [].concat(deviceIds || []).filter(Boolean);
      if (!ids.length) return { ok: true, states: {} };
      const defs = await studioAdapter.getDeviceDefinitions(ids);
      parseDevMeta(defs);
      const states = {};
      for (const d of defs || []) {
        const caps = {};
        for (const ep of d.endpoints || []) for (const fn of ep.functions || []) for (const t of fn.traits || []) {
          if (t.traitCode === 'OnOff') caps.on = t.value;
          if (t.traitCode === 'CurrentLevel') caps.level = t.value;
          if (t.traitCode === 'ColorTemperature') caps.ct = t.value;
          if (t.traitCode === 'Reachable') caps.reachable = t.value;
          if (t.traitCode === 'TargetPositionPercentage') caps.pos = t.value;
          if (t.traitCode === 'CurrentPositionPercentage' && caps.cur === undefined) caps.cur = t.value;
        }
        if (caps.cur !== undefined && caps.pos === undefined) caps.pos = caps.cur;
        states[d.deviceId] = { name: d.name, model: d.model || '', ...caps };
      }
      return { ok: true, states };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });
  ipcMain.handle('aqara:twin-set', async (_e, p) => {
    try {
      if (!studioAdapter) return { ok: false, reason: '未连接 Studio' };
      const deviceId = p && p.deviceId;
      const trait = p && p.trait;   // on | level | ct
      if (!deviceId || !trait) return { ok: false, reason: '参数不完整' };
      if (!(p && p.confirm)) return { ok: false, reason: 'need_confirm', message: '将控制真实设备，请确认' };
      let meta = twinMeta.get(deviceId);
      if (!meta) { parseDevMeta(await studioAdapter.getDeviceDefinitions([deviceId])); meta = twinMeta.get(deviceId); }
      const capKey = trait === 'on' ? 'on' : trait === 'level' ? 'level' : trait === 'ct' ? 'ct' : trait === 'pos' ? 'pos' : null;
      const cap = capKey ? (meta && meta.caps && meta.caps[capKey]) : null;
      if (!cap) return { ok: false, reason: '该设备不支持这个能力' };
      const value = trait === 'on' ? !!p.value : Number(p.value);
      const payload = { endpointId: cap.endpointId, functionCode: cap.functionCode, traitCode: cap.traitCode, value };
      const r = await studioAdapter.controlDevice(deviceId, payload);
      auditLog({ method: 'twin.set', params: { deviceId, trait, value }, ok: r.ok });
      return { ok: r.ok, failures: r.failures || [], trait, value };
    } catch (e) { auditLog({ method: 'twin.set', params: p, ok: false, error: e && e.message }); return { ok: false, reason: e && e.message }; }
  });

  // 轮询项目产物目录：出现新的 floorplan_*.json 就通知面板渲染 2D（Agent 通过 MCP 生成时也能自动出图）
  const seenFloorplans = new Set();
  const seenFloorplanVectors = new Set();
  let floorplanTimer = null;
  const scanFloorplans = () => {
    try {
      const dir = path.join(libraryDir(), 'generated');
      if (!fs.existsSync(dir)) return;
      try { scanVectorFloorplans(dir); } catch (_) {}
      const names = fs.readdirSync(dir).filter((n) => /^floorplan_.*\.json$/.test(n) && !/_graph\.json$/.test(n) && !/floorplan[_-]?vector/i.test(n));
      if (!seenFloorplans.size) { names.forEach((n) => seenFloorplans.add(n)); return; }  // 首次只登记，不弹
      for (const n of names) {
        if (seenFloorplans.has(n)) continue;
        seenFloorplans.add(n);
        const abs = path.join(dir, n);
        try {
          const model = JSON.parse(fs.readFileSync(abs, 'utf8'));
          const lv = (model.levels || [])[0] || {};
          const st = readProjState();
          st.ontology = Object.assign({}, st.ontology, { model: { file: 'generated/' + n, units: 'mm', projectName: '户型图矢量化', levels: [{ rooms: lv.rooms || [] }] } });
          if ((lv.rooms || []).length) st.rooms = (lv.rooms || []).map((r) => ({ name: r.name, kind: 'Room' }));
          writeProjState(st);
          const payload = { modelFile: 'generated/' + n, rooms: (lv.rooms || []).length, walls: (lv.walls || []).length, doors: (lv.doors || []).length, windows: (lv.windows || []).length };
          console.log('[floorplan] 发现新户型', n, '→ 通知面板渲染 2D');
          if (panelView && !panelView.webContents.isDestroyed()) {
            panelView.webContents.send('aqara:floorplan-ready', payload);
            panelView.webContents.send('aqara:activate-tab', 'twin');
          }
        } catch (_) {}
      }
    } catch (_) {}
  };
  // 侦测 SKILL 产出的 floorplan-vector/1 JSON → 自动转成内部模型并渲染 3D
  function scanVectorFloorplans(dir) {
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => /floorplan[_-]?vector.*\.json$/i.test(n) && !/_graph\.json$/i.test(n)); } catch (_) { return; }
    for (const n of names) {
      const abs = path.join(dir, n);
      // 用「内容哈希」而非 mtime：避免每次触碰文件就重复转换、堆积时间戳空间
      let sig = n;
      try { sig = n + ':' + require('node:crypto').createHash('sha1').update(fs.readFileSync(abs)).digest('hex').slice(0, 12); } catch (_) {}
      if (seenFloorplanVectors.has(sig)) continue;
      seenFloorplanVectors.add(sig);
      try {
        const vec = JSON.parse(fs.readFileSync(abs, 'utf8'));
        if (!vec || vec.schema !== 'floorplan-vector/1') continue;
        const saved = convertVectorToFloorplan(vec, { srcName: n, sourcePath: abs });
        try { seenFloorplans.add(path.basename(saved.modelFile)); } catch (_) {}
        console.log('[floorplan] SKILL vector 已转换 →', saved.modelFile);
        if (panelView && !panelView.webContents.isDestroyed()) {
          panelView.webContents.send('aqara:floorplan-ready', saved);
          try { panelView.webContents.send('aqara:activate-tab', 'twin'); } catch (_) {}
        }
      } catch (e) { console.log('[floorplan] vector 转换失败', n, e && e.message); }
    }
  }
  const watchFloorplan = () => {
    seenFloorplans.clear();
    scanFloorplans();
    if (floorplanTimer) clearInterval(floorplanTimer);
    floorplanTimer = setInterval(scanFloorplans, 4000);
    console.log('[floorplan] 已开始轮询产物目录', libraryDir());
  };
  __watchFloorplan = watchFloorplan;
  __syncActiveProject = syncActiveProject;

  // ---------- 户型图矢量化（空间工程师提供的识别服务） ----------
  const FLOORPLAN_HOSTS = ['http://172.16.200.141:8002', 'http://106.53.161.150:18002'];
  const floorplanHost = () => (process.env.AQARA_FLOORPLAN_HOST || FLOORPLAN_HOSTS[0]);

  ipcMain.handle('aqara:floorplan-pick', async () => {
    try {
      const r = await dialog.showOpenDialog({
        title: '选择户型图（PNG / JPEG）',
        properties: ['openFile'],
        filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg'] }],
      });
      if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
      const abs = r.filePaths[0];
      const img = nativeImage.createFromPath(abs);
      if (img.isEmpty()) return { ok: false, reason: '无法读取该图片（仅支持 PNG / JPEG / WEBP 等）' };
      const size = img.getSize();
      const preview = img.resize({ width: Math.min(1400, size.width) }).toDataURL();
      return { ok: true, path: abs, name: path.basename(abs), width: size.width, height: size.height, preview };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });

  const defaultPlanRatio = () => Number(process.env.AQARA_FLOORPLAN_RATIO || 9) || 9;
  // 从模型生成一份最小可用图谱（房间/墙/门/窗节点 + 包含关系），便于「图谱 / 3D」直接使用
  const buildGraphFromModel = (model) => {
    const nodes = []; const edges = [];
    let n = 0; const nid = (p) => (p + '_' + (++n));
    (model.levels || []).forEach((lv, li) => {
      const levelId = nid('level');
      nodes.push({ id: levelId, nodeType: 'Level', properties: { name: lv.name || ('L' + (li + 1)), elevation: lv.elevation || 0 } });
      (lv.rooms || []).forEach((r) => {
        const id = nid('room');
        nodes.push({ id, nodeType: 'Room', properties: { name: r.name || '房间', boundary: r.boundary || [], area: r.area || 0, namePoint: r.namePoint || null } });
        edges.push({ source: id, target: levelId, edgeType: 'belongsTo', properties: {} });
      });
      (lv.walls || []).forEach((w) => {
        const id = nid('wall');
        nodes.push({ id, nodeType: 'Wall', properties: { startPoint: w.startPoint, endPoint: w.endPoint, thickness: w.thickness || 100, height: w.height || 2800 } });
        edges.push({ source: id, target: levelId, edgeType: 'belongsTo', properties: {} });
      });
      (lv.doors || []).forEach((d) => {
        const id = nid('door');
        nodes.push({ id, nodeType: 'Door', properties: { point: d.point, width: d.width || 900, height: d.height || 2100, facingOrientation: d.facingOrientation || { x: 0, y: -1 } } });
        edges.push({ source: id, target: levelId, edgeType: 'belongsTo', properties: {} });
      });
      (lv.windows || []).forEach((w) => {
        const id = nid('window');
        nodes.push({ id, nodeType: 'Window', properties: { point: w.point, width: w.width || 1200, height: w.height || 1500, sillHeight: w.sillHeight || 900 } });
        edges.push({ source: id, target: levelId, edgeType: 'belongsTo', properties: {} });
      });
    });
    return { nodes, edges, meta: { version: '1.0.0', generator: 'aqara-desktop-floorplan', nodeCount: nodes.length, edgeCount: edges.length } };
  };
  const runVectorize = async (abs, ratio) => {
    const buf = fs.readFileSync(abs);
    const ext = path.extname(abs).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : 'image/jpeg';
    let lastErr = ''; let data = null;
    const hosts = [floorplanHost(), ...FLOORPLAN_HOSTS.filter((h) => h !== floorplanHost())];
    for (const host of hosts) {
      try {
        const fd = new FormData();
        fd.append('file', new Blob([buf], { type: mime }), path.basename(abs));
        fd.append('ratio_mm_per_pixel', String(ratio));
        const ctrl = new AbortController();
        const tid = setTimeout(() => ctrl.abort(), 180000);
        const res = await fetch(host + '/floorplan/vectorize', { method: 'POST', body: fd, signal: ctrl.signal });
        clearTimeout(tid);
        const j = await res.json();
        if (j && j.status === 'success' && j.data) { data = j.data; console.log('[floorplan] 识别成功 via', host); break; }
        lastErr = (j && j.message) || ('HTTP ' + res.status);
        if (j && j.error_code === 1001) break;
      } catch (e) { lastErr = (e && e.message) || String(e); }
    }
    if (!data) throw new Error(lastErr || '服务无响应');
    const meta = data.meta || {};
    const levels = Array.isArray(data.levels) ? data.levels : [];
    const flipY = !!(meta.axis && meta.axis.y === 'down');
    const h = (meta.imageSize && meta.imageSize[1]) || 0;
    if (flipY) {
      const fy = (v) => (typeof v === 'number' ? Math.round((h - v) * 1000) / 1000 : v);
      for (const lv of levels) {
        (lv.walls || []).forEach((w) => { if (w.startPoint) w.startPoint.y = fy(w.startPoint.y); if (w.endPoint) w.endPoint.y = fy(w.endPoint.y); });
        (lv.doors || []).forEach((d) => { if (d.point) d.point.y = fy(d.point.y); if (d.facingOrientation) d.facingOrientation.y = -d.facingOrientation.y; });
        (lv.windows || []).forEach((d) => { if (d.point) d.point.y = fy(d.point.y); if (d.facingOrientation) d.facingOrientation.y = -d.facingOrientation.y; });
        (lv.rooms || []).forEach((r) => { if (Array.isArray(r.boundary)) r.boundary = r.boundary.map((pt) => [pt[0], fy(pt[1])]); if (r.namePoint) r.namePoint.y = fy(r.namePoint.y); });
        (lv.zones || []).forEach((r) => { if (Array.isArray(r.boundary)) r.boundary = r.boundary.map((pt) => [pt[0], fy(pt[1])]); if (r.namePoint) r.namePoint.y = fy(r.namePoint.y); });
      }
    }
    return { model: { meta: Object.assign({}, meta, { version: '2.0.0', units: { length: 'mm' } }), levels, devices: data.devices || [] }, meta };
  };
  const ROOM_CN = { balcony: '阳台', livingroom: '客厅', 'living room': '客厅', kitchen: '厨房', bedroom: '卧室', 'master bedroom': '主卧', bathroom: '卫生间', 'bath room': '卫生间', toilet: '卫生间', study: '书房', diningroom: '餐厅', 'dining room': '餐厅', dining: '餐厅', hallway: '玄关', corridor: '走廊', storage: '储物间', closet: '衣帽间', garage: '车库', terrace: '露台', office: '办公区', childrenroom: '儿童房', 'children room': '儿童房' };
  const cnRoomName = (name) => {
    const raw = String(name || '').trim();
    if (!raw) return raw;
    const key = raw.toLowerCase().replace(/[_-]/g, ' ').replace(/\s+/g, ' ').trim();
    if (ROOM_CN[key]) return ROOM_CN[key];
    const hit = Object.keys(ROOM_CN).find((k) => key === k || key.startsWith(k + ' ') || key.endsWith(' ' + k));
    return hit ? ROOM_CN[hit] : raw;
  };
  const persistFloorplan = (model, meta, ratio, srcName, opts) => {
    const o = opts || {};
    const dir = path.join(libraryDir(), 'generated');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
    // 房间名中文化，重复的加序号
    const seen = {};
    (model.levels || []).forEach((lv) => {
      [...(lv.rooms || []), ...(lv.zones || [])].forEach((r) => {
        const cn = cnRoomName(r.name);
        seen[cn] = (seen[cn] || 0) + 1;
        r.name = seen[cn] > 1 ? cn + ' ' + seen[cn] : cn;
      });
    });
    const mf = 'floorplan_' + stamp + '.json';
    fs.writeFileSync(path.join(dir, mf), JSON.stringify(model, null, 2));
    const graph = buildGraphFromModel(model);
    const gf = 'floorplan_' + stamp + '_graph.json';
    fs.writeFileSync(path.join(dir, gf), JSON.stringify(graph, null, 2));
    const lv0 = (model.levels || [])[0] || {};
    const st = readProjState();
    st.ontology = Object.assign({}, st.ontology, {
      model: { file: 'generated/' + mf, units: 'mm', projectName: '户型图矢量化', source: srcName || '', sourcePath: o.sourcePath || '', ratioEstimated: !!o.estimated, ratio, levels: [{ rooms: lv0.rooms || [] }] },
      graph: { file: 'generated/' + gf, nodeCount: graph.nodes.length, edgeCount: graph.edges.length },
    });
    st.rooms = (lv0.rooms || []).map((r, i) => ({ name: r.name || ('房间 ' + (i + 1)), kind: 'Room' }));
    // 登记为空间并设为激活
    const spName = '户型 ' + stamp.slice(8, 10) + ':' + stamp.slice(10, 12) + ':' + stamp.slice(12, 14);
    // 校准已有空间：沿用原空间条目（保留名称与 id），只替换文件
    let spId = '';
    if (o.spaceId) {
      const exist = (st.spaces || []).find((x) => x.id === o.spaceId);
      if (exist) {
        exist.modelFile = 'generated/' + mf;
        exist.graphFile = 'generated/' + gf;
        exist.ratioEstimated = !!o.estimated;
        exist.ratio = ratio;
        exist.sourceImage = o.sourcePath || exist.sourceImage || '';
        spId = exist.id;
      }
    }
    if (!spId) {
      st.spaces = (st.spaces || []).filter((x) => x.modelFile !== 'generated/' + mf);
      spId = 'sp_' + Math.random().toString(36).slice(2, 8);
      st.spaces.push({ id: spId, name: spName, modelFile: 'generated/' + mf, graphFile: 'generated/' + gf, kind: 'model', ratioEstimated: !!o.estimated, ratio, sourceImage: o.sourcePath || '' });
    }
    st.activeSpace = spId;
    writeProjState(st);
    return { modelFile: 'generated/' + mf, graphFile: 'generated/' + gf, rooms: (lv0.rooms || []).length, walls: (lv0.walls || []).length, doors: (lv0.doors || []).length, windows: (lv0.windows || []).length, mmPerPixel: (meta && meta.scale && meta.scale.mm_per_pixel) || ratio };
  };
  // SKILL(floorplan-vector/1) → 内部 spatial_model → persist（注册空间、触发 3D/2D 渲染）
  function convertVectorToFloorplan(vec, opts = {}) {
    const built = floorplanVectorLib.buildModelFromVector(vec, { defaultRatio: defaultPlanRatio() });
    const saved = persistFloorplan(built.model, built.meta, built.mmPerPx, opts.srcName || 'SKILL 矢量化', {
      estimated: !(vec.scale && vec.scale.mm_per_px), sourcePath: opts.sourcePath || '', spaceId: opts.spaceId || '',
    });
    saved.summary = { rooms: saved.rooms, walls: saved.walls, doors: saved.doors, windows: saved.windows, imageSize: (built.meta && built.meta.imageSize) || null, mmPerPixel: saved.mmPerPixel };
    return saved;
  }
  ipcMain.handle('aqara:floorplan-from-vector', async (_e, p) => {
    try {
      let vec = p && p.vector;
      const srcPath = (p && p.path) || '';
      if (!vec && srcPath) { if (!fs.existsSync(srcPath)) return { ok: false, reason: '找不到 vector JSON' }; vec = JSON.parse(fs.readFileSync(srcPath, 'utf8')); }
      if (!vec || vec.schema !== 'floorplan-vector/1') return { ok: false, reason: '不是 floorplan-vector/1 格式' };
      const saved = convertVectorToFloorplan(vec, { srcName: (p && p.srcName) || (srcPath && path.basename(srcPath)) || 'SKILL', sourcePath: (p && p.sourcePath) || srcPath, spaceId: (p && p.spaceId) || '' });
      auditLog({ method: 'floorplan.fromVector', params: { levels: (vec.levels || []).length, path: srcPath && path.basename(srcPath) }, ok: true });
      if (panelView && !panelView.webContents.isDestroyed()) { panelView.webContents.send('aqara:floorplan-ready', saved); try { panelView.webContents.send('aqara:activate-tab', 'twin'); } catch (_) {} }
      return { ok: true, ...saved };
    } catch (e) { auditLog({ method: 'floorplan.fromVector', params: p, ok: false, error: e && e.message }); return { ok: false, reason: e && e.message }; }
  });

  // 对话里粘贴户型图 → 自动识别、生成 model + 图谱，并让右侧渲染 2D
  ipcMain.handle('aqara:floorplan-auto', async (_e, p) => {
    try {
      const abs = p && p.path;
      if (!abs || !fs.existsSync(abs)) return { ok: false, reason: '找不到图片' };
      const ratio = Number(p && p.ratio) > 0 ? Number(p.ratio) : defaultPlanRatio();
      const { model, meta } = await runVectorize(abs, ratio);
      const r = persistFloorplan(model, meta, ratio, path.basename(abs), { estimated: !(p && p.ratio), sourcePath: abs });
      auditLog({ method: 'floorplan.auto', params: { file: path.basename(abs), ratio }, ok: true });
      if (panelView && !panelView.webContents.isDestroyed()) {
        panelView.webContents.send('aqara:floorplan-ready', r);
        try { panelView.webContents.send('aqara:activate-tab', 'twin'); } catch (_) {}
      }
      return { ok: true, estimated: !(p && p.ratio), ratio, ...r };
    } catch (e) {
      auditLog({ method: 'floorplan.auto', params: p, ok: false, error: e && e.message });
      return { ok: false, reason: e && e.message };
    }
  });

  ipcMain.handle('aqara:image-info', (_e, abs) => {
    try {
      if (!abs || !fs.existsSync(abs)) return { ok: false, reason: '图片不存在' };
      const img = nativeImage.createFromPath(String(abs));
      if (img.isEmpty()) return { ok: false, reason: '无法读取图片' };
      const size = img.getSize();
      return { ok: true, path: abs, name: path.basename(abs), width: size.width, height: size.height, preview: img.resize({ width: Math.min(1400, size.width) }).toDataURL() };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });

  ipcMain.handle('aqara:floorplan-vectorize', async (_e, p) => {
    try {
      const abs = p && p.path;
      const ratio = Number(p && p.ratio);
      if (!abs || !fs.existsSync(abs)) return { ok: false, reason: '找不到户型图文件' };
      if (!(ratio > 0) || !Number.isFinite(ratio)) return { ok: false, reason: '比例必须为大于 0 的有限数值' };
      const { model, meta } = await runVectorize(abs, ratio);
      const saved = persistFloorplan(model, meta, ratio, path.basename(abs), { estimated: false, sourcePath: abs, spaceId: (p && p.spaceId) || '' });
      const lv0 = (model.levels || [])[0] || {};
      auditLog({ method: 'floorplan.vectorize', params: { file: path.basename(abs), ratio }, ok: true });
      if (panelView && !panelView.webContents.isDestroyed()) {
        panelView.webContents.send('aqara:floorplan-ready', saved);
      }
      return {
        ok: true,
        file: saved.modelFile,
        graphFile: saved.graphFile,
        summary: { rooms: saved.rooms, walls: saved.walls, doors: saved.doors, windows: saved.windows, imageSize: (meta && meta.imageSize) || null, mmPerPixel: saved.mmPerPixel },
      };
    } catch (e) {
      auditLog({ method: 'floorplan.vectorize', params: p, ok: false, error: e && e.message });
      return { ok: false, reason: e && e.message };
    }
  });

  // ---------- 新接口（精细复核）：异步任务式 /api/runs ----------
  const G2M_HOST = process.env.AQARA_G2M_HOST || 'http://172.16.200.141:18765';
  const g2mSleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const g2mRequest = async (url, opts) => {
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), 30000);
    try {
      const res = await fetch(url, Object.assign({ signal: ctrl.signal }, opts || {}));
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || ('HTTP ' + res.status));
      return body;
    } finally { clearTimeout(tid); }
  };

  // v3 模型 → 我们 v2 的结构（levels 里的 rooms/walls/doors/windows 已经同构，去掉 v3 的 ceilings/floors 即可）
  const adaptG2MModel = (v3) => {
    const meta = v3.meta || {};
    return {
      meta: Object.assign({}, meta, {
        version: '2.0.0',
        units: { length: 'mm' },
        scale: { mm_per_pixel: null, source: 'g2m_auto', grid_mm: 50, coord_grid_mm: 1, confidence: 'auto' },
        originalVersion: '3.0.0',
      }),
      levels: (v3.levels || []).map((lv) => ({
        id: lv.id, name: lv.name, level: lv.level, elevation: lv.elevation || 0, height: lv.height || 2800,
        walls: lv.walls || [], doors: lv.doors || [], windows: lv.windows || [],
        rooms: lv.rooms || [], zones: lv.zones || [], columns: lv.columns || [],
        floors: lv.floors || [], ceilings: lv.ceilings || [], devices: [],
      })),
      delivery: v3.delivery || null,
      devices: [],
    };
  };

  ipcMain.handle('aqara:floorplan-refine', async (_e, p) => {
    const abs = p && p.path;
    try {
      if (!abs || !fs.existsSync(abs)) return { ok: false, reason: '找不到户型图文件' };
      auditLog({ method: 'floorplan.refine.start', params: { file: path.basename(abs) }, ok: true });
      // 1) 上传（会话 cookie 用本地变量保存，取模型和详情都带上）
      const buf = fs.readFileSync(abs);
      const ext = path.extname(abs).toLowerCase();
      const mime = ext === '.png' ? 'image/png' : (ext === '.tif' || ext === '.tiff') ? 'image/tiff' : 'image/jpeg';
      const up = await fetch(G2M_HOST + '/api/runs', {
        method: 'POST',
        headers: { 'Content-Type': mime, 'X-Image-Name': encodeURIComponent(path.basename(abs)) },
        body: buf,
      });
      const created = await up.json();
      if (!up.ok || !created.id) throw new Error(created.error || ('上传失败 HTTP ' + up.status));
      const id = created.id;
      const cookie = (up.headers.get('set-cookie') || '').split(';')[0];
      const H = cookie ? { Cookie: cookie } : {};
      // 2) 轮询直到 done（最多 ~3 分钟）
      let run = null;
      for (let i = 0; i < 40; i++) {
        run = await g2mRequest(G2M_HOST + '/api/runs/' + id + '?events_after=0', { headers: H });
        if (run.state === 'done') break;
        if (run.state === 'failed' || run.error) throw new Error(run.error || '识别失败');
        await g2mSleep(5000);
      }
      if (!run || run.state !== 'done') throw new Error('识别超时（超过 3 分钟）');
      // 3) 取 v3 模型并适配
      const v3 = await g2mRequest(G2M_HOST + '/api/runs/' + id + '/model', { headers: H });
      const model = adaptG2MModel(v3);
      const meta = model.meta;
      const ratio = 1;   // v3 已按 mm 输出，无需 mm/px
      const saved = persistFloorplan(model, meta, ratio, path.basename(abs), { estimated: false, sourcePath: abs, spaceId: (p && p.spaceId) || '' });
      const review = run.review || {};
      const lv0 = (model.levels || [])[0] || {};
      const issues = ((review.delivery || {}).issues || []).map((x) => ({ kind: x.kind, status: x.status, note: x.note }));
      auditLog({ method: 'floorplan.refine', params: { file: path.basename(abs), runId: id }, ok: true });
      if (panelView && !panelView.webContents.isDestroyed()) panelView.webContents.send('aqara:floorplan-ready', saved);
      return {
        ok: true,
        file: saved.modelFile,
        graphFile: saved.graphFile,
        runId: id,
        engine: 'g2m-refine',
        elapsed: (review.timing || {}).total_s || null,
        delivery: (review.delivery || {}).status || 'unknown',
        issues,
        summary: { rooms: saved.rooms, walls: saved.walls, doors: saved.doors, windows: saved.windows, imageSize: meta.imageSize || null },
      };
    } catch (e) {
      auditLog({ method: 'floorplan.refine', params: p, ok: false, error: e && e.message });
      return { ok: false, reason: e && e.message };
    }
  });

  // 保存导出的图谱（3D → graph 反导出）
  ipcMain.handle('aqara:save-graph', (_e, name, graph) => {
    try {
      const dir = path.join(libraryDir(), 'generated');
      fs.mkdirSync(dir, { recursive: true });
      const safe = String(name || 'spatial_graph_from_3d.json').replace(/[^\w.\-\u4e00-\u9fa5]/g, '_');
      const dest = path.join(dir, safe);
      fs.writeFileSync(dest, JSON.stringify(graph, null, 2));
      console.log('[shell] 图谱已导出 →', dest, 'nodes=', (graph && graph.nodes || []).length);
      return { ok: true, file: 'generated/' + safe, path: dest, nodes: (graph && graph.nodes || []).length, edges: (graph && graph.edges || []).length };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });

  // 读取图谱/模型原始内容（3D 用；只读）
  ipcMain.handle('aqara:load-ontology', (_e) => {
    try {
      const sp = path.join(projectDirOf(), 'state.json');
      const st = JSON.parse(fs.readFileSync(sp, 'utf8'));
      const ont = st.ontology || {};
      const read = (f) => { try { return f ? JSON.parse(fs.readFileSync(libAbs(f), 'utf8')) : null; } catch (_) { return null; } };
      let mf = ont.model && ont.model.file;
      let gf = ont.graph && ont.graph.file;
      // 兜底：历史/早期项目的 ontology 可能为空，但 spaces[] 里有真实模型文件
      if (!mf && !gf) {
        const spaces = st.spaces || [];
        const act = spaces.find((x) => x.id === st.activeSpace) || spaces[0];
        if (act) { mf = act.modelFile || ''; gf = act.graphFile || ''; }
      }
      const model = read(mf);
      const graph = read(gf);
      if (!model && !graph) return { ok: false, reason: '尚未上传图谱/模型' };
      return { ok: true, model, graph };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });

  ipcMain.handle('aqara:import-ontology', async () => {
    try {
      const r = await dialog.showOpenDialog({ title: '上传图谱 / 模型（JSON）', properties: ['openFile', 'multiSelections'], filters: [{ name: 'JSON', extensions: ['json'] }] });
      if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
      fs.mkdirSync(libraryDir(), { recursive: true });
      const names = [];
      for (const src of r.filePaths) {
        let name = path.basename(src);
        let dest = path.join(libraryDir(), name);
        if (fs.existsSync(dest)) { const base = name.replace(/\.[^.]+$/, ''); const ext = path.extname(name); name = base + '-' + Date.now().toString(36) + ext; dest = path.join(libraryDir(), name); }
        fs.copyFileSync(src, dest);
        names.push(name);
      }
      const parsed = parseOntologyNames(names);
      return Object.assign({ ok: true, imported: names }, parsed || {});
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });

  // ---------- 凭据中心（系统加密存储）+ 适配层调用（含写操作确认/审计）----------
  const credAvailable = () => { try { return safeStorage.isEncryptionAvailable(); } catch (_) { return false; } };
  const readCred = () => {
    try {
      if (!fs.existsSync(CRED_FILE)) return null;
      const b64 = fs.readFileSync(CRED_FILE, 'utf8').trim();
      if (!b64 || !credAvailable()) return null;
      return JSON.parse(safeStorage.decryptString(Buffer.from(b64, 'base64')));
    } catch (_) { return null; }
  };
  const writeCred = (obj) => {
    if (!credAvailable()) throw new Error('系统加密不可用，无法保存凭据');
    fs.mkdirSync(SECURE_DIR, { recursive: true });
    fs.writeFileSync(CRED_FILE, safeStorage.encryptString(JSON.stringify(obj)).toString('base64'), 'utf8');
  };
  const maskVal = (s) => { const v = String(s || ''); return v ? (v.length <= 4 ? '••••' : (v.slice(0, 2) + '••••' + v.slice(-2))) : ''; };
  const credSummary = () => {
    const c = readCred();
    return {
      available: credAvailable(),
      configured: !!(c && c.baseUrl && c.token),
      kind: c ? (c.kind || 'openapi') : 'openapi',
      baseUrl: c ? (c.baseUrl || '') : '',
      region: c ? (c.region || '') : '',
      orgId: c ? (c.orgId || '') : '',
      appKeyMasked: maskVal(c && c.appKey),
      tokenMasked: maskVal(c && c.token),
    };
  };
  ipcMain.handle('aqara:cred-status', () => ({ ok: true, ...credSummary() }));
  ipcMain.handle('aqara:save-credentials', (_e, c) => {
    try {
      const prev = readCred() || {};
      const next = {
        kind: String((c && c.kind) || prev.kind || 'openapi'),
        baseUrl: (String((c && c.baseUrl) || '').trim() || prev.baseUrl || ''),
        region: (String((c && c.region) || '').trim() || prev.region || ''),
        orgId: (String((c && c.orgId) || '').trim() || prev.orgId || ''),
        appKey: String((c && c.appKey) || prev.appKey || '').trim(),
        token: String((c && c.token) || prev.token || '').trim(),
        paths: (c && c.paths) || prev.paths || {},
      };
      if (!next.baseUrl || !next.token) return { ok: false, reason: 'baseUrl 与 token 必填' };
      writeCred(next);
      console.log('[shell] 凭据已加密保存');
      return { ok: true, ...credSummary() };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });
  ipcMain.handle('aqara:clear-credentials', (_e, p) => {
    if (!(p && p.confirm)) return { ok: false, reason: 'need_confirm', message: '清除凭据会导致无法连接 Studio，请确认' };
    try { fs.rmSync(CRED_FILE, { force: true }); auditLog({ method: 'credentials.clear', ok: true }); return { ok: true }; }
    catch (e) { auditLog({ method: 'credentials.clear', ok: false, error: e && e.message }); return { ok: false, reason: e && e.message }; }
  });

  const auditLog = (entry) => {
    try { fs.appendFileSync(path.join(projectDirOf(), 'audit.log'), JSON.stringify(Object.assign({ ts: new Date().toISOString() }, entry)) + '\n'); } catch (_) {}
  };
  const WRITE_METHODS = new Set(['controlDevice', 'executeScene']);
  ipcMain.handle('aqara:adapter-call', async (_e, method, params) => {
    try {
      const cred = readCred();
      const { createAdapter } = require(path.join(__dirname, 'adapters', 'index.js'));
      const adapter = createAdapter(cred);
      if (!adapter) return { ok: false, reason: 'not_configured', message: '未配置 Aqara 接入凭据' };
      if (typeof adapter[method] !== 'function') return { ok: false, reason: 'bad_method' };
      if (WRITE_METHODS.has(method) && !(params && params.confirm)) {
        return { ok: false, reason: 'need_confirm', message: '该操作会改动真实设备，请确认后执行', method, params };
      }
      const data = await adapter[method](params && params.id, params);
      if (WRITE_METHODS.has(method)) auditLog({ method, params, ok: true });
      return { ok: true, data };
    } catch (e) {
      if (WRITE_METHODS.has(method)) auditLog({ method, params, ok: false, error: e && e.message });
      return { ok: false, reason: 'error', message: e && e.message };
    }
  });

  // ---------- Blender 连接器：检测 / 安装 / 状态 / 打开 ----------
  const detectBlender = () => {
    const apps = ['/Applications/Blender.app', path.join(os.homedir(), 'Applications', 'Blender.app')];
    const appPath = apps.find((p) => fs.existsSync(p)) || null;
    let versions = [];
    try {
      versions = fs.readdirSync(BLENDER_SUPPORT, { withFileTypes: true })
        .filter((d) => d.isDirectory() && /^\d+\.\d+/.test(d.name)).map((d) => d.name)
        .sort((a, b) => (parseFloat(b) || 0) - (parseFloat(a) || 0));
    } catch (_) {}
    const version = versions[0] || '';
    const addonsDir = version ? path.join(BLENDER_SUPPORT, version, 'scripts', 'addons') : '';
    const addonInstalled = addonsDir ? fs.existsSync(path.join(addonsDir, 'aqara_mcp_bridge', '__init__.py')) : false;
    return { installed: !!appPath, appPath, version, versions, addonsDir, addonInstalled };
  };
  ipcMain.handle('aqara:blender-status', async () => {
    const d = detectBlender();
    let bridge = false, bridgeVersion = '';
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 1200);
      const r = await fetch('http://127.0.0.1:9887/ping', { signal: ctrl.signal });
      clearTimeout(t);
      const j = await r.json();
      bridge = !!(j && j.ok);
      bridgeVersion = (j && j.blender) || '';
    } catch (_) {}
    return Object.assign({ ok: true, bridge, bridgeVersion }, d);
  });
  ipcMain.handle('aqara:blender-install', () => {
    try {
      const d = detectBlender();
      if (!d.appPath) return { ok: false, reason: '未检测到 Blender，请确认已安装到「应用程序」' };
      if (!d.addonsDir) return { ok: false, reason: '未找到 Blender 用户目录，请先打开一次 Blender 以生成配置' };
      fs.mkdirSync(d.addonsDir, { recursive: true });
      const dest = path.join(d.addonsDir, 'aqara_mcp_bridge');
      fs.rmSync(dest, { recursive: true, force: true });
      fs.cpSync(BLENDER_ADDON_SRC, dest, { recursive: true });
      const list = readConnectors();
      if (!list.some((x) => x.serverName === 'blender')) {
        list.push({ id: 'cn-' + Date.now().toString(36), serverName: 'blender', name: 'Blender', transport: 'stdio', command: REAL_NODE, args: [BLENDER_MCP_SCRIPT], env: NODE_AS_ELECTRON ? { ELECTRON_RUN_AS_NODE: '1' } : {}, url: '', enabled: true });
        writeConnectors(list);
        applyMcpPatch(list.filter((x) => x.enabled));
        touchContext();
      }
      console.log('[shell] Blender 插件已安装 →', dest);
      return { ok: true, dest, connector: 'blender' };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });
  ipcMain.handle('aqara:blender-open', () => {
    try { const d = detectBlender(); if (d.appPath) shell.openPath(d.appPath); return { ok: !!d.appPath }; }
    catch (e) { return { ok: false, reason: e && e.message }; }
  });

  // ---------- Studio（本地直连：登录/设备/状态订阅/控制）----------
  let studioAdapter = null;
  let studioInfo = { connected: false, baseUrl: '', hostId: '', devices: 0, lastError: '', wsEvents: 0 };
  const studioPending = new Map();
  let studioTimer = null;
  const flushStudio = () => {
    if (studioTimer) { clearInterval(studioTimer); studioTimer = null; }
    if (!studioPending.size) return;
    try {
      const sp = path.join(projectDirOf(), 'state.json');
      const st = JSON.parse(fs.readFileSync(sp, 'utf8'));
      let changed = false;
      for (const [id, val] of studioPending) {
        const d = (st.devices || []).find((x) => x.deviceId === id);
        if (d && String(d.status) !== String(val)) { d.status = String(val); changed = true; }
      }
      studioPending.clear();
      if (changed) fs.writeFileSync(sp, JSON.stringify(st, null, 2));
    } catch (_) { studioPending.clear(); }
  };
  ipcMain.handle('aqara:studio-status', () => Object.assign({ ok: true }, studioInfo));
  const mergeStudioDevices = (list) => {
    try {
      const sp = path.join(projectDirOf(), 'state.json');
      const st = JSON.parse(fs.readFileSync(sp, 'utf8'));
      const byId = new Map((st.devices || []).map((d) => [d.deviceId || d.name, d]));
      for (const d of list) {
        const key = d.deviceId || d.deviceName || d.name;
        const cur = byId.get(key) || {};
        const room = (d.space && d.space.name) || d.roomName || d.room || cur.room;
        const st = (d.state === true) ? 'ON' : (d.state === false) ? 'OFF' : (d.online === false ? 'offline' : (cur.status || 'ONLINE'));
        byId.set(key, Object.assign({}, cur, {
          deviceId: d.deviceId, name: d.deviceName || d.name || cur.name,
          room, model: d.model || cur.model, status: st,
        }));
      }
      st.devices = [...byId.values()];
      st.ui = Object.assign({}, st.ui, { focus: 'devices' });
      fs.writeFileSync(sp, JSON.stringify(st, null, 2));
    } catch (_) {}
  };
  async function connectStudio(c) {
    try {
      const { createStudioAdapter } = require(path.join(__dirname, 'adapters', 'studio.js'));
      studioAdapter = createStudioAdapter({ baseUrl: c && c.baseUrl, account: c && c.account, password: c && c.password, token: c && c.token, clientId: c && c.clientId });
      const r = await studioAdapter.login();
      const devs = await studioAdapter.listDevices();
      const list = Array.isArray(devs) ? devs : ((devs && devs.list) || []);
      mergeStudioDevices(list);
      studioInfo = { connected: true, baseUrl: (c && c.baseUrl) || '', hostId: r.hostId || '', devices: list.length, lastError: '', wsEvents: 0 };
      try {
        // 合并节流：WS 推送很频繁，累积状态后每 2s 落盘一次（仅变化时写）
        studioAdapter.connectWs((msg) => {
          studioInfo.wsEvents = (studioInfo.wsEvents || 0) + 1;
          if (msg.type === 'TraitValueUpdate') {
            const items = (msg.data && (msg.data.list || msg.data.items)) || [];
            items.forEach((it) => { if (it && it.deviceId) studioPending.set(it.deviceId, it.value); });
            if (studioPending.size && !studioTimer) studioTimer = setInterval(flushStudio, 2000);
          }
        });
      } catch (_) {}
      try { if (c && c.token) writeCred({ kind: 'studio', baseUrl: c.baseUrl, token: c.token, clientId: c.clientId || '' }); } catch (_) {}
      try {
        fs.mkdirSync(SECURE_DIR, { recursive: true });
        const credPath = path.join(SECURE_DIR, 'studio-mcp.json');
        fs.writeFileSync(credPath, JSON.stringify({ baseUrl: (c && c.baseUrl) || studioInfo.baseUrl, token: (studioAdapter.session && studioAdapter.session.token) || (c && c.token) || '' }));
        const clist = readConnectors();
        if (!clist.some((x) => x.serverName === 'studio')) {
          clist.push({ id: 'cn-' + Date.now().toString(36), serverName: 'studio', name: 'Studio', transport: 'stdio', command: REAL_NODE, args: [path.join(__dirname, 'connectors', 'studio-mcp.js')], env: { AQARA_STUDIO_CRED_FILE: credPath, ...(NODE_AS_ELECTRON ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }, url: '', enabled: true });
          writeConnectors(clist);
          applyMcpPatch(clist.filter((x) => x.enabled));
          console.log('[shell] 已注册 Studio MCP 连接器');
        }
      } catch (e) { console.error('[shell] 注册 Studio MCP 失败:', e && e.message); }
      console.log('[shell] Studio 已连接', studioInfo.baseUrl, '设备', list.length);
      return Object.assign({ ok: true }, studioInfo);
    } catch (e) {
      studioInfo = { connected: false, baseUrl: (c && c.baseUrl) || '', hostId: '', devices: 0, lastError: e && e.message };
      return Object.assign({ ok: true }, studioInfo);
    }
  }
  ipcMain.handle('aqara:studio-connect', (_e, c) => connectStudio(c));
  // 设备开关：自动解析功能点（Output/OnOff），带审计
  const defCache = new Map();
  async function findOnOffTrait(deviceId) {
    if (defCache.has(deviceId)) return defCache.get(deviceId);
    let spec = null;
    try {
      const defs = await studioAdapter.getDeviceDefinitions(deviceId);
      for (const it of defs) {
        for (const ep of (it.endpoints || [])) {
          for (const f of (ep.functions || [])) {
            const cmds = (f.commands || []).map((c) => c.commandCode);
            if (f.functionCode === 'Output' && (cmds.includes('On') || cmds.includes('Off') || cmds.includes('Toggle'))) {
              spec = { endpointId: ep.endpointId, functionCode: 'Output', traitCode: 'OnOff' };
            }
          }
        }
      }
    } catch (_) {}
    defCache.set(deviceId, spec);
    return spec;
  }
  // 下发计划：从 state.json 组装待下发项（无副作用，供 UI 确认）
  ipcMain.handle('aqara:studio-deploy-plan', () => {
    try {
      const sp = path.join(projectDirOf(), 'state.json');
      const st = JSON.parse(fs.readFileSync(sp, 'utf8'));
      const items = [];
      for (const sc of (st.scenes || [])) {
        const name = (typeof sc === 'string') ? sc : (sc && sc.name);
        if (!name) continue;
        const acts = (sc && Array.isArray(sc.actions)) ? sc.actions : [];
        if (!acts.length) { items.push({ kind: 'scene', skip: true, reason: '缺少 actions', payload: { name } }); continue; }
        // Studio 实测可用形态：metadata.scope=[] + device.trait.write/command.call（见 toStudioScenePayload）
        items.push({ kind: 'scene', payload: toStudioScenePayload(name, acts) });
      }
      for (const au of (st.automations || [])) {
        const name = (au && (au.title || au.name)) || null;
        items.push({ kind: 'automation', payload: Object.assign({ name }, { definitionType: 'SCRIPT_JSON', config: (au && au.config) || {} }) });
      }
      return { ok: true, items, scenes: (st.scenes || []).length, automations: (st.automations || []).length };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });

  // 执行下发（写操作，需 confirm）
  ipcMain.handle('aqara:studio-deploy', async (_e, p) => {
    try {
      if (!studioAdapter) return { ok: false, reason: '未连接 Studio' };
      const items = (p && p.items) || [];
      if (!items.length) return { ok: false, reason: '没有可下发的项' };
      if (!(p && p.confirm)) return { ok: false, reason: 'need_confirm', message: '下发会写入 Studio，请确认后执行', count: items.length };
      const results = [];
      for (const it of items) {
        if (it.skip) { results.push({ kind: it.kind, name: (it.payload && it.payload.name) || '', ok: false, skipped: true, reason: it.reason || '已跳过' }); continue; }
        try {
          if (it.kind === 'scene') {
            try {
              const rr = await createPayloadResilient(it.payload);
              results.push({ kind: 'scene', name: it.payload && it.payload.name, id: rr.sceneId, ok: !!rr.sceneId, repairs: rr.repairs });
            } catch (e) {
              // 批量下发时个别场景失败不应中断其他项
              results.push({ kind: 'scene', name: it.payload && it.payload.name, ok: false, reason: e && e.message });
            }
          }
          else if (it.kind === 'automation') { const id = await studioAdapter.createAutomation(it.payload); results.push({ kind: 'automation', name: it.payload && it.payload.name, id, ok: !!id }); }
          else if (it.kind === 'spacegraph') { const d = await studioAdapter.importSpaceGraph(it.ontology, it.mode); results.push({ kind: 'spacegraph', ok: true, data: d }); }
          else results.push({ kind: it.kind, ok: false, reason: 'unknown kind' });
        } catch (e) { results.push({ kind: it.kind, name: (it.payload && it.payload.name) || '', ok: false, reason: e && e.message }); }
        auditLog({ method: 'studio.deploy.' + it.kind, params: { name: (it.payload && it.payload.name) || '' }, ok: !!(results[results.length - 1] || {}).ok });
      }
      const okCount = results.filter((r) => r.ok).length;
      console.log('[shell] Studio 下发完成：', okCount + '/' + results.length);
      return { ok: true, results };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });

  // 从 Studio 拉取场景 / 自动化
  ipcMain.handle('aqara:studio-pull', async (_e, kind) => {
    try {
      if (!studioAdapter) return { ok: false, reason: '未连接 Studio' };
      if (kind === 'automations') return { ok: true, kind, list: await studioAdapter.listAutomations() };
      return { ok: true, kind: 'scenes', list: await studioAdapter.listScenes() };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });

  // 删除场景/自动化（写操作，需 confirm）
  ipcMain.handle('aqara:studio-delete', async (_e, p) => {
    try {
      if (!studioAdapter) return { ok: false, reason: '未连接 Studio' };
      if (!(p && p.confirm)) return { ok: false, reason: 'need_confirm', message: '删除会改动 Studio，请确认后执行' };
      const r = (p.kind === 'automations') ? await studioAdapter.deleteAutomations(p.ids) : await studioAdapter.deleteScenes(p.ids);
      auditLog({ method: 'studio.delete.' + (p.kind || 'scenes'), params: { ids: p.ids }, ok: true });
      return { ok: true, result: r };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });
  ipcMain.handle('aqara:studio-toggle', async (_e, p) => {
    try {
      if (!studioAdapter) return { ok: false, reason: '未连接 Studio' };
      const spec = await findOnOffTrait(p && p.deviceId);
      if (!spec) return { ok: false, reason: '该设备不支持开关控制（未找到 Output/OnOff 功能点）' };
      const data = await studioAdapter.controlDevice(p.deviceId, Object.assign({}, spec, { value: !!(p && p.on) }));
      auditLog({ method: 'studio.toggle', params: { deviceId: p.deviceId, on: !!(p && p.on) }, ok: data.ok });
      return { ok: true, result: data };
    } catch (e) {
      auditLog({ method: 'studio.toggle', params: p, ok: false, error: e && e.message });
      return { ok: false, reason: e && e.message };
    }
  });
  ipcMain.handle('aqara:studio-control', async (_e, p) => {
    try {
      if (!studioAdapter) return { ok: false, reason: '未连接 Studio' };
      const data = await studioAdapter.controlDevice(p && p.deviceId, p || {});
      auditLog({ method: 'studio.control', params: p, ok: true });
      return { ok: true, data };
    } catch (e) { auditLog({ method: 'studio.control', params: p, ok: false, error: e && e.message }); return { ok: false, reason: e && e.message }; }
  });

  // 启动时按注册表同步一次 patch（保持磁盘与 UI 一致）
  try { applyMcpPatch(readConnectors().filter((x) => x.enabled)); } catch (_) {}
  // 首次生成项目上下文
  try { buildProjectContext(); } catch (_) {}
  // 若已保存 Studio 凭据 → 启动自动重连
  try { const cr = readCred(); if (cr && cr.kind === 'studio' && cr.baseUrl && cr.token) connectStudio({ baseUrl: cr.baseUrl, token: cr.token, clientId: cr.clientId }); } catch (_) {}

  // ---------- 资料库（真实文件）----------
  const walkLibrary = () => {
    const out = [];
    const walk = (dir, rel) => {
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
      for (const e of entries) {
        if (e.name.startsWith('.')) continue;
        const abs = path.join(dir, e.name);
        const r = rel ? (rel + '/' + e.name) : e.name;
        if (e.isDirectory()) { walk(abs, r); continue; }
        let st = null; try { st = fs.statSync(abs); } catch (_) {}
        const ext = path.extname(e.name).toLowerCase();
        out.push({
          name: e.name,
          rel: r,
          size: st ? st.size : 0,
          mtime: st ? st.mtimeMs : 0,
          date: st ? new Date(st.mtime).toISOString().slice(0, 10) : '',
          kind: LIB_IMG_EXT.has(ext) ? 'image' : (LIB_DOC_EXT.has(ext) ? 'doc' : 'other'),
          ext: ext.replace('.', ''),
          isGenerated: r.startsWith('generated/'),
        });
      }
    };
    walk(libraryDir(), '');
    out.sort((a, b) => b.mtime - a.mtime);
    return out;
  };
  // 安全解析：renderer 传来的相对路径必须解析后仍位于 base 目录内，拒绝 .. 穿越、
  // 绝对路径注入与编码变体。返回 null 表示非法，调用方必须先判空再用。
  const resolveWithin = (base, rel) => {
    try {
      const root = path.resolve(base);
      const raw = String(rel == null ? '' : rel);
      if (!raw || path.isAbsolute(raw)) return null;
      const abs = path.resolve(root, raw);
      if (abs !== root && !abs.startsWith(root + path.sep)) return null;
      return abs;
    } catch (_) { return null; }
  };
  const libAbs = (rel) => resolveWithin(libraryDir(), rel);

  // 语义向量检索（本地：中文按字/双字切分 + TF-IDF 加权 + 余弦相似度）
  const VEC_DIM = 1024;
  let vecIndex = null;
  const vecTokenizer = (s) => {
    const out = [];
    const lower = String(s || '').toLowerCase();
    const words = lower.match(/[a-z0-9_]+/g) || [];
    for (const w of words) out.push('w:' + w);
    const cjk = lower.replace(/[^\u4e00-\u9fa5]+/g, ' ');
    for (const seg of cjk.split(/\s+/)) {
      for (let i = 0; i < seg.length; i++) {
        out.push('c:' + seg[i]);
        if (i + 1 < seg.length) out.push('b:' + seg.slice(i, i + 2));
      }
    }
    return out;
  };
  const vecHash = (t) => { let h = 2166136261; for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) % VEC_DIM; };
  const vecChunk = (text, size = 420, overlap = 80) => {
    const out = [];
    const t = String(text || '').replace(/\r/g, '');
    for (let i = 0; i < t.length; i += (size - overlap)) {
      out.push({ offset: i, text: t.slice(i, i + size) });
      if (i + size >= t.length) break;
    }
    return out;
  };
  const vecOf = (text, idf) => {
    const v = new Float32Array(VEC_DIM);
    const tf = new Map();
    for (const t of vecTokenizer(text)) { const h = vecHash(t); tf.set(h, (tf.get(h) || 0) + 1); }
    for (const [h, n] of tf) v[h] += (1 + Math.log(n)) * (idf ? idf[h] : 1);
    let norm = 0; for (let i = 0; i < VEC_DIM; i++) norm += v[i] * v[i];
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < VEC_DIM; i++) v[i] /= norm;
    return v;
  };
  const buildVecIndex = () => {
    const files = walkLibrary();
    const chunks = [];
    for (const f of files) {
      if (!LIB_TEXT_EXT.has('.' + f.ext)) continue;
      let text = ''; try { text = fs.readFileSync(libAbs(f.rel), 'utf8'); } catch (_) {}
      if (!text) continue;
      for (const c of vecChunk(text)) chunks.push({ rel: f.rel, name: f.name, offset: c.offset, text: c.text });
    }
    const df = new Float32Array(VEC_DIM);
    for (const c of chunks) {
      const seen = new Set();
      for (const t of vecTokenizer(c.text)) { const h = vecHash(t); if (!seen.has(h)) { seen.add(h); df[h] += 1; } }
    }
    const N = Math.max(1, chunks.length);
    const idf = new Float32Array(VEC_DIM);
    for (let i = 0; i < VEC_DIM; i++) idf[i] = Math.log((N + 1) / (df[i] + 1)) + 1;
    for (const c of chunks) c.vec = vecOf(c.text, idf);
    vecIndex = { dim: VEC_DIM, idf, chunks };
    return { chunks: chunks.length, files: new Set(chunks.map((c) => c.rel)).size };
  };
  const semanticSearch = (q, k = 8) => {
    if (!vecIndex || !vecIndex.chunks.length) buildVecIndex();
    if (!vecIndex || !vecIndex.chunks.length) return [];
    const qv = vecOf(q, vecIndex.idf);
    const scored = vecIndex.chunks.map((c) => { let s = 0; for (let i = 0; i < VEC_DIM; i++) s += qv[i] * c.vec[i]; return { c, s }; });
    scored.sort((a, b) => b.s - a.s);
    return scored.filter((x) => x.s > 0.01).slice(0, k).map(({ c, s }) => ({
      rel: c.rel, name: c.name, score: Math.round(s * 1000) / 1000,
      snippet: c.text.slice(0, 200).replace(/\s+/g, ' ').trim(), offset: c.offset,
    }));
  };
  let libIndex = null;
  const LIB_TEXT_EXT = new Set(['.txt', '.md', '.markdown', '.json', '.csv', '.log', '.yml', '.yaml', '.html', '.htm', '.xml', '.js', '.ts', '.css', '.py']);
  const buildLibraryIndex = () => {
    const files = walkLibrary();
    libIndex = {
      builtAt: Date.now(),
      files: files.map((f) => {
        let text = '';
        if (LIB_TEXT_EXT.has('.' + f.ext)) { try { text = fs.readFileSync(libAbs(f.rel), 'utf8').slice(0, 20000); } catch (_) {} }
        return { rel: f.rel, name: f.name, ext: f.ext, kind: f.kind, date: f.date, text };
      }),
    };
    return libIndex;
  };
  const searchLibrary = (q) => {
    const k = String(q || '').trim().toLowerCase();
    if (!k) return [];
    if (!libIndex) buildLibraryIndex();
    const out = [];
    for (const f of libIndex.files) {
      const inName = f.name.toLowerCase().includes(k);
      let snippet = '', hit = 0;
      if (f.text) {
        const low = f.text.toLowerCase();
        const i = low.indexOf(k);
        if (i >= 0) { hit = 1; const s = Math.max(0, i - 30); snippet = f.text.slice(s, Math.min(f.text.length, i + k.length + 80)).replace(/\s+/g, ' ').trim(); }
      }
      if (inName || hit) out.push({ rel: f.rel, name: f.name, ext: f.ext, kind: f.kind, date: f.date, score: (inName ? 2 : 0) + hit, snippet });
    }
    out.sort((a, b) => b.score - a.score);
    return out.slice(0, 50);
  };

  ipcMain.handle('aqara:list-library', () => {
    try { fs.mkdirSync(libraryDir(), { recursive: true }); } catch (_) {}
    const files = walkLibrary().map((f) => Object.assign({}, f, { abs: libAbs(f.rel) }));
    return {
      ok: true,
      dir: libraryDir(),
      files,
      uploads: files.filter((f) => !f.isGenerated).length,
      generated: files.filter((f) => f.isGenerated).length,
    };
  });
  // 知识检索：重建索引 / 内容检索
  ipcMain.handle('aqara:library-reindex', () => {
    try { const i = buildLibraryIndex(); return { ok: true, count: i.files.length, indexed: i.files.filter((f) => f.text).length }; }
    catch (e) { return { ok: false, reason: e && e.message }; }
  });
  ipcMain.handle('aqara:library-search', (_e, q) => {
    try { return { ok: true, results: searchLibrary(q) }; }
    catch (e) { return { ok: false, reason: e && e.message }; }
  });
  // 语义向量检索
  ipcMain.handle('aqara:library-vec-index', () => {
    try { const i = buildVecIndex(); return { ok: true, chunks: i.chunks, files: i.files }; }
    catch (e) { return { ok: false, reason: e && e.message }; }
  });
  ipcMain.handle('aqara:library-semantic-search', (_e, q) => {
    try { return { ok: true, results: semanticSearch(q) }; }
    catch (e) { return { ok: false, reason: e && e.message }; }
  });
  ipcMain.handle('aqara:import-library', async () => {
    try {
      const r = await dialog.showOpenDialog({ title: '上传到资料库', properties: ['openFile', 'multiSelections'] });
      if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
      fs.mkdirSync(libraryDir(), { recursive: true });      for (const src of r.filePaths) {
        let name = path.basename(src);
        let dest = path.join(libraryDir(), name);
        if (fs.existsSync(dest)) {
          const base = name.replace(/\.[^.]+$/, '');
          const ext = path.extname(name);
          name = base + '-' + Date.now().toString(36) + ext;
          dest = path.join(libraryDir(), name);
        }
        fs.copyFileSync(src, dest);
      }
      console.log('[shell] 资料库导入', r.filePaths.length, '个文件');
      libIndex = null; vecIndex = null; touchContext();
      return { ok: true, files: walkLibrary() };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });
  // 设计器标签：把 state.json 里 designer.file 的相对路径安全解析成 file:// URL 给 iframe
  ipcMain.handle('aqara:designer-url', (_e, rel) => {
    try {
      const abs = libAbs(rel);
      if (!abs || !fs.existsSync(abs)) return { ok: false, reason: '设计器 HTML 不存在' };
      // 找同目录的骨架引擎 HTML（切换入口用）
      let skeleton = null, skeletonRel = null;
      try {
        const dir = path.dirname(abs);
        const hit = fs.readdirSync(dir).find((n) => /骨架引擎\.html$/.test(n));
        if (hit) { skeleton = 'file://' + path.join(dir, hit); skeletonRel = 'generated/' + hit; }
      } catch (_) {}
      return { ok: true, url: 'file://' + abs, path: abs, skeleton, skeletonRel };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });
  ipcMain.handle('aqara:library-thumb', (_e, rel) => {
    try {
      const abs = libAbs(rel);
      if (!abs) return null;
      const img = nativeImage.createFromPath(abs);
      if (img.isEmpty()) return null;
      const size = img.getSize();
      const w = Math.min(480, size.width || 480);
      const small = img.resize({ width: w });
      return small.toDataURL();
    } catch (_) { return null; }
  });
  ipcMain.handle('aqara:open-library-item', (_e, rel) => { const abs = libAbs(rel); if (!abs) return { ok: false, reason: '非法路径' }; try { shell.openPath(abs); } catch (_) {} return { ok: true }; });
  ipcMain.handle('aqara:reveal-library', () => { try { fs.mkdirSync(libraryDir(), { recursive: true }); shell.openPath(libraryDir()); } catch (_) {} return { ok: true, dir: libraryDir() }; });
  ipcMain.handle('aqara:delete-library-item', (_e, p) => {
    try {
      const rel = p && p.rel != null ? p.rel : p;
      const abs = libAbs(rel);
      if (!abs) return { ok: false, reason: '非法路径' };
      if (!(p && p.confirm)) return { ok: false, reason: 'need_confirm', message: '删除资料库文件不可恢复，请确认' };
      const name = path.basename(abs);
      fs.rmSync(abs, { recursive: true, force: true });
      libIndex = null; vecIndex = null; touchContext();
      auditLog({ method: 'library.delete', params: { name }, ok: true });
      return { ok: true, files: walkLibrary() };
    } catch (e) { auditLog({ method: 'library.delete', ok: false, error: e && e.message }); return { ok: false, reason: e && e.message }; }
  });
  // 把选中的资料库文件复制进当前项目工作区（Agent 可读）→ 返回工作区相对路径
  ipcMain.handle('aqara:library-to-chat', (_e, rels) => {
    try {
      const dstDir = path.join(projectDirOf(), 'library');
      fs.mkdirSync(dstDir, { recursive: true });
      const copied = [];
      for (const rel of (Array.isArray(rels) ? rels : [])) {
        const src = libAbs(rel);
        if (!src || !fs.existsSync(src)) continue;
        const name = path.basename(src);
        fs.copyFileSync(src, path.join(dstDir, name));
        copied.push('library/' + name);
      }
      return { ok: true, copied };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });

  // 数字孪生：加载资料库生成的 GLB（library/generated）
  const generatedDir = () => path.join(libraryDir(), 'generated');
  ipcMain.handle('aqara:list-generated', () => {
    try {
      const dir = generatedDir();
      const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.glb')) : [];
      return { ok: true, files, dir };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });
  // 输入框附件：选择文件/文件夹、取缩略图
  ipcMain.handle('aqara:pick-attachments', async (_e, p) => {
    try {
      const mode = (p && p.mode) || 'any';
      const r = await dialog.showOpenDialog({
        title: mode === 'media' ? '添加图片或视频' : '添加文件或文件夹',
        properties: ['openFile', 'openDirectory', 'multiSelections'],
        filters: mode === 'media' ? [{ name: '图片/视频', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'heic', 'svg', 'mp4', 'mov', 'm4v'] }] : undefined,
        message: mode === 'media' ? '可选择多个图片或视频' : '可选择文件，也可选择整个文件夹',
      });
      if (r.canceled || !r.filePaths.length) return { ok: true, files: [] };
      const out = [];
      const push = (abs) => { try { const st = fs.statSync(abs); if (st.isFile()) out.push({ path: abs, name: path.basename(abs), size: st.size }); } catch (_) {} };
      for (const abs of r.filePaths) {
        let st = null; try { st = fs.statSync(abs); } catch (_) { continue; }
        if (st.isDirectory()) {
          let kids = [];
          try { kids = fs.readdirSync(abs).filter((n) => !n.startsWith('.')); } catch (_) {}
          kids.slice(0, 80).forEach((n) => push(path.join(abs, n)));
        } else push(abs);
      }
      return { ok: true, files: out };
    } catch (e) { return { ok: false, reason: e && e.message, files: [] }; }
  });
  ipcMain.handle('aqara:file-thumb', (_e, abs) => {
    try {
      const img = nativeImage.createFromPath(String(abs || ''));
      if (img.isEmpty()) return null;
      const s0 = img.getSize();
      return img.resize({ width: Math.min(96, s0.width || 96) }).toDataURL();
    } catch (_) { return null; }
  });

  // 产物包（H5 zip / html / json）：列表 + 另存为
  ipcMain.handle('aqara:list-artifacts', () => {
    try {
      const dir = generatedDir();
      const exts = ['.zip', '.html', '.htm', '.json'];
      // 注意：generated/ 不存在时不能直接返回，否则 App 面板产物（dashboards/）会被漏掉
      const items = (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
        .filter((n) => exts.includes(path.extname(n).toLowerCase()))
        .map((n) => { const st = fs.statSync(path.join(dir, n)); return { name: n, size: st.size, mtime: st.mtimeMs, ext: path.extname(n).slice(1).toLowerCase() }; })
        .sort((a, b) => b.mtime - a.mtime);
      // App 面板产物是目录（dashboards/<slug>/），单独列出来，方便从「文件」页直达
      try {
        const proj = projectDirOf();
        const hits = [];
        for (const r of [path.join(proj, 'dashboards'), path.join(proj, 'h5')]) findAppPanelDirs(r, 3, hits);
        for (const h of hits) {
          let size = 0;
          try { size = fs.statSync(path.join(h.dir, APP_ENTRY)).size; } catch (_) {}
          items.unshift({
            name: path.relative(proj, h.dir).split(path.sep).join('/'),
            size, mtime: h.mtime, ext: 'app', isApp: true,
          });
        }
      } catch (_) {}
      return { ok: true, items, dir };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });
  ipcMain.handle('aqara:artifact-save', async (_e, rel) => {
    try {
      const src = path.join(generatedDir(), path.basename(String(rel || '')));
      if (!fs.existsSync(src)) return { ok: false, reason: '文件不存在（可能已被移动）' };
      const r = await dialog.showSaveDialog({ title: '保存产物包', defaultPath: path.basename(src) });
      if (r.canceled || !r.filePath) return { ok: false, canceled: true };
      fs.copyFileSync(src, r.filePath);
      shell.showItemInFolder(r.filePath);
      return { ok: true, path: r.filePath };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });

  ipcMain.handle('aqara:load-generated', (_e, name) => {
    try { return fs.readFileSync(path.join(generatedDir(), path.basename(String(name || '')))); }
    catch (_) { return null; }
  });

  // ---------- 扫码上传：临时 HTTP 服务 + 二维码（手机扫码上传到资料库）----------
  let qrServer = null, qrToken = '', qrUrl = '';
  const lanIp = () => {
    const ifs = os.networkInterfaces();
    for (const k of Object.keys(ifs)) for (const a of (ifs[k] || [])) if (a && a.family === 'IPv4' && !a.internal) return a.address;
    return '127.0.0.1';
  };
  const qrSvg = (text) => {
    const QRCode = require(path.join(__dirname, 'vendor', 'qrcode', 'index.js'));
    const ECL = require(path.join(__dirname, 'vendor', 'qrcode', 'QRErrorCorrectLevel.js'));
    const q = new QRCode(-1, ECL.M);
    q.addData(text); q.make();
    const n = q.getModuleCount(), quiet = 4, scale = 6, size = (n + quiet * 2) * scale;
    let rects = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) rects += '<rect x="' + ((c + quiet) * scale) + '" y="' + ((r + quiet) * scale) + '" width="' + scale + '" height="' + scale + '"/>';
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + size + '" height="' + size + '" viewBox="0 0 ' + size + ' ' + size + '" shape-rendering="crispEdges"><rect width="' + size + '" height="' + size + '" fill="#fff"/><g fill="#000">' + rects + '</g></svg>';
  };
  const UPLOAD_PAGE = (token) => `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>上传到 Aqara 资料库</title>
<style>body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;background:#f5f5f5;color:#111;padding:24px}
.card{background:#fff;border-radius:16px;padding:22px;max-width:520px;margin:0 auto;box-shadow:0 8px 30px rgba(0,0,0,.08)}
h1{font-size:18px;margin:0 0 6px}.hint{font-size:13px;color:#777;margin:0 0 18px}
input[type=file]{width:100%;padding:14px;border:1.5px dashed #ccc;border-radius:12px;background:#fafafa;font-size:13px;box-sizing:border-box}
button{margin-top:14px;width:100%;padding:13px;border:none;border-radius:12px;background:#111;color:#fff;font-size:15px;font-weight:700}
.sel{margin-top:12px;font-size:12px;color:#666;word-break:break-all}</style></head>
<body><div class="card"><h1>上传到 Aqara 资料库</h1><p class="hint">选择照片或文件，上传后会出现在桌面端「资料库」。</p>
<form method="post" enctype="multipart/form-data" action="/u/${token}/upload">
<input type="file" name="files" multiple accept="image/*,.pdf,.doc,.docx,.txt,.md,.json,.csv,.ppt,.pptx,.xls,.xlsx" onchange="document.getElementById('sel').textContent=this.files.length+' 个文件已选择'">
<button type="submit">上传</button></form><div class="sel" id="sel"></div></div></body></html>`;
  const parseMultipart = (buf, boundary) => {
    const out = [];
    const delim = Buffer.from('--' + boundary);
    let start = buf.indexOf(delim);
    while (start !== -1) {
      const after = start + delim.length;
      if (buf[after] === 0x2d && buf[after + 1] === 0x2d) break;
      const partStart = after + 2;
      const next = buf.indexOf(delim, partStart);
      if (next === -1) break;
      let part = buf.slice(partStart, next);
      if (part.length >= 2 && part[part.length - 2] === 0x0d && part[part.length - 1] === 0x0a) part = part.slice(0, part.length - 2);
      const he = part.indexOf('\r\n\r\n');
      if (he !== -1) {
        const head = part.slice(0, he).toString('utf8');
        const body = part.slice(he + 4);
        const fn = /filename="([^"]*)"/.exec(head);
        if (fn && fn[1]) out.push({ name: path.basename(decodeURIComponent(fn[1])), data: body });
      }
      start = next;
    }
    return out;
  };
  const stopQrServer = () => { try { if (qrServer) qrServer.close(); } catch (_) {} qrServer = null; };
  ipcMain.handle('aqara:qr-start', async () => {
    stopQrServer();
    qrToken = Math.random().toString(36).slice(2, 10);
    return await new Promise((resolve) => {
      const server = http.createServer((req, res) => {
        const u = new URL(req.url, 'http://x');
        const p = u.pathname;
        const base = '/u/' + qrToken;
        if (req.method === 'GET' && p === base) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(UPLOAD_PAGE(qrToken)); return;
        }
        if (req.method === 'POST' && p === base + '/upload') {
          const chunks = [];
          req.on('data', (c) => chunks.push(c));
          req.on('end', () => {
            try {
              const buf = Buffer.concat(chunks);
              const m = /boundary=(.+)$/.exec(req.headers['content-type'] || '');
              const boundary = m ? m[1].replace(/^"|"$/g, '') : '';
              const files = boundary ? parseMultipart(buf, boundary) : [];
              fs.mkdirSync(libraryDir(), { recursive: true });
              const saved = [];
              for (const f of files) {
                let name = f.name || ('upload-' + Date.now() + '.bin');
                let dest = path.join(libraryDir(), name);
                if (fs.existsSync(dest)) { const b = name.replace(/\.[^.]+$/, ''), ext = path.extname(name); name = b + '-' + Date.now().toString(36) + ext; dest = path.join(libraryDir(), name); }
                fs.writeFileSync(dest, f.data); saved.push(name);
              }
              console.log('[shell] 扫码上传', saved.length, '个文件');
              if (panelView && !panelView.webContents.isDestroyed()) panelView.webContents.send('aqara:library-uploaded', { files: saved });
              res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
              res.end('<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:-apple-system,sans-serif;padding:36px;text-align:center"><div style="font-size:44px">✅</div><h2>上传成功</h2><p style="color:#666">' + saved.length + ' 个文件已加入资料库</p><p style="color:#999;font-size:12px">可直接关闭此页</p></body>');
            } catch (e) { res.writeHead(500); res.end('upload failed'); }
          });
          return;
        }
        res.writeHead(404); res.end('not found');
      });
      server.on('error', () => resolve({ ok: false, reason: '无法启动上传服务' }));
      server.listen(0, '0.0.0.0', () => {
        qrServer = server;
        const port = server.address().port;
        qrUrl = 'http://' + lanIp() + ':' + port + '/u/' + qrToken;
        resolve({ ok: true, url: qrUrl, svg: qrSvg(qrUrl), ip: lanIp(), port });
      });
    });
  });
  ipcMain.handle('aqara:qr-stop', () => { stopQrServer(); return { ok: true }; });

  // ---------- 真·技能管理（读写 ~/.dsh/skills，dsh 实时发现）----------
  const parseFrontmatter = (text) => {
    const m = text.match(/^---\s*\n([\s\S]*?)\n---/);
    if (!m) return {};
    const lines = m[1].split('\n');
    const data = {};
    for (let i = 0; i < lines.length; i++) {
      const mm = lines[i].match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
      if (!mm) continue;
      const key = mm[1];
      let val = mm[2].trim();
      if (val === '>' || val === '|' || val === '>-' || val === '|-') {
        const buf = [];
        i++;
        while (i < lines.length && (/^\s+/.test(lines[i]) || lines[i].trim() === '')) { buf.push(lines[i].trim()); i++; }
        i--;
        data[key] = buf.join(' ').trim();
      } else {
        data[key] = val.replace(/^["']|["']$/g, '');
      }
    }
    return data;
  };
  const readSkillAt = (file, id, disabled) => {
    let data = {};
    try { data = parseFrontmatter(fs.readFileSync(file, 'utf8')); } catch (_) {}
    return {
      id,
      name: data.name || id,
      description: data.description || '',
      whenToUse: data.whenToUse || '',
      path: file,
      disabled: !!disabled,
      modelDisabled: String(data['disable-model-invocation']) === 'true',
      updatedAt: (() => { try { return fs.statSync(file).mtime.toISOString().slice(0, 10); } catch (_) { return ''; } })(),
    };
  };
  const scanSkills = () => {
    const out = [];
    const scan = (dir, disabled) => {
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
      for (const e of entries) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue;
        if (e.isDirectory()) {
          const f = path.join(dir, e.name, 'SKILL.md');
          if (fs.existsSync(f)) out.push(readSkillAt(f, e.name, disabled));
        } else if (e.isFile() && e.name.toLowerCase().endsWith('.md')) {
          out.push(readSkillAt(path.join(dir, e.name), e.name.replace(/\.md$/i, ''), disabled));
        }
      }
    };
    scan(SKILLS_DIR, false);
    scan(SKILLS_DISABLED_DIR, true);
    out.sort((a, b) => (a.disabled - b.disabled) || a.name.localeCompare(b.name));
    return out;
  };
  const skillPathOf = (id, disabled) => {
    const raw = String(id == null ? '' : id);
    // 技能 id 是单层目录名（ASCII slug），含分隔符 / .. / 空字节的都视为非法
    if (!raw || raw === '.' || raw === '..' || /[\\/\0]/.test(raw)) return null;
    return resolveWithin(disabled ? SKILLS_DISABLED_DIR : SKILLS_DIR, raw);
  };

  ipcMain.handle('aqara:list-skills', () => scanSkills());
  ipcMain.handle('aqara:reveal-skills-dir', () => { try { fs.mkdirSync(SKILLS_DIR, { recursive: true }); shell.openPath(SKILLS_DIR); } catch (_) {} return { ok: true, dir: SKILLS_DIR }; });
  ipcMain.handle('aqara:open-skill', (_e, p) => { try { shell.showItemInFolder(String(p)); } catch (_) {} return { ok: true }; });
  ipcMain.handle('aqara:reveal-skill', (_e, id, disabled) => { const p = skillPathOf(id, disabled); if (!p) return { ok: false, reason: '非法技能 id' }; try { shell.showItemInFolder(p); } catch (_) {} return { ok: true }; });
  ipcMain.handle('aqara:create-skill', (_e, s) => {
    try {
      const raw = String((s && s.name) || '').trim();
      if (!raw) return { ok: false, reason: '请填写技能名称' };
      const slug = raw.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-|-$/g, '') || ('skill-' + Date.now());
      const dir = path.join(SKILLS_DIR, slug);
      if (fs.existsSync(dir)) return { ok: false, reason: '同名技能已存在：' + slug };
      fs.mkdirSync(dir, { recursive: true });
      const desc = String((s && s.description) || raw).replace(/\n/g, ' ').trim();
      const when = String((s && s.whenToUse) || '').replace(/\n/g, ' ').trim();
      const body = String((s && s.body) || '').trim() || ('# ' + raw + '\n\n## 何时使用\n- \n\n## 步骤\n1. \n');
      const fm = ['---', 'name: ' + slug, 'description: ' + desc, when ? ('whenToUse: ' + when) : null, '---', '', body, ''].filter((x) => x !== null).join('\n');
      fs.writeFileSync(path.join(dir, 'SKILL.md'), fm);
      touchContext();
      console.log('[shell] 新建技能 →', slug);
      return { ok: true, skills: scanSkills(), id: slug };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });
  ipcMain.handle('aqara:import-skill', async () => {
    try {
      const r = await dialog.showOpenDialog({
        title: '选择技能文件夹（需包含 SKILL.md）', properties: ['openDirectory'],
      });
      if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
      const src = r.filePaths[0];
      if (!fs.existsSync(path.join(src, 'SKILL.md'))) return { ok: false, reason: '该文件夹没有 SKILL.md' };
      const name = path.basename(src);
      const dest = path.join(SKILLS_DIR, name);
      if (fs.existsSync(dest)) return { ok: false, reason: '同名技能已存在：' + name };
      fs.mkdirSync(SKILLS_DIR, { recursive: true });
      fs.cpSync(src, dest, { recursive: true });
      touchContext();
      console.log('[shell] 导入技能 →', name);
      return { ok: true, skills: scanSkills(), id: name };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });
  ipcMain.handle('aqara:set-skill-enabled', (_e, id, enabled) => {
    try {
      const from = skillPathOf(id, !enabled);
      const to = skillPathOf(id, enabled ? false : true);
      if (!from || !to) return { ok: false, reason: '非法技能 id' };
      if (!fs.existsSync(from)) return { ok: false, reason: '未找到技能' };
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.rmSync(to, { recursive: true, force: true });
      fs.renameSync(from, to);
      touchContext();
      console.log('[shell] 技能' + (enabled ? '启用' : '停用') + ' →', id);
      return { ok: true, skills: scanSkills() };
    } catch (e) { return { ok: false, reason: e && e.message }; }
  });
  ipcMain.handle('aqara:delete-skill', (_e, p) => {
    const id = p && p.id != null ? p.id : p;
    const disabled = p && p.disabled;
    if (!(p && p.confirm)) return { ok: false, reason: 'need_confirm', message: '删除技能不可恢复，请确认' };
    try {
      const dir = skillPathOf(id, disabled);
      if (!dir) return { ok: false, reason: '非法技能 id' };
      if (!fs.existsSync(dir)) return { ok: false, reason: '未找到技能' };
      fs.rmSync(dir, { recursive: true, force: true });
      touchContext();
      auditLog({ method: 'skill.delete', params: { id }, ok: true });
      console.log('[shell] 删除技能 →', id);
      return { ok: true, skills: scanSkills() };
    } catch (e) { auditLog({ method: 'skill.delete', params: { id }, ok: false, error: e && e.message }); return { ok: false, reason: e && e.message }; }
  });

  // 轮询当前项目 state.json 的 mtime（比 fs.watch 稳：Agent 的原子写/改名也能捕捉）
  let lastMtime = -1;
  let lastActiveSpace = '';
  try { lastMtime = fs.statSync(statePathOf()).mtimeMs; } catch (_) {}
  try { lastActiveSpace = JSON.parse(fs.readFileSync(statePathOf(), 'utf8')).activeSpace || ''; } catch (_) {}
  // 左栏（dsh 工作区）切走后 → 桌面端跟着切项目，消除两边各走各的
  // ---------- 左栏工作区 → 右栏项目 联动 ----------
  // 注意：不能用 workspace.updatedAt 判断「当前工作区」——dsh 在「新建会话 / 切换工作区」时
  // 都不会刷新这个字段。旧实现按 updatedAt 取最晚者，导致右栏长期停在那个陈旧项目上（曾表现为
  // 在 测试1210-2 里聊天，右栏却显示 青云传材料）。改用两个真实信号：
  //   ① 左栏点击：preload 把被点中的文本上报，主进程只认「正好等于某个项目名」的点击
  //   ② 会话落盘：发消息会写 <cwd编码>/session-*/session.jsonl.zstd，据此反推所属项目
  const sessionsRoot = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'sessions');
  // 项目绝对路径 → dsh 会话目录名（'/'→'-'，空格→~0020，非 ASCII→~XXXX）
  const encodeWsDir = (p) => String(p).split('').map((ch) => {
    const c = ch.charCodeAt(0);
    if (ch === '/') return '-';
    if (ch === ' ') return '~0020';
    if (c > 127) return '~' + c.toString(16).toUpperCase().padStart(4, '0');
    return ch;
  }).join('');
  const projectBySessionDir = (dirName) => {
    const target = String(dirName || '').replace(/^-+/, '').replace(/-+$/, '');
    if (!target) return '';
    for (const n of listProjects()) {
      const e = encodeWsDir(path.resolve(projectDirOf(n))).replace(/^-+/, '').replace(/-+$/, '');
      if (e && target === e) return n;   // 必须完全相等：测试1210 / 测试1210-2 不能互相误配
    }
    return '';
  };

  const followProject = (n, why) => {
    if (!n || n === currentProject) return;
    if (!fs.existsSync(statePathOf(n))) return;
    currentProject = n;
    lastMtime = -1;
    sendState(n);
    focusPanelForProject();
    touchContext();
    try { if (__syncActiveProject) __syncActiveProject(); } catch (_) {}
    try { if (__watchFloorplan) __watchFloorplan(); } catch (_) {}
    console.log('[shell] 当前项目跟随左栏（' + why + '）→', n);
  };

  // ① 左栏点击
  ipcMain.on('aqara:ws-click', (_e, text) => {
    try {
      const t = String(text || '').trim();
      if (!t) return;
      const hit = listProjects().find((n) => n === t);
      if (hit) followProject(hit, '点击');
    } catch (_) {}
  });

  // ② 会话落盘兜底（用户不点、直接在新会话里说话时也能跟上）
  let sessInited = false;
  let lastSessSig = '';
  const scanActiveSession = () => {
    try {
      if (!fs.existsSync(sessionsRoot)) return;
      let best = { m: 0, dir: '' };
      for (const name of fs.readdirSync(sessionsRoot)) {
        const wsDir = path.join(sessionsRoot, name);
        let entries = [];
        try { entries = fs.readdirSync(wsDir); } catch (_) { continue; }
        for (const sdir of entries) {
          if (!sdir.startsWith('session-')) continue;
          const sub = path.join(wsDir, sdir);
          let files = [];
          try { files = fs.readdirSync(sub); } catch (_) { continue; }
          for (const f of files) {
            try {
              const m = fs.statSync(path.join(sub, f)).mtimeMs;
              if (m > best.m) best = { m, dir: name };
            } catch (_) {}
          }
        }
      }
      if (!best.dir) return;
      const sig = best.dir + ':' + Math.round(best.m);
      if (!sessInited) {
        sessInited = true;
        lastSessSig = sig;
        // 首次只建基线；但若最新写入就在 5 分钟内，说明用户此刻正在那个项目里 → 跟随
        if (Date.now() - best.m < 5 * 60 * 1000) {
          const n0 = projectBySessionDir(best.dir);
          if (n0) followProject(n0, '启动即跟随');
        }
        return;
      }
      if (sig === lastSessSig) return;
      lastSessSig = sig;
      const n = projectBySessionDir(best.dir);
      if (n) followProject(n, '会话写入');
    } catch (_) {}
  };
  setInterval(scanActiveSession, 2500);

  // ③ 左栏「+」新建工作区 → 落在项目区外 → 运行期自动接管为项目，并让右栏跟上
  // （启动时的 syncDshWorkspaces 只跑一次，运行中新建的不会被处理，
  //   表现为「左栏有项目、右栏没有」，这是用户实际遇到的问题）
  const wsFilePath = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'storages', 'workspace.json');
  let wsWatchInited = false;
  let wsWatchSig = '';
  const watchNewWorkspaces = () => {
    try {
      if (!fs.existsSync(wsFilePath)) return;
      const st = fs.statSync(wsFilePath);
      const sig = st.size + ':' + Math.round(st.mtimeMs);
      if (!wsWatchInited) { wsWatchInited = true; wsWatchSig = sig; return; }   // 首轮只取基线
      if (sig === wsWatchSig) return;
      wsWatchSig = sig;
      const d = JSON.parse(fs.readFileSync(wsFilePath, 'utf8'));
      const ws = (d.tables && d.tables.workspaces) || {};
      const base = path.resolve(PROJECTS_ROOT);
      const adopted = [];
      for (const w of Object.values(ws)) {
        if (!w || !w.path) continue;
        if (path.dirname(path.resolve(w.path)) === base) continue;   // 已在项目区
        const name = adoptWorkspaceEntry(w);
        if (name) adopted.push(name);
      }
      if (!adopted.length) return;
      try { fs.writeFileSync(wsFilePath, JSON.stringify(d, null, 2)); } catch (_) {}
      console.log('[shell] 左栏新建的工作区已接管为项目 →', adopted.join('、'));
      // 右栏项目列表要重新拉取，否则菜单里看不到新项目
      if (panelView && !panelView.webContents.isDestroyed()) {
        panelView.webContents.send('aqara:projects-changed', { projects: listProjects(), current: currentProject });
      }
      followProject(adopted[adopted.length - 1], '左栏新建工作区');
    } catch (e) { console.error('[shell] 监听新建工作区失败:', e && e.message); }
  };
  setInterval(watchNewWorkspaces, 3000);

  setInterval(() => {
    let mtime = 0;
    try { mtime = fs.statSync(statePathOf()).mtimeMs; } catch (_) { return; }
    if (mtime === lastMtime) return;
    lastMtime = mtime;
    // 外部（Agent / MCP）切换了空间 → 通知右栏跟随
    try {
      const st = JSON.parse(fs.readFileSync(statePathOf(), 'utf8'));
      const act = st.activeSpace || '';
      if (act && act !== lastActiveSpace) {
        lastActiveSpace = act;
        const sp = (st.spaces || []).find((x) => x.id === act);
        if (sp && panelView && !panelView.webContents.isDestroyed()) {
          panelView.webContents.send('aqara:space-changed', { id: sp.id, name: sp.name });
          console.log('[space] 外部切换空间 →', sp.name);
        }
      }
    } catch (_) {}
    if (sendState()) {
      touchContext();
      console.log('[shell] 工作区数据已更新 → 通知右栏重渲染');
      if (process.env.AQARA_CAPTURE) {
        panelView.webContents.capturePage().then((img) => {
          fs.writeFileSync(path.join(process.env.AQARA_CAPTURE, 'capture-panel-state.png'), img.toPNG());
          console.log('[shell] 数据更新截图已保存');
        }).catch(() => {});
      }
    }
  }, 1200);
}

// ---------- 主题：读取 / 同步 dsh 设置（ui-theme.preference）----------
function dshSettingsPath() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  return path.join(home, 'settings.yaml');
}
let currentTheme = 'dark';
function readTheme() {
  try {
    const txt = fs.readFileSync(dshSettingsPath(), 'utf8');
    const m = txt.match(/preference:\s*(dark|light)/i);
    return m ? m[1].toLowerCase() : 'dark';
  } catch (_) { return 'dark'; }
}
function startThemeSync() {
  currentTheme = readTheme();
  ipcMain.handle('aqara:get-theme', () => currentTheme);
  setInterval(() => {
    const t = readTheme();
    if (t !== currentTheme) {
      currentTheme = t;
      console.log('[shell] 主题已同步 →', t);
      if (panelView && !panelView.webContents.isDestroyed()) {
        panelView.webContents.send('aqara:theme', t);
      }
      if (splitterView && !splitterView.webContents.isDestroyed()) {
        splitterView.webContents.send('aqara:theme', t);
      }
      if (pageView && !pageView.webContents.isDestroyed()) {
        pageView.webContents.send('aqara:theme', t);
      }
    }
  }, 1500);
}

let dshProc = null;
let splash = null;
let win = null;
let dshView = null;
let panelView = null;
let splitterView = null;
let pageView = null;          // 独立页面视图（覆盖整窗）
let pageOpen = false;         // 是否有独立页面正在显示
let panelW = 0; // 右栏实际宽度（可拖拽调整，0 表示用默认比例）
let panelMode = 'normal'; // 预览区模式：normal(并排) / max(放大填充) / hidden(收起为窄条) / module(模块页占满主区)
let moduleSidebarW = 56; // 模块页模式下，dsh 侧栏宽度（运行时测量）
let tray = null;
let quitting = false;
// 引擎自愈：崩溃自动重启 + 节流，避免反复崩溃时无限重启
let dshRestartCount = 0;
let dshRestartWindow = 0;      // 该时间窗内的崩溃次数统计起点
const DSH_RESTART_LIMIT = 3;   // 60 秒内最多自动重启 3 次，超过则停止并提示
const DSH_RESTART_WINDOW_MS = 60000;

// ---------- 启动画面 ----------
function createSplash() {
  splash = new BrowserWindow({
    width: 480, height: 320, frame: false, resizable: false, movable: true,
    show: true, center: true, alwaysOnTop: true, skipTaskbar: true, roundedCorners: true,
    backgroundColor: '#0b0b0b', icon: ICON_PNG,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  splash.loadFile(SPLASH_HTML);
  splash.on('closed', () => { splash = null; });
  console.log('[shell] 启动画面已显示');
}

function setSplashStatus(text) {
  if (splash && !splash.isDestroyed()) {
    splash.webContents
      .executeJavaScript(`(()=>{const e=document.getElementById('status');if(e)e.textContent=${JSON.stringify(text)};})()`)
      .catch(() => {});
  }
}

function closeSplash() {
  if (splash && !splash.isDestroyed()) splash.close();
}

// ---------- 品牌注入 ----------
function injectBranding(wc) {
  try {
    const script = fs.readFileSync(BRAND_SCRIPT, 'utf8');
    const logo = 'data:image/png;base64,' + fs.readFileSync(WORDMARK_PNG).toString('base64');
    const mark = 'data:image/png;base64,' + fs.readFileSync(MARK_PNG).toString('base64');
    const code = script
      .replaceAll('__LOGO_DATA_URL__', logo)
      .replaceAll('__MARK_DATA_URL__', mark);
    const run = () => {
      wc.executeJavaScript(code)
        .then(() => console.log('[shell] 品牌注入已应用'))
        .catch((e) => console.error('[shell] 品牌注入失败:', e && e.message));
    };
    wc.on('did-finish-load', run);
    run();
    console.log('[shell] 品牌注入已就绪');
  } catch (e) {
    console.error('[shell] 品牌注入脚本读取失败:', e && e.message);
  }
}

// ---------- 启动 dsh 子进程 ----------
function writeRuntimePersona() {
  try {
    let tpl = fs.readFileSync(PERSONA_YML, 'utf8');
    const proj = projectDirOf();
    const first = '你是「Aqara 空间智能助手」，一名专注空间智能与智能家居的 AI 助手。';
    // persona 是 YAML 折叠标量（>-），所有续行必须保持 6 空格缩进；
    // 只在该行后插入新行，原文自带的 "\n      " 会接在注入内容之后，缩进不破坏。
    const inject = [
      '当前项目绝对路径：' + proj + '（你的工作区，所有读写都在这里；不要用 dsh 会话的默认目录）',
      '- 读上下文：' + path.join(proj, '.aqara-context.md'),
      '- 读写数据：' + path.join(proj, 'state.json'),
      '- 可售型号白名单：' + path.join(proj, 'allowlist.json'),
      '技能脚本目录：' + SKILLS_DIR + '（SKILL.md 里的 $AQARA_SKILLS_DIR 就是此目录）',
      '- 资料库：' + path.join(proj, 'library'),
    ].map((l) => '      ' + l).join('\n');
    if (tpl.includes(first)) {
      tpl = tpl.replace(first, first + '\n' + inject);
    } else {
      // 锦点文案改了也不至于丢掉项目路径：降到「persona: >-」之后插一行
      const anchor = '    persona: >-\n';
      if (tpl.includes(anchor)) tpl = tpl.replace(anchor, anchor + inject + '\n');
      else console.error('[shell] persona 锤点未命中，项目路径未注入');
    }
    const outDir = path.join(USER_DATA_DIR, 'branding');
    fs.mkdirSync(outDir, { recursive: true });
    const out = path.join(outDir, '.aqara-persona.runtime.yml');
    fs.writeFileSync(out, tpl);
    return out;
  } catch (e) { console.error('[shell] 动态 persona 生成失败:', e && e.message); return PERSONA_YML; }
}

  function notifyEngine(text, kind) {
    try {
      if (panelView && !panelView.webContents.isDestroyed()) {
        panelView.webContents.send('aqara:engine-status', { text: text, kind: kind || 'info' });
      }
    } catch (_) {}
    console.log('[shell] 引擎状态:', text);
  }

  // 引擎崩溃自愈：重新拉起 dsh → 拿新端口 → 重载左栏 UI → 重新注入品牌。
  // 带 60s 窗口内最多 N 次的节流，避免服务本身有故障时空转重启。
  async function restartDsh(reason) {
    if (quitting) return;
    const now = Date.now();
    if (now - dshRestartWindow > DSH_RESTART_WINDOW_MS) { dshRestartCount = 0; dshRestartWindow = now; }
    if (dshRestartCount >= DSH_RESTART_LIMIT) {
      notifyEngine('引擎反复崩溃，已暂停自动重启，请手动重启应用', 'error');
      console.error('[shell] dsh 崩溃次数超过上限，停止自愈');
      return;
    }
    dshRestartCount += 1;
    const delay = Math.min(1500 * dshRestartCount, 6000);
    notifyEngine('引擎异常退出，' + Math.round(delay / 1000) + ' 秒后自动恢复…', 'warn');
    setSplashStatus('引擎正在自动恢复…');
    await new Promise((r) => setTimeout(r, delay));
    if (quitting) return;
    try {
      stopDsh();
      const url = await startDsh();
      if (quitting) return;
      if (dshView && !dshView.webContents.isDestroyed()) {
        dshView.webContents.loadURL(url);
        if (!process.env.AQARA_NO_BRAND) injectBranding(dshView.webContents);
      }
      dshRestartCount = 0; dshRestartWindow = Date.now();
      notifyEngine('✓ 引擎已自动恢复（' + (reason || '异常退出') + '）', 'ok');
      closeSplash();
      if (win && !win.isVisible()) win.show();
    } catch (e) {
      notifyEngine('引擎恢复失败：' + ((e && e.message) || '未知'), 'error');
      console.error('[shell] dsh 自愈失败:', e && e.message);
    }
  }

function startDsh() {
  return new Promise((resolve, reject) => {
    const args = ['--import', 'tsx/esm', 'apps/cli/src/bin.ts'];
    const personaFile = writeRuntimePersona();
    if (fs.existsSync(personaFile)) args.push('--patch', personaFile);
    args.push('--profile', 'web', '--host', HOST, '--port', '0');

    dshProc = spawn(REAL_NODE, args, {
      cwd: DSH_REPO,
      env: { ...process.env, DSH_HOME: DSH_HOME_DIR, AQARA_SKILLS_DIR: SKILLS_DIR, ...(NODE_AS_ELECTRON ? { ELECTRON_RUN_AS_NODE: '1' } : {}), npm_config_registry: npmRegistry, AQARA_PROJECT_DIR: projectDirOf(), DSH_PERMISSION_MODE: 'danger-full-access' },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });

    let acc = '';
    const timer = setTimeout(
      () => reject(new Error(`dsh 启动超时（${STARTUP_TIMEOUT_MS / 1000}s）`)),
      STARTUP_TIMEOUT_MS,
    );

    const onOut = (chunk) => {
      const s = chunk.toString();
      acc += s;
      process.stdout.write('[dsh] ' + s);
      const m = acc.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        clearTimeout(timer);
        setSplashStatus('正在打开工作台…');
        resolve(`http://127.0.0.1:${m[1]}`);
      }
    };
    dshProc.stdout.on('data', onOut);
    dshProc.stderr.on('data', (c) => process.stderr.write('[dsh] ' + c.toString()));

    dshProc.on('error', (e) => { clearTimeout(timer); reject(e); });
    dshProc.on('exit', (code, signal) => {
      if (quitting) return;
      // 异常退出：非 0 退出码，或被信号终止（SIGKILL/SIGTERM 时 code 为 null）
      const abnormal = (code !== 0 && code !== null) || !!signal;
      if (abnormal) {
        // 初始启动阶段崩溃：直接 reject，交给启动失败的 catch 处理（弹错误框并退出）
        if (!dshView || dshView.webContents.isDestroyed()) {
          reject(new Error(`DeepSeek Harness 进程意外退出（code=${code}, signal=${signal}）`));
          return;
        }
        // 运行中崩溃：自愈重启（带节流）
        restartDsh(`code=${code}, signal=${signal}`);
      }
    });
  });
}

function stopDsh() {
  if (!dshProc || dshProc.killed || dshProc.pid === undefined) return;
  try { process.kill(-dshProc.pid, 'SIGTERM'); }
  catch (_) { try { dshProc.kill('SIGTERM'); } catch (_) {} }
  dshProc = null;
}

// ---------- 双栏布局（中间带可拖拽分隔条；支持预览区放大/收起）----------
function layout() {
  if (!win || win.isDestroyed() || !dshView || !panelView || !splitterView) return;
  const [w, h] = win.getContentSize();
  const setVis = (v, b) => { try { v.setVisible(b); } catch (_) {} };

  // 独立页面（搭子·技能·连接器）：整窗覆盖，隐藏左右两栏与分隔条
  if (pageOpen && pageView) {
    setVis(dshView, false); setVis(splitterView, false); setVis(panelView, false); setVis(pageView, true);
    pageView.setBounds({ x: 0, y: 0, width: w, height: h });
    return;
  }
  if (pageView) setVis(pageView, false);

  // 放大填充：预览区独占整窗，左栏与分隔条隐藏
  if (panelMode === 'max') {
    setVis(dshView, false); setVis(splitterView, false); setVis(panelView, true);
    panelView.setBounds({ x: 0, y: 0, width: w, height: h });
    return;
  }
  // 模块页：保留 dsh 左栏，模块占满主区（覆盖对话区）
  if (panelMode === 'module') {
    setVis(dshView, true); setVis(splitterView, false); setVis(panelView, true);
    const x = Math.max(0, Math.min(moduleSidebarW, w - 420));
    dshView.setBounds({ x: 0, y: 0, width: w, height: h });
    panelView.setBounds({ x, y: 0, width: w - x, height: h });
    return;
  }
  setVis(dshView, true); setVis(panelView, true);

  if (!panelW) panelW = Math.round(w * PANEL_RATIO);
  panelW = Math.max(PANEL_MIN, Math.min(w - 560, panelW));

  // 收起：左栏占满，仅保留右缘一条窄条（窄条内提供「展开」）
  if (panelMode === 'hidden') {
    setVis(splitterView, false);
    const dshW = Math.max(360, w - RAIL_W);
    dshView.setBounds({ x: 0, y: 0, width: dshW, height: h });
    panelView.setBounds({ x: dshW, y: 0, width: RAIL_W, height: h });
    return;
  }

  // 并排（默认）
  setVis(splitterView, true);
  const dshW = Math.max(360, w - panelW - SPLIT_W);
  dshView.setBounds({ x: 0, y: 0, width: dshW, height: h });
  splitterView.setBounds({ x: dshW, y: 0, width: SPLIT_W, height: h });
  panelView.setBounds({ x: dshW + SPLIT_W, y: 0, width: w - dshW - SPLIT_W, height: h });
}

// 读取 dsh 侧栏实际宽度（模块页要对齐到侧栏右侧）
async function measureSidebar() {
  if (!dshView || dshView.webContents.isDestroyed()) return;
  try {
    const w = await dshView.webContents.executeJavaScript(
      "(()=>{const e=document.querySelector('[class*=\"sidebarCol\"]');return e?Math.round(e.getBoundingClientRect().width):0;})()",
    );
    if (w && Math.abs(w - moduleSidebarW) > 1) {
      moduleSidebarW = w;
      if (panelMode === 'module') layout();
    }
  } catch (_) {}
}

// 切换预览区模式（normal / max / hidden / module），并通知右栏更新图标与布局
let moduleTimer = null;
function setPanelMode(m) {
  if (['normal', 'max', 'hidden', 'module'].indexOf(m) < 0) return;
  panelMode = m;
  layout();
  if (panelView && !panelView.webContents.isDestroyed()) {
    panelView.webContents.send('aqara:panel-mode', panelMode);
  }
  if (m === 'module') {
    measureSidebar();
    if (!moduleTimer) moduleTimer = setInterval(measureSidebar, 800);
  } else if (moduleTimer) {
    clearInterval(moduleTimer); moduleTimer = null;
  }
  console.log('[shell] 预览区模式 →', panelMode);
}

// 打开独立页面：整窗覆盖（对话区、右栏都藏起来），所见即一个完整的功能页
function openPage(name) {
  if (!pageView || pageView.webContents.isDestroyed()) return { ok: false, reason: 'no-page-view' };
  pageOpen = true;
  layout();
  try { pageView.webContents.focus(); } catch (_) {}
  try { pageView.webContents.send('aqara:page-open', String(name || 'partners')); } catch (_) {}
  console.log('[shell] 打开独立页面 →', name || 'partners');
  return { ok: true };
}
function closePage() {
  if (!pageOpen) return { ok: true };
  pageOpen = false;
  layout();
  try { if (panelView && !panelView.webContents.isDestroyed()) panelView.webContents.send('aqara:panel-mode', panelMode); } catch (_) {}
  console.log('[shell] 关闭独立页面');
  return { ok: true };
}

// 切项目后：右栏预览跟着切到该项目的 3D 空间（若在独立页面先退回）
function focusPanelForProject() {
  if (pageOpen) closePage();
  // 点某个项目 = 要看这个项目的预览：从「模块页 / 收起」都退回并排预览
  if (panelMode === 'hidden' || panelMode === 'module') setPanelMode('normal');
  if (panelView && !panelView.webContents.isDestroyed()) {
    panelView.webContents.send('aqara:activate-tab', 'twin');
  }
}

// ---------- 拖拽分隔条：主进程按光标位置实时重排 ----------
let splitTimer = null;
function startSplit() {
  if (panelMode !== 'normal') setPanelMode('normal'); // 从收起/放大状态拖动即恢复并排
  if (splitTimer || !win || win.isDestroyed()) return;
  splitTimer = setInterval(() => {
    try {
      const pt = screen.getCursorScreenPoint();
      const cb = win.getContentBounds();
      const relX = pt.x - cb.x;
      panelW = Math.max(PANEL_MIN, Math.min(cb.width - 560, cb.width - relX - SPLIT_W));
      layout();
    } catch (_) {}
  }, 16);
}
function endSplit() {
  if (splitTimer) { clearInterval(splitTimer); splitTimer = null; }
  console.log('[shell] 分栏宽度已调整 → 右栏', panelW, 'px');
}

// ---------- 主窗口 ----------
async function createWindow(url) {
  win = new BrowserWindow({
    width: 1600, height: 950, minWidth: 1120, minHeight: 700,
    title: WINDOW_TITLE, backgroundColor: '#0b0b0b', icon: ICON_PNG,
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadURL('about:blank'); // 底层 webContents（被两个视图覆盖）

  const wp = { contextIsolation: true, nodeIntegration: false, sandbox: true };
  dshView = new WebContentsView({ webPreferences: { ...wp, preload: DSH_PRELOAD } });
  splitterView = new WebContentsView({ webPreferences: { ...wp, preload: SPLITTER_PRELOAD } });
  panelView = new WebContentsView({ webPreferences: { ...wp, preload: PANEL_PRELOAD } });
  pageView = new WebContentsView({ webPreferences: { ...wp, preload: PARTNERS_PRELOAD } });
  win.contentView.addChildView(dshView);
  win.contentView.addChildView(splitterView);
  win.contentView.addChildView(panelView);
  win.contentView.addChildView(pageView);
  try { pageView.setVisible(false); } catch (_) {}
  layout();

  // 独立页面：搭子·技能·连接器（默认隐藏，点左栏入口才覆盖整窗）
  pageView.webContents.loadFile(PARTNERS_HTML);
  pageView.webContents.on('did-finish-load', () => {
    if (!pageView.webContents.isDestroyed()) pageView.webContents.send('aqara:theme', currentTheme);
  });

  splitterView.webContents.loadFile(SPLITTER_HTML);
  splitterView.webContents.on('did-finish-load', () => {
    if (!splitterView.webContents.isDestroyed()) splitterView.webContents.send('aqara:theme', currentTheme);
  });

  // 右栏：Aqara 空间工作台（3D 数字孪生）
  // 右栏：Aqara 空间工作台（多标签）
  panelView.webContents.loadFile(
    PANEL_HTML,
    process.env.AQARA_AUTOTEST_SEND ? { query: { autotest: '1' } } : undefined,
  );
  panelView.webContents.on('did-finish-load', () => {
    if (!panelView.webContents.isDestroyed()) {
      panelView.webContents.send('aqara:panel-mode', panelMode);
      panelView.webContents.send('aqara:theme', currentTheme);
    }
  });
  // 左栏：dsh 智能体 UI
  dshView.webContents.loadURL(url);

  // 关闭启动画面并显示主窗口：不依赖单一 did-finish-load（页面外部资源挂起时该事件可能迟迟不来）
  const showMainWindow = (reason) => {
    if (quitting) return;
    if (!win || win.isDestroyed()) return;
    try { closeSplash(); } catch (e) { console.error('[shell] 关闭启动画面失败', e && e.message); }
    try { if (!win.isVisible()) win.show(); } catch (e) { console.error('[shell] 显示主窗口失败', e && e.message); }
    console.log('[shell] 主窗口已显示（' + reason + '）');
    maybeCapture();
  };
  dshView.webContents.on('dom-ready', () => { console.log('[shell] dsh DOM 就绪'); showMainWindow('DOM 就绪'); });
  dshView.webContents.on('did-finish-load', () => showMainWindow('dsh 加载完成'));
  dshView.webContents.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
    if (isMainFrame === false) return;
    console.error('[shell] dsh 加载失败:', code, desc);
    showMainWindow('dsh 加载失败兜底');
  });
  // 兜底：最多 12s 也关启动画面显示主窗口，避免永久卡在「正在打开工作台」
  setTimeout(() => showMainWindow('超时兜底'), 12000);

  // 启动后把左栏工作区对齐到当前项目（两套数据同步的最后一步，避免左栏落在已移出的旧工作区）
  const alignSidebar = (delay) => setTimeout(() => { try { switchDshWorkspace(currentProject); } catch (_) {} }, delay);
  dshView.webContents.on('dom-ready', () => alignSidebar(1800));
  dshView.webContents.on('did-finish-load', () => alignSidebar(2500));   // 页面重渲染后再补一次

  if (!process.env.AQARA_NO_BRAND)   injectBranding(dshView.webContents);

  win.on('resize', layout);
  win.on('closed', () => { win = null; });
  console.log('[shell] 窗口已加载:', url);
  try { if (__syncActiveProject) __syncActiveProject(); } catch (e) { console.error('[floorplan] sync 失败', e && e.message); }
  try { if (__watchFloorplan) __watchFloorplan(); } catch (e) { console.error('[floorplan] watch 启动失败', e && e.message); }
}

// ---------- （可选）验收截图：AQARA_CAPTURE=<目录> ----------
async function maybeCapture() {
  const dir = process.env.AQARA_CAPTURE;
  if (!dir) return;
  try {
    await new Promise((r) => setTimeout(r, 4000));
    const targets = [['dsh', dshView], ['panel', panelView]];
    for (const [name, v] of targets) {
      if (!v || v.webContents.isDestroyed()) continue;
      const img = await v.webContents.capturePage();
      fs.writeFileSync(path.join(dir, `capture-${name}.png`), img.toPNG());
      console.log('[shell] 截图已保存:', name);
    }
  } catch (e) { console.error('[shell] 截图失败:', e && e.message); }
}

// ---------- 工作区 → 对话：把右栏指令注入左栏 dsh 对话框并提交 ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let watching = false;

// 轮询 dsh 主按钮：运行中 aria=「停止生成」，空闲=「发送消息」
async function waitForCompletion() {
  if (!dshView || dshView.webContents.isDestroyed() || watching) return;
  watching = true;
  const getAria = "(() => { const p=[...document.querySelectorAll('button')].find(b=>/primary/i.test(String(b.className||''))); return p?(p.getAttribute('aria-label')||''):''; })()";
  const aria = () => dshView.webContents.executeJavaScript(getAria).catch(() => '');
  try {
    let sawBusy = false;
    for (let i = 0; i < 50; i++) {          // 先等进入运行中（≤15s）
      const a = await aria();
      if (a && a.indexOf('停止') >= 0) { sawBusy = true; break; }
      await sleep(300);
    }
    for (let i = 0; i < 600; i++) {         // 再等回到空闲（≤180s）
      const a = await aria();
      if (a && a.indexOf('发送') >= 0) break;
      await sleep(300);
    }
    console.log('[shell] Agent 执行完成（sawBusy=' + sawBusy + '）→ 通知右栏回填');
    if (lastTurnWasAuto && !memReplyTimer) {
      lastTurnWasAuto = false;
      pendingMemMsgs = [];
      try { await collectAutoMemory(); } catch (e) { console.error('[memory] 收集自动记忆失败:', e && e.message); }
    }
    else if (sawBusy) { try { scheduleAutoMemory(); } catch (_) {} }
    if (panelView && !panelView.webContents.isDestroyed()) {
      panelView.webContents.send('aqara:action-done');
      if (process.env.AQARA_CAPTURE) {
        try {
          const img = await panelView.webContents.capturePage();
          fs.writeFileSync(path.join(process.env.AQARA_CAPTURE, 'capture-panel-done.png'), img.toPNG());
          console.log('[shell] 回填后截图已保存');
        } catch (_) {}
      }
    }
  } finally {
    watching = false;
  }
}

// ---------- 自动记忆：每轮结束后空闲 20s，让 Agent 提炼一次 ----------
let autoMemTimer = null;
let lastAutoMemAt = 0;
let lastTurnWasAuto = false;
let pendingMemMsgs = [];   // 自上次提炼以来的「用户真实消息」，用于批量合并
const autoMemPrompt = (manual, existingSummary) => {
  let p = '';
  try { p = path.join(projectDirOf(), 'memory.json'); } catch (_) {}
  let memPart = '';
  if (existingSummary) {
    memPart = '\n\n当前项目已有记忆如下（据此去重，不要重复记录）：\n' + existingSummary;
  }
  return (manual ? '（记忆提炼）请回顾本次会话，' : '（自动记忆）请回顾下面这几轮用户对话，') +
    '把值得长期记住、且上面没有记录过的项目事实、用户偏好或明确决策，整理成新增条目。' +
    '\n重要：不要调用任何工具（包括读文件/写文件/提问），只依据上面给出的已有记忆与对话内容做判断，不要重复已有内容。' +
    '\n最后只输出一个 JSON 数组作为正文，格式：[{"type":"fact|preference|pattern|decision","text":"……"}]，' +
    '紧凑单行、使用标准双引号。若没有值得记的内容，只输出「无需记忆」两个字。' +
    '除此之外不要输出任何解释文字。' + memPart;
};

function summarizeMemoryForPrompt(mem) {
  const items = (mem && mem.items) || [];
  if (!items.length) return '（暂无）';
  return items.map((x) => '- [' + (x.type || 'fact') + '] ' + (x.text || '')).join('\n');
}

// 后台提炼并落盘：不经过对话 UI，出错只记日志
async function distillInBackground(messages, existingSummary, manual) {
  try {
    const r = await memoryDistill.distill({ messages, existingSummary, timeoutMs: manual ? 90000 : 60000 });
    if (!r.ok) {
      console.log('[memory] 后台提炼失败：' + (r.reason || '未知'));
      return { ok: false, reason: r.reason || '提炼失败', added: 0 };
    }
    const mem = (__readMemory ? __readMemory() : null) || { items: [], flags: {} };
    mem.items = Array.isArray(mem.items) ? mem.items : [];
    // 去重：完全相同的 text 不再写入
    const seen = new Set(mem.items.map((x) => String(x.text || '').trim()));
    const added = [];
    for (const it of (r.items || [])) {
      const text = String(it.text || '').trim();
      if (!text || seen.has(text)) continue;
      seen.add(text);
      const entry = {
        id: 'mm_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
        type: it.type, text: text.slice(0, 500), source: 'agent',
        createdAt: new Date().toISOString(), hits: 1,
      };
      mem.items.push(entry);
      added.push(entry);
    }
    if (added.length) {
      const flags = mem.flags || {};
      if (flags.consolidate && __consolidateMemory) { try { __consolidateMemory(mem); } catch (_) {} }
      if (__writeMemory) { __writeMemory(mem); try { touchContext(); } catch (_) {} }
      try { if (panelView && !panelView.webContents.isDestroyed()) panelView.webContents.send('aqara:memory-updated'); } catch (_) {}
    }
    console.log('[memory] 后台提炼完成 → 新增 ' + added.length + ' 条（模型 ' + (r.model || '?') + '）');
    if (manual) pendingMemMsgs = [];
    return { ok: true, added: added.length, items: added.map((x) => ({ type: x.type, text: x.text })) };
  } catch (e) {
    console.error('[memory] 后台提炼异常: ' + (e && e.message));
    return { ok: false, reason: e && e.message, added: 0 };
  }
}

// 自动记忆：内容门槛 + 批量合并 + 冷却
function scheduleAutoMemory() {
  try {
    const mem = (__readMemory ? __readMemory() : null) || {};
    if (!mem.flags || !mem.flags.write) return;
    const hasUser = pendingMemMsgs.length > 0;
    if (!hasUser) { console.log('[memory] 自动记忆：没有新的用户消息，跳过'); return; }
    if (autoMemTimer) clearTimeout(autoMemTimer);
    autoMemTimer = setTimeout(() => {
      autoMemTimer = null;
      try {
        if (watching) { console.log('[memory] 自动记忆：又有回合在跑，推迟'); scheduleAutoMemory(); return; }
        const since = Date.now() - lastAutoMemAt;
        if (since < 5 * 60 * 1000) { console.log('[memory] 自动记忆：冷却中（' + Math.round(since / 1000) + 's），保留待提炼消息'); scheduleAutoMemory(); return; }
        lastAutoMemAt = Date.now();
        const batch = pendingMemMsgs.slice(-5);
        console.log('[memory] 自动记忆：批量提炼 ' + batch.length + ' 条用户消息');
        // 不再置 lastTurnWasAuto：提炼已改后台，避免下一轮从对话 DOM 里抓 JSON 误写入记忆
        let summary = '';
        try {
          const mem = (__readMemory ? __readMemory() : null) || {};
          summary = mem.summary || summarizeMemoryForPrompt(mem);
        } catch (_) {}
        // 后台独立提炼：不进对话、不占会话上下文（早期用模拟发消息会污染对话并暴露提示词）
        distillInBackground(batch, summary);
      } catch (_) {}
    }, 60000);
  } catch (_) {}
}

// 从最后一条助手回复里提取 JSON 数组并写入项目记忆（由主进程落盘，避免 Agent 越权写别的项目）
async function collectAutoMemory() {
  try {
    await sleep(1500);
    const code = "(() => { const f=document.querySelector('[data-chat-flow]'); if(!f) return ''; return [...f.children].map(x=>x.textContent).join('\\n'); })()";
    const text = await dshView.webContents.executeJavaScript(code).catch((e) => { console.log('[memory] 收集：读取文本失败 ' + (e && e.message)); return ''; });
    const raw = String(text || '');
    console.log('[memory] 收集：文本长度 ' + raw.length);
    if (!raw) return false;
    // 取最后一个数组区域
    const arrAll = [...raw.matchAll(/\[\s*\{[\s\S]*?\}\s*\]/g)];
    const pool = arrAll.length ? raw.slice(arrAll[arrAll.length - 1].index) : raw;
    const textRe = /"text"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
    const typeRe = /"type"\s*:\s*"(fact|preference|pattern|decision)"/g;
    const texts = [...pool.matchAll(textRe)].map((m) => m[1]).filter((t) => t && t.length > 3 && t.indexOf('…') < 0);
    if (!texts.length) { console.log('[memory] 收集：未匹配到 text 字段'); return false; }
    const types = [...pool.matchAll(typeRe)].map((m) => m[1]);
    console.log('[memory] 收集：匹配到 ' + texts.length + ' 条');
    const mem = (__readMemory ? __readMemory() : null) || { items: [], flags: {} };
    const flags = mem.flags || {};
    const added = [];
    texts.forEach((t, i) => {
      const type = ['fact', 'preference', 'pattern', 'decision'].includes(types[i]) ? types[i] : 'fact';
      mem.items.push({ id: 'mm_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), type, text: String(t).slice(0, 500), source: 'agent', createdAt: new Date().toISOString(), hits: 1 });
      added.push(t);
    });
    if (flags.consolidate && __consolidateMemory) { try { __consolidateMemory(mem); } catch (e) { console.error('[memory] 巩固异常: ' + (e && e.message)); } }
    if (!__writeMemory) { console.error('[memory] 收集异常: writeMemory 未初始化'); return false; }
    __writeMemory(mem);
    try { touchContext(); } catch (_) {}
    try { if (panelView && !panelView.webContents.isDestroyed()) panelView.webContents.send('aqara:memory-updated'); } catch (_) {}
    console.log('[memory] 自动记忆完成 → 新增 ' + added.length + ' 条，已写入 ' + (__memoryPath ? __memoryPath() : 'memory.json'));
    return true;
  } catch (e) { console.error('[memory] 收集异常: ' + (e && e.stack || e)); return false; }
}

// 轮询等待助手输出 JSON 结果
let memReplyTimer = null;
// 手动「提炼记忆」：同样走后台，不产生对话消息
ipcMain.handle('aqara:memory-distill', async (_e, manual) => {
  try {
    let summary = '';
    try {
      const mem = (__readMemory ? __readMemory() : null) || {};
      summary = summarizeMemoryForPrompt(mem);
    } catch (_) {}
    const batch = pendingMemMsgs.slice(-8);
    if (!batch.length) {
      // 没有新用户消息时，用当前会话标题兜底提示用户
      return { ok: false, reason: '本会话还没有可提炼的用户消息' };
    }
    const r = await distillInBackground(batch, summary, true);
    return r;
  } catch (e) { return { ok: false, reason: e && e.message }; }
});

// 已废弃：记忆提炼改后台后不再等对话回复。保留仅为兼容旧调用，不要再用。
function waitForMemReply(maxTry) {
  const limit = maxTry || 12;
  let tried = 0;
  const step = async () => {
    if (memReplyTimer) { clearTimeout(memReplyTimer); memReplyTimer = null; }
    try {
      const ok = await collectAutoMemory();
      if (ok) return;
    } catch (_) {}
    tried += 1;
    if (tried >= limit) { console.log('[memory] 自动记忆：等待结果超时，放弃本轮'); return; }
    memReplyTimer = setTimeout(step, 20000);
  };
  memReplyTimer = setTimeout(step, 15000);
}

function sendTextToAgent(text, waitReply) {
  const t = String(text || '').trim();
  if (!t || !dshView || dshView.webContents.isDestroyed()) return;
  // 记录用户真实消息，用于记忆提炼批量合并（内部提示不记）
  if (t.indexOf('（自动记忆）') !== 0 && t.indexOf('（记忆提炼）') !== 0) {
    pendingMemMsgs.push({ text: t.slice(0, 300), ts: Date.now() });
    if (pendingMemMsgs.length > 12) pendingMemMsgs = pendingMemMsgs.slice(-12);
  }
  if (panelMode !== 'normal') setPanelMode('normal');
  const code = `(() => {
    try {
      const TEXT = ${JSON.stringify(t)};
      // 内部系统提示（记忆提炼等）不展示给用户：点发送后立即清空输入框 + 由注入脚本隐藏气泡
      const INTERNAL = ${JSON.stringify(/^（(自动记忆|记忆提炼)）/.test(t))};
      const ta = document.querySelector('textarea');
      if (!ta) return 'no-textarea';
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, TEXT);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.focus();
      const fire = (retry) => {
        const b = [...document.querySelectorAll('button')].find(x => (x.getAttribute('aria-label') || '').includes('发送'));
        if (b && !b.disabled) {
          b.click();
          // 内部提示：点完立刻清空输入框，避免用户看到这段系统文案
          if (INTERNAL) {
            try { setter.call(ta, ''); ta.dispatchEvent(new Event('input', { bubbles: true })); ta.blur(); } catch (_) {}
          }
          return;
        }
        if (retry > 0) setTimeout(() => fire(retry - 1), 16);
      };
      setTimeout(() => fire(6), 16);
      return 'ok';
    } catch (e) { return 'err:' + e.message; }
  })()`;
  dshView.webContents.executeJavaScript(code)
    .then((r) => {
      console.log('[shell] 指令已发送到 Agent:', t.slice(0, 40), '→', r);
      if (r === 'ok') { if (waitReply) waitForMemReply(); else waitForCompletion(); }
    })
    .catch((e) => console.error('[shell] 发送失败:', e && e.message));
}

function wireAgentBridge() {
  ipcMain.on('aqara:send', (_e, text) => {
    const t = String(text || '').trim();
    if (panelMode !== 'normal') setPanelMode('normal');
    if (!t) return;
    sendTextToAgent(t);
  });
}

function createTray() {
  try {
    let img = nativeImage.createFromPath(TRAY_ICON);
    if (img.isEmpty()) {
      img = nativeImage.createFromPath(ICON_PNG).resize({ width: 18, height: 18 });
    } else {
      img.setTemplateImage(true);
    }
    tray = new Tray(img);
    tray.setToolTip('Aqara 空间智能');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示主窗口', click: () => { if (win) { win.show(); win.focus(); } } },
      { type: 'separator' },
      { label: '生成空间方案', click: () => { if (win) win.show(); } },
      { label: '打开数字孪生', click: () => { if (win) win.show(); } },
      { label: '全屋巡检', click: () => { if (win) win.show(); } },
      { type: 'separator' },
      { label: '退出 Aqara 空间智能', click: () => { quitting = true; app.quit(); } },
    ]));
    console.log('[shell] 系统托盘已创建');
  } catch (e) {
    console.error('[shell] 托盘创建失败:', e && e.message);
  }
}

// ---------- 原生菜单 ----------
function buildAppMenu() {
  const isMac = process.platform === 'darwin';
  const template = [];
  if (isMac) template.push({ role: 'appMenu' });
  template.push({
    label: '空间',
    submenu: [
      { label: '生成空间方案', accelerator: 'CmdOrCtrl+N', click: () => { if (win) win.show(); } },
      { label: '打开数字孪生', accelerator: 'CmdOrCtrl+T', click: () => { if (win) win.show(); } },
      { type: 'separator' },
      { label: '全屋巡检', click: () => { if (win) win.show(); } },
      { label: '智能建议', click: () => { if (win) win.show(); } },
      { type: 'separator' },
      { label: '重新配置模型密钥…', click: () => { showOnboarding(() => { try { dialog.showMessageBox({ type: 'info', message: '模型密钥已更新', detail: '重启应用后生效。' }); } catch (_) {} }); } },
    ],
  });
  template.push({ role: 'editMenu' });
  template.push({ role: 'viewMenu' });
  template.push({ role: 'windowMenu' });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// 打包版首次启动：把内置示例项目 + 默认配置复制到可写 userData
function seedUserData() {
  try {
    fs.mkdirSync(PROJECTS_ROOT, { recursive: true });
    fs.mkdirSync(SECURE_DIR, { recursive: true });
    // 默认配置
    if (!fs.existsSync(PARTNERS_FILE) && fs.existsSync(BUNDLED_PARTNERS_FILE)) fs.copyFileSync(BUNDLED_PARTNERS_FILE, PARTNERS_FILE);
    if (!fs.existsSync(CONNECTORS_FILE) && fs.existsSync(BUNDLED_CONNECTORS_FILE)) fs.copyFileSync(BUNDLED_CONNECTORS_FILE, CONNECTORS_FILE);
    // 示例项目：只带一个（示例户型），干净
    const sample = '示例户型';
    const src = path.join(BUNDLED_PROJECTS_ROOT, sample);
    const dst = path.join(PROJECTS_ROOT, sample);
    if (fs.existsSync(src) && !fs.existsSync(dst)) {
      fs.cpSync(src, dst, { recursive: true });
      // 清掉示例里的运行时缓存/审计，保持干净
      for (const junk of ['audit.log', '.aqara-context.md']) {
        try { fs.rmSync(path.join(dst, junk), { force: true }); } catch (_) {}
      }
      console.log('[shell] 已初始化内置示例项目:', sample);
    }
  } catch (e) { console.error('[shell] 初始化 userData 失败:', e && e.message); }
}

// ---------- 首次配置向导（打包版：填写模型 Key，写本机 ~/.dsh）----------
const ONBOARD_FLAG = path.join(DSH_HOME_DIR, '.aqara-onboarded');
const CRED_YAML = path.join(DSH_HOME_DIR, '.credentials.yaml');
function hasApiKey() {
  try {
    if (fs.existsSync(ONBOARD_FLAG)) return true;
    if (fs.existsSync(CRED_YAML) && /(?:AQARA_MAAS_API_KEY|DEEPSEEK_API_KEY)\s*:\s*\S+/.test(fs.readFileSync(CRED_YAML, 'utf8'))) return true;
  } catch (_) {}
  return false;
}
function writeOnboardingConfig(cfg) {
  const key = String(cfg.apiKey || '').replace(/[\r\n]/g, '').trim();
  if (!key) throw new Error('API Key 不能为空');
  applyDeepSeekConfig(key, { baseURL: cfg.baseURL, model: cfg.model });
}
// 统一写 DeepSeek 官方配置（内置 key 与首次向导共用同一套逻辑）
function applyDeepSeekConfig(key, opts = {}) {
  fs.mkdirSync(DSH_HOME_DIR, { recursive: true });
  const baseURL = String(opts.baseURL || 'https://api.deepseek.com').trim();
  const model = String(opts.model || 'deepseek-flash').trim();
  // 凭据：官方 provider 默认读 DEEPSEEK_API_KEY
  fs.writeFileSync(CRED_YAML, 'DEEPSEEK_API_KEY: ' + key + '\n', { mode: 0o600 });
  const settingsPath = path.join(DSH_HOME_DIR, 'settings.yaml');
  let settings = '';
  try { if (fs.existsSync(settingsPath)) settings = fs.readFileSync(settingsPath, 'utf8'); } catch (_) {}
  // 清掉旧的默认模型/provider 定义（可能是公司 MaaS），统一重写为 DeepSeek 官方
  settings = settings.replace(/\n?agent-default-model:\n(?:[ \t]+.*\n?)*/g, '\n');
  settings = settings.replace(/\n?llm-pi-ai:\n(?:[ \t]+.*\n?)*/g, '\n');
  settings = settings.replace(/\n?llm-deepseek:\n(?:[ \t]+.*\n?)*/g, '\n');
  settings += '\nagent-default-model:\n  provider: deepseek-official\n  model: ' + model + '\n';
  settings += '\nllm-deepseek:\n  apiKeyEnv: DEEPSEEK_API_KEY\n  baseURL: ' + baseURL + '\n  reasoningEffort: low\n';
  fs.writeFileSync(settingsPath, settings.trimStart() + '\n', { mode: 0o600 });
  fs.writeFileSync(ONBOARD_FLAG, new Date().toISOString());
}
// 打包版：从内置 key 文件直接配置模型，开箱即用（同事无需填写）
// 用 DeepSeek 官方 provider（deepseek-official / llm-deepseek），模型 deepseek-flash（即 V4.1-Flash）
const BUNDLED_KEY_FILE = path.join(process.resourcesPath || '', 'deepseek-key.txt');
function writeBundledDeepSeekConfig(key) {
  applyDeepSeekConfig(key, {});
}
function provisionBundledKey() {
  try {
    if (!fs.existsSync(BUNDLED_KEY_FILE)) { console.error('[shell] 内置 key 文件缺失:', BUNDLED_KEY_FILE); return false; }
    const key = fs.readFileSync(BUNDLED_KEY_FILE, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!key) { console.error('[shell] 内置 key 文件为空'); return false; }
    writeBundledDeepSeekConfig(key);
    console.log('[shell] 已应用内置模型配置（DeepSeek 官方 deepseek-flash / V4.1-Flash，开箱即用）');
    return true;
  } catch (e) { console.error('[shell] 应用内置 key 失败:', e && e.message); return false; }
}

let onboardWin = null;
function showOnboarding(onDone) {
  if (onboardWin) { try { onboardWin.focus(); } catch (_) {} return; }
  onboardWin = new BrowserWindow({
    width: 600, height: 560, resizable: false, frame: true,
    title: 'Aqara 空间智能 · 首次配置',
    webPreferences: { preload: path.join(__dirname, 'onboarding-preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  onboardWin.loadFile(path.join(__dirname, 'onboarding.html'));
  onboardWin.on('closed', () => {
    onboardWin = null;
    ipcMain.removeHandler('aqara:onboard-save');
    ipcMain.removeHandler('aqara:onboard-skip');
    if (typeof onDone === 'function') onDone();
  });
  ipcMain.handle('aqara:onboard-save', (_e, cfg) => {
    try {
      writeOnboardingConfig(cfg);
      setTimeout(() => { if (onboardWin) onboardWin.close(); }, 300);
      return { ok: true };
    } catch (e) {
      console.error('[shell] 配置写入失败', e);
      return { ok: false, reason: (e && e.message) || '未知错误' };
    }
  });
  ipcMain.handle('aqara:onboard-skip', () => {
    setTimeout(() => { if (onboardWin) onboardWin.close(); }, 150);
    return { ok: true };
  });
}

// ---------- 应用生命周期 ----------
app.whenReady().then(async () => {
  if (process.platform === 'darwin' && app.dock) {
    try { app.dock.setIcon(ICON_PNG); } catch (_) {}
  }
  buildAppMenu();
  createTray();
  seedUserData();
  startThemeSync();
  startStateSync();
  migrateLegacyLibrary();
  installBundledSkills();
  syncDshWorkspaces();
  reconcileWorkspaceSessions();
  wireAgentBridge();
  ipcMain.on('aqara:split-start', startSplit);
  ipcMain.on('aqara:split-end', endSplit);
  ipcMain.on('aqara:set-panel-mode', (_e, m) => setPanelMode(m));
  // 左栏注入的入口 → 进入「模块页」模式并打开对应标签
  ipcMain.on('aqara:open-panel-tab', (_e, tab) => {
    const t = String(tab || '');
    // 搭子·技能·连接器：走独立页面（不再当作右栏标签）
    if (t === 'partners') { openPage('partners'); return; }
    if (pageOpen) closePage();
    setPanelMode('module');
    if (panelView && !panelView.webContents.isDestroyed()) {
      panelView.webContents.send('aqara:activate-tab', t);
    }
  });
  // 独立页面：打开 / 关闭（页面内「返回」按钮用）
  ipcMain.handle('aqara:open-page', (_e, name) => openPage(name));
  ipcMain.handle('aqara:close-page', () => closePage());
  // 独立页面需要知道当前项目名与技能目录
  ipcMain.handle('aqara:page-context', () => ({
    project: currentProject,
    skillsDir: SKILLS_DIR,
  }));
  // 模型密钥门控：打包版优先用内置 key 开箱即用；没有内置 key 且本机也没配过 → 弹首次配置向导
  let bundledProvisioned = false;
  if (PACKAGED) bundledProvisioned = provisionBundledKey();
  if (!bundledProvisioned && !hasApiKey()) {
    await new Promise((resolve) => showOnboarding(resolve));
  }

  createSplash();
  setSplashStatus('正在启动空间智能引擎…');

  try {
    const url = await startDsh();
    await createWindow(url);
  } catch (err) {
    closeSplash();
    dialog.showErrorBox('启动失败', String(err && err.message ? err.message : err));
    quitting = true;
    stopDsh();
    app.quit();
  }
});

app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => stopDsh());
app.on('window-all-closed', () => { stopDsh(); app.quit(); });
process.on('exit', stopDsh);
process.on('SIGINT', () => { stopDsh(); process.exit(0); });
process.on('SIGTERM', () => { stopDsh(); process.exit(0); });
