#!/usr/bin/env bash
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "Usage: $0 <backup-archive.tar.gz> [target-workspace-dir]" >&2
  exit 1
fi

ARCHIVE_PATH="$1"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
TARGET_DIR="${2:-${FOLIO_WORKSPACE:-$PROJECT_DIR/workspace}}"

if [ ! -f "$ARCHIVE_PATH" ]; then
  echo "Backup archive not found: $ARCHIVE_PATH" >&2
  exit 1
fi

STAGE_DIR="$(mktemp -d)"
cleanup() {
  node -e 'const fs=require("node:fs"); fs.rmSync(process.argv[1], { recursive: true, force: true });' "$STAGE_DIR"
}
trap cleanup EXIT

mkdir -p "$STAGE_DIR/restored"
tar -xzf "$ARCHIVE_PATH" -C "$STAGE_DIR/restored"

# Verify SQLite integrity & document manifest before swapping into target
node -e '
  const fs = require("node:fs");
  const path = require("node:path");
  const { DatabaseSync } = require("node:sqlite");
  const dir = process.argv[1];
  const dbPath = path.join(dir, "folio.db");
  if (fs.existsSync(dbPath)) {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare("PRAGMA integrity_check").get();
    db.close();
    if (!row || row.integrity_check !== "ok") {
      throw new Error("SQLite integrity check failed: " + JSON.stringify(row));
    }
  }
  const manifestPath = path.join(dir, "backup-manifest.json");
  const docsDir = path.join(dir, "docs");
  const actualDocs = fs.existsSync(docsDir)
    ? fs.readdirSync(docsDir).filter((n) => n.startsWith("doc_")).length
    : 0;
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (typeof manifest.docCount === "number" && manifest.docCount !== actualDocs) {
      throw new Error(`Manifest docCount mismatch: expected ${manifest.docCount}, actual ${actualDocs}`);
    }
  }
  console.log(`Restore verification OK: docs=${actualDocs}, sqlite=${fs.existsSync(dbPath) ? "ok" : "none"}`);
' "$STAGE_DIR/restored"

if [ -d "$TARGET_DIR" ] && [ "$(ls -A "$TARGET_DIR" 2>/dev/null || true)" != "" ]; then
  PREV_BACKUP="${TARGET_DIR}.pre-restore.$(date +%Y%m%d-%H%M%S)"
  mv "$TARGET_DIR" "$PREV_BACKUP"
  echo "Existing workspace moved aside to: $PREV_BACKUP"
  node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const target = path.resolve(process.argv[1]);
    const parent = path.dirname(target);
    const prefix = path.basename(target) + ".pre-restore.";
    const oldDirs = fs.readdirSync(parent)
      .filter((name) => name.startsWith(prefix))
      .sort()
      .reverse();
    for (const stale of oldDirs.slice(3)) {
      fs.rmSync(path.join(parent, stale), { recursive: true, force: true });
    }
  ' "$TARGET_DIR"
fi

mkdir -p "$(dirname "$TARGET_DIR")"
mv "$STAGE_DIR/restored" "$TARGET_DIR"
echo "Workspace restored successfully to: $TARGET_DIR"
