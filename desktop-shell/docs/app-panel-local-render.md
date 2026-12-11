# App 面板（H5 看板）· 本地渲染链路

> 适用：桌面端把「App 看板（Home / Devices / Smart）」产物**直接在右栏渲染**，不再上传到远端。
> 变更日期：2026-12-11

---

## 0. 一句话

- **旧流程**：生成 → 打 zip → `upload_h5_cos.py` 上传 `/builder/api/v1/resource/upload` → 拿 `cdn_url` 在网页端渲染。
- **新流程**：生成到 `<项目>/dashboards/<slug>/` → 桌面端自动识别 `preview/index.html` → 右栏「App 面板」直接 iframe 渲染。
- 少一次打包 + 上传 + 拉取，**不依赖外网**，也就不用等 CDN。

---

## 1. 产物契约（Agent 侧）

| 项 | 要求 |
|---|---|
| 输出目录 | `<当前项目>/dashboards/<slug>/`（绝对路径来自项目上下文） |
| 必需内容 | `README.txt`、`manifest.json`、`preview/`、`runtime/` |
| 渲染入口 | `preview/index.html` |
| 入口约束 | **自包含 + 原生 `<script src>`**：不要 ES module、不要 `fetch` 同级 JSON（用 `file://` 加载，会被拦） |
| 禁止 | 打 zip、调 `upload_h5_cos.py`、打印 `ZIP_URL`、正文贴 HTML |

生成命令仍是：

```bash
node "$SKILL/scripts/generate_h5.mjs" --output <项目>/dashboards/<slug> --title <title> --scope studio --with-preview
node "$SKILL/scripts/validate_h5.mjs"      <项目>/dashboards/<slug>/runtime
node "$SKILL/scripts/validate_aqara_style.mjs" <项目>/dashboards/<slug>/runtime
node "$SKILL/scripts/smoke_test_h5.mjs"    <项目>/dashboards/<slug>/runtime
```

三项检查通过即交付；桌面端自己会接管。

---

## 2. 桌面端实现（代码位置用 grep 定位）

| 能力 | 函数 / 通道 | 文件 |
|---|---|---|
| 扫描产物目录 | `findAppPanelDirs()` / `scanAppPanels()` | `main.js`（搜索 `const scanAppPanels`） |
| 登记进项目状态 | `state.appPanel = { name, dir, entry, updatedAt }` | 同上 |
| 解析渲染入口 | `aqara:apppanel-url` | 同上 |
| 切换多个看板 | `aqara:apppanel-select` | 同上 |
| 产物进「文件」页 | `aqara:list-artifacts`（`isApp: true` 条目） | 同上 |
| 右栏渲染 | `buildPanel(panel, 'app')`（`DEFS.app`） | `workspace/index.html` |
| 事件 | `aqara:apppanel-ready` → 自动打开/刷新 | `workspace/preload.js` |

### 扫描规则

- 扫描范围：`<项目>/dashboards/`、`<项目>/library/`、`<项目>/h5/`（各向下 3 层，跳过 `.` 开头目录）
- 命中条件：目录内存在 `preview/index.html`
- 多个产物：取 `preview/index.html` **mtime 最新**者
- 去重：`state.appPanel.dir` 未变化则不重复写（避免每 4 秒写一次 state.json）
- 展示名优先级：`manifest.title` → `manifest.name/appName` → 入口 HTML 的 `<title>` → 目录名

### 渲染方式

- `file://` + iframe（`preview/index.html`），带 `?t=<ts>` 破缓存
- 之所以不用本地 HTTP 服务：预览入口按契约是自包含原生脚本，`file://` 足够且更快

---

## 3. 边界与已修过的坑

| 坑 | 现象 | 处理 |
|---|---|---|
| `library/generated` 不存在 | 「文件」页直接返回空列表，App 条目被漏掉 | 去掉早退，目录缺失时按空数组继续 |
| 切项目 | 已打开的 App 标签仍显示上一个项目的看板 | 切项目分支里重建 App 标签；无产物则显示空态 |
| 产物被替换 | 标签内容不刷新 | 事件 `aqara:apppanel-ready` + `state.appPanel.dir` 变化都触发重建 |
| 路径越界 | `../` 之类的 rel | 解析结果必须落在项目根内，否则 `非法路径` |

---

## 4. 验证清单

```bash
# 1) 扫描 + 登记（用真实项目跑一遍）
#    期望：[app] 检测到 App 面板产物 → dashboards/<slug>
# 2) 解析入口
#    aqara:apppanel-url('dashboards/<slug>') → ok:true + file://.../preview/index.html
# 3) 入口自包含检查
grep -c 'type="module"\|fetch(' <项目>/dashboards/<slug>/preview/index.html   # 期望 0
# 4) 文件页可见
#    aqara:list-artifacts 返回 isApp:true 条目
```

界面上应看到：右栏新增 **App 面板** 标签；生成完成自动切过去；「文件」页里该看板显示为 `APP · 右栏直接渲染`，点「预览」回到 App 标签。

---

## 5. 涉及改动

| 文件 | 改动 |
|---|---|
| `main.js` | 新增 `findAppPanelDirs` / `scanAppPanels`（4s 轮询）/ `aqara:apppanel-url` / `aqara:apppanel-select`；`aqara:list-artifacts` 增加 App 条目并修早退 |
| `workspace/preload.js` | `appPanelUrl` / `appPanelSelect` / `onAppPanelReady` |
| `workspace/index.html` | `DEFS.app`（App 面板标签）+ 渲染分支 + 自动打开/切项目重建 + 文件页 App 卡片 |
| `branding/aqara-persona.yml` | H5 域交付口径：本地目录、禁上传、禁贴 HTML |
| `skills/life-studio-h5-builder-aqarastyle-tabs/SKILL.md` | 顶部新增 Desktop delivery 段，覆盖 upload 流程；4 处 upload 指令改写 |
