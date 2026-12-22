import { randomBytes } from "node:crypto";
import { chmodSync, createReadStream, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import type {
  DocumentAclEntry,
  DocumentShareConfig,
  DocumentVisibility,
  PermissionRequestRole,
  ProseMirrorNode,
  SharedDocSummary
} from "@folio/shared";
import { AuthDatabase } from "./authDb.js";
import { CollabHub } from "./collabHub.js";
import { WorkspaceGitHistory } from "./gitHistory.js";
import { createServerHttpContext } from "./httpContext.js";
import { registerAuthRoutes } from "./routes/authRoutes.js";
import { registerShareRoutes } from "./routes/shareRoutes.js";
import { RevisionConflictError, WorkspaceStore } from "./workspaceStore.js";
import { buildZipBuffer, type ZipEntryInput } from "./zipBuilder.js";
import { serializeDocToMarkdown } from "@folio/shared";
import { readdir, readFile } from "node:fs/promises";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const defaultWorkspaceDir = path.resolve(currentDir, "../../../workspace");
const workspaceDir = process.env.FOLIO_WORKSPACE || defaultWorkspaceDir;
const port = Number(process.env.FOLIO_PORT || 4310);
const host = process.env.FOLIO_HOST || "127.0.0.1";
const webDistDir = process.env.FOLIO_WEB_DIST || path.resolve(currentDir, "../../web/dist");
const cookieSecureFlag = process.env.FOLIO_COOKIE_SECURE === "true" ? "; Secure" : "";

const store = new WorkspaceStore(workspaceDir);
await store.init();
const gitHistory = new WorkspaceGitHistory(workspaceDir);
await gitHistory.init();
const authDb = new AuthDatabase(workspaceDir);
authDb.ensureUserCredentials(await store.listUsers());
authDb.ensureInviteCode();

function ensureLocalBackupToken(wsRoot: string): string {
  const envToken = process.env.FOLIO_BACKUP_TOKEN?.trim();
  if (envToken) return envToken;
  const tokenPath = path.join(wsRoot, ".backup-token");
  if (existsSync(tokenPath)) {
    const existing = readFileSync(tokenPath, "utf8").trim();
    if (existing.length >= 16) return existing;
  }
  const generated = randomBytes(24).toString("hex");
  writeFileSync(tokenPath, `${generated}\n`, { mode: 0o600 });
  try {
    chmodSync(tokenPath, 0o600);
  } catch {
    // ignore on platforms without POSIX chmod
  }
  return generated;
}

const activeBackupToken = ensureLocalBackupToken(store.rootDir);

for (const pair of await store.listAllSharePairs()) {
  authDb.upsertShareIndex(pair.docId, pair.token);
}
for (const entry of await store.listAllSearchIndexEntries()) {
  authDb.upsertSearchDoc(entry);
}
const collabHub = new CollabHub(store.docsDir, {
  loadInitialDocument: async (docId) => {
    const record = await store.getDocument(docId);
    if (!record) return null;
    return {
      title: record.meta.title,
      content: record.content
    };
  },
  onRoomPersisted: async ({ docId, title, content, editorId, editorName }) => {
    const prevMeta = await store.readRawMeta(docId);
    const updated = await store.updateDocument(docId, {
      title,
      content,
      updatedBy: editorId,
      force: true
    });
    if (!updated) return;
    authDb.upsertSearchDoc({
      docId: updated.meta.id,
      docNumber: updated.meta.docNumber,
      spaceOwnerId: updated.meta.spaceOwnerId,
      title: updated.meta.title,
      tags: updated.meta.tags ?? [],
      bodyText: updated.markdown,
      updatedAt: updated.meta.updatedAt
    });
    if (prevMeta && updated.meta.revision === (prevMeta.revision ?? 1)) {
      return;
    }
    void gitHistory.commitDocEditThrottled(
      docId,
      `collab(#${updated.meta.docNumber}): ${updated.meta.title}`,
      editorName,
      [`docs/${docId}/meta.json`, `docs/${docId}/doc.json`, `docs/${docId}/doc.md`],
      90_000
    );
  }
});

const app = Fastify({ logger: true });
const allowedCorsOrigins = (process.env.FOLIO_CORS_ORIGINS || "")
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean);
await app.register(cors, {
  origin: (origin, callback) => {
    if (!origin) {
      callback(null, true);
      return;
    }
    if (allowedCorsOrigins.includes(origin)) {
      callback(null, true);
      return;
    }
    if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) {
      callback(null, true);
      return;
    }
    callback(null, false);
  },
  credentials: true
});
await app.register(fastifyWebsocket);
await app.register(multipart, {
  limits: {
    fileSize: 2 * 1024 * 1024 * 1024
  }
});

const httpCtx = createServerHttpContext({
  store,
  gitHistory,
  authDb,
  collabHub,
  activeBackupToken,
  cookieSecureFlag
});
const {
  checkRateLimit,
  pruneRateLimits,
  matchesBackupToken,
  resolveDocId,
  resolveRequestUser,
  authorizeDoc,
  isShareAuthorizedForDoc
} = httpCtx;

registerAuthRoutes(app, httpCtx);
registerShareRoutes(app, httpCtx);

app.get("/api/health", async () => {
  const collabStats = collabHub.getStats();
  const users = await store.listUsers();
  return {
    ok: true,
    service: "folio-server",
    workspaceDir: store.rootDir,
    stats: {
      docs: authDb.getSearchDocCount(),
      users: users.filter((u) => u.spaceType !== "public" && !u.disabled).length
    },
    collab: collabStats,
    git: gitHistory.getHealth()
  };
});

