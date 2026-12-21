# Folio 架构与分阶段设计方案

## 1. 为什么这样设计

Folio 对标飞书文档、语雀、Outline 等现代工程协作 Wiki 的核心写作体验：
1. **原生脚注系统**：正文精简，推导、参数细节、误差分解放在行内角标悬浮预览和文末脚注区。
2. **并排多图与精确像素宽**：同一段落内直接并排多张实验图并拖拽调整像素宽。
3. **原地可编辑 DrawIO**：架构图/流程图直接以矢量内嵌，双击原地修改。
4. **工程内容混排**：列表项内自由嵌套表格、图片、公式、代码块，层级不断裂。
5. **高效的 `/` 斜杠命令与双链**：键盘流插入一切块级/行内元素。
6. **完整协作与权限闭环**：局域网多人实时协同、划词评论与问答、4 级细粒度权限、只读/密码外部分享。

## 2. 工作区磁盘结构（File-First）

```text
workspace/
  users.json                   # 用户账号与空间类型（personal / public）
  registry.json                # 全局递增 Wiki 编号映射（#1001+）
  folio.db                     # 轻量 SQLite（scrypt 密码哈希、会话、邀请码、分享索引、FTS5 检索、收藏与最近访问、权限申请）
  users/<userId>/
    tree.json                  # 各成员 / 公共空间的独立目录树
    home.json / home.md        # 空间主页（/:username）导读文档与 Markdown 镜像
    home-meta.json             # 空间主页简介、置顶文档 pinnedDocIds 与更新时间
  docs/
    <docId>/
      doc.json                 # 权威数据：Tiptap / ProseMirror JSON
      doc.md                   # 每次保存自动导出的可读 Markdown（Git 友好）
      meta.json                # 标题、时间戳、标签、作者、权限与分享元数据
      comments.json            # 划词评论 / 问答线程（锚点 + 回复列表 + 状态）
      assets/                  # 图片、视频、通用文件附件、原始 .drawio XML、导出 SVG
      collab.yjs               # Yjs CRDT 持久化快照
```

为什么采用「`doc.json` 权威 + `doc.md` 镜像」：
- 纯 Markdown 无法无损保留精确图宽、行内多图并排、单元格合并、列宽、脚注绑定 ID、DrawIO 节点状态、划词评论锚点；
- `doc.json` 保证 100% 无损渲染和与未来 Yjs 协同平滑衔接；
- `doc.md` 保证任何时候用 `rg`、Git、Codex 或普通文本编辑器都能直接阅读、搜索和追踪变更。

## 3. 技术栈选型

| 层 | 选型 | 理由 |
|---|---|---|
| 前端框架 | React 19 + TypeScript + Vite | 轻快、生态成熟、适合重交互编辑器 |
| 富文本引擎 | Tiptap v2（基于 ProseMirror） | 与主流现代协作文档同源内核，自定义节点扩展灵活，原生支持 Yjs 协同 |
| 斜杠命令 | 自定义 ProseMirror Suggestion 插件（`/` 触发） | 键盘上下选择、关键词过滤、后续可扩展插件项 |
| 后端服务 | Node.js / TypeScript + Fastify | 轻量、支持静态文件、HTTP Range 视频流、WebSocket 扩展 |
| 多人协同 | Yjs + `y-websocket` (`CollabHub`) | ProseMirror/Tiptap 黄金组合，支持断线自动合并与房间鉴权 |
| 鉴权与权限 | Node 内置 `node:sqlite` + scrypt + 文件系统存文档 | 零外部数据库依赖，文档继续保持开放可读文件，账号与权限由轻数据库管理 |
| 部署形态 | 本地 `./start.sh` / 单进程 Node / Docker Compose | 本机单人跑和团队内网服务器跑同一套代码 |

## 4. 模块划分与「功能 → 代码块」速查地图

### 4.1 后端模块（`apps/server/src/`）

