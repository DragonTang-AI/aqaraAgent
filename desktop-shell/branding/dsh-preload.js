// dsh 侧的 preload：只暴露一个「打开右侧工作台标签」的桥，
// 供我们注入的左侧入口浮层调用（不触碰 dsh 的 React 逻辑）。
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('aqaraMemory', {
  get: () => ipcRenderer.invoke('aqara:memory-get'),
  setFlags: (p) => ipcRenderer.invoke('aqara:memory-set-flags', p),
  add: (p) => ipcRenderer.invoke('aqara:memory-add', p),
  del: (id) => ipcRenderer.invoke('aqara:memory-delete', id),
  clear: () => ipcRenderer.invoke('aqara:memory-clear'),
  consolidate: () => ipcRenderer.invoke('aqara:memory-consolidate'),
  distill: () => ipcRenderer.invoke('aqara:memory-distill', true),
  onMemoryUpdated: (cb) => { ipcRenderer.on('aqara:memory-updated', () => { try { cb(); } catch (_) {} }); },
});

contextBridge.exposeInMainWorld('aqaraSpace', {
  list: () => ipcRenderer.invoke('aqara:list-spaces'),
  switchTo: (q) => ipcRenderer.invoke('aqara:switch-space', q),
  rename: (p) => ipcRenderer.invoke('aqara:rename-space', p),
  remove: (p) => ipcRenderer.invoke('aqara:delete-space', p),
});

contextBridge.exposeInMainWorld('aqaraNav', {
  open: (tab) => ipcRenderer.send('aqara:open-panel-tab', String(tab || '')),
  listConnectors: () => ipcRenderer.invoke('aqara:connectors-list'),
  openConnector: (key) => ipcRenderer.invoke('aqara:open-connector', String(key || '')),
});

// 对话快捷提示词：直接把一句话发给 Agent（复用主进程的 aqara:send）
// 左栏点击上报：把自己的点击文本交给主进程，由主进程判断是不是「切到了另一个项目」。
// 只在文本正好等于某个项目名时才生效（不碰 dsh 的 React 状态，只做旁路监听）。
contextBridge.exposeInMainWorld('aqaraWs', {
  click: (text) => ipcRenderer.send('aqara:ws-click', String(text || '')),
});

contextBridge.exposeInMainWorld('aqaraChat', {
  send: (text) => ipcRenderer.send('aqara:send', String(text || '')),
});

// 场景卡片：预览 / 部署 / 执行
contextBridge.exposeInMainWorld('aqaraCard', {
  get: () => ipcRenderer.invoke('aqara:scene-card'),
  preview: (index) => ipcRenderer.invoke('aqara:scene-preview', { index }),
  previewOff: () => ipcRenderer.invoke('aqara:scene-preview-off'),
  deploy: (index, confirm) => ipcRenderer.invoke('aqara:scene-deploy', { index, confirm: !!confirm }),
  execute: (index, confirm) => ipcRenderer.invoke('aqara:scene-execute', { index, confirm: !!confirm }),
  revealLibrary: () => ipcRenderer.invoke('aqara:reveal-library'),
  openItem: (rel) => ipcRenderer.invoke('aqara:open-library-item', rel),
});

// 输入框附件：选择本机文件/文件夹、资料库、缩略图；并把粘贴/拖拽进来的文件路径交给页面
contextBridge.exposeInMainWorld('aqaraFiles', {
  pick: (mode) => ipcRenderer.invoke('aqara:pick-attachments', { mode: mode === 'media' ? 'media' : 'any' }),
  floorplanAuto: (path) => ipcRenderer.invoke('aqara:floorplan-auto', { path }),
  thumb: (abs) => ipcRenderer.invoke('aqara:file-thumb', abs),
  library: () => ipcRenderer.invoke('aqara:list-library'),
});

(() => {
  const pathOf = (f) => { try { return webUtils.getPathForFile(f); } catch (_) { return ''; } };
  const emit = (files) => {
    const list = (files || []).map((f) => ({ path: pathOf(f), name: f.name, size: f.size })).filter((x) => x.path);
    if (!list.length) return;
    document.dispatchEvent(new CustomEvent('aqara-attach-files', { detail: JSON.stringify(list) }));
  };
  document.addEventListener('paste', (e) => {
    const files = e.clipboardData && e.clipboardData.files;
    if (!files || !files.length) return;
    const p = (e.target && e.target.closest && e.target.closest('textarea')) || document.querySelector('textarea');
    if (!p) return;
    // 只有能拿到本地路径时才接管；截图/网络图片没有路径，交给 dsh 原生的图片附件流程
    const list = [].map.call(files, (f) => ({ path: pathOf(f), name: f.name, size: f.size })).filter((x) => x.path);
    if (!list.length) return;
    e.preventDefault();
    e.stopPropagation();
    document.dispatchEvent(new CustomEvent('aqara-attach-files', { detail: JSON.stringify(list) }));
    // 图片交给页面弹「要做什么」选择卡，不再自动跑全流程
  }, true);
  document.addEventListener('dragover', (e) => { if (e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files')) e.preventDefault(); }, true);
  document.addEventListener('drop', (e) => {
    const files = e.dataTransfer && e.dataTransfer.files;
    if (!files || !files.length) return;
    const ta = document.querySelector('textarea');
    if (!ta) return;
    e.preventDefault();
    e.stopPropagation();
    emit(files);
  }, true);
})();
