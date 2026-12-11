# Aqara 空间智能桌面端 · 打包与启动排障手册

> 适用：`desktop-shell`（Electron 壳 + 内嵌 DeepSeek Harness）打包成 `.dmg` 分发、以及"启动卡在「正在打开工作台」"类问题的排查。
> 版本基线：commit `efe913b`（feat: 可复现 dmg 打包 + 首次配置向导接线，修复启动卡在 splash；开发/打包 key 隔离）

> 相关文档：[`studio-scene-payload.md`](./studio-scene-payload.md) —— Studio 场景下发的合法载荷形态与自愈机制

---

## 0. 一句话总览

- **一键打包**：`cd desktop-shell && npm run build`（即 `scripts/build-dmg.sh`：暂存源码 → 准备外部资源 → electron-builder 打 dmg）。
- **成品**：`/Users/admin/aqara-stage/out/Aqara空间智能-<版本>-mac.dmg`
- **两条关键设计**：
  1. 打包版**内嵌 harness + 真 node**，同事机器无需装环境，开箱即用；
  2. **开发版与打包版模型 key 隔离**：开发版用 `~/.dsh`（公司 MaaS key），打包版用独立 `userData/.dsh`（内置 DeepSeek 官方新 key），互不覆盖。

---

## 1. 关键路径与事实

| 项 | 值 |
|---|---|
| 桌面端仓库 | `/Users/admin/Documents/Loomy Workspace/Aqara空间智能桌面端-PoC`（远程 `DragonTang-AI/aqaraAgent`） |
| 外壳目录 | `desktop-shell/` |
| Harness 源码 | `/Users/admin/Documents/Loomy Workspace/deepseek-harness`（dsh，`0.1.0-rc.5`） |
| 打包暂存 | `/Users/admin/aqara-stage/{app,resources,out}` |
| 打包配置 | `desktop-shell/electron-builder.yml` |
| afterPack 钩子 | `desktop-shell/scripts/afterPack.js` |
| 打包脚本 | `desktop-shell/scripts/build-dmg.sh` |
| 内置密钥 | 暂存 `resources/deepseek-key.txt`（DeepSeek 官方 key，`sk-...`，**不入 Git**，打包进 App 供开箱即用） |
| 内置 node | 暂存 `resources/node`（真实 node 二进制，约 240MB） |
| 版本/产物名 | `0.1.0` → `Aqara空间智能-0.1.0-mac.dmg` |

> ⚠️ 注意：`electron-builder.yml` 里的暂存路径是**写死的绝对路径**（`/Users/admin/aqara-stage/...`）。换机器或换用户名时，要么改 yml，要么把暂存放在同一位置。脚本里的 `AQARA_STAGE` 只控制脚本自身，**不会**自动改写 yml 的绝对路径。

---

## 2. 构建流程（`scripts/build-dmg.sh`）

三步：
1. **暂存源码**：`rsync desktop-shell/ → /Users/admin/aqara-stage/app/`（排除 `node_modules / secure / projects / *.log / scripts / .current-project`）。
2. **准备外部资源** → `/Users/admin/aqara-stage/resources/`：`harness/`、`node`、`deepseek-key.txt`（存在则复用，不重复拷贝）。
3. **打包**：调用本地 `node_modules/.bin/electron-builder --mac dmg --config electron-builder.yml`。

可用环境变量覆盖：`AQARA_STAGE`、`AQARA_HARNESS_REPO`、`AQARA_NODE_BIN`、`AQARA_BUNDLED_KEY_FILE`、`AQARA_REFRESH_HARNESS=1`（强制重拷 harness，约 1.5G，慢）。

只验证「能起、能显示」，不想等 dmg 压缩时，可用快速的 `--dir` 目标（出 `.app` 不出 dmg）：
```bash
cd desktop-shell
export PATH="/usr/local/bin:$PATH"
./node_modules/.bin/electron-builder --mac dir --config electron-builder.yml
# 产物：/Users/admin/aqara-stage/out/mac-arm64/Aqara 空间智能.app
```

---

## 3. 打包配置要点（`electron-builder.yml`）

- `directories.app = /Users/admin/aqara-stage/app`、`directories.output = /Users/admin/aqara-stage/out`
- `asar: true`，`electronVersion: 45.4.1`，`npmRebuild: false`（外壳只依赖内置 API，无需运行时 npm 依赖）
- **`afterPack: scripts/afterPack.js`** —— 负责把整个 harness（含 pnpm 多层 `node_modules`）复制进 App，并修正软链（见坑 1、坑 2）
- `extraResources`：`node`（真实 node 二进制）、`deepseek-key.txt`（内置密钥）
- `mac.identity: null`（不签名，内部分发够用）；`dmg` 布局为标准"拖入 Applications"

---

## 4. 五个必知坑与修法（核心）

