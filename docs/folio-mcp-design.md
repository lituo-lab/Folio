# Folio 通用远程 MCP 设计

状态：设计草案（2026-12-22）

## 首发实现

首版把 Streamable HTTP `/mcp` 挂在 Folio 的 Fastify 进程内。启用 `FOLIO_MCP_ORIGIN` 后，成员可从支持 OAuth 授权码、S256 PKCE 和动态客户端注册的客户端连接，由 Folio 网页确认授权。成员可自行授权客户端，权限范围固定为 `folio:read`。每个请求验证令牌和当前 Folio 用户，再按文档 ACL 筛选结果。令牌仅对签发时的 `/mcp` 地址有效，默认最长有效 14 天（可通过 `FOLIO_MCP_TOKEN_DAYS` 配置），网页会话失效或在 `/mcp/authorizations` 撤销后立即停止接受该令牌。客户端到期时重新授权。

当前工具为 `folio_search_docs`、`folio_list_docs` 和 `folio_get_doc`。读取工具通过 `nextOffset` 分段返回文本。`format=json` 时，`text` 是序列化后的 ProseMirror JSON 片段，需按顺序拼接后解析。分页期间可用返回的 `revision` 检测文档变化。以下各节中的额外工具、传输形式和授权扩展是后续设计。

## 1. 目标

为 Folio 提供一个团队成员可共享使用的远程 MCP 服务。成员从任意兼容 MCP 的 Agent 客户端连接同一个 HTTPS 服务地址，并以自己的 Folio 身份访问文档。搜索结果、文档读取和写入均遵守 Folio 现有权限体系。

核心目标：

- 使用公开 MCP 协议和标准远程 HTTP 传输，不依赖 Codex、Trae 或单一客户端的私有扩展。
- 一个共享服务地址，多名用户独立授权、独立审计和吊销。
- Folio 后端继续作为文档 ACL 的最终裁决者。
- 先提供少量、清晰、稳定的 tools；后续再按真实使用场景扩展 resources/prompts。
- 保留现有 CLI，MCP 与 CLI 共用 Folio API client 和 Markdown/媒体转换逻辑。

非目标：

- 第一阶段不支持匿名 MCP 访问或团队共享管理员凭据。
- 第一阶段不提供删除文档、修改 ACL、管理用户、创建外部分享等高风险能力。
- 不承诺客户端认证体验完全一致；各 Agent 对 OAuth 发现和交互的实现仍可能不同。

## 2. 推荐架构

```text
Agent 客户端（任意兼容 MCP 的产品）
             │ HTTPS / Streamable HTTP / OAuth
             ▼
      Folio MCP 服务（共享部署）
        ├─ MCP 协议与 tools
        ├─ 用户认证 / 授权上下文
        ├─ 请求限流、审计、错误归一化
        └─ Folio API client
             │ 用户委托身份
             ▼
         Folio API / ACL
             │
             ▼
    文档文件、SQLite 与附件
```

传输采用 MCP Streamable HTTP。推荐在现有 Folio 域名下提供 `/mcp`，减少跨域和部署复杂度；MCP 服务可以与 Fastify 主进程同进程挂载，也可以作为独立服务部署在反向代理后。两种部署必须使用同一套授权与用户委托机制。

推荐先同进程挂载：Folio 现有 `ServerHttpContext` 已包含用户解析、文档授权和数据库上下文；同进程实现可直接复用这些能力，避免一开始就引入服务间身份传递。若之后独立部署，必须使用标准、可验证的用户委托凭据或短期内部凭据，不接受由 MCP 传入未经验证的 `userId`。

## 3. 身份与授权

### 3.1 目标体验

1. 成员在 Agent 中输入 Folio MCP URL。
2. 客户端按 MCP OAuth 发现流程找到授权服务。
3. 浏览器跳转到 Folio 登录页；成员使用自己的 Folio 账号登录并授权。
4. 授权服务为该 MCP 客户端签发短期 access token（需要时使用安全的 refresh token 轮换）。
5. MCP 每个请求验证 token，建立请求级用户上下文。
6. MCP 以该成员的委托身份访问 Folio API；API 再按原有 ACL 做最终鉴权。
7. 成员可在 Folio 账号设置里查看并撤销 Agent 授权。

不允许 MCP 把所有成员的请求映射到一个 admin/service 用户，也不允许工具参数中传入 `ownerId` 作为身份来源。

### 3.2 当前缺口与授权实现决策

当前 `/api/auth/login` 返回 Folio session bearer token；数据库存其 SHA-256 哈希，`resolveRequestUser` 以它解析用户。该实现不是 MCP OAuth 授权服务，也没有 client registration、授权码 + PKCE、scope、audience 或 Agent 授权管理页面。

实现前必须定下 OAuth token 到 Folio API 的委托边界，不能把任意 MCP access token 直接转发给 API：MCP access token 应校验 audience，避免 token substitution / confused-deputy 风险。

建议实现路径：

