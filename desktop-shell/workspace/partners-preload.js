// 「搭子·技能·连接器」独立页面 preload：
// 只暴露这一页需要的桥（读数据 / 操作 / 主题 / 返回），与右栏那套完全独立。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('aqaraPage', {
  // 主题
  getTheme: () => ipcRenderer.invoke('aqara:get-theme'),
  onTheme: (cb) => { ipcRenderer.on('aqara:theme', (_e, t) => { try { cb(t); } catch (_) {} }); },
  // 页面上下文（当前项目名 / 技能目录）
  context: () => ipcRenderer.invoke('aqara:page-context'),
  // 主进程每次打开本页时通知一次（页面据此重新拉数据）
  onPageOpen: (cb) => { ipcRenderer.on('aqara:page-open', (_e, name) => { try { cb(name); } catch (_) {} }); },
  // 打开与关闭（关闭 = 退回对话区）
  close: () => ipcRenderer.invoke('aqara:close-page'),
  open: (name) => ipcRenderer.invoke('aqara:open-page', name),
  // 搭子 / 技能 / 连接器 数据
  listPartners: () => ipcRenderer.invoke('aqara:list-partners'),
  ensurePartnerSkill: (id) => ipcRenderer.invoke('aqara:ensure-partner-skill', id),
  createPartner: (p) => ipcRenderer.invoke('aqara:create-partner', p),
  // 真·技能
  listSkills: () => ipcRenderer.invoke('aqara:list-skills'),
  setSkillEnabled: (id, enabled) => ipcRenderer.invoke('aqara:set-skill-enabled', id, enabled),
  openSkill: (p) => ipcRenderer.invoke('aqara:open-skill', p),
  revealSkillsDir: () => ipcRenderer.invoke('aqara:reveal-skills-dir'),
  importSkill: () => ipcRenderer.invoke('aqara:import-skill'),
  createSkill: (s) => ipcRenderer.invoke('aqara:create-skill', s),
  deleteSkill: (id, disabled, confirm) => ipcRenderer.invoke('aqara:delete-skill', { id, disabled, confirm }),
  // 连接器
  listConnectors: () => ipcRenderer.invoke('aqara:list-connectors'),
  toggleConnector: (id) => ipcRenderer.invoke('aqara:toggle-connector', id),
  removeConnector: (id, confirm) => ipcRenderer.invoke('aqara:remove-connector', { id, confirm: !!confirm }),
  addConnector: (c) => ipcRenderer.invoke('aqara:add-connector', c),
  openMcpConfig: () => ipcRenderer.invoke('aqara:open-mcp-config'),
  // 把一句指令发给左侧 Agent（使用某个搭子时）
  send: (text) => ipcRenderer.send('aqara:send', String(text || '')),
  // 从输入框连接器菜单跳进来时高亮对应卡片
  onFocusConnector: (cb) => { ipcRenderer.on('aqara:focus-connector', (_e, k) => { try { cb(k); } catch (_) {} }); },
});