| 功能模块 | 对应文件 | 核心职责 |
|---|---|---|
| 入口与文档/评论/历史/回收站路由 | `index.ts` | Fastify 启动、文档 CRUD、`.zip` 导出、空间主页、权限申请审批、搜索、回收站、Git 历史、`/collab/:docId` 鉴权与早帧缓冲 |
| 鉴权底座与安全中间件 | `httpContext.ts` | Cookie 解析、HMAC-SHA256 分享签名、双层限流、角色鉴权 `authorizeDoc` |
| 账号、成员与个人列表路由 | `routes/authRoutes.ts` | 登录/注册/改密/成员管理 + `/api/me/lists`、`/favorites/:docId`、`/recent/:docId`、`/recents` |
| 匿名外部分享路由 | `routes/shareRoutes.ts` | `/api/share/:token` 只读访问、密码校验与访客评论 |
| 一文一夹存储与评论引擎 | `workspaceStore.ts` + `commentStore.ts` + `storagePrimitives.ts` + `treeUtils.ts` | 文档/空间主页/目录树（含无权父文档子级提升）/回收站/附件流式存储、`revision` 乐观锁、评论存储、`KeyedAsyncLock` 原子写 |
| 实时协同房间 | `collabHub.ts` + `yjsToProsemirror.ts` | Single-flight 建房、服务端首开注入、per-room 串行落盘、15s 心跳、评论变更 WS 广播 |
| 快照、检索库与离线打包 | `gitHistory.ts`、`authDb.ts`、`zipBuilder.ts` | 尾部节流 Git 快照与重命名、SQLite（会话/FTS5/`user_doc_lists`）、零依赖 UTF-8 ZIP 打包 |

### 4.2 前端壳层与编辑器模块（`apps/web/src/`）

| 功能模块 | 对应文件 | 核心职责 |
|---|---|---|
| 全局状态与 API 封装 | `App.tsx`、`api.ts`、`hooks/useDocumentSync.ts`、`draftStore.ts` | 会话与空间切换、URL `?mode=edit` 持久化、串行保存与 409 冲突处理、按 `userId::docId` 隔离的 IndexedDB 离线草稿 |
| 顶栏、格式栏与图标库 | `components/TopBar.tsx`、`EditorToolbar.tsx`、`ToolbarIcons.tsx` | 面包屑/协作者头像滚动定位/权限申请待办铃铛；主格式栏 + 滑出表格子栏 + 统一 18px 纤细线性 SVG 图标 |
| 目录树、主页、大纲与关联区 | `SidebarTree.tsx`、`SpaceHomeView.tsx`、`SidebarContextMenu.tsx`、`DocumentOutlineRail.tsx`、`hooks/useOutlineObserver.ts`、`DocumentRelations.tsx` | 空间主页 `/:username`、可见空间筛选、目录树与拖拽排序、收藏与最近访问、左置悬浮/固定大纲、底部关联文档 |
| 协作弹窗与只读分享页 | `CommentsPanel.tsx`、`HistoryPanel.tsx`、`SnapshotPreviewModal.tsx`、`SearchModal.tsx`、`SharePermissionModal.tsx`、`AccountModal.tsx`、`TrashModal.tsx`、`PublicShareView.tsx` | 评论问答、并排 Diff 预览、全局搜索、权限分享、成员设置、回收站、公开只读分享页 |
| 编辑器容器与只读共享扩展 | `components/FolioEditor.tsx`、`editor/createBaseExtensions.ts`、`editor/editorHelpers.ts` | Tiptap 初始化、Yjs 挂载、拖拽上传、大纲/脚注抽取、分享页复用只读扩展 |
| 上下文交互浮层 | `EditorContextMenu.tsx`、`LinkHoverPopover.tsx`、`SelectionBubble.tsx`、`TableFloatingBar.tsx` | 编辑态右键菜单、超链接预览与重命名、浏览态划词右键、浏览态表格复制/全屏 |
| 富文本块扩展 | `codeBlock.tsx`、`math.tsx`、`tableExtensions.ts`、`inlineImage.tsx`、`videoBlock.tsx`、`fileAttachment.tsx`、`drawioBlock.tsx`、`footnote.tsx`、`calloutAndTags.tsx`、`toggleBlock.tsx`、`docLink.tsx` | 代码块、行内/大号/块级公式、表格列宽锁、图片白栏与裁剪、视频、附件与源码预览、DrawIO、脚注、折叠/提示块、双链 |
| 粘贴、缩进、安全删除与定位 | `markdownPaste.ts`、`richPaste.ts`、`markdownImport.ts`、`mathCopy.ts`、`slashCommand.ts`、`tabIndent.ts`、`subSuperScript.ts`、`blockDeleteGuard.ts`、`inDocSearch.tsx`、`commentHighlights.ts` | Markdown/KaTeX 粘贴、公式转 LaTeX 复制、`/` 命令、`Tab` 缩进、块右侧 1px 闪烁光标与两段式 `Backspace`、零偏移搜索、评论防漂移高亮 |
| 分层样式表 | `styles/01-base-layout.css` ~ `06-responsive-print.css`（`app.css` 入口） | 布局排版 → 块节点 → 顶栏/侧栏/格式栏 → 弹窗/登录 → 浮层/动效 → A4 打印/窄屏适配 |

