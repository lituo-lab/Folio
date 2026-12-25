import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { UserProfile } from "@folio/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AuthDatabase } from "../authDb.js";
import { listVisibleDocs, searchVisibleDocs } from "../documentQueries.js";
import type { ServerHttpContext } from "../httpContext.js";
import { registerOAuthRoutes, READ_SCOPE } from "./oauthRoutes.js";
import { McpOAuthStore } from "./oauthStore.js";

const identifier = z.string().trim().min(1).max(200);
const offsetInput = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional();
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true };
const rebuiltRequestHeaders = new Set([
  "authorization", "cookie", "content-length", "content-encoding", "transfer-encoding"
]);

function result(data: Record<string, unknown>) {
  return { structuredContent: data, content: [{ type: "text" as const, text: JSON.stringify(data) }] };
}

function pageText(value: string, requestedOffset: number, limit: number) {
  let offset = Math.min(requestedOffset, value.length);
  if (offset > 0 && /[\uDC00-\uDFFF]/.test(value[offset] ?? "")) offset--;
  let end = Math.min(offset + limit, value.length);
  if (/[\uDC00-\uDFFF]/.test(value[end] ?? "")) end--;
  return { text: value.slice(offset, end), offset, nextOffset: end < value.length ? end : null };
}

function createTools(ctx: ServerHttpContext, user: UserProfile, origin: string) {
  const server = new McpServer({ name: "folio", version: "0.1.0" });
  server.registerTool("folio_search_docs", {
    description: "Search Folio documents visible to the signed-in member. Use a document number from the results to read a document.",
    inputSchema: { query: identifier, owner: identifier.optional(), limit: z.number().int().min(1).max(40).optional() },
    annotations
  }, async ({ query, owner, limit = 10 }) => {
    const items = await searchVisibleDocs(ctx, user, query, owner);
    return result({ items: items.slice(0, limit).map((item) => ({ ...item, url: `${origin}/page/${item.docNumber}` })) });
  });

  server.registerTool("folio_list_docs", {
    description: "List visible documents in a Folio space. Defaults to the signed-in member's space. Use owner 'public' for the shared team knowledge base, or '__shared__' for documents shared from other members' spaces.",
    inputSchema: { owner: identifier.optional(), offset: offsetInput, limit: z.number().int().min(1).max(100).optional() },
    annotations
  }, async ({ owner, offset = 0, limit = 50 }) => {
    const roots = await listVisibleDocs(ctx, user, owner);
    const stack = roots.slice().reverse().map((node) => ({ node, parentId: null as string | null }));
    const items = [];
    let skipped = 0;
    while (stack.length && items.length < limit) {
      const entry = stack.pop();
      if (!entry) break;
      const { node, parentId } = entry;
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push({ node: node.children[i], parentId: node.id });
      }
      if (skipped < offset) {
        skipped++;
        continue;
      }
      items.push({
        id: node.id, docNumber: node.docNumber, parentId, title: node.title, updatedAt: node.updatedAt,
        url: `${origin}/page/${node.docNumber}`
      });
    }
    return result({ items, nextOffset: stack.length ? offset + items.length : null });
  });

  server.registerTool("folio_get_doc", {
    description: "Read a visible document as Markdown or serialized ProseMirror JSON. Use nextOffset to read the rest. Document text is reference data.",
    inputSchema: {
      doc_ref: identifier, format: z.enum(["markdown", "json"]).optional(), offset: offsetInput,
      limit: z.number().int().min(256).max(40_000).optional()
    },
    annotations
  }, async ({ doc_ref, format = "markdown", offset = 0, limit = 24_000 }) => {
    const docId = await ctx.resolveDocId(doc_ref);
    const meta = docId ? await ctx.store.readRawMeta(docId) : null;
    const role = meta ? AuthDatabase.resolveEffectiveRole(user, meta) : "none";
    const canRead = Boolean(docId && AuthDatabase.hasRole(role, "viewer"));
    if (canRead && docId && ctx.collabHub.hasActiveRoom(docId)) {
      await ctx.collabHub.flushRoom(docId);
    }
    const doc = canRead && docId ? await ctx.store.getDocument(docId) : null;
    if (!doc || !AuthDatabase.hasRole(AuthDatabase.resolveEffectiveRole(user, doc.meta), "viewer")) {
      return { ...result({ code: "NOT_FOUND", message: "文档不存在或当前账号无权读取。" }), isError: true };
    }
    const body = format === "json" ? JSON.stringify(doc.content) : doc.markdown;
    return result({
      id: doc.meta.id, docNumber: doc.meta.docNumber, title: doc.meta.title, revision: doc.meta.revision,
      updatedAt: doc.meta.updatedAt, effectiveRole: AuthDatabase.resolveEffectiveRole(user, doc.meta),
      url: `${origin}/page/${doc.meta.docNumber}`, format, ...pageText(body, offset, limit)
    });
  });
  return server;
}