- Folio 成为授权服务，支持 OAuth Authorization Code + PKCE 和客户端元数据发现。
- access token 绑定用户、MCP resource audience、scope、过期时间、授权记录 ID；数据库只存 token 哈希。
- MCP 工具层在验证 token 后取得服务端可信的 `userId`。若 MCP 同进程，可把 user context 传入现有 store/authDb/权限逻辑；若调用现有 HTTP API，则需为 Folio API 增加明确的委托机制（例如 OAuth Token Exchange 或服务端签名的短期内部委托凭据）。不要直接转发 MCP audience token。
- 账号密码变更、账号禁用、用户撤销授权或 token 撤销后，相关授权立即失效。

授权 scopes 初期建议为 `folio:read`、`folio:write`。读取工具需要 `folio:read`；写工具需同时具备 `folio:write` 和 Folio 文档级 `editor` 权限。MCP scope 是上限，文档 ACL 是逐文档最终限制。只读授权时，tools/list 应省略写工具；每次 tools/call 也必须再次检查 scope，不能只依赖列表隐藏。

### 3.3 数据模型草案

在 `authDb.ts` 中新增授权记录与 token 表，字段建议：

```text
mcp_clients(
  client_id, client_name, redirect_uris, created_at, disabled_at
)

mcp_authorizations(
  id, user_id, client_id, scopes, created_at, expires_at,
  revoked_at, last_used_at
)

mcp_tokens(
  token_hash, authorization_id, token_type, expires_at,
  created_at, revoked_at, replaced_by
)
```

明文 token 只在签发时返回，不落盘、不写日志；token 使用高熵随机值，哈希后存储。授权列表 UI 至少展示客户端名称、权限范围、创建/最近使用时间和撤销操作。具体 OAuth 表结构以选用 SDK 的存储接口为准。

## 4. MCP tools

第一阶段工具保持窄而有用。所有返回值做字段筛选和长度上限，避免无意输出大量正文或内部信息。

| 工具 | 输入 | 行为与返回 |
|---|---|---|
| `folio_search_docs` | `query`, `owner?`, `limit?` | 调用 `/api/search`；返回文档编号、标题、摘要、更新时间。只返回当前用户可见结果。 |
| `folio_list_docs` | `owner?` | 调用 `/api/tree`；返回精简目录树（`id`, `docNumber`, `title`, `parentId`, `updatedAt`）。 |
| `folio_get_doc` | `doc_ref`, `format?: markdown\|json` | 默认 Markdown；附带 `id`, `docNumber`, `title`, `revision`, `updatedAt`, `effectiveRole`。JSON 用于需要保留高级块结构的客户端。 |
| `folio_list_users` | 无 | 调用 `/api/users`；仅返回对当前用户可见、并且确有必要的空间标识和显示名。评估隐私需求后再开放。 |
| `folio_get_comments` | `doc_ref` | 读取评论/问答线程，沿用文档 viewer 权限。 |
| `folio_create_doc` | `title`, `markdown`, `owner?`, `parent_id?` | 创建文档；owner 和 parent 均由后端检查可见性与创建权限；本地媒体先上传后回填 URL。 |
| `folio_update_doc` | `doc_ref`, `mode: replace\|append`, `markdown`, `title?`, `base_revision` | `base_revision` 必填；禁止隐式 force。replace 明确全篇替换；append 在读取最新版本后合并追加，并提交 baseRevision。 |
| `folio_insert_image` | `doc_ref`, `source`, `alt?`, `width?`, `caption?` | 接受 MCP 服务允许访问的本地文件或 HTTPS URL；上传后追加图片块。 |
| `folio_insert_drawio` | `doc_ref`, `xml_path`, `title?`, `svg_path?` | 上传 XML/SVG 并插入 DrawIO block。 |
| `folio_add_comment` | `doc_ref`, `quote`, `body`, `kind?` | 需要评论权限；创建评论或问题线程。 |

本地文件路径工具要避免任意文件读取：只允许用户授权的工作目录/资源目录，拒绝 `..` 路径穿越、符号链接越界和特殊文件；远程 URL 上传需校验协议、大小和目标地址，防 SSRF。初版可先只支持客户端本地文件内容通过 MCP 参数/资源提供，或只允许 HTTPS 公网 URL。

默认不提供 `delete`、ACL 管理、账号管理、邀请管理、外链启停、恢复历史版本等操作。以后如需要，应先引入独立高风险 scope 和明确确认机制。

## 5. 工具行为契约

- 文档引用接受 `docNumber` 或内部 `docId`，返回时同时给出两者。
- 搜索与读取不泄漏无权限文档的标题、片段或存在性。对 403 映射成简短 `ACCESS_DENIED`，仅保留 API 已授权返回的申请提示信息。
- 更新请求默认基于读取到的 `revision`；版本过期返回明确冲突并建议重新读取、合并后重试。
- 不使用 CLI 目前 `force: true` 的整篇覆盖默认行为。
- MCP tool 错误使用 `isError: true` 和稳定错误码（`AUTH_REQUIRED`, `ACCESS_DENIED`, `NOT_FOUND`, `REVISION_CONFLICT`, `RATE_LIMITED`, `UPSTREAM_ERROR`）。HTTP 层认证失败按 MCP OAuth 规范返回 401/WWW-Authenticate，而不是伪装成 tool error。
- 任何日志都不得包含密码、Bearer token、Cookie、文档正文或完整附件内容。审计记录用户 ID、client ID、工具名、文档 ID、结果状态和耗时。
- `tools/list` 根据授权 scope 过滤工具；tools/call 必须独立验证用户、scope、文档 ACL 和输入参数。