### 坑 1｜harness 的 `node_modules` 打包后丢失 → 引擎启动报 `Cannot find package 'tsx'`
**原因**：electron-builder 处理 `extraResources`/`files` 时**默认忽略任意层级的 `node_modules`**。pnpm 工作区里根目录和每个子包各有一份 `node_modules`，全被跳过。
**修法**：不用 `extraResources` 拷 harness，改用 **`afterPack` 钩子整棵 `fs.cpSync`**（绕过文件过滤）。
**表现**：`Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'tsx' / 'commander' ...`

### 坑 2｜pnpm 子包软链是「绝对路径」→ 换机器必断链
**原因**：pnpm `node_modules` 里大量软链；部分子包软链写成指向**打包前暂存目录**的绝对路径，装到别人机器后目标不存在。
**修法**：`afterPack.js` 在复制后，遍历树，把「指向源树内部的绝对软链」统一改写为**相对软链**（不复制、不膨胀）。
**自检**：`ls -l .../Resources/harness/apps/cli/node_modules/commander` 应显示 `../../../node_modules/.pnpm/...`（相对），而非 `/Users/...`（绝对）。

### 坑 3｜暂存目录放在 `/tmp` → asar 打包拒绝（`denied access to system or unsafe path`）
**原因**：macOS 的 `/tmp` 实际是 `/private/tmp`，且 `/private` 被 electron-builder 视为系统路径，asar 拒绝打包其中文件。
**修法**：暂存目录放到用户目录（本例 `/Users/admin/aqara-stage`），不要用 `/tmp`。

### 坑 4｜Electron / electron-builder 二进制下载超时（国内网络）
**原因**：默认从 GitHub releases 拉取，易超时/被墙。
**修法**：脚本已内置镜像：
```bash
export ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
export ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/"
```

### 坑 5｜本机 `PATH` 里的 `node` 是 Electron 内嵌 node → 打包异常
**原因**：用户环境 `node` 指向 Electron 自带 node，跑 native/打包脚本会出问题。
**修法**：脚本已 `export PATH="/usr/local/bin:$PATH"`，保证用真实 node。

---

## 5. 启动卡在「正在打开工作台」的根因与修复

**现象**：启动画面（splash）一直停在「正在打开工作台…」，工作台不出来。

**根因**：`createWindow` 里启动画面**只在 `dshView.webContents` 的 `did-finish-load` 事件关闭**。当 dsh 页面某个外部资源一直挂着时，`load` 事件迟迟不来 → splash 永远不关。

**修法**（`main.js` 的 `createWindow`）：改成**多事件 + 超时兜底**统一走 `showMainWindow()`：
- `dom-ready`（DOM 就绪即显示，不等所有子资源）
- `did-finish-load`（兜底二）
- `did-fail-load`（主框架加载失败也显示，避免死等）
- `setTimeout(..., 12000)`（最终保底，最多 12s 必显示）

**自验关键字**：日志出现 `[shell] 主窗口已显示（DOM 就绪）`。

---

## 6. 开发版 / 打包版「模型 key 隔离」设计

**需求**：开发版保持公司 MaaS key；给同事的打包版用内置的 DeepSeek 官方新 key，互不影响。

**做法**：
- 打包版启动时 `DSH_HOME` 指向 **`app.getPath('userData')/.dsh`**（与 `~/.dsh` 隔离），并把该值通过环境变量传给子进程 dsh（dsh 读 `$DSH_HOME`）。
- 开发版（未打包）仍用 `~/.dsh`。
- 打包版若存在内置 key → `provisionBundledKey()` 写入「DeepSeek 官方」配置并**跳过首次向导**；没有内置 key 且本机没配过 → 弹首次配置向导。

**核对方法**：
```bash
# 开发版应是公司网关
grep -E 'provider:|model:' ~/.dsh/settings.yaml      # 期望 aqara-maas / deepseek-v4.1-flash
# 打包版应是官方
grep -E 'provider:|model:|baseURL:' "$HOME/Library/Application Support/Aqara 空间智能/.dsh/settings.yaml"
# 期望 deepseek-official / deepseek-flash / https://api.deepseek.com
```

**实测密钥归属**（用于确认内置 key 是哪家）：分别请求两个网关，只看 HTTP 码，不打印密钥：
```bash
curl -s -o /dev/null -w "%{http_code}\n" https://api.deepseek.com/models -H "Authorization: Bearer $KEY"          # 200 = DeepSeek 官方
curl -s -o /dev/null -w "%{http_code}\n" https://tokenhub.tencentmaas.com/v1/models -H "Authorization: Bearer $KEY" # 401 = 不是 MaaS
```

---

## 7. 自验清单（每次打包后跑一遍）