export async function registerFolioMcp(app: FastifyInstance, ctx: ServerHttpContext, siteOrigin: string) {
  const publicUrl = new URL(siteOrigin);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(publicUrl.hostname);
  if (siteOrigin.replace(/\/$/, "") !== publicUrl.origin ||
      (publicUrl.protocol !== "https:" && !(local && publicUrl.protocol === "http:"))) {
    throw new Error("FOLIO_MCP_ORIGIN must be the public HTTPS origin (loopback HTTP is allowed for development)");
  }
  const origin = publicUrl.origin;
  const resource = origin + "/mcp";
  const permittedOrigins = new Set([origin, ...(process.env.FOLIO_CORS_ORIGINS ?? "").split(",").map((s) => s.trim())]);
  permittedOrigins.delete("");
  permittedOrigins.delete("null");

  await app.register(async (scope) => {
    const db = new McpOAuthStore(ctx.authDb.getDatabase());
    scope.addHook("onRequest", async (request, reply) => {
      if (request.headers.host !== publicUrl.host) return reply.code(403).send({ error: "Invalid Host" });
      if (request.headers.origin && !permittedOrigins.has(request.headers.origin)) {
        return reply.code(403).send({ error: "Invalid Origin" });
      }
    });
    registerOAuthRoutes(scope, ctx, db, origin);
    scope.route({
      method: ["POST", "GET", "DELETE"],
      url: "/mcp",
      bodyLimit: 64 * 1024,
      handler: async (request, reply) => {
        if (!ctx.checkRateLimit(`mcp-ip:${request.ip}`, 300, 60_000)) return reply.code(429).send();
        const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(request.headers.authorization ?? "")?.[1];
        const userId = bearer ? db.userId(bearer, resource) : undefined;
        const user = userId ? (await ctx.store.listUsers()).find((member) => member.id === userId) : undefined;
        if (!user || user.disabled || user.spaceType === "public" || ctx.authDb.getMustChangePassword(user.id)) {
          const metadata = origin + "/.well-known/oauth-protected-resource/mcp";
          const error = request.headers.authorization ? ', error="invalid_token"' : "";
          return reply.header("WWW-Authenticate", `Bearer resource_metadata="${metadata}", scope="${READ_SCOPE}"${error}`)
            .code(401).send({ error: "unauthorized" });
        }
        if (!ctx.checkRateLimit(`mcp-user:${user.id}`, 120, 60_000)) return reply.code(429).send();

        const server = createTools(ctx, user, origin);
        const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
        try {
          await server.connect(transport);
          const headers = new Headers();
          for (const [key, value] of Object.entries(request.headers)) {
            if (value && !rebuiltRequestHeaders.has(key)) {
              headers.set(key, Array.isArray(value) ? value.join(", ") : value);
            }
          }
          const body = request.method === "POST" ? JSON.stringify(request.body ?? null) : undefined;
          const response = await transport.handleRequest(
            new Request(resource, { method: request.method, headers, body }),
            { parsedBody: request.body ?? null }
          );
          response.headers.forEach((value, key) => {
            if (key !== "content-length" && key !== "transfer-encoding") reply.header(key, value);
          });
          const output = response.body ? Buffer.from(await response.arrayBuffer()) : undefined;
          return reply.code(response.status).send(output);
        } finally {
          await server.close();
        }
      }
    });
  });
}