app.post("/api/admin/flush", async (request, reply) => {
  const headerSecret = request.headers["x-folio-backup-token"];
  const actor = await resolveRequestUser(request);
  const authorized = actor?.role === "admin" || matchesBackupToken(headerSecret);
  if (!authorized) {
    return reply.code(403).send({ error: "仅管理员或本机运维脚本可执行 flush" });
  }
  await collabHub.flushAllRooms();
  await gitHistory.flush();
  authDb.walCheckpoint();
  return {
    ok: true,
    flushedAt: new Date().toISOString(),
    collab: collabHub.getStats(),
    git: gitHistory.getHealth()
  };
});

app.get<{ Querystring: { owner?: string } }>("/api/tree", async (request, reply) => {
  const user = await resolveRequestUser(request);
  if (!user) {
    return reply.code(401).send({ error: "请先登录" });
  }
  const requestedOwner = request.query.owner?.trim();
  if (requestedOwner === "__shared__") {
    const items = await store.getSharedWithMeTreeSummary(user);
    return { items };
  }
  const items = await store.getTreeSummary(requestedOwner || user.id, user);
  return { items };
});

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
  Body: {
    title?: string;
    parentId?: string | null;
    spaceOwnerId?: string;
    ownerId?: string;
    tags?: string[];
    content?: ProseMirrorNode;
  };
}>(
  "/api/docs",
  async (request, reply) => {
    try {
      const user = await resolveRequestUser(request);
      if (!user) {
        return reply.code(401).send({ error: "请先登录" });
      }
      const parentId = request.body?.parentId ?? null;
      const parentMeta = parentId ? await store.readRawMeta(parentId) : null;
      if (parentId && !parentMeta) {
        return reply.code(404).send({ error: "父文档不存在" });
      }
      let targetSpace = parentMeta?.spaceOwnerId || request.body?.spaceOwnerId || user.id;
      const targetIsPublic = await store.isPublicSpace(targetSpace);
      const canCreateInParent =
        Boolean(parentMeta) &&
        AuthDatabase.hasRole(AuthDatabase.resolveEffectiveRole(user, parentMeta!), "editor");
      if (user.role !== "admin" && targetSpace !== user.id && !targetIsPublic && !canCreateInParent) {
        return reply.code(403).send({ error: "无权在该空间或父文档下新建文档" });
      }
      let effectiveOwnerId = user.id;
      if (user.role === "admin" && request.body?.ownerId && request.body.ownerId !== user.id) {
        const targetOwner = (await store.listUsers()).find(
          (u) => u.id === request.body?.ownerId && u.spaceType !== "public"
        );
        if (!targetOwner) {
          return reply.code(400).send({ error: "指定的文档所有者不存在" });
        }
        effectiveOwnerId = targetOwner.id;
      }
      const doc = await store.createDocument({
        title: request.body?.title,
        parentId,
        spaceOwnerId: targetSpace,
        ownerId: effectiveOwnerId,
        tags: request.body?.tags,
        visibility: parentMeta ? parentMeta.visibility : undefined,
        acl: parentMeta ? parentMeta.acl : undefined,
        content: request.body?.content
      });
      authDb.upsertSearchDoc({
        docId: doc.meta.id,
        docNumber: doc.meta.docNumber,
        spaceOwnerId: doc.meta.spaceOwnerId,
        title: doc.meta.title,
        tags: doc.meta.tags ?? [],
        bodyText: doc.markdown,
        updatedAt: doc.meta.updatedAt
      });
      await gitHistory.commitSnapshot(
        `create(#${doc.meta.docNumber}): ${doc.meta.title}`,
        user.displayName
      );
      return reply.code(201).send({ ...doc, effectiveRole: "admin" });
    } catch (error) {
      return reply.code(400).send({
        error: error instanceof Error ? error.message : "Failed to create document"
      });
    }
  }
);

