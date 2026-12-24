import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ServerHttpContext } from "../httpContext.js";
import { ACCESS_TTL, McpOAuthStore, oauthSecret } from "./oauthStore.js";

export const READ_SCOPE = "folio:read";
const verifierPattern = /^[A-Za-z0-9._~-]{43,128}$/;
const challengePattern = /^[A-Za-z0-9_-]{43}$/;

function escapeHtml(text: string) {
  const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return text.replace(/[&<>"']/g, (char) => entities[char]);
}

function html(reply: FastifyReply, title: string, body: string, options: { nonce?: string; callbackOrigin?: string } = {}) {
  const { nonce, callbackOrigin } = options;
  const formAction = callbackOrigin ? `'self' ${callbackOrigin}` : "'self'";
  return reply
    .header("Content-Security-Policy", `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action ${formAction}; connect-src 'self'; script-src ${nonce ? "'nonce-" + nonce + "'" : "'none'"}`)
    .header("Referrer-Policy", "same-origin")
    .header("X-Content-Type-Options", "nosniff")
    .type("text/html; charset=utf-8")
    .send(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><main><h1>${title}</h1>${body}</main></html>`);
}

function isRedirectUri(value: string) {
  try {
    const url = new URL(value);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    return url.href === value && !value.includes("#") && !url.username && !url.password &&
      (url.protocol === "https:" || (url.protocol === "http:" && loopback));
  } catch {
    return false;
  }
}

function matchesRedirect(registered: string, requested: string) {
  if (!isRedirectUri(requested)) return false;
  if (registered === requested) return true;
  const url = new URL(registered);
  if (url.protocol !== "http:") return false;
  const callback = new URL(requested);
  if (callback.protocol !== url.protocol || callback.hostname !== url.hostname) return false;
  url.port = "";
  callback.port = "";
  return url.href === callback.href;
}

function oauthError(reply: FastifyReply, error: string, status = 400) {
  return reply.code(status).send({ error });
}

function formFields(request: FastifyRequest): URLSearchParams | null {
  if (!(request.body instanceof URLSearchParams)) return null;
  const fields = request.body;
  const keys = [...fields.keys()];
  return new Set(keys).size === keys.length ? fields : null;
}

interface Approval {
  session: string;
  userId: string;
  clientId: string;
  redirect: string;
  challenge: string;
  state?: string;
  expires: number;
}

export function registerOAuthRoutes(
  app: FastifyInstance,
  ctx: ServerHttpContext,
  db: McpOAuthStore,
  origin: string
) {
  const resource = origin + "/mcp";
  const pending = new Map<string, Approval>();
  const startPrune = setInterval(() => {
    db.prune();
    for (const [ticket, approval] of pending) {
      if (approval.expires <= Date.now()) pending.delete(ticket);
    }
  }, 60_000);
  startPrune.unref();
  app.addHook("onClose", async () => {
    clearInterval(startPrune);
    db.close();
  });
  app.addHook("onRequest", async (request, reply) => {
    if (request.method !== "OPTIONS") reply.header("Cache-Control", "no-store");
  });
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_request, body, done) => {
    done(null, new URLSearchParams(String(body)));
  });

  const getBrowserUser = async (request: FastifyRequest) => {
    if (request.headers.authorization) return null;
    const session = ctx.parseCookies(request.headers.cookie).folio_session;
    if (!session) return null;
    const user = await ctx.resolveRequestUser(request);
    return user && !user.mustChangePassword ? { session, user } : null;
  };

  app.get("/.well-known/oauth-protected-resource/mcp", async () => ({
    resource,
    authorization_servers: [origin],
    scopes_supported: [READ_SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "Folio"
  }));

  app.get("/.well-known/oauth-authorization-server", async () => ({
    issuer: origin,
    authorization_endpoint: origin + "/mcp/oauth/authorize",
    token_endpoint: origin + "/mcp/oauth/token",
    registration_endpoint: origin + "/mcp/oauth/register",
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: [READ_SCOPE]
  }));

  app.post("/mcp/oauth/register", { bodyLimit: 8192 }, async (request, reply) => {
    if (!ctx.checkRateLimit(`mcp-register:${request.ip}`, 30, 60_000)) {
      return oauthError(reply, "temporarily_unavailable", 429);
    }
    const input = request.body as Record<string, unknown> | null;
    const redirects = input?.redirect_uris;
    if (!Array.isArray(redirects) || redirects.length === 0 || redirects.length > 5 ||
        !redirects.every((uri) => typeof uri === "string" && uri.length <= 2048 && isRedirectUri(uri))) {
      return oauthError(reply, "invalid_redirect_uri");
    }
    const method = input?.token_endpoint_auth_method;
    const grants = input?.grant_types;
    if ((method !== undefined && method !== "none") ||
        (grants !== undefined && (!Array.isArray(grants) || !grants.includes("authorization_code") ||
          grants.some((grant) => grant !== "authorization_code" && grant !== "refresh_token"))) ||
        (input?.response_types !== undefined && JSON.stringify(input.response_types) !== '["code"]')) {
      return oauthError(reply, "invalid_client_metadata");
    }
    const name = typeof input?.client_name === "string" ? input.client_name.trim().slice(0, 120) : "";
    const client = db.register(name || "MCP 客户端", redirects);
    if (!client) return oauthError(reply, "temporarily_unavailable", 503);
    return reply.code(201).send({
      client_id: client.id,
      client_name: client.name,
      redirect_uris: client.redirects,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code"],
      response_types: ["code"],
      scope: READ_SCOPE
    });
  });

  app.get<{ Querystring: Record<string, unknown> }>("/mcp/oauth/authorize", async (request, reply) => {
    const query = request.query;
    const clientId = query.client_id;
    const redirect = query.redirect_uri;
    const challenge = query.code_challenge;
    const state = query.state;
    const client = typeof clientId === "string" ? db.client(clientId) : null;
    if (!ctx.checkRateLimit(`mcp-authorize:${request.ip}`, 90, 60_000)) {
      return oauthError(reply, "temporarily_unavailable", 429);
    }
    if (!client || typeof redirect !== "string" || !client.redirects.some((uri) => matchesRedirect(uri, redirect))) {
      return oauthError(reply, "invalid_request");
    }
    if (query.response_type !== "code" || query.code_challenge_method !== "S256" ||
        typeof challenge !== "string" || !challengePattern.test(challenge) ||
        (state !== undefined && (typeof state !== "string" || state.length > 1024)) ||
        (query.resource !== undefined && query.resource !== resource)) {
      return oauthError(reply, "invalid_request");
    }
    if (query.scope !== undefined && query.scope !== READ_SCOPE) return oauthError(reply, "invalid_scope");

    const browser = await getBrowserUser(request);
    if (!browser) {
      const nonce = oauthSecret();
      return html(reply, "登录 Folio", `
        <p>使用 Folio 账号登录，以继续授权。</p>
        <form id="login" method="post">
          <p><label>用户名 <input name="username" autocomplete="username" required></label></p>
          <p><label>密码 <input type="password" name="password" autocomplete="current-password" required></label></p>
          <button>登录</button><p id="status" role="status"></p>
        </form>
        <script nonce="${nonce}">
          const form = document.getElementById("login");
          const status = document.getElementById("status");
          form.addEventListener("submit", async (event) => {
            event.preventDefault();
            form.querySelector("button").disabled = true;
            try {
              const res = await fetch("/api/auth/login", {
                method: "POST", headers: {"Content-Type": "application/json"},
                body: JSON.stringify(Object.fromEntries(new FormData(form)))
              });
              if (!res.ok) {
                status.textContent = res.status === 429 ? "尝试过于频繁，请稍后重试。" : "登录失败，请检查账号和密码。";
                return;
              }
              const {user} = await res.json();
              if (user.mustChangePassword) {
                status.textContent = "请先在 Folio 网页的账号设置中修改初始密码，再继续授权。";
                return;
              }
              location.reload();
            } catch {
              status.textContent = "无法连接 Folio，请稍后重试。";
            } finally {
              form.querySelector("button").disabled = false;
            }
          });
        </script>`, { nonce });
    }

    if (pending.size >= 5000) return oauthError(reply, "temporarily_unavailable", 503);
    const ticket = oauthSecret();
    pending.set(ticket, {
      session: browser.session, userId: browser.user.id, clientId: client.id,
      redirect, challenge, state, expires: Date.now() + 5 * 60_000
    });
    const callbackOrigin = new URL(redirect).origin;
    return html(reply, "授权 Folio 只读访问", `
      <p>客户端 <strong>${escapeHtml(client.name)}</strong> 请求使用 Folio 账号 <strong>${escapeHtml(browser.user.username)}</strong> 搜索和读取你有权查看的文档。</p>
      <p>授权后将返回 ${escapeHtml(callbackOrigin)}。请确认这是你发起的连接。</p>
      <form method="post" action="/mcp/oauth/approve">
        <input type="hidden" name="ticket" value="${ticket}">
        <button name="decision" value="approve">允许只读访问</button>
        <button name="decision" value="deny">拒绝</button>
      </form>
      <p><a href="/mcp/authorizations">管理已有授权</a></p>`, { callbackOrigin });
  });

  app.post("/mcp/oauth/approve", { bodyLimit: 4096 }, async (request, reply) => {
    const browser = await getBrowserUser(request);
    const fields = formFields(request);
    const ticket = fields?.get("ticket") ?? "";
    const decision = fields?.get("decision");
    const approval = pending.get(ticket);
    if (request.headers.origin !== origin || !browser || !approval || approval.expires <= Date.now() ||
        approval.session !== browser.session || approval.userId !== browser.user.id ||
        !db.client(approval.clientId) || (decision !== "approve" && decision !== "deny")) {
      return html(reply.code(400), "授权请求已失效", "<p>请从 Agent 再次发起连接。</p>");
    }
    pending.delete(ticket);
    const callback = new URL(approval.redirect);
    if (decision === "approve") {
      callback.searchParams.set("code", db.issueCode(browser.user.id, browser.session,
        approval.clientId, approval.redirect, approval.challenge, resource));
    } else {
      callback.searchParams.set("error", "access_denied");
    }
    if (approval.state !== undefined) callback.searchParams.set("state", approval.state);
    return reply.header("Referrer-Policy", "no-referrer").redirect(callback.href, 303);
  });

  app.post("/mcp/oauth/token", { bodyLimit: 8192 }, async (request, reply) => {
    if (!ctx.checkRateLimit(`mcp-token:${request.ip}`, 120, 60_000)) {
      return oauthError(reply, "temporarily_unavailable", 429);
    }
    const fields = formFields(request);
    if (!fields) return oauthError(reply, "invalid_request");
    if (fields.get("grant_type") !== "authorization_code") return oauthError(reply, "unsupported_grant_type");
    const clientId = fields.get("client_id") ?? "";
    if (request.headers.authorization || !db.client(clientId)) return oauthError(reply, "invalid_client");
    const code = fields.get("code") ?? "";
    const verifier = fields.get("code_verifier") ?? "";
    const redirect = fields.get("redirect_uri") ?? "";
    const targets = fields.getAll("resource");
    if (!challengePattern.test(code) || !verifierPattern.test(verifier) || !redirect ||
        (targets.length > 0 && targets.some((target) => target !== resource))) {
      return oauthError(reply, "invalid_grant");
    }
    const token = db.exchange(code, clientId, redirect, verifier, resource);
    if (!token) return oauthError(reply, "invalid_grant");
    return reply.header("Pragma", "no-cache").send({
      access_token: token, token_type: "Bearer", expires_in: ACCESS_TTL, scope: READ_SCOPE
    });
  });

  app.get("/mcp/authorizations", async (request, reply) => {
    const browser = await getBrowserUser(request);
    if (!browser) return html(reply.code(401), "请登录 Folio", '<p>登录 <a href="/">Folio 网页</a> 后再打开此页面。</p>');
    const grants = db.activeGrants(browser.user.id);
    const rows = grants.map(({ id, name, expires }) => `
      <li><form method="post" action="/mcp/authorizations/revoke">
        ${escapeHtml(name)} · 到期时间 ${new Date(expires).toISOString()}
        <input type="hidden" name="id" value="${id}"><button>撤销</button>
      </form></li>`).join("");
    return html(reply, "MCP 授权", rows ? `<ul>${rows}</ul>` : "<p>暂无有效授权。</p>");
  });

  app.post("/mcp/authorizations/revoke", { bodyLimit: 4096 }, async (request, reply) => {
    const browser = await getBrowserUser(request);
    if (!browser || request.headers.origin !== origin) return oauthError(reply, "access_denied", 403);
    const id = formFields(request)?.get("id");
    if (!id || !challengePattern.test(id)) return oauthError(reply, "invalid_request");
    db.revoke(browser.user.id, id);
    return reply.redirect("/mcp/authorizations", 303);
  });
}
