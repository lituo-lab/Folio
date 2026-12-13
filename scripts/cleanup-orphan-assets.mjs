#!/usr/bin/env node
/**
 * Folio 管理员维护脚本：清理超过 N 天（默认 30 天）未被引用的大二进制孤儿附件。
 * 默认运行于 --dry-run 预览模式，不会删除任何文件；确认无误后传 --apply 执行删除。
 *
 * 用法：
 *   node scripts/cleanup-orphan-assets.mjs [--workspace ./workspace] [--days 30] [--min-mb 1] [--apply]
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const getFlagValue = (flag, fallback) => {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return fallback;
};

const workspaceDir = path.resolve(getFlagValue("--workspace", process.env.FOLIO_WORKSPACE || "./workspace"));
const maxAgeDays = Math.max(1, Number(getFlagValue("--days", "30")) || 30);
const minSizeBytes = Math.max(0, Math.round((Number(getFlagValue("--min-mb", "1")) || 1) * 1024 * 1024));
const applyMode = args.includes("--apply");

const TEXT_AND_DIAGRAM_EXTS = new Set([
  ".drawio",
  ".svg",
  ".txt",
  ".md",
  ".json",
  ".yaml",
  ".yml",
  ".csv",
  ".c",
  ".h",
  ".cpp",
  ".py",
  ".m",
  ".ts",
  ".js"
]);

function collectReferencedAssetNames(docDir, docId) {
  const referenced = new Set();
  const scanString = (raw) => {
    if (!raw) return;
    const regex = /assets\/([^"'\s)?#\\]+)/g;
    let match;
    while ((match = regex.exec(raw)) !== null) {
      const decoded = decodeURIComponent(match[1]);
      referenced.add(path.basename(decoded));
    }
  };

  for (const fileName of ["doc.json", "doc.md", "comments.json"]) {
    const full = path.join(docDir, fileName);
    if (fs.existsSync(full)) {
      scanString(fs.readFileSync(full, "utf8"));
    }
  }

  // 也扫描最近 maxAgeDays 天内 Git 历史里引用过的附件，避免误删历史版本引用的文件
  if (fs.existsSync(path.join(workspaceDir, ".git"))) {
    try {
      const relDocJson = `docs/${docId}/doc.json`;
      const logOut = execFileSync(
        "git",
        ["log", `--since=${maxAgeDays}.days.ago`, "-p", "--", relDocJson],
        { cwd: workspaceDir, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 }
      );
      scanString(logOut);
    } catch {
      // ignore git log errors on uninitialized repos
    }
  }
  return referenced;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function main() {
  const docsRoot = path.join(workspaceDir, "docs");
  if (!fs.existsSync(docsRoot)) {
    console.log(`[cleanup-orphan-assets] docs 目录不存在：${docsRoot}`);
    return;
  }

  const cutoffMs = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  const docIds = fs.readdirSync(docsRoot).filter((name) => {
    const full = path.join(docsRoot, name);
    return fs.statSync(full).isDirectory();
  });

  const candidates = [];
  let totalScannedFiles = 0;

  for (const docId of docIds) {
    const docDir = path.join(docsRoot, docId);
    const assetsDir = path.join(docDir, "assets");
    if (!fs.existsSync(assetsDir) || !fs.statSync(assetsDir).isDirectory()) {
      continue;
    }
    const referenced = collectReferencedAssetNames(docDir, docId);
    const files = fs.readdirSync(assetsDir);
    for (const fileName of files) {
      const fullPath = path.join(assetsDir, fileName);
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) continue;
      totalScannedFiles += 1;

      const ext = path.extname(fileName).toLowerCase();
      if (TEXT_AND_DIAGRAM_EXTS.has(ext)) continue;
      if (stat.size < minSizeBytes) continue;
      if (stat.mtimeMs > cutoffMs) continue;
      if (referenced.has(fileName)) continue;

      candidates.push({
        docId,
        fileName,
        fullPath,
        size: stat.size,
        mtime: stat.mtime.toISOString()
      });
    }
  }

  const reclaimBytes = candidates.reduce((sum, item) => sum + item.size, 0);
  console.log(
    `[cleanup-orphan-assets] mode=${applyMode ? "APPLY" : "DRY-RUN"} workspace=${workspaceDir} days>=${maxAgeDays} minSize>=${formatBytes(minSizeBytes)}`
  );
  console.log(
    `[cleanup-orphan-assets] scanned=${totalScannedFiles} orphan_candidates=${candidates.length} reclaimable=${formatBytes(reclaimBytes)}`
  );

  for (const item of candidates) {
    console.log(`  - docs/${item.docId}/assets/${item.fileName} (${formatBytes(item.size)}, mtime=${item.mtime})`);
    if (applyMode) {
      fs.rmSync(item.fullPath, { force: true });
    }
  }

  if (!applyMode && candidates.length > 0) {
    console.log("\n提示：当前为 dry-run 预览模式，未删除任何文件；追加 --apply 参数可执行清理。");
  }
}

main();
