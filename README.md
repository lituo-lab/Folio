# Folio

**File-First 自托管协同 Wiki** — 文档直接以开放文件落盘在服务器本地磁盘，兼顾 Git 友好性与现代富文本多人实时协同。

[核心能力](#核心能力) · [快速开始](#快速开始) · [CLI 工具](#cli-工具) · [配置参考](#配置参考) · [部署与运维](#部署与运维) · [架构文档](./docs/architecture.md)

---

## 为什么是 Folio

大多数开源 Wiki 把内容锁在黑盒数据库里，迁移与 AI 检索成本极高。Folio 采用 **File-First** 架构：

- **可读目录即存储**：每篇文档对应独立文件夹——`doc.json`（无损权威源）、`doc.md`（同步生成的标准 Markdown）、`meta.json`、`comments.json` 与 `assets/`，任何编辑器、Git 或 AI Agent 均可直读直写。
- **单进程零外置数据库**：仅需 Node.js 22+ 与 `git`，内置 `node:sqlite` FTS5 索引与权限管理，1 核 1GB 服务器即可稳定服务团队。

---

## 核心能力

- **工程向富文本编辑器**：基于 Tiptap v2，支持 `/` 斜杠命令、`[[` 双链引用、KaTeX 行内/块级公式、并排多图与裁剪、DrawIO 原地编辑、悬浮脚注、代码块、列宽可调表格与流式视频/附件预览。
- **多人协同与讨论**：内置 Yjs + WebSocket 实时协作、光标定位、浏览态划词评论与问答采纳、SQLite FTS5 全文检索与 Git 历史版本并排 Diff 回滚。
- **空间主页与树形知识库**：`/:username` 个性化空间主页与置顶精选；智能权限目录树（隐去无权父节点并自动提升可见子文档）；收藏与最近访问跨端同步。
- **精细权限与申请闭环**：4 级角色（`admin` / `editor` / `commenter` / `viewer`）+ 4 档可见范围（私密 / 团队只读 / 团队可编辑 / 公开）；支持子文档权限级联、无权页面在线「申请访问 → 一键审批」、以及带密码/过期时间的外部分享链接。
- **离线防丢与命令行工具**：IndexedDB 离线草稿与 `revision` 冲突防护；配套 `folio-cli` 支持命令行读写 Markdown、插入图片与 DrawIO。

---

## 快速开始

环境要求：**Node.js `>= 22`** · **pnpm `>= 9`** · **git**

```bash
# 1. 安装依赖并构建
pnpm install && pnpm build

# 2. 本地开发启动（前端 http://127.0.0.1:4311 / 后端 4310）
./start.sh
```

**单进程生产启动（局域网共享）：**

```bash
FOLIO_HOST=0.0.0.0 FOLIO_PORT=4310 pnpm start
```

**Docker Compose：**

```bash
docker compose up -d --build
```

> 默认管理员账号 `admin`、初始密码 `1`、团队邀请码 `FOLIO-TEAM`。首次登录后建议立即在账号设置中修改密码与邀请码。

---

## CLI 工具

内置 `scripts/folio-cli.mjs`，适合脚本自动化与 AI / MCP 读写文档：

```bash
export FOLIO_URL=http://127.0.0.1:4310 FOLIO_USER=admin FOLIO_PASSWORD=1

node scripts/folio-cli.mjs list
node scripts/folio-cli.mjs get 1001 --md --out ./doc.md
node scripts/folio-cli.mjs create --title "设计方案" --md ./draft.md
node scripts/folio-cli.mjs update 1001 --md ./doc.md --title "设计方案 v2"
node scripts/folio-cli.mjs insert-image 1001 ./arch.png --width 640 --caption "系统架构"
node scripts/folio-cli.mjs insert-drawio 1001 ./flow.drawio --title "核心流程"
```

---

## 远程 MCP

部署者设置 `FOLIO_MCP_ORIGIN` 为 Folio 的公开 HTTPS 源地址，例如 `https://folio.example.com`。HTTPS 部署同时设置 `FOLIO_COOKIE_SECURE=true`。反向代理保留原始 `Host`，并将 `/mcp`、`/mcp/*` 和 `/.well-known/*` 转发给 Folio。Docker Compose 可从部署环境或 `.env` 读取这两项配置。

在反向代理后运行时，通过 `FOLIO_TRUST_PROXY` 配置 Folio 实际连接到的可信代理 IP 或 CIDR，例如代理与 Folio 都直接运行在同一台主机时可填 `127.0.0.1`。代理应正确设置 `X-Forwarded-For`，这样 Folio 才能按客户端 IP 限流。首次注册的 MCP 客户端需在 2 小时内完成授权码兑换，之后注册有效期延长至 90 天。

成员在支持 Streamable HTTP、OAuth 和动态客户端注册的 Agent 中添加 `https://folio.example.com/mcp`，接着在浏览器登录自己的 Folio 账号并授权。可使用 `folio_search_docs`、`folio_list_docs` 和 `folio_get_doc`。文档权限沿用网页端设置。成员可打开同域的 `/mcp/authorizations` 撤销授权。

访问令牌默认有效 14 天（可通过 `FOLIO_MCP_TOKEN_DAYS` 配置），并随签发它的网页会话失效。到期后从 Agent 重新连接并授权。关闭服务只需清空 `FOLIO_MCP_ORIGIN` 后重启。详见 [远程 MCP 设计](./docs/folio-mcp-design.md)。

## 配置参考

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `FOLIO_WORKSPACE` | `./workspace` | 文档与数据库持久化根目录 |
| `FOLIO_ADMIN_USER` / `FOLIO_ADMIN_NAME` | `admin` | 初始管理员用户名与显示名 |
| `FOLIO_DEFAULT_PASSWORD` | `1` | 初始登录密码 |
| `FOLIO_INVITE_CODE` | `FOLIO-TEAM` | 团队自助注册邀请码 |
| `FOLIO_COOKIE_SECURE` | `false` | 经反向代理走 HTTPS 时设为 `true` |
| `FOLIO_TRUST_PROXY` | 空 | 逗号分隔的可信反向代理 IP 或 CIDR。留空时按直接连接的 IP 限流 |
| `FOLIO_MCP_ORIGIN` | 空 | 启用远程只读 MCP 的公开 HTTPS 源地址。本地开发可使用回环 HTTP |
| `FOLIO_MCP_TOKEN_DAYS` | `14` | 远程 MCP 访问令牌有效期（天，1–365，受网页会话有效期约束） |
| `FOLIO_CORS_ORIGINS` | 同源 | 跨域白名单（逗号分隔 Origin） |
| `FOLIO_SESSION_DAYS` | `14` | 登录态会话有效期（天） |
| `FOLIO_MAX_WORKSPACE_GB` | 不限 | 工作区附件磁盘配额上限（GB） |
| `VITE_DRAWIO_URL` | 官方在线地址 | 构建前指定自托管 DrawIO 地址（离线环境用） |

---

## 部署与运维

**一键同步部署：**

```bash
FOLIO_SERVER_HOST=<user>@<host> FOLIO_REMOTE_DIR=/opt/folio ./scripts/deploy.sh
```

**热备份、恢复与清理：**

```bash
./scripts/backup-workspace.sh                                         # 刷盘并生成一致性快照（默认保留 14 天）
./scripts/restore-workspace.sh ./backups/folio-workspace-*.tar.gz ./workspace
pnpm cleanup:assets                                                   # 预览 30 天孤儿大附件（--apply 执行清理）
```

> 公网生产环境建议：使用 Caddy / Nginx 反代至 `127.0.0.1:4310` 并开启 `FOLIO_COOKIE_SECURE=true`，设置 `NODE_OPTIONS=--max-old-space-size=256` 配合 Swap，并修改默认密码与邀请码。

**开发与测试门禁：**

```bash
pnpm typecheck && pnpm build
pnpm test:unit    # 核心单元测试
pnpm test:all     # 全模块 M1–M7 验收与端到端可靠性门禁
```

---

## 目录结构

```text
Folio/
├── apps/
│   ├── server/       # Fastify 后端、File-First 存储、Yjs 协同房间、Git 历史与 SQLite 鉴权/检索
│   └── web/          # React 19 + Vite + Tiptap v2 编辑器与空间工作台
├── packages/
│   └── shared/       # 共享类型与 ProseMirror JSON -> Markdown 序列化器
├── scripts/          # folio-cli、备份恢复、部署与 M1–M7 / E2E 测试套件
├── docs/             # architecture.md 与 M1–M7 模块规格说明
├── start.sh
└── docker-compose.yml
```

## License

[MIT License](https://opensource.org/licenses/MIT)
