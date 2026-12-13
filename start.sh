#!/usr/bin/env bash
set -u

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
PNPM_BIN="${PNPM_BIN:-$(command -v pnpm || true)}"

if [ -z "$NODE_BIN" ]; then
  echo "❌ 未检测到 node，请先安装 Node.js (>= 22)"
  exit 1
fi

# Folio 一键启动脚本：自动清理旧进程 → 构建检查 → 启动前后端 → 健康检查

echo "🔄 正在关闭旧 Folio 进程..."

for PORT in 4310 4311 4312; do
  PID=$(lsof -ti tcp:$PORT -sTCP:LISTEN 2>/dev/null)
  if [ -n "$PID" ]; then
    echo "  杀掉端口 $PORT 的进程 (PID: $PID)"
    kill -9 $PID 2>/dev/null
  fi
done

pkill -9 -f "$SCRIPT_DIR.*vite" 2>/dev/null && echo "  已杀掉旧 Vite"
pkill -9 -f "$SCRIPT_DIR/apps/server" 2>/dev/null && echo "  已杀掉旧 server"

sleep 1

REMAINING=$(lsof -ti tcp:4310,tcp:4311 -sTCP:LISTEN 2>/dev/null)
if [ -n "$REMAINING" ]; then
  echo "⚠️  端口仍被占用，PID: $REMAINING，强制清理..."
  kill -9 $REMAINING 2>/dev/null
  sleep 1
fi

if [ ! -f "$SCRIPT_DIR/apps/server/dist/index.js" ]; then
  if [ -z "$PNPM_BIN" ]; then
    echo "❌ 未找到编译产物且缺少 pnpm，请先执行 pnpm install && pnpm build"
    exit 1
  fi
  echo "📦 首次运行正在编译前后端..."
  (cd "$SCRIPT_DIR" && "$PNPM_BIN" build) || exit 1
fi

echo "✅ 旧进程已清理"
echo ""
echo "🚀 正在启动 Folio..."

(
  cd "$SCRIPT_DIR/apps/server" || exit 1
  nohup "$NODE_BIN" dist/index.js > /tmp/folio-server.log 2>&1 < /dev/null &
  echo $! > /tmp/folio-server.pid
)
SERVER_PID=$(cat /tmp/folio-server.pid)
echo "  后端 PID: $SERVER_PID (端口 4310)"

VITE_BIN="$SCRIPT_DIR/apps/web/node_modules/.bin/vite"
(
  cd "$SCRIPT_DIR/apps/web" || exit 1
  if [ -x "$VITE_BIN" ]; then
    nohup "$VITE_BIN" --port 4311 --host 127.0.0.1 > /tmp/folio-web.log 2>&1 < /dev/null &
  elif [ -n "$PNPM_BIN" ]; then
    nohup "$PNPM_BIN" exec vite --port 4311 --host 127.0.0.1 > /tmp/folio-web.log 2>&1 < /dev/null &
  fi
  echo $! > /tmp/folio-web.pid
)
WEB_PID=$(cat /tmp/folio-web.pid)
echo "  前端 PID: $WEB_PID (端口 4311)"

sleep 3

if curl -sf http://127.0.0.1:4311/api/health > /dev/null 2>&1; then
  echo ""
  echo "✅ 启动成功！"
  echo "📱 访问地址: http://127.0.0.1:4311"
  echo "🛑 停止命令: kill \$(cat /tmp/folio-server.pid) \$(cat /tmp/folio-web.pid)"
else
  echo ""
  echo "❌ 启动失败"
  echo "📋 后端日志: /tmp/folio-server.log"
  echo "📋 前端日志: /tmp/folio-web.log"
  echo ""
  echo "--- 后端日志最后10行 ---"
  tail -n 10 /tmp/folio-server.log 2>/dev/null
  echo ""
  echo "--- 前端日志最后10行 ---"
  tail -n 10 /tmp/folio-web.log 2>/dev/null
fi
