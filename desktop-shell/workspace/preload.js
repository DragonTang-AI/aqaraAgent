// 空间工作台 preload：向页面暴露「读取主题 / 订阅主题 / 发指令给 Agent」的桥
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('aqara', {
  getTheme: () => ipcRenderer.invoke('aqara:get-theme'),
  onTheme: (cb) => {
    ipcRenderer.on('aqara:theme', (_e, theme) => { try { cb(theme); } catch (_) {} });
  },
  // 把一段指令发到左栏 dsh 对话框（由主进程注入）
  send: (text) => ipcRenderer.send('aqara:send', String(text || '')),
  // Agent 执行完成后回调（主进程在「停止生成 → 发送消息」时触发）
  onActionDone: (cb) => { ipcRenderer.on('aqara:action-done', () => { try { cb(); } catch (_) {} }); },
  onEngineStatus: (cb) => { ipcRenderer.on('aqara:engine-status', (_e, s) => { try { cb(s); } catch (_) {} }); },
  // 工作区数据（state.json）读取 + 订阅变化
  getState: () => ipcRenderer.invoke('aqara:get-state'),
  onState: (cb) => { ipcRenderer.on('aqara:state', (_e, s) => { try { cb(s); } catch (_) {} }); },
  // 多项目
  listProjects: () => ipcRenderer.invoke('aqara:list-projects'),
  // 项目列表变化（左栏新建工作区被接管为项目时，主进程会推一次）
  onProjectsChanged: (cb) => { ipcRenderer.on('aqara:projects-changed', (_e, d) => { try { cb(d); } catch (_) {} }); },
  switchProject: (name) => ipcRenderer.invoke('aqara:switch-project', name),
  newProject: (name) => ipcRenderer.invoke('aqara:new-project', name),
  deleteProject: (name) => ipcRenderer.invoke('aqara:delete-project', name),
  pickImportDir: () => ipcRenderer.invoke('aqara:pick-import-dir'),
  listImportable: () => ipcRenderer.invoke('aqara:list-importable'),
  importProject: (opts) => ipcRenderer.invoke('aqara:import-project', opts),
  // 读取本地 GLB 模型（返回 ArrayBuffer）
  loadModel: (name) => ipcRenderer.invoke('aqara:load-model', name),
  // 读取场景清单（灯光/窗帘/开关 34 通道）
  loadManifest: (name) => ipcRenderer.invoke('aqara:load-manifest', name),
  // 搭子 · 技能 · 连接器
  listPartners: () => ipcRenderer.invoke('aqara:list-partners'),
  createPartner: (p) => ipcRenderer.invoke('aqara:create-partner', p),
  ensurePartnerSkill: (id) => ipcRenderer.invoke('aqara:ensure-partner-skill', id),
  // 连接器（真实 MCP 配置）
  listConnectors: () => ipcRenderer.invoke('aqara:list-connectors'),
  openMcpConfig: () => ipcRenderer.invoke('aqara:open-mcp-config'),
  addConnector: (c) => ipcRenderer.invoke('aqara:add-connector', c),
  removeConnector: (id, confirm) => ipcRenderer.invoke('aqara:remove-connector', { id, confirm }),
  toggleConnector: (id) => ipcRenderer.invoke('aqara:toggle-connector', id),
  // 真·技能管理
  listSkills: () => ipcRenderer.invoke('aqara:list-skills'),
  createSkill: (s) => ipcRenderer.invoke('aqara:create-skill', s),
  importSkill: () => ipcRenderer.invoke('aqara:import-skill'),
  setSkillEnabled: (id, enabled) => ipcRenderer.invoke('aqara:set-skill-enabled', id, enabled),
  deleteSkill: (id, disabled, confirm) => ipcRenderer.invoke('aqara:delete-skill', { id, disabled, confirm }),
  openSkill: (p) => ipcRenderer.invoke('aqara:open-skill', p),
  revealSkillsDir: () => ipcRenderer.invoke('aqara:reveal-skills-dir'),
  // 左栏入口 → 激活指定标签页
  onActivateTab: (cb) => { ipcRenderer.on('aqara:activate-tab', (_e, t) => { try { cb(t); } catch (_) {} }); },
  onFocusConnector: (cb) => { ipcRenderer.on('aqara:focus-connector', (_e, key) => { try { cb(key); } catch (_) {} }); },
  onPreviewScene: (cb) => { ipcRenderer.on('aqara:preview-scene', (_e, d) => { try { cb(d); } catch (_) {} }); },
  onPreviewSceneOff: (cb) => { ipcRenderer.on('aqara:preview-scene-off', () => { try { cb(); } catch (_) {} }); },
  onSceneExecuted: (cb) => { ipcRenderer.on('aqara:scene-executed', (_e, d) => { try { cb(d); } catch (_) {} }); },
  // 资料库（真实文件）
  listLibrary: () => ipcRenderer.invoke('aqara:list-library'),
  importLibrary: () => ipcRenderer.invoke('aqara:import-library'),
  libraryThumb: (rel) => ipcRenderer.invoke('aqara:library-thumb', rel),
  openLibraryItem: (rel) => ipcRenderer.invoke('aqara:open-library-item', rel),
  designerUrl: (rel) => ipcRenderer.invoke('aqara:designer-url', rel),
  // App 面板（H5 看板）：本地渲染，不再上传远端
  appPanelUrl: (rel) => ipcRenderer.invoke('aqara:apppanel-url', rel),
  appPanelSelect: (rel) => ipcRenderer.invoke('aqara:apppanel-select', rel),
  onAppPanelReady: (cb) => { ipcRenderer.on('aqara:apppanel-ready', (_e, d) => { try { cb(d); } catch (_) {} }); },
  memoryGet: () => ipcRenderer.invoke('aqara:memory-get'),
  memorySetFlags: (p) => ipcRenderer.invoke('aqara:memory-set-flags', p),
  memoryAdd: (p) => ipcRenderer.invoke('aqara:memory-add', p),
  memoryDelete: (id, confirm) => ipcRenderer.invoke('aqara:memory-delete', { id, confirm }),
  memoryClear: (confirm) => ipcRenderer.invoke('aqara:memory-clear', { confirm }),
  memoryConsolidate: () => ipcRenderer.invoke('aqara:memory-consolidate'),
  listArtifacts: () => ipcRenderer.invoke('aqara:list-artifacts'),
  floorplanPick: () => ipcRenderer.invoke('aqara:floorplan-pick'),
  onFloorplanReady: (cb) => { ipcRenderer.on('aqara:floorplan-ready', (_e, d) => { try { cb(d); } catch (_) {} }); },
  floorplanVectorize: (p) => ipcRenderer.invoke('aqara:floorplan-vectorize', p),
  floorplanRefine: (p) => ipcRenderer.invoke('aqara:floorplan-refine', p),
  floorplanFromVector: (p) => ipcRenderer.invoke('aqara:floorplan-from-vector', p),
  imageInfo: (p) => ipcRenderer.invoke('aqara:image-info', p),
  listSpaces: () => ipcRenderer.invoke('aqara:list-spaces'),
  setSpace: (id) => ipcRenderer.invoke('aqara:set-space', id),
  spaceThumb: (id) => ipcRenderer.invoke('aqara:space-thumb', id),
  projectThumb: (name) => ipcRenderer.invoke('aqara:project-thumb', name),
  renameSpace: (p) => ipcRenderer.invoke('aqara:rename-space', p),
  deleteSpace: (p) => ipcRenderer.invoke('aqara:delete-space', p),
  onSpaceRemoved: (cb) => { ipcRenderer.on('aqara:space-removed', (_e, d) => { try { cb(d); } catch (_) {} }); },
  onSpaceChanged: (cb) => { ipcRenderer.on('aqara:space-changed', (_e, d) => { try { cb(d); } catch (_) {} }); },
  twinBind: () => ipcRenderer.invoke('aqara:twin-bind'),
  deviceResolve: (p) => ipcRenderer.invoke('aqara:device-resolve', p),
  twinState: (ids) => ipcRenderer.invoke('aqara:twin-state', ids),
  twinSet: (p) => ipcRenderer.invoke('aqara:twin-set', p),
  saveArtifact: (rel) => ipcRenderer.invoke('aqara:artifact-save', rel),
  revealLibrary: () => ipcRenderer.invoke('aqara:reveal-library'),
  deleteLibraryItem: (rel, confirm) => ipcRenderer.invoke('aqara:delete-library-item', { rel, confirm }),
  libraryToChat: (rels) => ipcRenderer.invoke('aqara:library-to-chat', rels),
  librarySearch: (q) => ipcRenderer.invoke('aqara:library-search', q),
  libraryReindex: () => ipcRenderer.invoke('aqara:library-reindex'),
  librarySemanticSearch: (q) => ipcRenderer.invoke('aqara:library-semantic-search', q),
  libraryVecIndex: () => ipcRenderer.invoke('aqara:library-vec-index'),
  // 项目上下文总线
  getContext: (name) => ipcRenderer.invoke('aqara:get-context', name),
  // 凭据中心（加密）+ 适配层
  credStatus: () => ipcRenderer.invoke('aqara:cred-status'),
  saveCredentials: (c) => ipcRenderer.invoke('aqara:save-credentials', c),
  clearCredentials: (confirm) => ipcRenderer.invoke('aqara:clear-credentials', { confirm }),
  adapterCall: (method, params) => ipcRenderer.invoke('aqara:adapter-call', method, params),
  // Blender 连接器
  blenderStatus: () => ipcRenderer.invoke('aqara:blender-status'),
  blenderInstall: () => ipcRenderer.invoke('aqara:blender-install'),
  blenderOpen: () => ipcRenderer.invoke('aqara:blender-open'),
  // Studio（本地直连）
  // 场景（单个场景的卡片 / 校验 / 预览 / 下发 / 执行）
  sceneCard: () => ipcRenderer.invoke('aqara:scene-card'),
  sceneValidate: (p) => ipcRenderer.invoke('aqara:scene-validate', p),
  sceneResolve: (p) => ipcRenderer.invoke('aqara:scene-resolve', p),
  scenePreview: (p) => ipcRenderer.invoke('aqara:scene-preview', p),
  scenePreviewOff: () => ipcRenderer.invoke('aqara:scene-preview-off'),
  sceneDeploy: (p) => ipcRenderer.invoke('aqara:scene-deploy', p),
  sceneExecute: (p) => ipcRenderer.invoke('aqara:scene-execute', p),
  studioStatus: () => ipcRenderer.invoke('aqara:studio-status'),
  studioConnect: (c) => ipcRenderer.invoke('aqara:studio-connect', c),
  studioControl: (p) => ipcRenderer.invoke('aqara:studio-control', p),
  studioToggle: (p) => ipcRenderer.invoke('aqara:studio-toggle', p),
  studioDeployPlan: () => ipcRenderer.invoke('aqara:studio-deploy-plan'),
  studioDeploy: (p) => ipcRenderer.invoke('aqara:studio-deploy', p),
  studioPull: (kind) => ipcRenderer.invoke('aqara:studio-pull', kind),
  studioDelete: (p) => ipcRenderer.invoke('aqara:studio-delete', p),
  // 图谱 / 模型
  importOntology: () => ipcRenderer.invoke('aqara:import-ontology'),
  parseOntology: (names) => ipcRenderer.invoke('aqara:parse-ontology', names),
  loadOntology: () => ipcRenderer.invoke('aqara:load-ontology'),
  saveGraph: (name, graph) => ipcRenderer.invoke('aqara:save-graph', name, graph),
  // 数字孪生：生成的模型
  listGenerated: () => ipcRenderer.invoke('aqara:list-generated'),
  loadGenerated: (name) => ipcRenderer.invoke('aqara:load-generated', name),
  // 扫码上传（临时 HTTP + 二维码）
  qrStart: () => ipcRenderer.invoke('aqara:qr-start'),
  qrStop: () => ipcRenderer.invoke('aqara:qr-stop'),
  onLibraryUploaded: (cb) => { ipcRenderer.on('aqara:library-uploaded', (_e, d) => { try { cb(d); } catch (_) {} }); },
  // 预览区模式：normal(并排) / max(放大填充) / hidden(收起为窄条)
  setPanelMode: (m) => ipcRenderer.send('aqara:set-panel-mode', String(m || '')),
  onPanelMode: (cb) => { ipcRenderer.on('aqara:panel-mode', (_e, m) => { try { cb(m); } catch (_) {} }); },
});