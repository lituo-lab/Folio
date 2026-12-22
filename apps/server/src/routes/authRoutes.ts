import type { FastifyInstance } from "fastify";
import { AuthDatabase } from "../authDb.js";
import type { ServerHttpContext } from "../httpContext.js";

export function registerAuthRoutes(app: FastifyInstance, ctx: ServerHttpContext): void {
  const {
    store,
    gitHistory,
    authDb,
    collabHub,
    checkRateLimit,
    extractBearerOrCookie,
    resolveRequestUser,
    setSessionCookie,
    clearSessionCookie
  } = ctx;

  app.get("/api/auth/me", async (request) => {
    const user = await resolveRequestUser(request);
    return { user };
  });

  app.post<{ Body: { username?: string; password?: string } }>(
    "/api/auth/login",
    async (request, reply) => {
      const username = request.body?.username?.trim().toLowerCase() ?? "";
      const password = request.body?.password ?? "";
      if (
        !checkRateLimit(`login-ip:${request.ip}`, 120, 60_000) ||
        !checkRateLimit(`login:${request.ip}:${username || "anon"}`, 20, 60_000)
      ) {
        return reply.code(429).send({ error: "登录尝试过于频繁，请 1 分钟后重试" });
      }
      if (!username || !password) {
        return reply.code(400).send({ error: "请输入用户名和密码" });
      }
      const users = await store.listUsers();
      const user = users.find(
        (u) => u.username.toLowerCase() === username || u.id.toLowerCase() === username
      );
      if (!user) {
        return reply.code(401).send({ error: "用户名或密码错误" });
      }
      if (user.spaceType === "public") {
        return reply.code(403).send({ error: "公共空间为虚拟协作空间，不能直接作为账号登录" });
      }
      if (user.disabled) {
        return reply.code(403).send({ error: "该账号已被管理员禁用" });
      }
      const check = authDb.verifyUserPassword(user.id, password);
      if (!check.ok) {
        return reply.code(401).send({ error: "用户名或密码错误" });
      }
      const session = authDb.createSession(user.id);
      setSessionCookie(reply, session.token);
      return {
        user: { ...user, mustChangePassword: check.mustChangePassword },
        token: session.token
      };
    }
  );

  app.post<{
    Body: { username?: string; displayName?: string; password?: string; inviteCode?: string };
  }>("/api/auth/register", async (request, reply) => {
    try {
      if (!checkRateLimit(`register:${request.ip}`, 10, 60_000)) {
        return reply.code(429).send({ error: "注册请求过于频繁，请稍后重试" });
      }
      const inviteCode = request.body?.inviteCode ?? "";
      if (!authDb.verifyInviteCode(inviteCode)) {
        return reply.code(403).send({ error: "团队邀请码不正确" });
      }
      const username = request.body?.username?.trim() ?? "";
      const password = request.body?.password?.trim() ?? "";
      if (password.length < 6) {
        return reply.code(400).send({ error: "密码至少 6 位" });
      }
      const created = await store.createUser({
        username,
        displayName: request.body?.displayName?.trim() || username,
        role: "member",
        spaceType: "personal"
      });
      authDb.setUserPassword(created.id, password, false);
      for (const entry of await store.listAllSearchIndexEntries()) {
        if (entry.spaceOwnerId === created.id) {
          authDb.upsertSearchDoc(entry);
        }
      }
      const session = authDb.createSession(created.id);
      setSessionCookie(reply, session.token);
      void gitHistory.commitSnapshot(
        `feat(user): self-register ${created.username}`,
        created.displayName
      );
      return reply.code(201).send({
        user: { ...created, mustChangePassword: false },
        token: session.token
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : "注册失败";
      const status = msg.includes("已被注册") || msg.includes("已被使用") ? 409 : 400;
      return reply.code(status).send({
        error: msg
      });
    }
  });

  app.get("/api/admin/invite-code", async (request, reply) => {
    const actor = await resolveRequestUser(request);
    if (!actor) {
      return reply.code(401).send({ error: "请先登录" });
    }
    if (actor.role !== "admin") {
      return reply.code(403).send({ error: "仅管理员可查看团队邀请码" });
    }
    return { inviteCode: authDb.getInviteCode() };
  });

  app.put<{ Body: { inviteCode?: string } }>("/api/admin/invite-code", async (request, reply) => {
    const actor = await resolveRequestUser(request);
    if (!actor) {
      return reply.code(401).send({ error: "请先登录" });
    }
    if (actor.role !== "admin") {
      return reply.code(403).send({ error: "仅管理员可修改团队邀请码" });
    }
    try {
      const next = authDb.setInviteCode(request.body?.inviteCode ?? "");
      return { inviteCode: next };
    } catch (error) {
      return reply.code(400).send({
        error: error instanceof Error ? error.message : "修改邀请码失败"
      });
    }
  });

  app.post("/api/auth/logout", async (request, reply) => {
    const token = extractBearerOrCookie(request);
    authDb.deleteSession(token);
    clearSessionCookie(reply);
    return { ok: true };
  });

  app.post<{ Body: { oldPassword?: string; newPassword?: string } }>(
    "/api/auth/password",
    async (request, reply) => {
      const user = await resolveRequestUser(request);
      if (!user) {
        return reply.code(401).send({ error: "请先登录" });
      }
      const oldPassword = request.body?.oldPassword ?? "";
      const newPassword = request.body?.newPassword?.trim() ?? "";
      if (newPassword.length < 6) {
        return reply.code(400).send({ error: "新密码至少 6 位" });
      }
      const check = authDb.verifyUserPassword(user.id, oldPassword);
      if (!check.ok) {
        return reply.code(400).send({ error: "原密码不正确" });
      }
      authDb.setUserPassword(user.id, newPassword, false);
      authDb.deleteUserSessions(user.id);
      collabHub.disconnectUser(user.id, "Password updated, please reconnect");
      const nextSession = authDb.createSession(user.id);
      setSessionCookie(reply, nextSession.token);
      return { ok: true, user: { ...user, mustChangePassword: false } };
    }
  );

  app.get("/api/users", async (request, reply) => {
    const user = await resolveRequestUser(request);
    if (!user) {
      return reply.code(401).send({ error: "请先登录" });
    }
    const [items, visibleCounts] = await Promise.all([
      store.listUsers(),
      store.getVisibleDocCountsBySpace(user)
    ]);
    return {
      items: items.map((item) => ({
        ...item,
        visibleDocCount: visibleCounts.get(item.id) ?? 0
      }))
    };
  });

  app.post<{
    Body: { username: string; displayName?: string; role?: "admin" | "member"; password?: string };
  }>("/api/users", async (request, reply) => {
    try {
      const actor = await resolveRequestUser(request);
      if (!actor) {
        return reply.code(401).send({ error: "请先登录" });
      }
      if (actor.role !== "admin") {
        return reply.code(403).send({ error: "仅管理员可创建成员账号" });
      }
      const user = await store.createUser(request.body ?? { username: "" });
      const initialPassword =
        request.body?.password?.trim() || process.env.FOLIO_DEFAULT_PASSWORD || "1";
      const mustChange = !request.body?.password?.trim();
      authDb.setUserPassword(user.id, initialPassword, mustChange);
      for (const entry of await store.listAllSearchIndexEntries()) {
        if (entry.spaceOwnerId === user.id) {
          authDb.upsertSearchDoc(entry);
        }
      }
      void gitHistory.commitSnapshot(`feat(user): add ${user.username}`, actor.displayName);
      return reply.code(201).send({ ...user, mustChangePassword: mustChange });
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Failed to create user";
      const status = msg.includes("已被注册") || msg.includes("已被使用") ? 409 : 400;
      return reply.code(status).send({
        error: msg
      });
    }
  });

  app.post<{ Params: { userId: string }; Body: { password?: string } }>(
    "/api/users/:userId/reset-password",
    async (request, reply) => {
      const actor = await resolveRequestUser(request);
      if (!actor) {
        return reply.code(401).send({ error: "请先登录" });
      }
      if (actor.role !== "admin" && actor.id !== request.params.userId) {
        return reply.code(403).send({ error: "无权重置他人密码" });
      }
      const nextPassword =
        request.body?.password?.trim() || process.env.FOLIO_DEFAULT_PASSWORD || "1";
      authDb.setUserPassword(request.params.userId, nextPassword, true);
      authDb.deleteUserSessions(request.params.userId);
      collabHub.disconnectUser(request.params.userId, "Password reset by admin");
      return { ok: true };
    }
  );

  app.patch<{
    Params: { userId: string };
    Body: { displayName?: string; role?: "admin" | "member"; disabled?: boolean };
  }>("/api/users/:userId", async (request, reply) => {
    try {
      const actor = await resolveRequestUser(request);
      if (!actor) {
        return reply.code(401).send({ error: "请先登录" });
      }
      const targetId = request.params.userId;
      const isSelf = actor.id === targetId;
      if (actor.role !== "admin" && !isSelf) {
        return reply.code(403).send({ error: "仅管理员可修改其他成员信息" });
      }
      const patch: { displayName?: string; role?: "admin" | "member"; disabled?: boolean } = {};
      if (request.body?.displayName !== undefined) {
        patch.displayName = request.body.displayName;
      }
      if (actor.role === "admin") {
        if (request.body?.role !== undefined) patch.role = request.body.role;
        if (request.body?.disabled !== undefined) patch.disabled = request.body.disabled;
      }
      const updated = await store.updateUser(targetId, patch);
      if (!updated) {
        return reply.code(404).send({ error: "成员不存在" });
      }
      if (updated.disabled) {
        authDb.deleteUserSessions(updated.id);
        collabHub.disconnectUser(updated.id, "Account disabled");
      } else if (patch.role === "member") {
        const allUsers = await store.listUsers();
        const refreshedTarget = allUsers.find((u) => u.id === updated.id) ?? updated;
        for (const entry of await store.listAllSearchIndexEntries()) {
          if (!collabHub.hasActiveRoom(entry.docId)) continue;
          const rawMeta = await store.readRawMeta(entry.docId);
          if (!rawMeta) continue;
          await collabHub.recheckDocPermissions(entry.docId, (uid) => {
            if (uid !== updated.id) return true;
            return AuthDatabase.hasRole(
              AuthDatabase.resolveEffectiveRole(refreshedTarget, rawMeta),
              "editor"
            );
          });
        }
      }
      return updated;
    } catch (error) {
      const msg = error instanceof Error ? error.message : "更新成员失败";
      const status = msg.includes("已被使用") ? 409 : 400;
      return reply.code(status).send({
        error: msg
      });
    }
  });

  const buildUserListEntries = async (
    actor: import("@folio/shared").UserProfile,
    kind: "favorite" | "recent",
    limit: number
  ) => {
    const rawRows = authDb.listUserDocIds(actor.id, kind, limit);
    const entries: Array<{
      id: string;
      title: string;
      docNumber: number;
      spaceOwnerId: string;
      updatedAt?: string;
    }> = [];
    for (const row of rawRows) {
      const rawMeta = await store.readRawMeta(row.docId);
      if (!rawMeta) {
        authDb.removeUserDocItem(actor.id, kind, row.docId);
        continue;
      }
      const role = AuthDatabase.resolveEffectiveRole(actor, rawMeta);
      if (!AuthDatabase.hasRole(role, "viewer")) {
        continue;
      }
      entries.push({
        id: rawMeta.id,
        title: rawMeta.title,
        docNumber: rawMeta.docNumber,
        spaceOwnerId: rawMeta.spaceOwnerId,
        updatedAt: row.updatedAt
      });
    }
    return entries;
  };

  app.get("/api/me/lists", async (request, reply) => {
    const actor = await resolveRequestUser(request);
    if (!actor) return reply.code(401).send({ error: "请先登录" });
    const [favorites, recents] = await Promise.all([
      buildUserListEntries(actor, "favorite", 50),
      buildUserListEntries(actor, "recent", 20)
    ]);
    return { favorites, recents };
  });

  app.post<{ Params: { docId: string } }>("/api/me/favorites/:docId", async (request, reply) => {
    const actor = await resolveRequestUser(request);
    if (!actor) return reply.code(401).send({ error: "请先登录" });
    const rawMeta = await store.readRawMeta(request.params.docId);
    if (!rawMeta || !AuthDatabase.hasRole(AuthDatabase.resolveEffectiveRole(actor, rawMeta), "viewer")) {
      return reply.code(404).send({ error: "文档不存在或无权限" });
    }
    authDb.upsertUserDocItem(actor.id, "favorite", rawMeta.id);
    return { ok: true, favorites: await buildUserListEntries(actor, "favorite", 50) };
  });

  app.delete<{ Params: { docId: string } }>("/api/me/favorites/:docId", async (request, reply) => {
    const actor = await resolveRequestUser(request);
    if (!actor) return reply.code(401).send({ error: "请先登录" });
    authDb.removeUserDocItem(actor.id, "favorite", request.params.docId);
    return { ok: true, favorites: await buildUserListEntries(actor, "favorite", 50) };
  });

  app.post<{ Params: { docId: string } }>("/api/me/recent/:docId", async (request, reply) => {
    const actor = await resolveRequestUser(request);
    if (!actor) return reply.code(401).send({ error: "请先登录" });
    const rawMeta = await store.readRawMeta(request.params.docId);
    if (!rawMeta || !AuthDatabase.hasRole(AuthDatabase.resolveEffectiveRole(actor, rawMeta), "viewer")) {
      return reply.code(404).send({ error: "文档不存在或无权限" });
    }
    authDb.upsertUserDocItem(actor.id, "recent", rawMeta.id, 24);
    return { ok: true, recents: await buildUserListEntries(actor, "recent", 20) };
  });

  app.delete("/api/me/recent", async (request, reply) => {
    const actor = await resolveRequestUser(request);
    if (!actor) return reply.code(401).send({ error: "请先登录" });
    authDb.clearUserDocList(actor.id, "recent");
    return { ok: true, recents: [] };
  });
}
