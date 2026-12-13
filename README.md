# Folio — File-First 自托管协同 Wiki

Folio 是一套面向工程团队与个人知识沉淀的 **File-First（文件优先）自托管富文本协同 Wiki 系统**。所有文档均以可读文件夹形式直接落盘在自托管服务器本地磁盘（无损 ProseMirror JSON + 自动同步 Markdown + 本地附件目录 + Git 历史快照），不绑定黑盒数据库；同时内置多用户实时协同、划词评论问答、4 级细粒度权限与外部分享能力，支持一键本机启动、Docker 运行或部署到自建服务器。

---

## 核心特性

- **服务器文件即数据库**：一文一夹（`doc.json` 无损源 + 自动同步 `doc.md` + `meta.json` + `comments.json` + `assets/`），支持任意外部编辑器、全文搜索和 AI/CLI 工具直读直写。
- **现代富文本写作体验**：
  - 顶部居中纯白紧凑格式条（统一 18px 纤细线性图标、选中表格平滑展开第二行表格专属工具栏）+ 极简单列「+ 插入」菜单，一键插入图片、表格（6×6 网格选行列）、代码块、DrawIO 流程图、LaTeX 公式、悬浮脚注、视频、文件附件、高亮提示块、折叠块与状态标签。
  - 全键盘流操作：标题框 `Enter` 直跳正文、`/` 斜杠命令、`[[` 文档双链引用、`Tab` / `Shift+Tab` 智能缩进与多级 `1. → a. → i.` 列表、整篇 Markdown 与 KaTeX 网页富文本粘贴还原、表格/代码块/公式右侧 1px 闪烁光标与两段式安全 `Backspace` 删除。
  - 工程报告刚需：同段落并排多图与单击白栏（裁剪/边框/精确宽/图注）、KaTeX 行内（支持切换大号显示同行并排）/块级无框透明公式（双击编辑、点外部自动保存）、原地可编辑 DrawIO、悬浮/底部联动脚注、HTTP Range 分片视频播放、最大 2GB 流式附件上传与源码文件宽屏全文预览。
- **阅读、协同与讨论闭环**：
  - 浏览 / 编辑模式切换（`⌘/Ctrl+E` 进入、双击 `Esc` 退出，编辑态保留 `?mode=edit` 刷新不掉态），正文左侧悬浮/固定文档大纲、`⌘K` 全局检索、`⌘F` 文档内搜索、`⌘/` 快捷键速查与干净的 A4 打印/导出 PDF。
  - 默认常开 Yjs + WebSocket 局域网多人实时协同与彩色光标（独享编辑零占位，多人在线时右上角展示双方彩色头像），评论更新与标题变更实时同步到所有在线协作者。
  - 浏览态划词右键发起评论/提问，右侧按需抽屉保留「评论 / 历史」双标签页，支持楼中楼回复、采纳回答、标记已解决及上下文防漂移反向定位正文高亮。
  - 左侧目录树支持拖拽调宽、自定义右键菜单与整包 `.zip`（文档 + 全部离线附件）导出；目录下方固定账号级「星标收藏」，落库 `folio.db` 跨设备同步（单击原地切换、`⌘/Ctrl+单击` 或中键新标签页打开）。
- **版本快照与安全隔离**：
  - 文本与矢量配置（`doc.json` / `doc.md` / `.drawio` / `.svg`）自动 Git 快照，支持任意历史版本完整富文本预览、自定义快照标签与一键回滚。
  - 大体积图片/视频/二进制附件自动通过 `.gitignore` 隔离出 Git 历史，磁盘保留原文件。
- **团队生产级稳定性**：
  - **统一权威保存链路**：文档维护单调递增 `revision`，REST 保存串行化并强制校验 `baseRevision`（旧版本返回 `409 Conflict`）；协同模式下由服务端 `CollabHub` 直接将 Yjs 权威状态序列化落盘为 `doc.json`/`doc.md`、更新检索索引并触发 Git 尾部补交（trailing commit），消除双数据源覆盖风险。
  - **离线草稿与故障保护**：前端集成 IndexedDB 本地草稿持久化与离线检测，断网或协同未就绪时的编辑均先落本机并在关页前拦截提醒；重连自动重放、意外关页后重开自动弹出恢复提示。顶栏保存状态清晰区分「协同已同步 / 已同步时间 / 同步中 / 已存本机 / 离线草稿 / 同步失败·重试 / 版本冲突」。
  - **实时权限与安全收紧**：成员停用、角色调整或文档 ACL 变更时立即踢断对应 WebSocket 连接（`4003`）；登录/注册/分享密码/附件上传均内置限流；附件响应加 `X-Content-Type-Options: nosniff`、HTML 强制附件下载、SVG 沙箱隔离及可配置磁盘配额（`FOLIO_MAX_WORKSPACE_GB`）；首次使用默认密码登录自动弹窗提醒修改。
  - 内置 SQLite FTS5 全文检索索引（支持中文子串匹配与权限隔离），毫秒级响应团队检索。
  - 成员生命周期管理（自助改显示名、管理员切换角色、停用/启用账号并即时吊销会话）、侧栏空间分组、目录私密/分享微图标、可点击面包屑路径、上传实时百分比进度、一键导出 `.md` 与移动端窄屏自适应。
