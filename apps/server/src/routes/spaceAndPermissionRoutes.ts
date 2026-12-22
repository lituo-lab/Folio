import type { FastifyInstance } from "fastify";
import type {
  PermissionRequestRole,
  ProseMirrorNode,
  SharedDocSummary
} from "@folio/shared";
import { AuthDatabase } from "../authDb.js";
import type { WorkspaceGitHistory } from "../gitHistory.js";
import type { ServerHttpContext } from "../httpContext.js";

export function registerSpaceAndPermissionRoutes(
  app: FastifyInstance,
  ctx: ServerHttpContext,
  gitHistory: WorkspaceGitHistory
): void {
  const { store, authDb, resolveRequestUser, resolveDocId, authorizeDoc } = ctx;

  app.get<{ Params: { userId: string } }>("/api/spaces/:userId/home", async (request, reply) => {
    const user = await resolveRequestUser(request);
    if (!user) {
      return reply.code(401).send({ error: "请先登录" });
    }
    const result = await store.getSpaceHome(request.params.userId.trim(), user);
    if (result.forbidden) {
      return reply.code(403).send({ error: "该空间暂无对你开放的文档" });
    }
    if (!result.payload) {
      return reply.code(404).send({ error: "空间不存在" });
    }
    return result.payload;
  });

  app.put<{
    Params: { userId: string };
    Body: {
      subtitle?: string;
      pinnedDocIds?: string[];
      content?: ProseMirrorNode;
    };
  }>("/api/spaces/:userId/home", async (request, reply) => {
    const user = await resolveRequestUser(request);
    if (!user) {
      return reply.code(401).send({ error: "请先登录" });
    }
    const targetRef = request.params.userId.trim();
    const users = await store.listUsers();
    const owner = users.find((u) => u.id === targetRef || u.username === targetRef);
    if (!owner) {
      return reply.code(404).send({ error: "空间不存在" });
    }
    const canEditHome =
      user.role === "admin" || user.id === owner.id || owner.spaceType === "public";
    if (!canEditHome) {
      return reply.code(403).send({ error: "仅空间所有者或管理员可编辑空间主页" });
    }
    const updated = await store.updateSpaceHome(owner.id, user, request.body ?? {});
    if (!updated) {
      return reply.code(404).send({ error: "空间不存在" });
    }
    void gitHistory.commitSnapshot(
      `home(${owner.username}): update space home`,
      user.displayName,
      [
        `users/${owner.id}/home-meta.json`,
        `users/${owner.id}/home.json`,
        `users/${owner.id}/home.md`
      ]
    );
    return updated;
  });

  app.post<{
    Params: { id: string };
    Body: { requestedRole?: PermissionRequestRole; reason?: string };
  }>("/api/docs/:id/permission-requests", async (request, reply) => {
    const user = await resolveRequestUser(request);
    if (!user) {
      return reply.code(401).send({ error: "请先登录" });
    }
    const resolvedId = await resolveDocId(request.params.id);
    if (!resolvedId) {
      return reply.code(404).send({ error: "文档不存在" });
    }
    const rawMeta = await store.readRawMeta(resolvedId);
    if (!rawMeta) {
      return reply.code(404).send({ error: "文档不存在" });
    }
    const requestedRole: PermissionRequestRole =
      request.body?.requestedRole === "editor" || request.body?.requestedRole === "commenter"
        ? request.body.requestedRole
        : "viewer";
    const currentRole = AuthDatabase.resolveEffectiveRole(user, rawMeta);
    if (AuthDatabase.hasRole(currentRole, requestedRole)) {
      return { alreadyGranted: true, effectiveRole: currentRole };
    }
    const item = authDb.upsertPermissionRequest({
      docId: rawMeta.id,
      docNumber: rawMeta.docNumber,
      spaceOwnerId: rawMeta.spaceOwnerId,
      ownerId: rawMeta.ownerId,
      requesterId: user.id,
      requesterName: user.displayName,
      requestedRole,
      reason: request.body?.reason
    });
    return reply.code(201).send({ request: item });
  });

  app.get("/api/permission-requests", async (request, reply) => {
    const user = await resolveRequestUser(request);
    if (!user) {
      return reply.code(401).send({ error: "请先登录" });
    }
    const [allPending, users] = await Promise.all([
      Promise.resolve(authDb.listAllPendingPermissionRequests(80)),
      store.listUsers()
    ]);
    const userMap = new Map(users.map((u) => [u.id, u]));
    const items = [];
    for (const reqItem of allPending) {
      const rawMeta = await store.readRawMeta(reqItem.docId).catch(() => null);
      if (!rawMeta) continue;
      if (!AuthDatabase.hasRole(AuthDatabase.resolveEffectiveRole(user, rawMeta), "admin")) {
        continue;
      }
      const requester = userMap.get(reqItem.requesterId);
      items.push({
        ...reqItem,
        docTitle: rawMeta.title,
        requesterColor: requester?.color || "#467cf3"
      });
    }
    return { items };
  });

  app.get<{ Querystring: { scope?: string } }>("/api/shares", async (request, reply) => {
    const user = await resolveRequestUser(request);
    if (!user) {
      return reply.code(401).send({ error: "请先登录" });
    }
    const wantAll = user.role === "admin" && request.query?.scope === "all";
    const [entries, users] = await Promise.all([
      Promise.resolve(authDb.listAllShareEntries()),
      store.listUsers()
    ]);
    const userMap = new Map(users.map((u) => [u.id, u]));
    const items: SharedDocSummary[] = [];
    const nowMs = Date.now();
    for (const entry of entries) {
      const rawMeta = await store.readRawMeta(entry.docId).catch(() => null);
      if (!rawMeta || !rawMeta.share?.enabled || !rawMeta.share.token) continue;
      if (!wantAll) {
        if (!AuthDatabase.hasRole(AuthDatabase.resolveEffectiveRole(user, rawMeta), "admin")) {
          continue;
        }
        if (
          user.role === "admin" &&
          rawMeta.ownerId !== user.id &&
          rawMeta.spaceOwnerId !== user.id
        ) {
          continue;
        }
      }
      const spaceUser = userMap.get(rawMeta.spaceOwnerId);
      const ownerUser = userMap.get(rawMeta.ownerId);
      const expiresAt = rawMeta.share.expiresAt || undefined;
      const isExpired = Boolean(expiresAt && Date.parse(expiresAt) < nowMs);
      items.push({
        docId: rawMeta.id,
        docNumber: rawMeta.docNumber,
        title: rawMeta.title,
        spaceOwnerId: rawMeta.spaceOwnerId,
        spaceDisplayName: spaceUser?.displayName || rawMeta.spaceOwnerId,
        ownerId: rawMeta.ownerId,
        ownerDisplayName: ownerUser?.displayName || rawMeta.ownerId,
        token: rawMeta.share.token,
        hasPassword: Boolean(rawMeta.share.passwordHash),
        allowComment: Boolean(rawMeta.share.allowComment),
        expiresAt,
        isExpired,
        updatedAt: rawMeta.updatedAt
      });
    }
    return { items };
  });

  app.get<{ Params: { id: string } }>(
    "/api/docs/:id/permission-requests",
    async (request, reply) => {
      const auth = await authorizeDoc(request, reply, request.params.id, "admin");
      if (!auth) return;
      const [pending, users] = await Promise.all([
        Promise.resolve(authDb.listPendingPermissionRequestsForDoc(auth.docId)),
        store.listUsers()
      ]);
      const userMap = new Map(users.map((u) => [u.id, u]));
      return {
        items: pending.map((item) => ({
          ...item,
          requesterColor: userMap.get(item.requesterId)?.color || "#467cf3"
        }))
      };
    }
  );

  app.post<{
    Params: { requestId: string };
    Body: { action?: "approve" | "reject"; role?: PermissionRequestRole };
  }>("/api/permission-requests/:requestId/resolve", async (request, reply) => {
    const user = await resolveRequestUser(request);
    if (!user) {
      return reply.code(401).send({ error: "请先登录" });
    }
    const reqItem = authDb.getPermissionRequestById(request.params.requestId);
    if (!reqItem) {
      return reply.code(404).send({ error: "权限申请不存在" });
    }
    const rawMeta = await store.readRawMeta(reqItem.docId);
    if (!rawMeta) {
      return reply.code(404).send({ error: "目标文档不存在" });
    }
    if (!AuthDatabase.hasRole(AuthDatabase.resolveEffectiveRole(user, rawMeta), "admin")) {
      return reply.code(403).send({ error: "仅文档所有者或管理员可审批权限申请" });
    }
    const action = request.body?.action === "reject" ? "reject" : "approve";
    if (action === "reject") {
      const resolved = authDb.resolvePermissionRequest(reqItem.id, "rejected", user.id);
      return { ok: true, request: resolved };
    }
    const grantRole: PermissionRequestRole =
      request.body?.role === "editor" ||
      request.body?.role === "commenter" ||
      request.body?.role === "viewer"
        ? request.body.role
        : reqItem.requestedRole;
    const existingAcl = rawMeta.acl ?? [];
    const nextAcl = existingAcl.some((e) => e.principalId === reqItem.requesterId)
      ? existingAcl.map((e) =>
          e.principalId === reqItem.requesterId ? { ...e, role: grantRole } : e
        )
      : [...existingAcl, { principalId: reqItem.requesterId, role: grantRole }];
    const permResult = await store.updatePermissions(rawMeta.id, { acl: nextAcl });
    const resolved = authDb.resolvePermissionRequest(reqItem.id, "approved", user.id);
    void gitHistory.commitSnapshot(
      `perm(#${rawMeta.docNumber}): grant ${grantRole} to ${reqItem.requesterId}`,
      user.displayName,
      [`docs/${rawMeta.id}/meta.json`]
    );
    return { ok: true, request: resolved, meta: permResult?.sanitized };
  });
}
