import type { FastifyInstance } from "fastify";
import type { ProseMirrorNode, PublicSharePayload } from "@folio/shared";
import { verifySecret } from "../authDb.js";
import type { ServerHttpContext } from "../httpContext.js";

function appendShareQueryToAssetUrls(node: ProseMirrorNode, token: string): ProseMirrorNode {
  const clone: ProseMirrorNode = { ...node };
  if (clone.attrs) {
    const nextAttrs: Record<string, unknown> = { ...clone.attrs };
    for (const key of ["src", "svgUrl", "xmlUrl"]) {
      const val = nextAttrs[key];
      if (typeof val === "string" && val.startsWith("/api/docs/")) {
        nextAttrs[key] = val.includes("?")
          ? `${val}&share=${encodeURIComponent(token)}`
          : `${val}?share=${encodeURIComponent(token)}`;
      }
    }
    clone.attrs = nextAttrs;
  }
  if (Array.isArray(clone.content)) {
    clone.content = clone.content.map((child) => appendShareQueryToAssetUrls(child, token));
  }
  return clone;
}

export function registerShareRoutes(app: FastifyInstance, ctx: ServerHttpContext): void {
  const {
    store,
    authDb,
    cookieSecureFlag,
    checkRateLimit,
    parseCookies,
    resolveRequestUser,
    signShareUnlockCookie,
    verifyShareUnlockCookie
  } = ctx;

  app.get<{ Params: { token: string } }>("/api/share/:token", async (request, reply) => {
    const token = request.params.token;
    const docId = authDb.resolveDocIdByShareToken(token);
    if (!docId) {
      return reply.code(404).send({ error: "分享链接不存在或已关闭" });
    }
    const rawMeta = await store.readRawMeta(docId);
    if (!rawMeta?.share?.enabled || rawMeta.share.token !== token) {
      return reply.code(404).send({ error: "分享链接不存在或已关闭" });
    }
    if (rawMeta.share.expiresAt && Date.parse(rawMeta.share.expiresAt) <= Date.now()) {
      return reply.code(410).send({ error: "该分享链接已过期" });
    }
    const requiresPassword = Boolean(rawMeta.share.passwordHash);
    const unlockCookie = parseCookies(request.headers.cookie)[`folio_share_${token}`];
    const unlocked =
      !requiresPassword ||
      verifyShareUnlockCookie(unlockCookie, token, rawMeta.share.passwordHash ?? "");

    if (!unlocked) {
      const payload: PublicSharePayload = {
        share: {
          token,
          docId: rawMeta.id,
          docNumber: rawMeta.docNumber,
          title: rawMeta.title,
          allowComment: rawMeta.share.allowComment,
          expiresAt: rawMeta.share.expiresAt,
          requiresPassword: true,
          unlocked: false
        }
      };
      return payload;
    }

    const record = await store.getDocument(docId);
    if (!record) {
      return reply.code(404).send({ error: "Document not found" });
    }
    reply.header(
      "Set-Cookie",
      `folio_share_token_${docId}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax${cookieSecureFlag}; Max-Age=${7 * 24 * 3600}`
    );
    const payload: PublicSharePayload = {
      share: {
        token,
        docId: rawMeta.id,
        docNumber: rawMeta.docNumber,
        title: rawMeta.title,
        allowComment: rawMeta.share.allowComment,
        expiresAt: rawMeta.share.expiresAt,
        requiresPassword,
        unlocked: true
      },
      document: {
        meta: {
          id: record.meta.id,
          docNumber: record.meta.docNumber,
          title: record.meta.title,
          updatedAt: record.meta.updatedAt,
          spaceOwnerId: record.meta.spaceOwnerId
        },
        content: appendShareQueryToAssetUrls(record.content, token),
        markdown: record.markdown,
        comments: record.comments ?? []
      }
    };
    return payload;
  });

  app.post<{ Params: { token: string }; Body: { password?: string } }>(
    "/api/share/:token/verify",
    async (request, reply) => {
      if (!checkRateLimit(`share:${request.ip}:${request.params.token}`, 15, 60_000)) {
        return reply.code(429).send({ error: "密码验证尝试过多，请稍后再试" });
      }
      const token = request.params.token;
      const docId = authDb.resolveDocIdByShareToken(token);
      if (!docId) {
        return reply.code(404).send({ error: "分享链接不存在" });
      }
      const rawMeta = await store.readRawMeta(docId);
      if (!rawMeta?.share?.enabled || rawMeta.share.token !== token) {
        return reply.code(404).send({ error: "分享链接不存在" });
      }
      if (rawMeta.share.expiresAt && Date.parse(rawMeta.share.expiresAt) <= Date.now()) {
        return reply.code(410).send({ error: "该分享链接已过期" });
      }
      const password = request.body?.password ?? "";
      if (rawMeta.share.passwordHash && !verifySecret(password, rawMeta.share.passwordHash)) {
        return reply.code(401).send({ error: "访问密码不正确" });
      }
      const unlockSig = rawMeta.share.passwordHash
        ? signShareUnlockCookie(token, rawMeta.share.passwordHash)
        : "ok";
      reply.header("Set-Cookie", [
        `folio_share_${token}=${unlockSig}; Path=/; HttpOnly; SameSite=Lax${cookieSecureFlag}; Max-Age=${7 * 24 * 3600}`,
        `folio_share_token_${docId}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax${cookieSecureFlag}; Max-Age=${7 * 24 * 3600}`
      ]);
      return { ok: true };
    }
  );

  app.post<{
    Params: { token: string };
    Body: {
      quote?: string;
      body?: string;
      kind?: "comment" | "question";
      authorName?: string;
      from?: number;
      to?: number;
    };
  }>("/api/share/:token/comments", async (request, reply) => {
    const token = request.params.token;
    const docId = authDb.resolveDocIdByShareToken(token);
    if (!docId) {
      return reply.code(404).send({ error: "分享链接不存在" });
    }
    const rawMeta = await store.readRawMeta(docId);
    if (!rawMeta?.share?.enabled || rawMeta.share.token !== token) {
      return reply.code(404).send({ error: "分享链接不存在" });
    }
    if (rawMeta.share.expiresAt && Date.parse(rawMeta.share.expiresAt) <= Date.now()) {
      return reply.code(410).send({ error: "该分享链接已过期" });
    }
    if (!rawMeta.share.allowComment) {
      return reply.code(403).send({ error: "该分享文档未开启访客评论" });
    }
    if (rawMeta.share.passwordHash) {
      const unlockCookie = parseCookies(request.headers.cookie)[`folio_share_${token}`];
      if (!verifyShareUnlockCookie(unlockCookie, token, rawMeta.share.passwordHash)) {
        return reply.code(401).send({ error: "请先验证访问密码" });
      }
    }
    if (!request.body?.body?.trim()) {
      return reply.code(400).send({ error: "评论内容不能为空" });
    }
    const signedInUser = await resolveRequestUser(request);
    const thread = await store.createCommentThread(docId, {
      quote: request.body.quote || "",
      body: request.body.body,
      kind: request.body.kind,
      authorName: signedInUser?.displayName || request.body.authorName?.trim() || "访客",
      from: request.body.from,
      to: request.body.to
    });
    return reply.code(201).send(thread);
  });
}
