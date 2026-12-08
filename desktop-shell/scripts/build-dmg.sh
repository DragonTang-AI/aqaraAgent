#!/usr/bin/env bash
# Aqara 空间智能桌面端 · 一键打出 .dmg（可复现打包）
#
# 设计：
#   1) 先把 desktop-shell 源码暂存到 /tmp/aqara-stage/app（electron-builder 的 app 目录）
#   2) 准备外部资源到 /tmp/aqara-stage/resources（harness / node / 内置密钥）
#   3) electron-builder 以 electron-builder.yml 打 dmg（node/key 已在 yml 的 extraResources 里）
#
# 可用环境变量覆盖：
#   AQARA_STAGE            暂存目录          默认 /tmp/aqara-stage
#   AQARA_HARNESS_REPO     harness 源码目录   默认 ~/Documents/Loomy Workspace/deepseek-harness
#   AQARA_NODE_BIN         真实 node 二进制   默认 /usr/local/bin/node
#   AQARA_BUNDLED_KEY_FILE 内置密钥文件       默认取暂存里已存在的 deepseek-key.txt
#   AQARA_REFRESH_HARNESS=1 强制重新复制 harness（较慢，约 1.5G）
set -euo pipefail

# 本机 PATH 里的 node 可能是 Electron 内嵌 node，打包需用真实 node（见项目约定）
export PATH="/usr/local/bin:$PATH"

# 国内网络：Electron / electron-builder 二进制优先走 npmmirror 镜像（可用环境变量覆盖）
export ELECTRON_MIRROR="${ELECTRON_MIRROR:-https://npmmirror.com/mirrors/electron/}"
export ELECTRON_BUILDER_BINARIES_MIRROR="${ELECTRON_BUILDER_BINARIES_MIRROR:-https://npmmirror.com/mirrors/electron-builder-binaries/}"

HERE="$(cd "$(dirname "$0")/.." && pwd)"            # desktop-shell
STAGE="${AQARA_STAGE:-/Users/admin/aqara-stage}"
APPDIR="$STAGE/app"
RESDIR="$STAGE/resources"

echo "==> 1/3 暂存应用源码 → $APPDIR"
mkdir -p "$APPDIR"
rsync -a --delete \
  --exclude node_modules --exclude secure --exclude projects \
  --exclude '*.log' --exclude '.DS_Store' --exclude scripts --exclude '.current-project' \
  "$HERE/" "$APPDIR/"

echo "==> 2/3 准备外部资源 → $RESDIR"
mkdir -p "$RESDIR"
# harness（dsh 运行时）
if [ ! -d "$RESDIR/harness" ] || [ "${AQARA_REFRESH_HARNESS:-0}" = "1" ]; then
  HARNESS_SRC="${AQARA_HARNESS_REPO:-$HOME/Documents/Loomy Workspace/deepseek-harness}"
  echo "    复制 harness: $HARNESS_SRC"
  rsync -a --delete --exclude .git --exclude website --exclude '**/*.tsbuildinfo' \
    "$HARNESS_SRC/" "$RESDIR/harness/"
fi
# 真实 node（打包版运行时；同事机器免装 node）
if [ ! -x "$RESDIR/node" ]; then
  NODE_SRC="${AQARA_NODE_BIN:-/usr/local/bin/node}"
  cp "$NODE_SRC" "$RESDIR/node" && chmod +x "$RESDIR/node"
  echo "    已放入 node: $NODE_SRC"
fi
# 内置密钥（DeepSeek 官方）——只在暂存目录，不进 Git；随包分发供开箱即用
if [ ! -f "$RESDIR/deepseek-key.txt" ] && [ -f "$RESDIR/maas-key.txt" ]; then
  mv "$RESDIR/maas-key.txt" "$RESDIR/deepseek-key.txt"   # 兼容旧命名
fi
if [ -n "${AQARA_BUNDLED_KEY_FILE:-}" ] && [ -f "$AQARA_BUNDLED_KEY_FILE" ]; then
  cp "$AQARA_BUNDLED_KEY_FILE" "$RESDIR/deepseek-key.txt"
fi
if [ ! -f "$RESDIR/deepseek-key.txt" ]; then
  echo "    ⚠️ 未找到内置密钥 deepseek-key.txt —— 打包版将改为首次启动弹向导（可用 AQARA_BUNDLED_KEY_FILE=... 指定）"
fi

echo "==> 3/3 electron-builder 打 dmg"
cd "$HERE"
if [ -x "$HERE/node_modules/.bin/electron-builder" ]; then
  "$HERE/node_modules/.bin/electron-builder" --mac dmg --config electron-builder.yml
else
  npx --no-install electron-builder --mac dmg --config electron-builder.yml
fi
echo "✅ 完成，产物见 $STAGE/out/"