- **账号体系、权限与外部分享**：
  - 基于 Node 内置 `node:sqlite` + scrypt 会话鉴权，个人空间新建文档默认私密（`private`），内置全员共享的「公共知识库」空间。
  - 4 级细粒度文档角色（`admin` / `editor` / `commenter` / `viewer`）+ 3 档可见范围（私密 / 工作区可编辑 / 全员只读）。
  - 支持团队邀请码自助注册普通成员（默认 `FOLIO-TEAM`，管理员可在账号弹窗内修改/复制）。
  - 支持生成免登录只读外部分享链接（`/share/<token>`），可选访问密码、过期时间与访客评论开关。

---

## 环境要求

- **Node.js** `>= 22`（必须，后端使用内置 `node:sqlite`）
- **pnpm** `>= 9`（可通过 `corepack enable` 或 `npm i -g pnpm` 安装）
- **git**（用于文档版本历史快照）

---

## 快速开始（本地开发 / 试用）

### 1. 安装依赖并构建

```bash
cd Folio
pnpm install
pnpm build
```

### 2. 一键启动（前后端分离开发模式）

```bash
./start.sh
```

- 前端访问地址：`http://127.0.0.1:4311`
- 后端 API 端口：`4310`

### 3. 单进程生产运行 / 局域网共享

```bash
pnpm build
FOLIO_HOST=0.0.0.0 FOLIO_PORT=4310 pnpm start
```

同局域网同事可直接在浏览器访问 `http://<你的本机IP>:4310`。

### 4. Docker Compose 部署

```bash
docker compose up -d --build
```

数据默认持久化在宿主机 `./workspace` 目录。

---

## 初始账号与默认配置

| 配置项 | 默认值 | 说明 / 环境变量覆盖 |
|---|---|---|
| 管理员账号 | `admin` | 首次启动自动创建；可用 `FOLIO_ADMIN_USER` / `FOLIO_ADMIN_NAME` 自定义 |
| 初始密码 | `1` | 登录后请点左下/顶部账号名修改；可用 `FOLIO_DEFAULT_PASSWORD` 覆盖 |
| 团队邀请码 | `FOLIO-TEAM` | 登录页「邀请码注册」使用；管理员可在账号设置中随时修改；可用 `FOLIO_INVITE_CODE` 覆盖 |
| 数据目录 | `./workspace` | 可用 `FOLIO_WORKSPACE` 指定自定义磁盘目录 |
| HTTPS Cookie | `false` | 经由反向代理走 HTTPS 部署时设为 `FOLIO_COOKIE_SECURE=true` |
| 会话有效期 | `14` 天 | 可用 `FOLIO_SESSION_DAYS` 自定义登录态有效期（天） |
| 跨域白名单 | 同源 | 前后端分离或自定义域名跨域时可用 `FOLIO_CORS_ORIGINS` 配置逗号分隔 Origin |
| 工作区配额 | 不限 | 可设 `FOLIO_MAX_WORKSPACE_GB=20` 限制附件目录总占用上限 |
| 自托管 DrawIO | 在线官方地址 | 内网离线部署时可在构建前设置 `VITE_DRAWIO_URL` 指向自建 DrawIO |
| 备份 Flush 令牌 | 自动生成 `0600` `.backup-token` | 触发 `POST /api/admin/flush` 需管理员会话或 `FOLIO_BACKUP_TOKEN` / `.backup-token` |

---

## 定时热备份与灾备恢复

项目提供 `./scripts/backup-workspace.sh` 与 `./scripts/restore-workspace.sh` 完整闭环：备份前自动请求运行中服务的 `POST /api/admin/flush` 将内存中的 Yjs 房间、Git 队列与 SQLite WAL 全部刷盘，再通过 `VACUUM INTO` 生成一致性快照并写入校验清单（默认 14 天滚动保留）；恢复时自动执行 SQLite `PRAGMA integrity_check` 与文档数核对：

```bash
# 手动执行一次备份
./scripts/backup-workspace.sh

# 从备份包一键恢复（目标目录若非空会自动先移出备份）
./scripts/restore-workspace.sh ./backups/folio-workspace-YYYYMMDD-HHMMSS.tar.gz ./workspace

# 配置每天凌晨 3:00 自动备份（crontab -e）
0 3 * * * /path/to/Folio/scripts/backup-workspace.sh >> /var/log/folio-backup.log 2>&1

# 管理员维护：预览并清理超过 30 天未被引用的大二进制孤儿附件（默认 dry-run）
pnpm cleanup:assets
node scripts/cleanup-orphan-assets.mjs --days 30 --apply
```

---

## 服务器部署建议与安全清单