用**临时 `DSH_HOME`** 启动打包好的 App，避免污染本机 `~/.dsh`：
```bash
APP="/Users/admin/aqara-stage/out/mac-arm64/Aqara 空间智能.app/Contents/MacOS/Aqara 空间智能"
export DSH_HOME=/tmp/aqara-dsh-smoke; mkdir -p "$DSH_HOME"
("$APP" > /tmp/aqara-smoke.log 2>&1 &)
sleep 60
grep -nE "已应用内置模型配置|dsh web:|主窗口已显示|ERR_MODULE_NOT_FOUND|Cannot find" /tmp/aqara-smoke.log
pkill -f "aqara-stage/out/mac-arm64/Aqara"
```
通过标准：
- `[shell] 已应用内置模型配置（DeepSeek 官方 ...）`
- `[dsh] dsh web: http://127.0.0.1:<port>`（引擎起来）
- `[shell] 主窗口已显示（DOM 就绪）`（**不卡启动画面**）
- 无 `ERR_MODULE_NOT_FOUND` / `Cannot find package`

「无内置 key 弹向导」分支验证：临时把 App 里的 `Resources/deepseek-key.txt` 移走，用新临时 `DSH_HOME` 启动，日志应出现 `内置 key 文件缺失` 且**不出现** `dsh web:`（阻塞等向导）。验证后还原文件。

---

## 8. 交付形态：dmg 优先，zip 兜底

- **正式**：`.dmg`（双击挂载 → 拖 App 进「应用程序」）。产物名 `Aqara空间智能-<版本>-mac.dmg`。
- **兜底（机器磁盘紧张、dmg 压缩过快超时/卡死时）**：把 `.app` 打成 zip：
  ```bash
  ditto -c -k --sequesterRsrc --keepParent "Aqara 空间智能.app" "Aqara空间智能-0.1.0-app.zip"
  ```
  同事在 Mac 上**双击用「归档实用工具」解压**（能正确还原中文名/权限）→ 拖入「应用程序」即可。
  验证完整性：`unzip -l <zip>` 能读到中央目录结尾（EOCD `50 4b 05 06`）；`ditto` 生成的 zip 用 `unzip` 列中文名可能显示 `?`，但 Finder 解压正常。

---

## 9. 环境相关：dmg 打包"卡死/超时"的真正原因

**症状**：`electron-builder` 卡在 `building target=DMG`，`dmgbuild` 进程 0% CPU 或写入仅 ~1MB/s；`.temp*.dmg` 长到 ~2.7G 后不动。

**排查要点（按顺序）**：
1. **磁盘空间**：`df -h /` —— 本次事故时**磁盘 99% 满、仅剩 7G**，导致 I/O 极慢、压缩卡死。**建议至少留 20–30G**。DMG 压缩需临时镜像（约 2.7G）+ 输出（约 0.6G）。
2. **系统负载 / 残留实例**：`uptime`（本次一度 **load 180**）、`ps aux | grep -i aqara`、`pgrep -fl electron-builder|dmgbuild`。
   反复冒烟测试/多次启动会留下大量 Aqara / dev Electron / dsh / connector 进程互相抢 I/O。清理：
   ```bash
   pkill -f "aqara-stage/out/mac-arm64"; pkill -f "desktop-shell/node_modules/electron"; pkill -f "desktop-shell/connectors"; pkill -f dmgbuild; pkill -f electron-builder
   for v in /Volumes/Aqara*(N); do hdiutil detach "$v" -force; done   # 卸载残留 dmg 挂载
   ```
3. **速度参考**：清理前 ~0.8MB/s（写 2.7G 要 50+ 分钟）；清理后明显回升。低负载 + 充足磁盘时，dmg 正常几分钟内完成。

> 备注：`.temp*.dmg`、残缺 `*.dmg`、`*.blockmap` 都是构建临时/中间物，可安全删除（单文件 `rm -f`）。受"禁止递归删除"约束，删整个暂存目录需人工或用非递归方式。

---

## 10. 提交与协作约定

- 提交前确认无敏感/运行态文件入库：`secure/`、`connectors.json`、`projects/*/library`、`*.log`、`.current-project`、`~/.dsh` 等（见 `.gitignore`）。
- 用户习惯：说「提交固化」时通常**只本地 commit、不 push**；push 需明确再说。
- 提交风格：`feat:` / `fix:` + 一句话中文概述。

---

## 11. 常用命令速查

```bash
# 一键打 dmg
cd "desktop-shell" && npm run build

# 只出 .app 快速验证（跳过 dmg 压缩）
./node_modules/.bin/electron-builder --mac dir --config electron-builder.yml

# 启动开发版
npm start            # 或 ./node_modules/.bin/electron .

# 从已构建 .app 直接压 dmg（跳过复制）
./node_modules/.bin/electron-builder --mac dmg --prepackaged "/Users/admin/aqara-stage/out/mac-arm64/Aqara 空间智能.app" --config electron-builder.yml

# 清理构建临时/残缺物（单文件）
rm -f /Users/admin/aqara-stage/out/.temp*Aqara*.dmg /Users/admin/aqara-stage/out/*.blockmap
```