app.get<{ Params: { id: string } }>("/api/docs/:id", async (request, reply) => {
  try {
    const user = await resolveRequestUser(request);
    if (!user) {
      return reply.code(401).send({ error: "请先登录 Folio 账号" });
    }
    const resolvedId = await resolveDocId(request.params.id);
    if (!resolvedId) {
      return reply.code(404).send({ error: "Document not found" });
    }
    const rawMeta = await store.readRawMeta(resolvedId);
    if (!rawMeta) {
      return reply.code(404).send({ error: "Document not found" });
    }
    const effectiveRole = AuthDatabase.resolveEffectiveRole(user, rawMeta);
    if (!AuthDatabase.hasRole(effectiveRole, "viewer")) {
      const users = await store.listUsers();
      const ownerProfile = users.find((u) => u.id === rawMeta.ownerId) ?? users.find((u) => u.id === rawMeta.spaceOwnerId);
      const myRequest = authDb.getMyPendingPermissionRequest(rawMeta.id, user.id);
      return reply.code(403).send({
        code: "ACCESS_DENIED",
        error: "没有权限查看该文档",
        denied: {
          docId: rawMeta.id,
          docNumber: rawMeta.docNumber,
          spaceOwnerId: rawMeta.spaceOwnerId,
          ownerDisplayName: ownerProfile?.displayName || rawMeta.ownerId,
          myRequest
        }
      });
    }
    const doc = await store.getDocument(resolvedId);
    if (!doc) {
      return reply.code(404).send({ error: "Document not found" });
    }
    return { ...doc, effectiveRole };
  } catch (error) {
    return reply.code(400).send({
      error: error instanceof Error ? error.message : "Invalid document id"
    });
  }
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

app.get<{ Querystring: { scope?: string } }>(
  "/api/shares",
  async (request, reply) => {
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
        if (user.role === "admin" && rawMeta.ownerId !== user.id && rawMeta.spaceOwnerId !== user.id) {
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
  }
);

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

app.get<{ Params: { id: string } }>("/api/docs/:id/export-zip", async (request, reply) => {
  try {
    const auth = await authorizeDoc(request, reply, request.params.id, "viewer");
    if (!auth) return;
    if (collabHub.hasActiveRoom(auth.docId)) {
      await collabHub.flushRoom(auth.docId);
    }
    const doc = await store.getDocument(auth.docId);
    if (!doc) {
      return reply.code(404).send({ error: "Document not found" });
    }
    const safeFolder =
      (doc.meta.title || `doc-${doc.meta.docNumber}`)
        .replace(/[\\/:*?"<>|\r\n]+/g, "_")
        .trim()
        .slice(0, 64) || `doc-${doc.meta.docNumber}`;

    const assetsDir = path.join(store.docsDir, auth.docId, "assets");
    const diskAssets = existsSync(assetsDir)
      ? (await readdir(assetsDir, { withFileTypes: true }).catch(() => []))
          .filter((e) => e.isFile())
          .map((e) => e.name)
      : [];

    const originalNameByAsset = new Map<string, string>();
    const scanNames = (node: ProseMirrorNode | undefined) => {
      if (!node) return;
      if (node.attrs && typeof node.attrs === "object") {
        const src = String(node.attrs.src ?? "");
        const name = String(node.attrs.name ?? node.attrs.alt ?? "").trim();
        const match = src.match(/\/assets\/([^/?#]+)/);
        if (match && name) {
          originalNameByAsset.set(decodeURIComponent(match[1]), name);
        }
      }
      for (const child of node.content ?? []) {
        scanNames(child);
      }
    };
    scanNames(doc.content);

    const usedExportNames = new Set<string>();
    const exportNameMap = new Map<string, string>();
    for (const fileName of diskAssets) {
      const preferred = (originalNameByAsset.get(fileName) || fileName)
        .replace(/[\\/:*?"<>|\r\n]+/g, "_")
        .trim();
      const ext = path.extname(fileName);
      let candidate = preferred || fileName;
      if (ext && !candidate.toLowerCase().endsWith(ext.toLowerCase())) {
        candidate = `${candidate}${ext}`;
      }
      if (usedExportNames.has(candidate)) {
        const stem = path.basename(candidate, path.extname(candidate));
        const cExt = path.extname(candidate);
        let seq = 2;
        while (usedExportNames.has(`${stem}_${seq}${cExt}`)) seq += 1;
        candidate = `${stem}_${seq}${cExt}`;
      }
      usedExportNames.add(candidate);
      exportNameMap.set(fileName, candidate);
    }

    const rewriteForExport = (node: ProseMirrorNode): ProseMirrorNode => {
      const clone: ProseMirrorNode = { ...node };
      if (clone.attrs && typeof clone.attrs === "object") {
        const nextAttrs: Record<string, unknown> = { ...clone.attrs };
        for (const key of ["src", "svgUrl", "xmlUrl"]) {
          const val = nextAttrs[key];
          if (typeof val === "string") {
            const match = val.match(/\/api\/docs\/[^/]+\/assets\/([^/?#]+)/);
            if (match) {
              const rawFile = decodeURIComponent(match[1]);
              const mapped = exportNameMap.get(rawFile) || rawFile;
              nextAttrs[key] = `./assets/${encodeURIComponent(mapped)}`;
            }
          }
        }
        clone.attrs = nextAttrs;
      }
      if (Array.isArray(clone.content)) {
        clone.content = clone.content.map(rewriteForExport);
      }
      return clone;
    };

    const rewrittenContent = rewriteForExport(doc.content);
    const markdownText = serializeDocToMarkdown(doc.meta.title, rewrittenContent);
    const entries: ZipEntryInput[] = [
      {
        name: `${safeFolder}/${safeFolder}.md`,
        data: Buffer.from(markdownText, "utf8")
      }
    ];

    for (const fileName of diskAssets) {
      const exportName = exportNameMap.get(fileName) || fileName;
      const fileBuf = await readFile(path.join(assetsDir, fileName));
      entries.push({
        name: `${safeFolder}/assets/${exportName}`,
        data: fileBuf
      });
    }

    const zipBuffer = buildZipBuffer(entries);
    reply.header("Content-Type", "application/zip");
    reply.header(
      "Content-Disposition",
      `attachment; filename*=UTF-8''${encodeURIComponent(`${safeFolder}.zip`)}`
    );
    reply.header("Content-Length", String(zipBuffer.length));
    return reply.send(zipBuffer);
  } catch (error) {
    return reply.code(400).send({
      error: error instanceof Error ? error.message : "导出压缩包失败"
    });
  }
});

app.post<{ Params: { id: string }; Body: { title?: string; spaceOwnerId?: string } }>(
  "/api/docs/:id/duplicate",
  async (request, reply) => {
    try {
      const auth = await authorizeDoc(request, reply, request.params.id, "viewer");
      if (!auth) return;
      if (collabHub.hasActiveRoom(auth.docId)) {
        await collabHub.flushRoom(auth.docId);
      }
      const sourceMeta = await store.readRawMeta(auth.docId);
      const requestedSpace = request.body?.spaceOwnerId || sourceMeta?.spaceOwnerId || auth.user.id;
      const targetIsPublic = await store.isPublicSpace(requestedSpace);
      const finalSpace =
        auth.user.role === "admin" || requestedSpace === auth.user.id || targetIsPublic
          ? requestedSpace
          : auth.user.id;
      const duplicated = await store.duplicateDocument(auth.docId, {
        ownerId: auth.user.id,
        spaceOwnerId: finalSpace,
        title: request.body?.title
      });
      if (!duplicated) {
        return reply.code(404).send({ error: "Document not found" });
      }
      authDb.upsertSearchDoc({
        docId: duplicated.meta.id,
        docNumber: duplicated.meta.docNumber,
        spaceOwnerId: duplicated.meta.spaceOwnerId,
        title: duplicated.meta.title,
        tags: duplicated.meta.tags ?? [],
        bodyText: duplicated.markdown,
        updatedAt: duplicated.meta.updatedAt
      });
      await gitHistory.commitSnapshot(
        `duplicate(#${duplicated.meta.docNumber} <- #${sourceMeta?.docNumber ?? ""}): ${duplicated.meta.title}`,
        auth.user.displayName
      );
      return reply.code(201).send({ ...duplicated, effectiveRole: "admin" });
    } catch (error) {
      return reply.code(400).send({
        error: error instanceof Error ? error.message : "复制文档副本失败"
      });
    }
  }
);

app.put<{
  Params: { id: string };
  Body: {
    title?: string;
    tags?: string[];
    content?: ProseMirrorNode;
    updatedBy?: string;
    authorName?: string;
    snapshotMessage?: string;
    baseRevision?: number;
    force?: boolean;
  };
}>("/api/docs/:id", async (request, reply) => {
  try {
    const auth = await authorizeDoc(request, reply, request.params.id, "editor");
    if (!auth) return;
    const activeCollab = collabHub.hasActiveRoom(auth.docId);
    if (activeCollab && request.body?.snapshotMessage) {
      await collabHub.flushRoom(auth.docId);
    }
    const prevMeta = await store.readRawMeta(auth.docId);
    let effectiveUpdatedBy = auth.user.id;
    if (auth.user.role === "admin" && request.body?.updatedBy) {
      const targetUpdater = (await store.listUsers()).find(
        (u) => u.id === request.body?.updatedBy && u.spaceType !== "public"
      );
      if (targetUpdater) {
        effectiveUpdatedBy = targetUpdater.id;
      }
    }
    const updated = await store.updateDocument(auth.docId, {
      title: request.body?.title,
      tags: request.body?.tags,
      content: activeCollab && !request.body?.force ? undefined : request.body?.content,
      updatedBy: effectiveUpdatedBy,
      baseRevision: activeCollab ? undefined : request.body?.baseRevision,
      force: request.body?.force
    });
    if (!updated) {
      return reply.code(404).send({ error: "Document not found" });
    }
    const changed = !prevMeta || updated.meta.revision !== (prevMeta.revision ?? 1);
    authDb.upsertSearchDoc({
      docId: updated.meta.id,
      docNumber: updated.meta.docNumber,
      spaceOwnerId: updated.meta.spaceOwnerId,
      title: updated.meta.title,
      tags: updated.meta.tags ?? [],
      bodyText: updated.markdown,
      updatedAt: updated.meta.updatedAt
    });
    if (changed && request.body?.content && (!activeCollab || request.body?.force)) {
      await collabHub.invalidateRoom(auth.docId);
    }
    const commitMsg = request.body?.snapshotMessage?.trim()
      ? `snapshot(#${updated.meta.docNumber}): ${request.body.snapshotMessage.trim()}`
      : `edit(#${updated.meta.docNumber}): ${updated.meta.title}`;
    const docGitPaths = [
      `docs/${auth.docId}/meta.json`,
      `docs/${auth.docId}/doc.json`,
      `docs/${auth.docId}/doc.md`
    ];
    if (request.body?.snapshotMessage) {
      await gitHistory.commitSnapshot(
        commitMsg,
        auth.user.displayName,
        docGitPaths,
        { allowEmpty: true, throwOnError: true }
      );
    } else if (changed) {
      void gitHistory.commitDocEditThrottled(
        auth.docId,
        commitMsg,
        auth.user.displayName,
        docGitPaths,
        90_000
      );
    }
    return { ...updated, effectiveRole: auth.effectiveRole };
  } catch (error) {
    if (error instanceof RevisionConflictError) {
      const resolvedId = await resolveDocId(request.params.id).catch(() => null);
      const latest = resolvedId ? await store.getDocument(resolvedId).catch(() => null) : null;
      return reply.code(409).send({
        code: "REVISION_CONFLICT",
        error: error.message,
        baseRevision: error.baseRevision,
        currentRevision: error.currentRevision,
        latest
      });
    }
    return reply.code(400).send({
      error: error instanceof Error ? error.message : "Failed to update document"
    });
  }
});

app.patch<{
  Params: { id: string };
  Body: {
    visibility?: DocumentVisibility;
    acl?: DocumentAclEntry[];
    share?: Partial<DocumentShareConfig> & { password?: string | null };
    applyToChildren?: boolean;
  };
}>("/api/docs/:id/permissions", async (request, reply) => {
  const auth = await authorizeDoc(request, reply, request.params.id, "admin");
  if (!auth) return;
  const result = await store.updatePermissions(auth.docId, request.body ?? {});
  if (!result) {
    return reply.code(404).send({ error: "Document not found" });
  }
  authDb.upsertShareIndex(auth.docId, result.shareToken);
  const allUsers = await store.listUsers();
  const userMap = new Map(allUsers.map((u) => [u.id, u]));
  const syncCollabRoom = async (targetDocId: string) => {
    const updatedRawMeta = await store.readRawMeta(targetDocId);
    if (!updatedRawMeta) return;
    await collabHub.recheckDocPermissions(targetDocId, (uid) => {
      const member = userMap.get(uid) ?? null;
      if (!member || member.disabled) return false;
      return AuthDatabase.hasRole(
        AuthDatabase.resolveEffectiveRole(member, updatedRawMeta),
        "editor"
      );
    });
  };
  await syncCollabRoom(auth.docId);

  let updatedChildrenCount = 0;
  if (request.body?.applyToChildren) {
    const subtreeIds = await store.listSubtreeIdsForDoc(auth.docId);
    const gitPaths = [`docs/${auth.docId}/meta.json`];
    for (const childId of subtreeIds) {
      if (childId === auth.docId) continue;
      const childMeta = await store.readRawMeta(childId);
      if (!childMeta) continue;
      if (!AuthDatabase.hasRole(AuthDatabase.resolveEffectiveRole(auth.user, childMeta), "admin")) {
        continue;
      }
      await store.updatePermissions(childId, {
        visibility: result.sanitized.visibility,
        acl: result.sanitized.acl
      });
      await syncCollabRoom(childId);
      gitPaths.push(`docs/${childId}/meta.json`);
      updatedChildrenCount += 1;
    }
    void gitHistory.commitSnapshot(
      `perm(#${result.sanitized.docNumber}): update permissions (+${updatedChildrenCount} children)`,
      auth.user.displayName,
      gitPaths
    );
  } else {
    void gitHistory.commitSnapshot(
      `perm(#${result.sanitized.docNumber}): update permissions`,
      auth.user.displayName,
      [`docs/${auth.docId}/meta.json`]
    );
  }
  return { meta: result.sanitized, updatedChildrenCount };
});

app.patch<{
  Params: { id: string };
  Body: { parentId: string | null; index?: number; spaceOwnerId?: string };
}>("/api/docs/:id/move", async (request, reply) => {
  try {
    const auth = await authorizeDoc(request, reply, request.params.id, "editor");
    if (!auth) return;
    if (request.body?.parentId) {
      const targetMeta = await store.readRawMeta(request.body.parentId);
      if (!targetMeta || !AuthDatabase.hasRole(AuthDatabase.resolveEffectiveRole(auth.user, targetMeta), "editor")) {
        return reply.code(403).send({ error: "无权移动到目标父文档下" });
      }
    }
    const items = await store.moveDocument(
      auth.docId,
      request.body?.parentId ?? null,
      request.body?.index,
      request.body?.spaceOwnerId,
      auth.user
    );
    void gitHistory.commitSnapshot(`move(${auth.docId})`, auth.user.displayName);
    return { items };
  } catch (error) {
    return reply.code(400).send({
      error: error instanceof Error ? error.message : "Failed to move document"
    });
  }
});

app.delete<{ Params: { id: string } }>("/api/docs/:id", async (request, reply) => {
  try {
    const auth = await authorizeDoc(request, reply, request.params.id, "admin");
    if (!auth) return;
    const subtreeIds = await store.listSubtreeIdsForDoc(auth.docId);
    for (const childId of subtreeIds) {
      if (childId === auth.docId) continue;
      const childMeta = await store.readRawMeta(childId);
      if (childMeta && !AuthDatabase.hasRole(AuthDatabase.resolveEffectiveRole(auth.user, childMeta), "admin")) {
        return reply.code(403).send({ error: "该文档包含无权删除的子文档，请先移出或联系管理员" });
      }
    }
    const deletedIds = await store.deleteDocument(auth.docId);
    if (deletedIds.length === 0) {
      return reply.code(404).send({ error: "Document not found" });
    }
    for (const id of deletedIds) {
      authDb.upsertShareIndex(id, undefined);
      authDb.removeSearchDoc(id);
      authDb.purgeDocFromAllUserLists(id);
      authDb.purgePermissionRequestsForDoc(id);
      await collabHub.invalidateRoom(id, 4004, "Document deleted");
    }
    void gitHistory.commitSnapshot(`delete(${auth.docId})`, auth.user.displayName);
    return { deletedIds };
  } catch (error) {
    return reply.code(400).send({
      error: error instanceof Error ? error.message : "Failed to delete document"
    });
  }
});

app.post<{ Params: { id: string } }>("/api/docs/:id/assets", async (request, reply) => {
  try {
    const auth = await authorizeDoc(request, reply, request.params.id, "editor");
    if (!auth) return;
    if (!checkRateLimit(`upload:${auth.user.id}`, 60, 60_000)) {
      return reply.code(429).send({ error: "上传过于频繁，请稍后再试" });
    }
    const file = await request.file();
    if (!file) {
      return reply.code(400).send({ error: "Missing file upload" });
    }
    const asset = await store.saveAssetStream(
      auth.docId,
      file.file,
      file.filename || "image.png",
      file.mimetype || "application/octet-stream"
    );
    return reply.code(201).send(asset);
  } catch (error) {
    return reply.code(400).send({
      error: error instanceof Error ? error.message : "Failed to upload asset"
    });
  }
});

app.get<{ Params: { id: string; fileName: string }; Querystring: { download?: string; name?: string } }>(
  "/api/docs/:id/assets/:fileName",
  async (request, reply) => {
    try {
      const resolvedId = await resolveDocId(request.params.id);
      if (!resolvedId) {
        return reply.code(404).send({ error: "Document not found" });
      }
      const rawMeta = await store.readRawMeta(resolvedId);
      if (!rawMeta) {
        return reply.code(404).send({ error: "Document not found" });
      }
      const reqUser = await resolveRequestUser(request);
      const role = AuthDatabase.resolveEffectiveRole(reqUser, rawMeta);
      if (!AuthDatabase.hasRole(role, "viewer") && !isShareAuthorizedForDoc(request, resolvedId, rawMeta.share)) {
        return reply.code(reqUser ? 403 : 401).send({ error: "无权访问该附件" });
      }
      const info = await store.getAssetInfo(resolvedId, request.params.fileName);
      if (!info) {
        return reply.code(404).send({ error: "Asset not found" });
      }
      const lowerName = request.params.fileName.toLowerCase();
      const isHtmlOrScript =
        lowerName.endsWith(".html") ||
        lowerName.endsWith(".htm") ||
        lowerName.endsWith(".xhtml") ||
        lowerName.endsWith(".js") ||
        lowerName.endsWith(".mjs");
      const isSvg = lowerName.endsWith(".svg");
      reply.header("X-Content-Type-Options", "nosniff");
      if (isSvg) {
        reply.header(
          "Content-Security-Policy",
          "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox"
        );
      }
      if (request.query.download === "1" || isHtmlOrScript) {
        const requestedName = (request.query.name || "")
          .replace(/[\r\n"\\/]+/g, "_")
          .trim()
          .slice(0, 120);
        const downloadName = requestedName || request.params.fileName;
        reply.header(
          "Content-Disposition",
          `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}`
        );
      }
      const rangeHeader = request.headers.range;
      reply.header("Accept-Ranges", "bytes");
      reply.header("Content-Type", info.mimeType);
      if (rangeHeader) {
        const match = rangeHeader.match(/bytes=(\d*)-(\d*)/);
        if (match) {
          const start = match[1] ? Number(match[1]) : 0;
          const end = match[2] ? Math.min(Number(match[2]), info.size - 1) : info.size - 1;
          if (start <= end && start < info.size) {
            reply.code(206);
            reply.header("Content-Range", `bytes ${start}-${end}/${info.size}`);
            reply.header("Content-Length", String(end - start + 1));
            return reply.send(createReadStream(info.filePath, { start, end }));
          }
        }
      }
      reply.header("Content-Length", String(info.size));
      if (!request.params.fileName.endsWith(".svg") && !request.params.fileName.endsWith(".drawio")) {
        reply.header("Cache-Control", "public, max-age=31536000, immutable");
      } else {
        reply.header("Cache-Control", "no-cache");
      }
      return reply.send(createReadStream(info.filePath));
    } catch (error) {
      return reply.code(400).send({
        error: error instanceof Error ? error.message : "Failed to read asset"
      });
    }
  }
);

app.post<{
  Params: { id: string };
  Body: { diagramId?: string; xml: string; svg?: string };
}>("/api/docs/:id/drawio", async (request, reply) => {
  try {
    const auth = await authorizeDoc(request, reply, request.params.id, "editor");
    if (!auth) return;
    if (!request.body?.xml) {
      return reply.code(400).send({ error: "Missing DrawIO XML" });
    }
    const saved = await store.saveDrawioFiles(auth.docId, request.body);
    return reply.code(201).send(saved);
  } catch (error) {
    return reply.code(400).send({
      error: error instanceof Error ? error.message : "Failed to save DrawIO diagram"
    });
  }
});

app.get<{ Params: { id: string } }>("/api/docs/:id/comments", async (request, reply) => {
  try {
    const auth = await authorizeDoc(request, reply, request.params.id, "viewer");
    if (!auth) return;
    const items = await store.getComments(auth.docId);
    return { items };
  } catch (error) {
    return reply.code(400).send({
      error: error instanceof Error ? error.message : "Failed to load comments"
    });
  }
});

app.post<{
  Params: { id: string };
  Body: {
    quote: string;
    body: string;
    kind?: "comment" | "question";
    authorName?: string;
    from?: number;
    to?: number;
    prefix?: string;
    suffix?: string;
  };
}>("/api/docs/:id/comments", async (request, reply) => {
  try {
    const auth = await authorizeDoc(request, reply, request.params.id, "commenter");
    if (!auth) return;
    if (!request.body?.body?.trim()) {
      return reply.code(400).send({ error: "Comment body is required" });
    }
    const thread = await store.createCommentThread(auth.docId, {
      ...request.body,
      authorName: auth.user.displayName
    });
    collabHub.notifyCommentsUpdated(auth.docId);
    return reply.code(201).send(thread);
  } catch (error) {
    return reply.code(400).send({
      error: error instanceof Error ? error.message : "Failed to create comment"
    });
  }
});

app.post<{
  Params: { id: string; threadId: string };
  Body: { body: string; authorName?: string; acceptedAnswer?: boolean };
}>("/api/docs/:id/comments/:threadId/replies", async (request, reply) => {
  try {
    const auth = await authorizeDoc(request, reply, request.params.id, "commenter");
    if (!auth) return;
    if (!request.body?.body?.trim()) {
      return reply.code(400).send({ error: "Reply body is required" });
    }
    const thread = await store.replyCommentThread(
      auth.docId,
      request.params.threadId,
      { ...request.body, authorName: auth.user.displayName }
    );
    if (!thread) {
      return reply.code(404).send({ error: "Comment thread not found" });
    }
    collabHub.notifyCommentsUpdated(auth.docId);
    return thread;
  } catch (error) {
    return reply.code(400).send({
      error: error instanceof Error ? error.message : "Failed to reply comment"
    });
  }
});

app.patch<{
  Params: { id: string; threadId: string };
  Body: { status?: "open" | "resolved"; acceptedMessageId?: string };
}>("/api/docs/:id/comments/:threadId", async (request, reply) => {
  try {
    const auth = await authorizeDoc(request, reply, request.params.id, "commenter");
    if (!auth) return;
    const thread = await store.updateCommentThread(
      auth.docId,
      request.params.threadId,
      request.body ?? {}
    );
    if (!thread) {
      return reply.code(404).send({ error: "Comment thread not found" });
    }
    collabHub.notifyCommentsUpdated(auth.docId);
    return thread;
  } catch (error) {
    return reply.code(400).send({
      error: error instanceof Error ? error.message : "Failed to update comment"
    });
  }
});

app.delete<{ Params: { id: string; threadId: string } }>(
  "/api/docs/:id/comments/:threadId",
  async (request, reply) => {
    try {
      const auth = await authorizeDoc(request, reply, request.params.id, "editor");
      if (!auth) return;
      const ok = await store.deleteCommentThread(auth.docId, request.params.threadId);
      if (!ok) {
        return reply.code(404).send({ error: "Comment thread not found" });
      }
      collabHub.notifyCommentsUpdated(auth.docId);
      return { ok: true };
    } catch (error) {
      return reply.code(400).send({
        error: error instanceof Error ? error.message : "Failed to delete comment"
      });
    }
  }
);

app.get<{ Querystring: { q?: string; owner?: string } }>("/api/search", async (request, reply) => {
  const user = await resolveRequestUser(request);
  if (!user) {
    return reply.code(401).send({ error: "请先登录" });
  }
  const rawQuery = (request.query.q ?? "").trim();
  const requestedOwner = request.query.owner?.trim();
  const isSharedScope = requestedOwner === "__shared__";
  const publicIds = isSharedScope
    ? new Set((await store.listUsers()).filter((u) => u.spaceType === "public").map((u) => u.id))
    : null;
  const candidates = authDb.querySearchDocs(
    rawQuery,
    isSharedScope ? undefined : requestedOwner,
    80
  );
  const needle = rawQuery.toLowerCase();
  const items: Array<{
    id: string;
    docNumber: number;
    spaceOwnerId: string;
    title: string;
    updatedAt: string;
    snippet: string;
  }> = [];
  for (const row of candidates) {
    const rawMeta = await store.readRawMeta(row.doc_id);
    if (!rawMeta) continue;
    if (AuthDatabase.resolveEffectiveRole(user, rawMeta) === "none") continue;
    if (isSharedScope) {
      const spaceId = rawMeta.spaceOwnerId || rawMeta.ownerId;
      if (spaceId === user.id || publicIds?.has(spaceId)) continue;
      const hasExplicitAcl = (rawMeta.acl ?? []).some((e) => e.principalId === user.id);
      const isTeamVisible =
        rawMeta.visibility === "workspace" ||
        rawMeta.visibility === "workspace-read" ||
        rawMeta.visibility === "public";
      if (!hasExplicitAcl && !isTeamVisible) continue;
    }
    let snippet = row.body_text.slice(0, 120).replace(/\s+/g, " ").trim();
    if (needle) {
      const idx = row.body_text.toLowerCase().indexOf(needle);
      if (idx >= 0) {
        const start = Math.max(0, idx - 32);
        const end = Math.min(row.body_text.length, idx + needle.length + 80);
        snippet = `${start > 0 ? "…" : ""}${row.body_text.slice(start, end).replace(/\s+/g, " ")}${end < row.body_text.length ? "…" : ""}`;
      }
    }
    items.push({
      id: row.doc_id,
      docNumber: Number(row.doc_number),
      spaceOwnerId: row.space_owner_id,
      title: row.title,
      updatedAt: row.updated_at,
      snippet
    });
    if (items.length >= 40) break;
  }
  return { items };
});

app.get<{ Querystring: { owner?: string } }>("/api/trash", async (request, reply) => {
  const user = await resolveRequestUser(request);
  if (!user) {
    return reply.code(401).send({ error: "请先登录" });
  }
  const requestedOwner = request.query.owner?.trim();
  if (user.role === "admin") {
    const items = await store.listTrash(
      requestedOwner && requestedOwner !== "__shared__" ? requestedOwner : undefined
    );
    return { items };
  }
  if (requestedOwner && requestedOwner !== user.id && requestedOwner !== "__shared__") {
    const isPublic = await store.isPublicSpace(requestedOwner);
    if (!isPublic) {
      return reply.code(403).send({ error: "无权查看其他成员的回收站" });
    }
    const items = await store.listTrash(requestedOwner, user);
    return { items };
  }
  const items = await store.listTrash(user.id, user);
  return { items };
});

app.post<{ Params: { trashKey: string } }>(
  "/api/trash/:trashKey/restore",
  async (request, reply) => {
    try {
      const user = await resolveRequestUser(request);
      if (!user) {
        return reply.code(401).send({ error: "请先登录" });
      }
      const trashMeta = await store.readTrashMeta(request.params.trashKey);
      if (!trashMeta) {
        return reply.code(404).send({ error: "Trash item not found" });
      }
      if (
        user.role !== "admin" &&
        trashMeta.ownerId !== user.id &&
        trashMeta.spaceOwnerId !== user.id
      ) {
        return reply.code(403).send({ error: "无权恢复他人回收站文档" });
      }
      const restored = await store.restoreFromTrash(request.params.trashKey);
      if (!restored) {
        return reply.code(404).send({ error: "Trash item not found" });
      }
      authDb.upsertSearchDoc({
        docId: restored.meta.id,
        docNumber: restored.meta.docNumber,
        spaceOwnerId: restored.meta.spaceOwnerId,
        title: restored.meta.title,
        tags: restored.meta.tags ?? [],
        bodyText: restored.markdown,
        updatedAt: restored.meta.updatedAt
      });
      void gitHistory.commitSnapshot(
        `restore(#${restored.meta.docNumber}): ${restored.meta.title}`,
        user.displayName
      );
      return restored;
    } catch (error) {
      return reply.code(400).send({
        error: error instanceof Error ? error.message : "Failed to restore document"
      });
    }
  }
);

app.delete<{ Params: { trashKey: string } }>(
  "/api/trash/:trashKey",
  async (request, reply) => {
    try {
      const user = await resolveRequestUser(request);
      if (!user) {
        return reply.code(401).send({ error: "请先登录" });
      }
      const trashMeta = await store.readTrashMeta(request.params.trashKey);
      if (!trashMeta) {
        return reply.code(404).send({ error: "Trash item not found" });
      }
      if (
        user.role !== "admin" &&
        trashMeta.ownerId !== user.id &&
        trashMeta.spaceOwnerId !== user.id
      ) {
        return reply.code(403).send({ error: "无权彻底删除他人回收站文档" });
      }
      const ok = await store.purgeTrashItem(request.params.trashKey);
      if (!ok) {
        return reply.code(404).send({ error: "Trash item not found" });
      }
      return { ok: true };
    } catch (error) {
      return reply.code(400).send({
        error: error instanceof Error ? error.message : "Failed to purge trash item"
      });
    }
  }
);

app.get<{ Params: { id: string } }>("/api/docs/:id/history", async (request, reply) => {
  const auth = await authorizeDoc(request, reply, request.params.id, "viewer");
  if (!auth) return;
  const items = await gitHistory.listDocumentHistory(auth.docId);
  return { items };
});

app.patch<{
  Params: { id: string; hash: string };
  Body: { label: string };
}>("/api/docs/:id/history/:hash/label", async (request, reply) => {
  const auth = await authorizeDoc(request, reply, request.params.id, "editor");
  if (!auth) return;
  const ok = await gitHistory.renameSnapshot(auth.docId, request.params.hash, request.body?.label ?? "");
  if (!ok) {
    return reply.code(400).send({ error: "Failed to rename snapshot" });
  }
  return { ok: true };
});

app.get<{ Params: { id: string; hash: string } }>(
  "/api/docs/:id/history/:hash",
  async (request, reply) => {
    const auth = await authorizeDoc(request, reply, request.params.id, "viewer");
    if (!auth) return;
    const revision = await gitHistory.readRevision(auth.docId, request.params.hash);
    if (!revision) {
      return reply.code(404).send({ error: "Revision not found" });
    }
    return revision.detail;
  }
);

app.post<{ Params: { id: string; hash: string }; Body: { authorName?: string } }>(
  "/api/docs/:id/history/:hash/restore",
  async (request, reply) => {
    const auth = await authorizeDoc(request, reply, request.params.id, "editor");
    if (!auth) return;
    const revision = await gitHistory.readRevision(auth.docId, request.params.hash);
    if (!revision) {
      return reply.code(404).send({ error: "Revision not found" });
    }
    const updated = await store.updateDocument(auth.docId, {
      title: revision.title,
      content: revision.content,
      updatedBy: auth.user.id
    });
    if (!updated) {
      return reply.code(404).send({ error: "Document not found" });
    }
    authDb.upsertSearchDoc({
      docId: updated.meta.id,
      docNumber: updated.meta.docNumber,
      spaceOwnerId: updated.meta.spaceOwnerId,
      title: updated.meta.title,
      tags: updated.meta.tags ?? [],
      bodyText: updated.markdown,
      updatedAt: updated.meta.updatedAt
    });
    await collabHub.invalidateRoom(auth.docId);
    void gitHistory.commitSnapshot(
      `rollback(#${updated.meta.docNumber} -> ${revision.detail.shortHash})`,
      auth.user.displayName
    );
    return { ...updated, effectiveRole: auth.effectiveRole };
  }
);

app.get<{ Params: { docId: string } }>(
  "/collab/:docId",
  { websocket: true },
  async (socket, request) => {
    // 必须在第一个 await 之前同步监听 message/close，防止鉴权与建房期间丢失客户端首帧 SyncStep1
    const earlyMessages: Array<Buffer | ArrayBuffer | Buffer[]> = [];
    let closedEarly = false;
    const bufferEarlyMessage = (raw: Buffer | ArrayBuffer | Buffer[]) => {
      if (earlyMessages.length < 64) {
        earlyMessages.push(raw);
      }
    };
    const markEarlyClose = () => {
      closedEarly = true;
    };
    socket.on("message", bufferEarlyMessage);
    socket.on("close", markEarlyClose);

    const user = await resolveRequestUser(request);
    if (!user) {
      socket.off("message", bufferEarlyMessage);
      socket.off("close", markEarlyClose);
      socket.close(4001, "Unauthorized");
      return;
    }
    const resolvedId = await resolveDocId(request.params.docId);
    if (!resolvedId) {
      socket.off("message", bufferEarlyMessage);
      socket.off("close", markEarlyClose);
      socket.close(4004, "Document not found");
      return;
    }
    const rawMeta = await store.readRawMeta(resolvedId);
    if (!rawMeta || !AuthDatabase.hasRole(AuthDatabase.resolveEffectiveRole(user, rawMeta), "editor")) {
      socket.off("message", bufferEarlyMessage);
      socket.off("close", markEarlyClose);
      socket.close(4003, "Forbidden");
      return;
    }
    if (closedEarly || socket.readyState !== socket.OPEN) {
      socket.off("message", bufferEarlyMessage);
      socket.off("close", markEarlyClose);
      return;
    }
    await collabHub.handleConnection(
      resolvedId,
      socket,
      {
        userId: user.id,
        displayName: user.displayName
      },
      {
        messages: earlyMessages,
        detach: () => {
          socket.off("message", bufferEarlyMessage);
          socket.off("close", markEarlyClose);
        }
      }
    );
  }
);

if (existsSync(path.join(webDistDir, "index.html"))) {
  await app.register(fastifyStatic, {
    root: webDistDir,
    prefix: "/",
    setHeaders(res, filePath) {
      if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.header("Cache-Control", "public, max-age=31536000, immutable");
      } else if (filePath.endsWith("index.html")) {
        res.header("Cache-Control", "no-cache");
      }
    }
  });
  app.setNotFoundHandler(async (request, reply) => {
    if (request.url.startsWith("/api/") || request.url.startsWith("/collab/")) {
      return reply.code(404).send({ error: "Not found" });
    }
    reply.header("Cache-Control", "no-cache");
    return reply.sendFile("index.html");
  });
}

await app.listen({ port, host });

const sessionPruneTimer = setInterval(() => {
  authDb.pruneExpiredSessions();
  pruneRateLimits();
}, 60 * 60 * 1000);
sessionPruneTimer.unref();

process.on("unhandledRejection", (reason) => {
  app.log.error({ err: reason }, "Unhandled promise rejection");
});

let shuttingDown = false;
async function gracefulShutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(sessionPruneTimer);
  app.log.info(`Received ${signal}, flushing collab rooms and git queue...`);
  try {
    await collabHub.flushAndShutdown();
    await gitHistory.flush();
    authDb.walCheckpoint();
    await app.close();
  } finally {
    process.exit(0);
  }
}

process.once("SIGINT", () => void gracefulShutdown("SIGINT"));
process.once("SIGTERM", () => void gracefulShutdown("SIGTERM"));