Folio 为单进程 Node.js 架构（无外部数据库依赖），资源占用较低：
- **个人 / 小团队自用**：`1 核 1GB 内存 + 2GB Swap`（配合 `NODE_OPTIONS=--max-old-space-size=256`）即可稳定单进程运行；建议在性能较好的本机或配合 Swap 构建。
- **20 人左右团队协同**：推荐 `2 核 2GB 内存` 起步、系统盘 `40GB+`（已验证 20 账号并发读写检索与 8 人同文档 80 轮协同零丢失）。

### 一键同步部署（局域网 / 云服务器通用）

使用 `scripts/deploy.sh` 一键完成「源码同步 → 远端构建 → 健康检查」（会保留远端已有工作区与备份数据）：

```bash
FOLIO_SERVER_HOST=<user>@<服务器IP> FOLIO_REMOTE_DIR=/opt/folio \
  ./scripts/deploy.sh
```

### 公网上线安全清单

1. **全站 HTTPS/WSS**：用 Nginx 或 Caddy 反代到 `127.0.0.1:4310` 并启用免费 TLS 证书（WebSocket 自动升级为 `wss://`）；同时设 `FOLIO_COOKIE_SECURE=true`、`FOLIO_CORS_ORIGINS=https://你的域名`（若仅走内网/纯 HTTP 调试则保持 `FOLIO_COOKIE_SECURE=false`）。
2. **修改默认口令**：首次部署务必通过环境变量或登录后修改默认密码（`1`）和团队邀请码（`FOLIO-TEAM`），改用强随机口令。
3. **端口收敛**：安全组/防火墙只放行 `443/80`（及必要的 SSH）；后端监听 `127.0.0.1:4310`，SSH 禁用密码登录并仅用密钥认证。
4. **磁盘配额与备份**：设置 `FOLIO_MAX_WORKSPACE_GB` 限制附件总占用，并配合 `scripts/backup-workspace.sh` 定时热备与异地归档。
5. **健康检查收敛**：`/api/health` 会返回文档/用户计数与目录路径，公网环境建议在反向代理层仅限内网放行。
6. **小内存运行优化**：低内存主机可设置 `NODE_OPTIONS=--max-old-space-size=256`（或 `512`）并配置 `2GB Swap`。
7. **离线 DrawIO（可选）**：内网封闭环境可启用 `docker-compose.yml` 中的 DrawIO 服务，并在构建前设置 `VITE_DRAWIO_URL` 指向自建地址。

---

## 自动化可靠性与恢复门禁

```bash
pnpm typecheck && pnpm build && pnpm test:all
```

`pnpm test:all` 依次运行 `typecheck`、核心单测 `test:unit`、7 个模块专项验收 `test:m1`–`test:m7` 以及 11 项端到端灾备恢复门禁 `test:e2e`（并发首开与 8 人 80 轮协同压测、409 冲突防护、ACL 权限矩阵与 WS 实时踢断、粘贴/公式/表格/打印/媒体/搜索真机回归、离线 IndexedDB 草稿恢复、热备与 `kill -9` 崩溃空目录恢复演练）。

---

## 常用 CLI 工具

项目内置 `scripts/folio-cli.mjs`，支持自动化建文档、传附件、插 DrawIO 与写评论：

```bash
FOLIO_USER=admin FOLIO_PASSWORD=1 node scripts/folio-cli.mjs list
FOLIO_USER=admin FOLIO_PASSWORD=1 node scripts/folio-cli.mjs create --title "设计方案"
FOLIO_USER=admin FOLIO_PASSWORD=1 node scripts/folio-cli.mjs get 1001 --md
```

---

## 目录结构

```text
Folio/
├── apps/
│   ├── server/          # Fastify 后端、本地文件系统存储、Yjs 协同房间、Git 历史与 SQLite 鉴权
│   └── web/             # React + Vite + Tiptap 富文本前端
├── packages/
│   └── shared/          # 前后端共享类型与 ProseMirror JSON -> Markdown 序列化器
├── scripts/
│   ├── backup-workspace.sh # 团队数据一致性热备份与滚动保留脚本
│   ├── restore-workspace.sh # 带完整性校验的一键恢复脚本
│   ├── cleanup-orphan-assets.mjs # 30 天孤儿大二进制附件预览/清理脚本
│   ├── deploy.sh        # 通用 Linux 服务器一键同步部署脚本
│   ├── e2e-reliability.mjs # 自动化可靠性、权限与灾备恢复验收门禁
│   ├── tests/m1-*.mjs   # M1–M7 分模块自动化验收脚本
│   └── folio-cli.mjs    # 命令行读写工具
├── docs/
│   ├── architecture.md  # 架构、磁盘存储与「功能→代码块」速查地图
│   └── modules/         # M1–M7 产品规格卡与魔鬼测试清单
├── start.sh             # 一键启动脚本
├── Dockerfile
├── docker-compose.yml
└── README.md
```

---

## License

本项目基于 [MIT License](https://opensource.org/licenses/MIT) 开源，个人学习与自托管均可自由使用与修改。
