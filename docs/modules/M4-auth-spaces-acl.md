# M4：账号、空间、目录树与权限

## 1. 产品死规矩（不可违背）
1. **账号安全边界**：禁止登录公共虚拟空间账号（`spaceType === "public"`）；停用成员立即吊销会话并踢断 WebSocket；至少保留一名可用管理员；自助注册强制校验团队邀请码与密码最小长度。
2. **ACL 角色阶梯与可见范围严格生效**：`none < viewer < commenter < editor < admin`——`viewer` 只读、`commenter` 可读可评论不可编辑、`editor` 可读可评论可编辑不可改权限或删文、`admin`/文档所有者可改权限和删文；支持 4 档可见范围（`private` / `workspace-read` 团队内全员只读 / `workspace` 团队可编辑 / `public` 公开只读）及「应用权限到子文档」级联更新。
3. **目录移动零越权零泄漏**：`PATCH /api/docs/:id/move` 返回的目录树必须按当前请求用户做 ACL 过滤（绝不泄漏同空间内其他私密文档标题）；禁止将文档拖入自身或子孙节点；禁止通过伪造 `spaceOwnerId` 跨空间挪动。
4. **空间主页、成员可见空间与子树提升**：个人空间路由 `/:username` 展示空间导读、置顶精选与当前访问者可见文档总览；普通成员空间选择器仅展示公共空间、我的空间、与我共享及**至少有 1 篇自己可见 wiki 的成员空间**；当父文档无权但子文档有权限时，`GET /api/tree` 必须隐去无权父节点并将可见子文档直接提升展示，绝不泄露私密父标题。
5. **删除与回收站权限一致**：删除含子文档的父文档时，校验当前用户对整棵子树均有权限（防误删他人子文档）；普通成员可找回自己空间及自己在公共知识库删除的文档，无法查看/操作他人回收站。
6. **外链分享闭环**：密码分享校验 HMAC 签名 Cookie；过期链接（`expiresAt`）返回 `410` 且资产/评论同步拦截；关闭访客评论时 `POST /api/share/:token/comments` 返回 `403`。
7. **无权申请权限闭环**：访问无权文档返回 `403 ACCESS_DENIED`（严禁泄露标题与正文）；登录成员可提交 `viewer / commenter / editor` 访问申请与理由，文档管理员/所有者可通过 TopBar 待办、新版三标签权限弹窗或空间主页审批。

## 2. 魔鬼测试场景（固化到 `scripts/tests/m4-auth-spaces-acl.mjs`）
- [x] 尝试登录虚拟公共空间账号 `public` → 拒绝（`403`）。
- [x] 完整 ACL 角色矩阵实测：`none / viewer / commenter / editor / admin` 对 `GET / comments / PUT / permissions / DELETE` 的状态码全部精确命中。
- [x] `PATCH /api/docs/:id/move` 移动文档防环报错（`400`），且返回树严格按 `viewerUser` 做 ACL 过滤，绝不泄漏同空间无权私密文档。
- [x] 子树删除授权守卫：父文档下存在无权删除的子文档时返回 `403`，阻断越权误删他人文档。
- [x] 外链分享矩阵：过期链接返回 `410`；关闭访客评论返回 `403`；开启后访客评论返回 `201`。
- [x] 最后一名管理员防停用/降级（`400`）；改密立即吊销旧会话。
- [x] 浏览器真机验证：普通成员目录仅见公共/个人/与我共享，「与我共享」正确展示 ACL 定向共享文档；无权页申请权限 → 铃铛/弹窗审批 → 重新检查直达文档全链路通过。

## 3. 代码边界与本轮架构清理
- `apps/server/src/httpContext.ts`（新抽离）：沉淀会话解析、Cookie 签名、限流桶与文档鉴权公共上下文。
- `apps/server/src/routes/authRoutes.ts`（新抽离）：承接 `/api/auth/*`、`/api/admin/invite-code`、`/api/users/*` 全部账号路由，给 `index.ts` 瘦身。
- `apps/server/src/routes/shareRoutes.ts`（新抽离）：承接 `/api/share/*` 全部外链分享路由。
- `apps/server/src/workspaceStore.ts`：`moveDocument` 透传 `viewerUser` 做权限过滤并忽略越权 `spaceOwnerId`；补齐子树删除权限预检方法 `listSubtreeIdsForDoc`。
