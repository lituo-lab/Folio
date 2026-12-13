#!/usr/bin/env bash
# Folio 通用 Linux 服务器（局域网 / 云服务器）一键部署 / 升级脚本
# 用法示例：
#   FOLIO_SERVER_HOST=user@your-server-ip FOLIO_REMOTE_DIR=/opt/folio ./scripts/deploy.sh
# 可选环境变量：
#   FOLIO_PORT=4310
#   FOLIO_SESSION_DAYS=14
#   VITE_DRAWIO_URL="http://your-server-ip:8088/?embed=1&ui=atlas&spin=1&proto=json&lang=zh"

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REMOTE_HOST="${FOLIO_SERVER_HOST:?请设置 FOLIO_SERVER_HOST，例如 user@your-server-ip}"
REMOTE_DIR="${FOLIO_REMOTE_DIR:-/opt/folio}"
REMOTE_PORT="${FOLIO_PORT:-4310}"
SESSION_DAYS="${FOLIO_SESSION_DAYS:-14}"
DRAWIO_URL="${VITE_DRAWIO_URL:-}"

echo "📦 同步代码到 ${REMOTE_HOST}:${REMOTE_DIR}（保留远端 workspace 与 backups 数据目录）..."
rsync -az --delete \
  --exclude 'node_modules' \
  --exclude '.git' \
  --exclude 'workspace' \
  --exclude 'workspace.bak_*' \
  --exclude 'backups' \
  --exclude '*/dist' \
  --exclude '.DS_Store' \
  "${PROJECT_DIR}/" "${REMOTE_HOST}:${REMOTE_DIR}/"

echo "🔨 在远端安装依赖、构建产物并重启单进程生产服务（端口 ${REMOTE_PORT}）..."
ssh "${REMOTE_HOST}" bash -s -- "${REMOTE_DIR}" "${REMOTE_PORT}" "${SESSION_DAYS}" "${DRAWIO_URL}" <<'REMOTE_EOF'
set -euo pipefail
REMOTE_DIR="$1"
REMOTE_PORT="$2"
SESSION_DAYS="$3"
DRAWIO_URL="$4"

export PATH="$HOME/.local/bin:$HOME/.nvm/versions/node/$(ls "$HOME/.nvm/versions/node" 2>/dev/null | tail -n 1)/bin:/usr/local/bin:$PATH"
cd "$REMOTE_DIR"

pnpm install --frozen-lockfile || pnpm install
if [ -n "$DRAWIO_URL" ]; then
  VITE_DRAWIO_URL="$DRAWIO_URL" pnpm build
else
  pnpm build
fi

mkdir -p "$REMOTE_DIR/workspace" "$REMOTE_DIR/backups" "$REMOTE_DIR/logs"

if [ -f "$REMOTE_DIR/folio.pid" ]; then
  OLD_PID="$(cat "$REMOTE_DIR/folio.pid" || true)"
  if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
    kill -TERM "$OLD_PID" || true
    sleep 2
  fi
fi

nohup env \
  FOLIO_HOST="0.0.0.0" \
  FOLIO_PORT="$REMOTE_PORT" \
  FOLIO_WORKSPACE="$REMOTE_DIR/workspace" \
  FOLIO_SESSION_DAYS="$SESSION_DAYS" \
  node "$REMOTE_DIR/apps/server/dist/index.js" \
  > "$REMOTE_DIR/logs/folio-server.log" 2>&1 < /dev/null &
NEW_PID=$!
echo "$NEW_PID" > "$REMOTE_DIR/folio.pid"

for i in $(seq 1 25); do
  if curl -fsS "http://127.0.0.1:${REMOTE_PORT}/api/health" >/dev/null 2>&1; then
    echo "✅ 远端服务启动成功 (PID=${NEW_PID})"
    curl -fsS "http://127.0.0.1:${REMOTE_PORT}/api/health"
    echo ""
    exit 0
  fi
  sleep 0.5
done

echo "❌ 远端服务健康检查失败，最近日志："
tail -n 30 "$REMOTE_DIR/logs/folio-server.log" || true
exit 1
REMOTE_EOF