## 6. 代码结构建议

先抽离现有 CLI 中的通用逻辑，避免复制近 840 行 CLI：

```text
apps/server/src/mcp/
  registerMcp.ts          # Fastify transport/endpoint wiring
  authProvider.ts         # MCP OAuth resource-server integration
  tools.ts                # tool schemas and handlers
  context.ts              # per-request authenticated user context
  errors.ts               # Folio/API error -> MCP error mapping

packages/shared/src/
  mcpTypes.ts             # 如确有跨端共享类型再加入

scripts/lib/
  folio-client.mjs        # CLI 可复用的请求、转换和媒体能力
```

服务端 MCP handler 优先复用现有 `ServerHttpContext`、`authorizeDoc`、`AuthDatabase`、`WorkspaceStore` 和共享 Markdown serializer。CLI client 抽离应是独立改动并保持现有 CLI 行为兼容。不要让服务端 MCP handler shell-out 调用 CLI。

技术选型建议：采用官方 TypeScript MCP SDK 的 Streamable HTTP transport；不要手写 JSON-RPC/MCP 协议，也不在生产部署新增旧式 SSE 传输。OAuth helper 需按 MCP TypeScript SDK 当前版本确认包名和支持能力，锁定兼容版本后实施。

## 7. 部署与运维

- 线上仅暴露 HTTPS，MCP 路径由同源反向代理转发至 Folio 服务。
- 配置可信代理、CORS、Host/DNS rebinding 防护；浏览器客户端来源按需允许，不能开放任意 origin。
- 对 token 签发、工具调用按 user/client/IP 做限流；设置请求体、返回结果和附件大小上限。
- OAuth 发现端点、授权端点、token 端点和 `/mcp` 均纳入健康检查与日志监控。
- refresh token（若启用）采用轮换与重放检测；支持全部授权吊销和单个 client 授权吊销。
- 面向用户发布清楚的客户端连接说明，但不把某个客户端配置写成协议要求。

## 8. 分阶段实现计划

### Phase 0：设计验证

- 确认 Folio OAuth provider 与 MCP SDK 版本/接口。
- 验证至少两个不同 MCP 客户端可发现服务、完成 OAuth、列出工具、调用只读工具。
- 明确 token audience 与 Folio API 委托方式；此项是编码前置决策。

### Phase 1：认证和只读远程 MCP

- Fastify 挂载 Streamable HTTP `/mcp`。
- 实现授权发现、授权码 + PKCE、token 验证和授权撤销。
- 提供 `folio_search_docs`、`folio_list_docs`、`folio_get_doc`、`folio_get_comments`。
- 每个请求绑定唯一用户上下文，过滤工具结果和错误。

### Phase 2：受控写入

- 加入 create/update/comment/image/DrawIO 工具。
- `folio:write` 与文档 editor ACL 双重校验。
- `base_revision` 必填；补齐 append/replace 冲突语义和媒体路径安全检查。
- 账号设置中加入 MCP 授权管理和撤销 UI。

### Phase 3：增强能力

- 根据用户反馈加入资源 URI（例如 `folio://doc/1008`）、历史读取和只读 diff。
- 评估 prompts、批量操作和其他附件能力。
- 独立 MCP 服务部署仅在有明确扩展/隔离需求时考虑。

## 9. 验收标准

- 至少两个实现不同的兼容 MCP 客户端，使用同一 HTTPS URL 完成授权与工具调用。
- 两个 Folio 用户连接后，不能互相读取超出各自 ACL 的文档；测试 private/workspace/public 与协作者角色。
- 用户撤销授权、禁用账号或 token 过期后，后续请求失败；不需要 MCP 进程重启。
- 没有 `folio:write` 时 tools/list 不出现写工具；伪造 tools/call 也被拒绝。
- 文档 revision 不匹配时返回 `REVISION_CONFLICT`，内容不被静默覆盖。
- stdout/HTTP 响应符合 MCP 协议；日志无凭据和正文泄漏。
- 现有网页端、CLI、协作编辑流程不因 MCP 改动而退化。

## 10. 实施前未决项

1. OAuth 发现和令牌签发由 Folio 内置还是外部 IdP 承担。优先 Folio 内置以复用账号，但需评估 OAuth 实现维护成本。
2. MCP token 到 Folio API 的委托方式：同进程可信上下文、Token Exchange，或短期内部委托 token。必须先选定并验证 audience 设计。
3. 是否首发支持 refresh token。若多个客户端要求长期连接，建议支持轮换；否则可先采用短期访问 token + 重新授权。
4. `folio_list_users` 的隐私暴露范围；可推迟到 Phase 2 或仅返回用户有权访问的空间。
5. 本地图片/DrawIO 上传的客户端跨平台文件处理契约。
