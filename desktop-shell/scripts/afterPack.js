// electron-builder afterPack 钩子：把内嵌 harness（含 pnpm 多层 node_modules）整棵复制进 App。
// 原因：extraResources 的文件过滤会默认忽略任意层级的 node_modules 目录，
// 而 dsh 运行时必须能从 harness 根及其子包解析依赖（tsx / commander 等），故绕过过滤直接复制。
//
// 关键处理：pnpm 的 node_modules 里大量软链，其中子包软链可能写成「指向源暂存目录的绝对路径」，
// 打包到别的机器/路径会断链。这里把「指向源树内部」的绝对软链统一改写为相对软链（不复制、不膨胀体积）。
const fs = require('fs');
const path = require('path');

const HARNESS_SRC = process.env.AQARA_HARNESS_DIR || '/Users/admin/aqara-stage/resources/harness';

function fixAbsoluteSymlinks(dir, srcRoot, destRoot) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    let st;
    try { st = fs.lstatSync(p); } catch (_) { continue; }
    if (st.isSymbolicLink()) {
      let tgt;
      try { tgt = fs.readlinkSync(p); } catch (_) { continue; }
      if (path.isAbsolute(tgt) && (tgt === srcRoot || tgt.startsWith(srcRoot + path.sep))) {
        const relToRoot = path.relative(srcRoot, tgt);              // 目标相对源树根
        const linkDirRel = path.relative(destRoot, path.dirname(p)); // 链接所在目录相对目标树根
        const newTgt = path.relative(linkDirRel || '.', relToRoot) || '.';
        try { fs.unlinkSync(p); fs.symlinkSync(newTgt, p); } catch (_) {}
      }
    } else if (st.isDirectory()) {
      fixAbsoluteSymlinks(p, srcRoot, destRoot);
    }
  }
}

module.exports = async function afterPack(context) {
  const appName = (context.packager.appInfo && context.packager.appInfo.productFilename) || 'Aqara 空间智能';
  const resources = path.join(context.appOutDir, appName + '.app', 'Contents', 'Resources');
  const dest = path.join(resources, 'harness');

  if (!fs.existsSync(HARNESS_SRC)) {
    console.warn('[afterPack] 未找到 harness 源目录，跳过:', HARNESS_SRC);
    return;
  }
  if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(resources, { recursive: true });
  // dereference:false 先原样复制（保留软链），随后改写绝对软链为相对
  fs.cpSync(HARNESS_SRC, dest, { recursive: true, dereference: false });
  fixAbsoluteSymlinks(dest, HARNESS_SRC, dest);
  console.log('[afterPack] harness 已复制并修正软链 →', dest);
};
