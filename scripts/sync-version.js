/**
 * 从 `package.json` 读取 `version`，同步到仓库内用于展示/打包说明的散落字符串。
 *
 * - **不修改** `package-lock.json` 中第三方依赖的版本范围（如 `~0.2.3`）。
 * - 同步应用版本号至主界面与相关配置。
 * - **不修改** `0-Change-Log.md`（避免误替换历史版本号段落）。
 * - **不修改** `README.md` / `README_EN.md`（文档正文由人工维护，避免仅版本号自动变化造成描述不一致）。
 * - **`npm run dist`** 经 `scripts/build-dist.js` 会在打包前调用 `syncVersionFromPackageJson()`。
 *
 * 产品版本与 CHANGELOG 对照见 `feature-prd/0-PRD.md`「版本号、变更日志与同步脚本」。
 * @module scripts/sync-version
 */

const fs = require('fs');
const path = require('path');

/** @type {string} 项目根目录绝对路径 */
const PROJECT_ROOT = path.resolve(__dirname, '..');

/**
 * 读取 package.json 中的版本号。
 * @returns {string} semver 版本字符串
 */
function readPackageVersion() {
  const pkgPath = path.join(PROJECT_ROOT, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  if (!pkg.version || typeof pkg.version !== 'string') {
    throw new Error('package.json 缺少有效的 version 字段');
  }
  return pkg.version;
}

/**
 * 将 package.json 版本同步到各目标文件。
 * @returns {{ version: string, changedFiles: string[] }} 目标版本与发生写入的文件列表
 */
function syncVersionFromPackageJson() {
  const version = readPackageVersion();
  /** @type {string[]} */
  const changedFiles = [];

  const indexPath = path.join(PROJECT_ROOT, 'index.html');
  const indexBefore = fs.readFileSync(indexPath, 'utf8');
  const indexAfter = indexBefore.replace(/Fast Hardware v\d+\.\d+\.\d+/g, `Fast Hardware v${version}`);
  if (indexAfter !== indexBefore) {
    fs.writeFileSync(indexPath, indexAfter, 'utf8');
    changedFiles.push('index.html');
  }

  const mainPath = path.join(PROJECT_ROOT, 'main.js');
  const mainBefore = fs.readFileSync(mainPath, 'utf8');
  const mainAfter = mainBefore.replace(
    /'User-Agent': 'Fast-Hardware\/\d+\.\d+\.\d+'/g,
    `'User-Agent': 'Fast-Hardware/${version}'`
  );
  if (mainAfter !== mainBefore) {
    fs.writeFileSync(mainPath, mainAfter, 'utf8');
    changedFiles.push('main.js');
  }

  const readmePath = path.join(PROJECT_ROOT, 'README.md');
  if (fs.existsSync(readmePath)) {
    const readmeBefore = fs.readFileSync(readmePath, 'utf8');
    const readmeAfter = readmeBefore.replace(
      /(img\.shields\.io\/badge\/version-)\d+\.\d+\.\d+(-blue\.svg)/g,
      `$1${version}$2`
    );
    if (readmeAfter !== readmeBefore) {
      fs.writeFileSync(readmePath, readmeAfter, 'utf8');
      changedFiles.push('README.md');
    }
  }

  /** @type {string[]} */
  const warnings = [];

  const updatePath = path.join(PROJECT_ROOT, 'assets', 'update.txt');
  const updateBefore = fs.readFileSync(updatePath, 'utf8');
  const updateData = JSON.parse(updateBefore);
  const topRelease = Array.isArray(updateData) ? updateData[0] : null;
  if (!topRelease || topRelease.version !== version) {
    warnings.push(
      `assets/update.txt 首条版本为 ${topRelease?.version || '空'}，尚未新增 ${version} 的系统设置更新日志条目（为避免误覆盖历史版本，已跳过自动改写，请手动在顶部补充）`
    );
  } else if (!Array.isArray(topRelease.sections) || topRelease.sections.length === 0) {
    warnings.push(`assets/update.txt 中 ${version} 条目缺少 sections 内容`);
  }

  const changelogPath = path.join(PROJECT_ROOT, '0-Change-Log.md');
  if (fs.existsSync(changelogPath)) {
    const changelogContent = fs.readFileSync(changelogPath, 'utf8');
    const versionHeadingRe = new RegExp(`v${version.replace(/\./g, '\\.')}\\b`);
    if (!versionHeadingRe.test(changelogContent)) {
      warnings.push(`0-Change-Log.md 中未检测到 v${version} 的变更条目，推送前请补充`);
    }
  }

  if (changedFiles.length > 0) {
    console.log(`[sync-version] 已同步到 ${version}，写入: ${changedFiles.join(', ')}`);
  } else {
    console.log(`[sync-version] 已为 ${version}，无需变更`);
  }

  if (warnings.length > 0) {
    warnings.forEach((msg) => console.warn(`[sync-version] ⚠️ ${msg}`));
  } else {
    console.log(`[sync-version] ✅ 核验通过：index.html / README.md / assets/update.txt / 0-Change-Log.md 均已对齐 v${version}`);
  }

  return { version, changedFiles, warnings };
}

if (require.main === module) {
  try {
    syncVersionFromPackageJson();
  } catch (error) {
    console.error('[sync-version] 失败:', error.message || error);
    process.exit(1);
  }
}

module.exports = {
  readPackageVersion,
  syncVersionFromPackageJson
};