## 5. 核心 REST / WebSocket 接口

| 方法与路径 | 说明 |
|---|---|
| `GET /api/health` | 健康检查与当前 workspace 路径 |
| `POST /api/auth/login` / `register` / `logout` | 账号登录、团队邀请码注册、登出 |
| `GET /api/tree` | 获取权限过滤后的目录树与文档摘要 |
| `POST /api/docs` | 创建文档（支持指定 `parentId`、`title`） |
| `GET /api/docs/:id` | 读取 `meta.json` + `doc.json` + `doc.md` + `comments` |
| `GET /api/docs/:id/export-zip` | 一键打包导出 Markdown 文档与全部离线附件（`.zip`） |
| `PUT /api/docs/:id` | 保存标题与 `doc.json`，自动更新 `meta.json` 与 `doc.md` |
| `GET/POST/DELETE /api/me/lists` & `/favorites/:docId` & `/recent/:docId` | 账号级星标收藏与最近访问持久化 |
| `GET/PUT /api/spaces/:userId/home` | 读取与更新成员空间主页（`/:username`） |
| `POST /api/admin/flush` | 备份前刷盘接口（管理员会话或 `FOLIO_BACKUP_TOKEN` / `.backup-token` 鉴权） |
| `PATCH /api/docs/:id/permissions` | 配置 4 档可见范围、ACL 协作者角色、子文档级联与只读外部分享 |
| `POST /api/docs/:id/permission-requests` / `GET /api/permission-requests` / `POST .../resolve` | 无权访问文档在线提交权限申请、待办查询与同意/拒绝审批 |
| `GET/POST /api/share/:token` | 匿名只读访问、密码校验与访客评论 |
| `PATCH /api/docs/:id/move` | 调整目录树位置（父节点与排序索引） |
| `DELETE /api/docs/:id` | 删除文档及其子树（先移入 `workspace/.trash/` 防误删） |
| `WS /collab/:docId` | Yjs 实时多人协同同步通道（需具备 `editor` 及以上权限） |

## 6. 权限与评论的底层预留（避免后期推倒重写）

1. **稳定节点 ID（`nodeId`）**：编辑器块级节点逐步支持唯一 `nodeId`，为 Phase 3 的划词评论锚点和增量 CLI 局部写入打底。
2. **`meta.json` 权限字段预留**：
   ```json
   {
     "id": "doc_xxx",
     "title": "文档标题",
     "createdAt": "2026-12-08T14:00:00.000Z",
     "updatedAt": "2026-12-08T14:00:00.000Z",
     "ownerId": "local",
     "visibility": "workspace",
     "acl": [],
     "share": { "enabled": false, "allowComment": false }
   }
   ```
3. **评论线程结构预留（`comments.json`）**：每条评论线程包含 `threadId`、划词锚点（`quote`、`from`、`to`、`nodeId`）、状态（`open` / `resolved`）、以及支持多轮回复和采纳回答的 `messages[]`。
