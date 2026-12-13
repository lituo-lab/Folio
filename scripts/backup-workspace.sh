#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
WORKSPACE_DIR="${FOLIO_WORKSPACE:-$PROJECT_DIR/workspace}"
BACKUP_DIR="${FOLIO_BACKUP_DIR:-$PROJECT_DIR/backups}"
RETENTION_DAYS="${FOLIO_BACKUP_RETENTION_DAYS:-14}"
SERVER_URL="${FOLIO_SERVER_URL:-http://127.0.0.1:${FOLIO_PORT:-4310}}"
BACKUP_TOKEN="${FOLIO_BACKUP_TOKEN:-}"
if [ -z "$BACKUP_TOKEN" ] && [ -f "$WORKSPACE_DIR/.backup-token" ]; then
  BACKUP_TOKEN="$(tr -d '\r\n' < "$WORKSPACE_DIR/.backup-token")"
fi

if [ ! -d "$WORKSPACE_DIR" ]; then
  echo "Workspace directory not found: $WORKSPACE_DIR" >&2
  exit 1
fi

# Flush live Yjs rooms, trailing Git queue, and SQLite WAL before snapshotting
node -e '
  const url = `${process.argv[1].replace(/\/$/, "")}/api/admin/flush`;
  const token = process.argv[2];
  const headers = token ? { "x-folio-backup-token": token } : {};
  fetch(url, { method: "POST", headers, signal: AbortSignal.timeout(8000) })
    .then(async (res) => {
      if (res.ok) {
        const data = await res.json();
        console.log("Pre-backup flush OK:", data.flushedAt);
      }
    })
    .catch(() => {
      // Server may be offline during cold backup; continue with filesystem snapshot
    });
' "$SERVER_URL" "$BACKUP_TOKEN"

mkdir -p "$BACKUP_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
ARCHIVE_PATH="$BACKUP_DIR/folio-workspace-$STAMP.tar.gz"
STAGE_DIR="$(mktemp -d)"
cleanup() {
  node -e 'const fs=require("node:fs"); fs.rmSync(process.argv[1], { recursive: true, force: true });' "$STAGE_DIR"
}
trap cleanup EXIT

# Consistent SQLite snapshot using VACUUM INTO (works cleanly alongside WAL mode)
if [ -f "$WORKSPACE_DIR/folio.db" ]; then
  node -e '
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(process.argv[1], { readOnly: true });
    const dest = process.argv[2].replace(/'\''/g, "'\'''\''");
    db.exec(`VACUUM INTO '\''${dest}'\''`);
    db.close();
  ' "$WORKSPACE_DIR/folio.db" "$STAGE_DIR/folio.db"
fi

tar \
  --exclude="folio.db" \
  --exclude="folio.db-wal" \
  --exclude="folio.db-shm" \
  --exclude=".backup-token" \
  --exclude=".DS_Store" \
  -cf "$STAGE_DIR/workspace.tar" \
  -C "$WORKSPACE_DIR" .

mkdir -p "$STAGE_DIR/pack"
tar -xf "$STAGE_DIR/workspace.tar" -C "$STAGE_DIR/pack"
if [ -f "$STAGE_DIR/folio.db" ]; then
  cp "$STAGE_DIR/folio.db" "$STAGE_DIR/pack/folio.db"
fi

node -e '
  const fs = require("node:fs");
  const path = require("node:path");
  const packDir = process.argv[1];
  const docsDir = path.join(packDir, "docs");
  const docCount = fs.existsSync(docsDir)
    ? fs.readdirSync(docsDir).filter((n) => n.startsWith("doc_")).length
    : 0;
  fs.writeFileSync(
    path.join(packDir, "backup-manifest.json"),
    JSON.stringify({
      createdAt: new Date().toISOString(),
      docCount,
      hasSqliteDb: fs.existsSync(path.join(packDir, "folio.db")),
      hasGitHistory: fs.existsSync(path.join(packDir, ".git"))
    }, null, 2) + "\n"
  );
' "$STAGE_DIR/pack"

tar -czf "$ARCHIVE_PATH" -C "$STAGE_DIR/pack" .

# Rolling retention cleanup
node -e '
  const fs = require("node:fs");
  const path = require("node:path");
  const dir = process.argv[1];
  const maxAgeMs = Number(process.argv[2]) * 24 * 3600 * 1000;
  const now = Date.now();
  for (const name of fs.readdirSync(dir)) {
    if (!name.startsWith("folio-workspace-") || !name.endsWith(".tar.gz")) continue;
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (now - st.mtimeMs > maxAgeMs) {
      fs.rmSync(full, { force: true });
    }
  }
' "$BACKUP_DIR" "$RETENTION_DAYS"

echo "Backup created: $ARCHIVE_PATH"
