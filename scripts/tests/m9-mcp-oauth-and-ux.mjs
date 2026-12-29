#!/usr/bin/env node
/**
 * M9 专项端到端测试：
 * 1. 远程只读 MCP + OAuth 2.1 (DCR -> PKCE S256 -> 原子兑换防重放 -> 缩进 JSON -> 权限隔离 -> 活跃协同 flush -> 撤销/登出失效 -> 404/Host/Origin 防护)
 * 2. 侧边栏底部右键菜单视口翻转/不截断
 * 3. 打开与切换文档不闪回空白正文
 */
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  api,
  assert,
  launchChromeTab,
  sleep,
  waitForSelector,
  waitHealth
} from "./_shared/browser.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const serverReq = createRequire(path.join(repoRoot, "apps/server/package.json"));
const Y = serverReq("yjs");
const syncProtocol = serverReq("y-protocols/sync");
const encoding = serverReq("lib0/encoding");
const decoding = serverReq("lib0/decoding");
const fastifyWsReq = createRequire(serverReq.resolve("@fastify/websocket"));
const { WebSocket: WebSocketCtor } = fastifyWsReq("ws");

function sha256Base64Url(input) {
  return crypto.createHash("sha256").update(input).digest("base64url");
}

async function openSecondChromeTab(cdp, cdpPort, url) {
  const { targetId } = await cdp.send("Target.createTarget", { url });
  const listRes = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
  const targets = await listRes.json();
  const target = targets.find((item) => item.id === targetId);
  assert(target?.webSocketDebuggerUrl, `missing webSocketDebuggerUrl for target ${targetId}`);
  const ws = new WebSocketCtor(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  let nextId = 1;
  const pending = new Map();
  ws.on("message", (raw) => {
    const msg = JSON.parse(String(raw));
    if (!msg.id) return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.error) entry.reject(new Error(msg.error.message));
    else entry.resolve(msg.result);
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  await send("Runtime.enable");
  await send("Page.enable");
  const evalExpr = async (expression) => {
    const res = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      throw new Error(`Tab2 eval error: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  };
  const close = async () => {
    try { ws.close(); } catch {}
    try { await cdp.send("Target.closeTarget", { targetId }); } catch {}
  };
  return { targetId, send, eval: evalExpr, close };
}

function connectCollab(wsUrl, token) {
  return new Promise((resolve, reject) => {
    const ydoc = new Y.Doc();
    const ws = new WebSocketCtor(wsUrl, { headers: { Authorization: `Bearer ${token}` } });
    let synced = false;
    ws.on("open", () => {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, 0);
      syncProtocol.writeSyncStep1(enc, ydoc);
      ws.send(encoding.toUint8Array(enc));
    });
    ws.on("message", (raw) => {
      const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      const dec = decoding.createDecoder(new Uint8Array(buf));
      const msgType = decoding.readVarUint(dec);
      if (msgType !== 0) return;
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, 0);
      const syncType = syncProtocol.readSyncMessage(dec, enc, ydoc, "remote");
      if (encoding.length(enc) > 1 && ws.readyState === ws.OPEN) {
        ws.send(encoding.toUint8Array(enc));
      }
      if ((syncType === 1 || syncType === 2) && !synced) {
        synced = true;
        resolve({ ydoc, ws });
      }
    });
    ydoc.on("update", (u, origin) => {
      if (origin === "remote" || ws.readyState !== ws.OPEN) return;
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, 0);
      syncProtocol.writeUpdate(enc, u);
      ws.send(encoding.toUint8Array(enc));
    });
    ws.on("error", (err) => {
      if (!synced) reject(err);
    });
  });
}

async function mcpRpc(baseUrl, accessToken, payload, pretty = false) {
  const body = pretty ? JSON.stringify(payload, null, 2) + "\n" : JSON.stringify(payload);
  const res = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${accessToken}`
    },
    body
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, headers: res.headers, json, text };
}

async function issueOAuthAccessToken(baseUrl, sessionCookie, clientId, redirectUri) {
  const verifier = crypto.randomBytes(48).toString("base64url");
  const challenge = sha256Base64Url(verifier);
  const state = "st_" + crypto.randomBytes(8).toString("hex");
  const resource = `${baseUrl}/mcp`;
  const authUrl = new URL(`${baseUrl}/mcp/oauth/authorize`);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("scope", "folio:read");
  authUrl.searchParams.set("resource", resource);
  authUrl.searchParams.set("state", state);

  const authPage = await fetch(authUrl, {
    headers: { Cookie: `folio_session=${sessionCookie}` }
  });
  assert(authPage.status === 200, `authorize page status=${authPage.status}`);
  const html = await authPage.text();
  const ticketMatch = html.match(/name="ticket" value="([^"]+)"/);
  assert(ticketMatch, "expected approval ticket in authorize page");

  const approveRes = await fetch(`${baseUrl}/mcp/oauth/approve`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: baseUrl,
      Cookie: `folio_session=${sessionCookie}`
    },
    body: new URLSearchParams({ ticket: ticketMatch[1], decision: "approve" }).toString()
  });
  assert(approveRes.status === 303, `approve status=${approveRes.status}`);
  const location = approveRes.headers.get("location") || "";
  const callback = new URL(location);
  assert(callback.searchParams.get("state") === state, "state mismatch on callback");
  const code = callback.searchParams.get("code");
  assert(code, "expected authorization code in callback");

  const tokenForm = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    redirect_uri: redirectUri,
    code_verifier: verifier,
    resource
  }).toString();
  const tokenRes = await fetch(`${baseUrl}/mcp/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: tokenForm
  });
  assert(tokenRes.status === 200, `token status=${tokenRes.status}`);
  const tokenJson = await tokenRes.json();
  assert(
    tokenJson.access_token &&
      tokenJson.scope === "folio:read" &&
      tokenJson.expires_in === 14 * 24 * 60 * 60,
    `unexpected token payload: ${JSON.stringify(tokenJson)}`
  );

  // Replay with same authorization code MUST be rejected
  const replayRes = await fetch(`${baseUrl}/mcp/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: tokenForm
  });
  assert(replayRes.status === 400, `code replay must fail 400, got ${replayRes.status}`);

  return { accessToken: tokenJson.access_token, code, verifier };
}

async function testDisabledMcpReturns404() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "folio-m9-disabled-"));
  const port = 4471;
  const baseUrl = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, ["apps/server/dist/index.js"], {
    cwd: repoRoot,
    env: { ...process.env, FOLIO_PORT: String(port), FOLIO_HOST: "127.0.0.1", FOLIO_WORKSPACE: tmpDir },
    stdio: "pipe"
  });
  try {
    await waitHealth(baseUrl);
    for (const p of ["/mcp", "/mcp/authorizations", "/.well-known/oauth-authorization-server", "/.well-known/oauth-protected-resource"]) {
      const r = await api(baseUrl, p);
      assert(r.status === 404 && r.json?.error === "Not found", `disabled MCP path ${p} expected 404 JSON, got ${r.status}`);
    }
    console.log("M9-1. Disabled MCP & unknown /.well-known/* return 404 JSON OK");
  } finally {
    srv.kill("SIGTERM");
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  await testDisabledMcpReturns404();

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "folio-m9-test-"));
  const wsDir = path.join(tmpRoot, "workspace");
  const port = 4472;
  const baseUrl = `http://127.0.0.1:${port}`;
  const srvLogs = [];
  const srv = spawn(process.execPath, ["apps/server/dist/index.js"], {
    cwd: repoRoot,
    env: {
      ...process.env,
      FOLIO_PORT: String(port),
      FOLIO_HOST: "127.0.0.1",
      FOLIO_WORKSPACE: wsDir,
      FOLIO_MCP_ORIGIN: baseUrl,
      FOLIO_TRUST_PROXY: "127.0.0.1"
    },
    stdio: "pipe"
  });
  srv.stdout.on("data", (d) => srvLogs.push(String(d)));
  srv.stderr.on("data", (d) => srvLogs.push(String(d)));

  let chrome = null;
  try {
    await waitHealth(baseUrl);

    // Register two distinct users: alice & bob
    const regAlice = await api(baseUrl, "/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ username: "alice", displayName: "Alice", password: "alicepassword", inviteCode: "FOLIO-TEAM" })
    });
    assert(regAlice.status === 201 && regAlice.json?.token, "register alice");
    const aliceToken = regAlice.json.token;

    const regBob = await api(baseUrl, "/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ username: "bob", displayName: "Bob", password: "bobpassword", inviteCode: "FOLIO-TEAM" })
    });
    assert(regBob.status === 201 && regBob.json?.token, "register bob");
    const bobToken = regBob.json.token;
    const bobUser = regBob.json.user;
    assert(bobUser?.id, "bob user id");

    const alicePrivate = (await api(baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({
        title: "Alice Private Note",
        content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "ALICE_SECRET_901" }] }] }
      })
    }, aliceToken)).json;
    const publicDoc = (await api(baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({
        title: "Team Shared Spec",
        spaceOwnerId: "public",
        content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "PUBLIC_WIKI_902" }] }] }
      })
    }, aliceToken)).json;
    const bobPrivate = (await api(baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({
        title: "Bob Secret",
        content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "BOB_SECRET_903" }] }] }
      })
    }, bobToken)).json;

    // 2. OAuth metadata, 401 challenge, Host/Origin rejection, unknown /.well-known/ 404
    const unauthMcp = await api(baseUrl, "/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }) });
    assert(unauthMcp.status === 401 && (unauthMcp.headers.get("www-authenticate") || "").includes("oauth-protected-resource/mcp"), "401 WWW-Authenticate");
    const badHostStatus = await new Promise((resolve, reject) => {
      const req = http.request({
        host: "127.0.0.1",
        port,
        path: "/.well-known/oauth-authorization-server",
        method: "GET",
        headers: { Host: "evil.example" }
      }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on("error", reject);
      req.end();
    });
    assert(badHostStatus === 403, `bad Host must be 403, got ${badHostStatus}`);
    const badOrigin = await api(baseUrl, "/mcp", { method: "POST", headers: { Origin: "https://evil.example" }, body: "{}" });
    assert(badOrigin.status === 403, `bad Origin must be 403, got ${badOrigin.status}`);
    const unknownWellKnown = await api(baseUrl, "/.well-known/oauth-protected-resource");
    assert(unknownWellKnown.status === 404 && unknownWellKnown.json?.error === "Not found", "unknown well-known must be 404 JSON");

    // 3. DCR & OAuth PKCE flow
    const badDcr = await api(baseUrl, "/mcp/oauth/register", {
      method: "POST",
      body: JSON.stringify({ client_name: "Bad", redirect_uris: ["http://evil.example/cb"] })
    });
    assert(badDcr.status === 400, "non-loopback http redirect must fail");

    const dcr = await api(baseUrl, "/mcp/oauth/register", {
      method: "POST",
      body: JSON.stringify({
        client_name: "Automated MCP Client",
        redirect_uris: ["http://127.0.0.1/callback"],
        grant_types: ["authorization_code", "refresh_token"],
        token_endpoint_auth_method: "none"
      })
    });
    assert(dcr.status === 201 && dcr.json?.client_id, "DCR registration");
    const clientId = dcr.json.client_id;

    const redirectUri = "http://127.0.0.1:59876/callback";
    const { accessToken: aliceMcpToken, code: issuedCode } = await issueOAuthAccessToken(
      baseUrl,
      aliceToken,
      clientId,
      redirectUri
    );
    console.log("M9-2. OAuth discovery, DCR, PKCE S256 & replay prevention OK");

    // 4. Indented JSON POST on /mcp + read-only tool list + ACL isolation + unknown owner + collab flush
    const listToolsRes = await mcpRpc(baseUrl, aliceMcpToken, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {}
    }, true);
    assert(listToolsRes.status === 200, `indented JSON tools/list failed: ${listToolsRes.status} ${listToolsRes.text}`);
    const toolNames = (listToolsRes.json?.result?.tools || []).map((t) => t.name).sort();
    assert(
      JSON.stringify(toolNames) === JSON.stringify(["folio_get_doc", "folio_list_docs", "folio_search_docs"]),
      `unexpected tools: ${JSON.stringify(toolNames)}`
    );

    const searchRes = await mcpRpc(baseUrl, aliceMcpToken, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "folio_search_docs", arguments: { query: "SECRET" } }
    }, true);
    const searchItems = searchRes.json?.result?.structuredContent?.items || [];
    assert(
      searchItems.some((it) => it.id === alicePrivate.meta.id) &&
      !searchItems.some((it) => it.id === bobPrivate.meta.id),
      `ACL search leak/miss: ${JSON.stringify(searchItems)}`
    );

    const unknownOwnerList = await mcpRpc(baseUrl, aliceMcpToken, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "folio_list_docs", arguments: { owner: "nonexistent_space_xyz" } }
    });
    assert((unknownOwnerList.json?.result?.structuredContent?.items || []).length === 0, "unknown owner must return empty list, not admin space");

    const publicList = await mcpRpc(baseUrl, aliceMcpToken, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "folio_list_docs", arguments: { owner: "public" } }
    });
    assert(
      (publicList.json?.result?.structuredContent?.items || []).some((it) => it.id === publicDoc.meta.id),
      "public space list should include Team Shared Spec"
    );

    const bobDocDenied = await mcpRpc(baseUrl, aliceMcpToken, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "folio_get_doc", arguments: { doc_ref: String(bobPrivate.meta.docNumber) } }
    });
    assert(bobDocDenied.json?.result?.isError === true, "reading bob private doc must return isError");

    // Live collab edit should be immediately flushed and visible to folio_get_doc
    const collab = await connectCollab(`ws://127.0.0.1:${port}/collab/${alicePrivate.meta.id}`, aliceToken);
    collab.ydoc.transact(() => {
      const p = new Y.XmlElement("paragraph");
      const t = new Y.XmlText();
      t.insert(0, "LIVE_COLLAB_EDIT_904");
      p.insert(0, [t]);
      collab.ydoc.getXmlFragment("default").push([p]);
    }, "local");
    await sleep(120);
    const readFlushed = await mcpRpc(baseUrl, aliceMcpToken, {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "folio_get_doc", arguments: { doc_ref: String(alicePrivate.meta.docNumber) } }
    });
    const docText = readFlushed.json?.result?.structuredContent?.text || "";
    assert(docText.includes("LIVE_COLLAB_EDIT_904"), `expected flushed live collab edit in folio_get_doc, got ${docText}`);
    assert(
      readFlushed.json?.result?.structuredContent?.url === `${baseUrl}/page/${alicePrivate.meta.docNumber}`,
      `expected /page/<num> url in folio_get_doc, got ${readFlushed.json?.result?.structuredContent?.url}`
    );
    collab.ws.close();
    console.log("M9-3. MCP indented JSON, ACL isolation, unknown owner guard & collab flush OK");

    // 5. Revocation & web logout immediate invalidation + log redaction
    const authListPage = await fetch(`${baseUrl}/mcp/authorizations`, {
      headers: { Cookie: `folio_session=${aliceToken}` }
    });
    const authListHtml = await authListPage.text();
    const revokeIdMatch = authListHtml.match(/name="id" value="([^"]+)"/);
    assert(revokeIdMatch, "expected active grant id on /mcp/authorizations");
    const revokeRes = await fetch(`${baseUrl}/mcp/authorizations/revoke`, {
      method: "POST",
      redirect: "manual",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Origin: baseUrl,
        Cookie: `folio_session=${aliceToken}`
      },
      body: new URLSearchParams({ id: revokeIdMatch[1] }).toString()
    });
    assert(revokeRes.status === 303, `revoke status=${revokeRes.status}`);
    const afterRevoke = await mcpRpc(baseUrl, aliceMcpToken, { jsonrpc: "2.0", id: 7, method: "tools/list", params: {} });
    assert(afterRevoke.status === 401, `revoked MCP token must return 401, got ${afterRevoke.status}`);

    const { accessToken: secondToken } = await issueOAuthAccessToken(baseUrl, aliceToken, clientId, redirectUri);
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: { Cookie: `folio_session=${aliceToken}` }
    });
    assert(logoutRes.status === 200, "logout ok");
    const afterLogout = await mcpRpc(baseUrl, secondToken, { jsonrpc: "2.0", id: 8, method: "tools/list", params: {} });
    assert(afterLogout.status === 401, `logged-out session must invalidate MCP token, got ${afterLogout.status}`);

    const allLogs = srvLogs.join("");
    assert(
      !allLogs.includes(aliceMcpToken) && !allLogs.includes(secondToken) && !allLogs.includes(issuedCode),
      "server logs must never contain OAuth codes or access tokens"
    );
    console.log("M9-4. Grant revocation, logout invalidation & OAuth log redaction OK");

    // 6. Browser UI checks: bottom sidebar context menu clamping & smooth doc open without blank body
    const loginAdmin = await api(baseUrl, "/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "admin", password: "1" })
    });
    const adminToken = loginAdmin.json.token;
    const createdDocs = [];
    for (let i = 1; i <= 24; i += 1) {
      const created = (await api(baseUrl, "/api/docs", {
        method: "POST",
        body: JSON.stringify({
          title: `Sidebar Item ${i}`,
          content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: `SMOKE_BODY_${i}_CONTENT` }] }] }
        })
      }, adminToken)).json;
      createdDocs.push(created);
    }

    chrome = await launchChromeTab(9372, path.join(tmpRoot, "prof"), baseUrl, 1280, 720);
    await waitForSelector(chrome.cdp, "#folio-login-user");
    await chrome.cdp.eval(`(() => {
      const setVal = (sel, val) => {
        const el = document.querySelector(sel);
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, val);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      };
      setVal("#folio-login-user", "admin");
      setVal("#folio-login-pwd", "1");
      document.querySelector('button[type="submit"]')?.click();
    })()`);
    await waitForSelector(chrome.cdp, ".space-home-hero");
    await chrome.cdp.eval(`document.querySelector('.perm-header button[aria-label="关闭"]')?.click()`);
    await waitForSelector(chrome.cdp, ".tree-scroll .tree-row");

    // Scroll sidebar to bottom and right-click the lowest visible tree row
    const menuRect = await chrome.cdp.eval(`(async () => {
      const nav = document.querySelector(".tree-scroll");
      nav.scrollTop = nav.scrollHeight;
      await new Promise((r) => setTimeout(r, 120));
      const rows = Array.from(document.querySelectorAll(".tree-scroll .tree-row"));
      const last = rows[rows.length - 1];
      last.scrollIntoView({ block: "end" });
      await new Promise((r) => setTimeout(r, 80));
      const r = last.getBoundingClientRect();
      last.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: r.left + 40,
        clientY: r.top + r.height / 2
      }));
      await new Promise((r) => setTimeout(r, 120));
      const menu = document.querySelector(".sidebar-context-menu");
      if (!menu) return null;
      const mr = menu.getBoundingClientRect();
      const delBtn = Array.from(menu.querySelectorAll("button")).find((b) => b.textContent.includes("删除"));
      const dr = delBtn ? delBtn.getBoundingClientRect() : null;
      return {
        top: mr.top,
        bottom: mr.bottom,
        vh: window.innerHeight,
        delBottom: dr ? dr.bottom : null
      };
    })()`);
    assert(
      menuRect && menuRect.top >= 4 && menuRect.bottom <= menuRect.vh - 4 && menuRect.delBottom <= menuRect.vh - 4,
      `bottom sidebar context menu clipped: ${JSON.stringify(menuRect)}`
    );
    await chrome.cdp.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    console.log("M9-5. Bottom sidebar context menu fully visible inside viewport OK");

    // Observe DOM mutations during doc switch: title must NEVER appear with an empty .ProseMirror body, and skeleton must NOT replace existing content
    const switchCheck = await chrome.cdp.eval(`(async () => {
      let sawBlankBodyWithTitle = false;
      let sawSkeletonOnSwitch = false;
      const pane = document.querySelector(".editor-pane");
      const obs = new MutationObserver(() => {
        if (document.querySelector(".doc-skeleton")) {
          sawSkeletonOnSwitch = true;
        }
        const titleEl = document.querySelector(".doc-title-readonly");
        const pm = document.querySelector(".ProseMirror");
        if (titleEl && titleEl.textContent.includes("Sidebar Item 18")) {
          if (!pm || !pm.textContent.includes("SMOKE_BODY_18_CONTENT")) {
            sawBlankBodyWithTitle = true;
          }
        }
      });
      obs.observe(pane, { childList: true, subtree: true, characterData: true });
      const targetRow = Array.from(document.querySelectorAll(".tree-scroll .tree-row"))
        .find((el) => el.textContent.includes("Sidebar Item 18"));
      targetRow.click();
      for (let i = 0; i < 40; i += 1) {
        const titleEl = document.querySelector(".doc-title-readonly");
        const pm = document.querySelector(".ProseMirror");
        if (titleEl?.textContent.includes("Sidebar Item 18") && pm?.textContent.includes("SMOKE_BODY_18_CONTENT")) {
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      await new Promise((r) => setTimeout(r, 350));
      obs.disconnect();
      return {
        sawBlankBodyWithTitle,
        sawSkeletonOnSwitch,
        finalText: document.querySelector(".ProseMirror")?.textContent || ""
      };
    })()`);
    assert(
      !switchCheck.sawBlankBodyWithTitle && !switchCheck.sawSkeletonOnSwitch && switchCheck.finalText.includes("SMOKE_BODY_18_CONTENT"),
      `doc open flashed blank body or skeleton: ${JSON.stringify(switchCheck)}`
    );
    const ironCheck = await chrome.cdp.eval(`(async () => {
      const editBtn = Array.from(document.querySelectorAll(".mode-switch-btn")).find((b) => b.textContent.trim() === "编辑");
      editBtn?.click();
      await new Promise((r) => setTimeout(r, 300));
      const htmlOv = document.documentElement.scrollHeight > window.innerHeight + 2;
      const bodyOv = document.body.scrollHeight > window.innerHeight + 2;
      const title = document.querySelector(".doc-title-input");
      const paper = document.querySelector(".paper-container");
      const pm = document.querySelector(".ProseMirror");
      const editable = pm?.getAttribute("contenteditable");
      return {
        htmlOv,
        bodyOv,
        titleMb: title ? getComputedStyle(title).marginBottom : null,
        paperMaxW: paper ? getComputedStyle(paper).maxWidth : null,
        pmMinH: pm ? getComputedStyle(pm).minHeight : null,
        pmFontSize: pm ? getComputedStyle(pm).fontSize : null,
        pmLineHeight: pm ? getComputedStyle(pm).lineHeight : null,
        editable
      };
    })()`);
    assert(
      !ironCheck.htmlOv && !ironCheck.bodyOv && ironCheck.titleMb === "24px" &&
      ironCheck.paperMaxW === "1180px" && ironCheck.pmMinH === "0px" &&
      ironCheck.pmFontSize === "15px" && ironCheck.pmLineHeight === "25.5px" &&
      ironCheck.editable === "true",
      `layout iron rules or edit mode failed: ${JSON.stringify(ironCheck)}`
    );
    console.log("M9-6. Smooth doc switch (zero blank flash), layout iron rules & edit mode OK");

    // M9-7: New doc -> immediate title + body typing -> switch away & back and fast reload (<700ms) -> zero recovery banner & full sync
    const fastCreateResult = await chrome.cdp.eval(`(async () => {
      const addBtn = document.querySelector('button[data-tip="新建文档"], button[aria-label="新建文档"]');
      if (!addBtn) return { error: "no-create-btn" };
      addBtn.click();
      await new Promise((r) => setTimeout(r, 80));
      const createItem = Array.from(document.querySelectorAll(".sidebar-context-menu button"))
        .find((b) => b.textContent.trim() === "新建文档");
      if (!createItem) return { error: "no-create-menu-item" };
      createItem.click();
      let titleInput = null;
      for (let i = 0; i < 40; i += 1) {
        const el = document.querySelector(".doc-title-input");
        if (el && el.value === "未命名文档") {
          titleInput = el;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      if (!titleInput) return { error: "no-new-doc-input" };
      // Immediately change title & focus body within initial handshake / debounce window
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(titleInput, "极速新建不误弹草稿");
      titleInput.dispatchEvent(new Event("input", { bubbles: true }));
      const pm = document.querySelector(".ProseMirror");
      const p = pm?.querySelector("p") || pm;
      pm?.focus();
      if (p) {
        const range = document.createRange();
        range.selectNodeContents(p);
        range.collapse(false);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
      return { ok: true };
    })()`);
    assert(!fastCreateResult?.error && fastCreateResult?.ok, `new doc creation failed: ${JSON.stringify(fastCreateResult)}`);
    await chrome.cdp.send("Input.insertText", { text: "FAST_NEW_DOC_BODY_SYNC_OK" });
    await sleep(260);
    const fastSwitchBackResult = await chrome.cdp.eval(`(async () => {
      const typedNow = document.querySelector(".ProseMirror")?.textContent || "";
      if (!typedNow.includes("FAST_NEW_DOC_BODY_SYNC_OK")) {
        return { error: "insert-text-did-not-land", typedNow };
      }
      // Switch away to Sidebar Item 18 within < 700ms debounce window
      const otherRow = Array.from(document.querySelectorAll(".tree-scroll .tree-row"))
        .find((el) => el.textContent.includes("Sidebar Item 18"));
      otherRow?.click();
      for (let i = 0; i < 40; i += 1) {
        const t = document.querySelector(".doc-title-input")?.value || document.querySelector(".doc-title-readonly")?.textContent || "";
        if (t.includes("Sidebar Item 18")) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      await new Promise((r) => setTimeout(r, 200));
      const newRow = Array.from(document.querySelectorAll(".tree-scroll .tree-row"))
        .find((el) => el.textContent.includes("极速新建不误弹草稿"));
      if (!newRow) return { error: "new-doc-title-not-in-tree" };
      newRow.click();
      for (let i = 0; i < 40; i += 1) {
        const t = document.querySelector(".doc-title-input")?.value || "";
        if (t.includes("极速新建不误弹草稿")) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      await new Promise((r) => setTimeout(r, 350));
      return {
        url: window.location.href,
        title: document.querySelector(".doc-title-input")?.value || "",
        body: document.querySelector(".ProseMirror")?.textContent || "",
        hasBanner: Boolean(document.querySelector(".recovery-banner"))
      };
    })()`);
    assert(
      !fastSwitchBackResult.error &&
      fastSwitchBackResult.title === "极速新建不误弹草稿" &&
      fastSwitchBackResult.body.includes("FAST_NEW_DOC_BODY_SYNC_OK") &&
      !fastSwitchBackResult.hasBanner,
      `fast new-doc switch failed or showed spurious draft banner: ${JSON.stringify(fastSwitchBackResult)}`
    );

    // Edit title again & reload within 250ms (< 700ms debounce) to verify beforeunload keepalive + zero draft banner
    await chrome.cdp.eval(`(async () => {
      window.__m9BeforeReload = true;
      const titleInput = document.querySelector(".doc-title-input");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(titleInput, "极速刷新标题也落盘");
      titleInput.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 220));
    })()`);
    await chrome.cdp.send("Page.reload", { ignoreCache: false });
    for (let i = 0; i < 60; i += 1) {
      await sleep(80);
      try {
        const ready = await chrome.cdp.eval(`!window.__m9BeforeReload && Boolean(document.querySelector(".doc-title-input"))`);
        if (ready) break;
      } catch {
        // Ignore transient CDP error while page is reloading
      }
    }
    await sleep(700);
    const afterFastReload = await chrome.cdp.eval(`(() => {
      const titleEl = document.querySelector(".doc-title-input");
      const title = titleEl && "value" in titleEl ? titleEl.value : (titleEl?.textContent || "").trim();
      return {
        title,
        body: document.querySelector(".ProseMirror")?.textContent || "",
        hasBanner: Boolean(document.querySelector(".recovery-banner"))
      };
    })()`);
    assert(
      afterFastReload.title === "极速刷新标题也落盘" &&
      afterFastReload.body.includes("FAST_NEW_DOC_BODY_SYNC_OK") &&
      !afterFastReload.hasBanner,
      `fast reload lost title/body or showed spurious draft banner: ${JSON.stringify(afterFastReload)}`
    );
    console.log("M9-7. New doc immediate edit + fast switch/reload (<700ms) zero spurious draft banner OK");

    // Ensure edit mode is active before M9-8 offline edit test
    await chrome.cdp.eval(`(async () => {
      const editBtn = Array.from(document.querySelectorAll(".mode-switch-btn")).find((b) => b.textContent.trim() === "编辑");
      if (editBtn && !editBtn.classList.contains("active")) {
        editBtn.click();
        await new Promise((r) => setTimeout(r, 350));
      }
    })()`);

    // M9-8: Real offline edit -> tab leaves while offline (beforeunload protects) -> come back online & reopen -> recovery banner appears with summary -> click "恢复并同步" -> content persists
    const docUrlBeforeOffline = await chrome.cdp.eval(`window.location.href`);
    let sawBeforeUnloadDialog = false;
    let blockOfflineRequests = true;
    const onOfflineCdpMsg = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.method === "Page.javascriptDialogOpening") {
        sawBeforeUnloadDialog = true;
        void chrome.cdp.send("Page.handleJavaScriptDialog", { accept: true });
      } else if (msg.method === "Fetch.requestPaused" && msg.params?.requestId) {
        if (blockOfflineRequests) {
          void chrome.cdp.send("Fetch.failRequest", {
            requestId: msg.params.requestId,
            errorReason: "InternetDisconnected"
          }).catch(() => {});
        } else {
          void chrome.cdp.send("Fetch.continueRequest", {
            requestId: msg.params.requestId
          }).catch(() => {});
        }
      }
    };
    chrome.cdp.ws.addEventListener("message", onOfflineCdpMsg);
    await chrome.cdp.send("Fetch.enable", {
      patterns: [{ urlPattern: `${baseUrl}/*` }]
    });
    await chrome.cdp.send("Network.emulateNetworkConditions", {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0
    });
    await chrome.cdp.eval(`window.dispatchEvent(new Event("offline"))`);
    await sleep(350);
    await chrome.cdp.eval(`(async () => {
      const titleInput = document.querySelector(".doc-title-input");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(titleInput, "离线编辑防丢标题");
      titleInput.dispatchEvent(new Event("input", { bubbles: true }));
      const pm = document.querySelector(".ProseMirror");
      const p = pm?.querySelector("p") || pm;
      pm?.focus();
      if (p) {
        const range = document.createRange();
        range.selectNodeContents(p);
        range.collapse(false);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
    })()`);
    await chrome.cdp.send("Input.insertText", { text: " OFFLINE_PROTECTED_DRAFT_PAYLOAD" });
    await sleep(450);
    const beforeLeave = await chrome.cdp.eval(`(async () => {
      const idbDump = await new Promise((resolve) => {
        const req = indexedDB.open("folio_local_drafts", 1);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("drafts")) return resolve([]);
          const tx = db.transaction("drafts", "readonly");
          const all = tx.objectStore("drafts").getAll();
          all.onsuccess = () => { db.close(); resolve(all.result); };
          all.onerror = () => { db.close(); resolve(["err"]); };
        };
        req.onerror = () => resolve(["open-err"]);
      });
      return {
        onLine: navigator.onLine,
        offlineBanner: Boolean(document.querySelector(".offline-banner")),
        pill: document.querySelector(".save-status-pill")?.textContent || "",
        idbCount: idbDump.length,
        idbTitles: idbDump.map((d) => d.title)
      };
    })()`);
    assert(
      beforeLeave.offlineBanner &&
      beforeLeave.pill.includes("离线草稿") &&
      beforeLeave.idbCount >= 1 &&
      beforeLeave.idbTitles.includes("离线编辑防丢标题"),
      `offline draft was not persisted before leave: ${JSON.stringify(beforeLeave)}`
    );
    // Auto-accept beforeunload guard while leaving offline (mirrors user closing offline tab)
    await chrome.cdp.send("Page.navigate", { url: "about:blank" });
    await sleep(350);
    assert(sawBeforeUnloadDialog, "expected beforeunload guard dialog when leaving page with offline unsaved draft");

    // Reconnect network and reopen the document
    blockOfflineRequests = false;
    chrome.cdp.ws.removeEventListener("message", onOfflineCdpMsg);
    await chrome.cdp.send("Fetch.disable");
    await chrome.cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1
    });
    await sleep(200);
    await chrome.cdp.send("Page.navigate", { url: docUrlBeforeOffline });
    await waitForSelector(chrome.cdp, ".recovery-banner", 8000);
    const bannerInfo = await chrome.cdp.eval(`(async () => {
      const banner = document.querySelector(".recovery-banner");
      const text = banner?.textContent || "";
      const recoverBtn = Array.from(banner.querySelectorAll("button"))
        .find((b) => b.textContent.includes("恢复并同步"));
      recoverBtn?.click();
      for (let i = 0; i < 40; i += 1) {
        if (!document.querySelector(".recovery-banner") &&
            (document.querySelector(".ProseMirror")?.textContent || "").includes("OFFLINE_PROTECTED_DRAFT_PAYLOAD")) {
          break;
        }
        await new Promise((r) => setTimeout(r, 80));
      }
      await new Promise((r) => setTimeout(r, 300));
      return {
        bannerText: text,
        hasBannerAfter: Boolean(document.querySelector(".recovery-banner")),
        titleAfter: (() => {
          const el = document.querySelector(".doc-title-input");
          return el && "value" in el ? el.value : (el?.textContent || "").trim();
        })(),
        bodyAfter: document.querySelector(".ProseMirror")?.textContent || ""
      };
    })()`);
    assert(
      bannerInfo.bannerText.includes("离线编辑防丢标题") &&
      !bannerInfo.hasBannerAfter &&
      bannerInfo.titleAfter === "离线编辑防丢标题" &&
      bannerInfo.bodyAfter.includes("OFFLINE_PROTECTED_DRAFT_PAYLOAD"),
      `offline draft recovery failed: ${JSON.stringify(bannerInfo)}`
    );
    // Final reload confirms recovered content is persisted on server with zero banner
    await chrome.cdp.send("Page.reload", { ignoreCache: false });
    await sleep(300);
    await waitForSelector(chrome.cdp, ".doc-title-input");
    await sleep(500);
    const afterRecoverReload = await chrome.cdp.eval(`(() => {
      const el = document.querySelector(".doc-title-input");
      return {
        title: el && "value" in el ? el.value : (el?.textContent || "").trim(),
        body: document.querySelector(".ProseMirror")?.textContent || "",
        hasBanner: Boolean(document.querySelector(".recovery-banner"))
      };
    })()`);
    assert(
      afterRecoverReload.title === "离线编辑防丢标题" &&
      afterRecoverReload.body.includes("OFFLINE_PROTECTED_DRAFT_PAYLOAD") &&
      !afterRecoverReload.hasBanner,
      `recovered offline content did not persist cleanly: ${JSON.stringify(afterRecoverReload)}`
    );
    console.log("M9-8. Real offline draft banner + recovery sync persistence OK");

    // M9-9: Direct /page/<num>?mode=edit retains edit mode on direct nav + reload, and dual-tab WS collab sync works with disableBc=true
    const pageExceptions = [];
    const onRuntimeException = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.method === "Runtime.exceptionThrown") {
          pageExceptions.push(msg.params?.exceptionDetails?.text || "exception");
        }
      } catch {}
    };
    chrome.cdp.ws.addEventListener("message", onRuntimeException);

    const richDoc = (await api(baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({
        title: "EditMode和NodeView回归",
        content: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "DIRECT_EDIT_SEED" }] },
            {
              type: "callout",
              attrs: { variant: "info" },
              content: [{ type: "paragraph", content: [{ type: "text", text: "CALLOUT_NOTE" }] }]
            },
            {
              type: "codeBlock",
              attrs: { language: "typescript" },
              content: [{ type: "text", text: "const ok = true;" }]
            },
            {
              type: "toggleBlock",
              attrs: { summary: "折叠项", open: true },
              content: [{ type: "paragraph", content: [{ type: "text", text: "TOGGLE_INNER" }] }]
            },
            { type: "mathBlock", attrs: { latex: "E = mc^2" } },
            {
              type: "paragraph",
              content: [
                { type: "mathInline", attrs: { latex: "a^2+b^2" } },
                { type: "text", text: " INLINE_MATH_TAIL" }
              ]
            },
            {
              type: "table",
              content: [
                {
                  type: "tableRow",
                  content: [160, 160, 160, 160, 160, 160].map((w, idx) => ({
                    type: "tableHeader",
                    attrs: { colwidth: [w] },
                    content: [{ type: "paragraph", content: [{ type: "text", text: `6列${idx + 1}` }] }]
                  }))
                },
                {
                  type: "tableRow",
                  content: [160, 160, 160, 160, 160, 160].map((w, idx) => ({
                    type: "tableCell",
                    attrs: { colwidth: [w] },
                    content: [{ type: "paragraph", content: [{ type: "text", text: `V${idx + 1}` }] }]
                  }))
                }
              ]
            },
            {
              type: "table",
              content: [
                {
                  type: "tableRow",
                  content: [250, 250, 250, 250, 250, 250].map((w, idx) => ({
                    type: "tableHeader",
                    attrs: { colwidth: [w] },
                    content: [{ type: "paragraph", content: [{ type: "text", text: `宽列${idx + 1}` }] }]
                  }))
                }
              ]
            },
            {
              type: "table",
              content: [
                {
                  type: "tableRow",
                  content: [180, 180].map((w, idx) => ({
                    type: "tableHeader",
                    attrs: { colwidth: [w] },
                    content: [{ type: "paragraph", content: [{ type: "text", text: `窄${idx + 1}` }] }]
                  }))
                }
              ]
            }
          ]
        }
      })
    }, adminToken)).json;
    assert(richDoc?.meta?.id && richDoc?.meta?.docNumber, `create richDoc failed: ${JSON.stringify(richDoc)}`);

    const waitForFreshLoad = async (url, selector) => {
      await chrome.cdp.eval(`window.__m9NavMark = true`).catch(() => {});
      await chrome.cdp.send("Page.navigate", { url });
      for (let i = 0; i < 80; i += 1) {
        await sleep(80);
        try {
          const ready = await chrome.cdp.eval(`!window.__m9NavMark && Boolean(document.querySelector(${JSON.stringify(selector)}))`);
          if (ready) return;
        } catch {
          // Ignore transient execution context destroy during navigation
        }
      }
      throw new Error(`Timeout waiting for fresh navigation to ${url} (${selector})`);
    };

    const reloadAndWait = async (selector) => {
      await chrome.cdp.eval(`window.__m9ReloadMark = true`).catch(() => {});
      await chrome.cdp.send("Page.reload", { ignoreCache: false });
      for (let i = 0; i < 80; i += 1) {
        await sleep(80);
        try {
          const ready = await chrome.cdp.eval(`!window.__m9ReloadMark && Boolean(document.querySelector(${JSON.stringify(selector)}))`);
          if (ready) return;
        } catch {
          // Ignore transient execution context destroy during reload
        }
      }
      throw new Error(`Timeout waiting for reload (${selector})`);
    };

    const directEditUrl = `${baseUrl}/page/${richDoc.meta.docNumber}?mode=edit`;
    await waitForFreshLoad(directEditUrl, '.ProseMirror[contenteditable="true"]');
    await sleep(500);
    const directNavState = await chrome.cdp.eval(`({
      pathname: window.location.pathname,
      search: window.location.search,
      editable: document.querySelector(".ProseMirror")?.getAttribute("contenteditable"),
      titleVal: document.querySelector(".doc-title-input")?.value || "",
      bodyText: document.querySelector(".ProseMirror")?.textContent || ""
    })`);
    assert(
      directNavState.pathname === `/page/${richDoc.meta.docNumber}` &&
        directNavState.search === "?mode=edit" &&
        directNavState.editable === "true" &&
        directNavState.titleVal === "EditMode和NodeView回归" &&
        directNavState.bodyText.includes("DIRECT_EDIT_SEED"),
      `direct ?mode=edit nav failed: ${JSON.stringify(directNavState)}`
    );

    await reloadAndWait('.ProseMirror[contenteditable="true"]');
    await sleep(500);
    const reloadEditState = await chrome.cdp.eval(`({
      search: window.location.search,
      editable: document.querySelector(".ProseMirror")?.getAttribute("contenteditable"),
      bodyText: document.querySelector(".ProseMirror")?.textContent || ""
    })`);
    assert(
      reloadEditState.search === "?mode=edit" &&
        reloadEditState.editable === "true" &&
        reloadEditState.bodyText.includes("DIRECT_EDIT_SEED"),
      `reload ?mode=edit reset unexpectedly: ${JSON.stringify(reloadEditState)}`
    );

    const tab2 = await openSecondChromeTab(chrome.cdp, 9372, directEditUrl);
    try {
      let tab2Ready = false;
      for (let i = 0; i < 40; i += 1) {
        const ready = await tab2.eval(`(() => {
          const pm = document.querySelector(".ProseMirror");
          return Boolean(
            document.querySelector(".doc-title-input") &&
            pm?.getAttribute("contenteditable") === "true" &&
            (pm.textContent || "").includes("DIRECT_EDIT_SEED")
          );
        })()`);
        if (ready) {
          tab2Ready = true;
          break;
        }
        await sleep(100);
      }
      assert(tab2Ready, "Tab 2 failed to load ?mode=edit document");
      await sleep(450);

      await chrome.cdp.eval(`(() => {
        const pm = document.querySelector(".ProseMirror");
        const p = pm?.querySelector("p") || pm;
        pm?.focus();
        if (p) {
          const range = document.createRange();
          range.selectNodeContents(p);
          range.collapse(false);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        }
      })()`);
      await chrome.cdp.send("Input.insertText", { text: " TAB1_TO_TAB2_WS" });

      let tab2Received = false;
      for (let i = 0; i < 45; i += 1) {
        const text = await tab2.eval(`document.querySelector(".ProseMirror")?.textContent || ""`);
        if (text.includes("TAB1_TO_TAB2_WS")) {
          tab2Received = true;
          break;
        }
        await sleep(100);
      }
      assert(tab2Received, "Tab 2 did not receive Tab 1 WS collab edit (with disableBc=true)");

      await tab2.eval(`(() => {
        const pm = document.querySelector(".ProseMirror");
        const p = pm?.querySelector("p") || pm;
        pm?.focus();
        if (p) {
          const range = document.createRange();
          range.selectNodeContents(p);
          range.collapse(false);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        }
      })()`);
      await tab2.send("Input.insertText", { text: " TAB2_TO_TAB1_WS" });

      let tab1Received = false;
      for (let i = 0; i < 45; i += 1) {
        const text = await chrome.cdp.eval(`document.querySelector(".ProseMirror")?.textContent || ""`);
        if (text.includes("TAB2_TO_TAB1_WS")) {
          tab1Received = true;
          break;
        }
        await sleep(100);
      }
      assert(tab1Received, "Tab 1 did not receive Tab 2 WS collab edit (with disableBc=true)");
    } finally {
      await tab2.close();
    }
    console.log("M9-9. Direct ?mode=edit persistence & dual-tab WS collab sync (disableBc) OK");

    // M9-10: Shared useEditorEditable NodeView transitions + rapid doc switch in edit mode + viewer ?mode=edit downgrade
    const mathEditOpened = await chrome.cdp.eval(`(async () => {
      const counts = {
        callout: document.querySelectorAll(".folio-callout").length,
        code: document.querySelectorAll(".ProseMirror pre code").length,
        toggle: document.querySelectorAll(".folio-toggle-block").length,
        mathBlock: document.querySelectorAll(".folio-math-block").length,
        mathInline: document.querySelectorAll(".folio-math-inline").length
      };
      const preview = document.querySelector(".folio-math-block .math-block-preview");
      preview?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 150));
      return {
        counts,
        textareaOpen: Boolean(document.querySelector(".folio-math-block .math-block-textarea"))
      };
    })()`);
    assert(
      mathEditOpened.counts.callout >= 1 &&
        mathEditOpened.counts.code >= 1 &&
        mathEditOpened.counts.toggle >= 1 &&
        mathEditOpened.counts.mathBlock >= 1 &&
        mathEditOpened.counts.mathInline >= 1 &&
        mathEditOpened.textareaOpen,
      `NodeView math editor failed to open in edit mode: ${JSON.stringify(mathEditOpened)}`
    );

    const readDowngrade = await chrome.cdp.eval(`(async () => {
      const readBtn = Array.from(document.querySelectorAll(".mode-switch-btn"))
        .find((b) => b.textContent.trim() === "浏览");
      readBtn?.click();
      await new Promise((r) => setTimeout(r, 250));
      const preview = document.querySelector(".folio-math-block .math-block-preview");
      preview?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 120));
      return {
        editable: document.querySelector(".ProseMirror")?.getAttribute("contenteditable"),
        textareaOpenAfterRead: Boolean(document.querySelector(".folio-math-block .math-block-textarea"))
      };
    })()`);
    assert(
      readDowngrade.editable === "false" && !readDowngrade.textareaOpenAfterRead,
      `shared useEditorEditable did not exit math editor on edit->read: ${JSON.stringify(readDowngrade)}`
    );

    const rapidSwitchRes = await chrome.cdp.eval(`(async () => {
      const editBtn = Array.from(document.querySelectorAll(".mode-switch-btn"))
        .find((b) => b.textContent.trim() === "编辑");
      editBtn?.click();
      await new Promise((r) => setTimeout(r, 200));
      for (let i = 1; i <= 6; i += 1) {
        const row = Array.from(document.querySelectorAll(".tree-scroll .tree-row"))
          .find((el) => el.textContent.includes(\`Sidebar Item \${i}\`));
        row?.click();
        await new Promise((r) => setTimeout(r, 90));
      }
      for (let i = 0; i < 40; i += 1) {
        const title = document.querySelector(".doc-title-input")?.value || "";
        const body = document.querySelector(".ProseMirror")?.textContent || "";
        if (title.includes("Sidebar Item 6") && body.includes("SMOKE_BODY_6_CONTENT")) {
          return {
            ok: true,
            title,
            editable: document.querySelector(".ProseMirror")?.getAttribute("contenteditable"),
            body
          };
        }
        await new Promise((r) => setTimeout(r, 80));
      }
      return {
        ok: false,
        title: document.querySelector(".doc-title-input")?.value || "",
        body: document.querySelector(".ProseMirror")?.textContent || ""
      };
    })()`);
    assert(
      rapidSwitchRes.ok &&
        rapidSwitchRes.editable === "true" &&
        rapidSwitchRes.body.includes("SMOKE_BODY_6_CONTENT"),
      `rapid doc switching in edit mode failed: ${JSON.stringify(rapidSwitchRes)}`
    );

    // M9-11: Backspace at body start (from=1 plain paragraph) jumps to end of title; heading Backspace unwraps first; Worker blackbox reports freeze
    await chrome.cdp.eval(`(() => {
      const pm = document.querySelector(".ProseMirror");
      const firstP = pm?.querySelector("p");
      pm?.focus();
      if (firstP) {
        const range = document.createRange();
        range.setStart(firstP.firstChild || firstP, 0);
        range.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
    })()`);
    await sleep(60);
    await chrome.cdp.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Backspace",
      code: "Backspace",
      windowsVirtualKeyCode: 8,
      nativeVirtualKeyCode: 8
    });
    await chrome.cdp.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Backspace",
      code: "Backspace",
      windowsVirtualKeyCode: 8,
      nativeVirtualKeyCode: 8
    });
    await sleep(80);
    const backToTitleRes = await chrome.cdp.eval(`(() => {
      const input = document.querySelector("input.doc-title-input");
      return {
        isTitleFocused: document.activeElement === input,
        titleVal: input?.value || "",
        selStart: input?.selectionStart ?? -1,
        selEnd: input?.selectionEnd ?? -1,
        bodyText: document.querySelector(".ProseMirror")?.textContent || ""
      };
    })()`);
    assert(
      backToTitleRes.isTitleFocused &&
        backToTitleRes.titleVal === "Sidebar Item 6" &&
        backToTitleRes.selStart === backToTitleRes.titleVal.length &&
        backToTitleRes.selEnd === backToTitleRes.titleVal.length &&
        backToTitleRes.bodyText.includes("SMOKE_BODY_6_CONTENT"),
      `Backspace at body start failed to jump cleanly to title end: ${JSON.stringify(backToTitleRes)}`
    );

    // ArrowDown returns to body start; toggle bullet list -> first Backspace unwraps list, second jumps to title end
    await chrome.cdp.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "ArrowDown",
      code: "ArrowDown",
      windowsVirtualKeyCode: 40,
      nativeVirtualKeyCode: 40
    });
    await chrome.cdp.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "ArrowDown",
      code: "ArrowDown",
      windowsVirtualKeyCode: 40,
      nativeVirtualKeyCode: 40
    });
    await sleep(80);
    await chrome.cdp.eval(`document.querySelector('.folio-top-formatbar button[data-tip="无序列表"]')?.click()`);
    await sleep(100);
    const hasListBeforeBackspace = await chrome.cdp.eval(`Boolean(document.querySelector(".ProseMirror ul li"))`);
    assert(hasListBeforeBackspace, "expected bullet list before Backspace unwrap check");
    await chrome.cdp.eval(`(() => {
      const liP = document.querySelector(".ProseMirror ul li p") || document.querySelector(".ProseMirror ul li");
      if (liP) {
        const range = document.createRange();
        range.setStart(liP.firstChild || liP, 0);
        range.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
    })()`);
    await sleep(50);
    await chrome.cdp.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Backspace",
      code: "Backspace",
      windowsVirtualKeyCode: 8,
      nativeVirtualKeyCode: 8
    });
    await chrome.cdp.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Backspace",
      code: "Backspace",
      windowsVirtualKeyCode: 8,
      nativeVirtualKeyCode: 8
    });
    await sleep(80);
    const unwrapListState = await chrome.cdp.eval(`({
      hasList: Boolean(document.querySelector(".ProseMirror ul li")),
      isTitleFocused: document.activeElement === document.querySelector("input.doc-title-input")
    })`);
    assert(
      !unwrapListState.hasList && !unwrapListState.isTitleFocused,
      `Backspace on list item start should unwrap list before jumping to title: ${JSON.stringify(unwrapListState)}`
    );
    await chrome.cdp.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Backspace",
      code: "Backspace",
      windowsVirtualKeyCode: 8,
      nativeVirtualKeyCode: 8
    });
    await chrome.cdp.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Backspace",
      code: "Backspace",
      windowsVirtualKeyCode: 8,
      nativeVirtualKeyCode: 8
    });
    await sleep(80);
    const secondBackspaceFocus = await chrome.cdp.eval(`document.activeElement === document.querySelector("input.doc-title-input")`);
    assert(secondBackspaceFocus, "second Backspace after unwrapping list should jump to title end");

    // Verify flightRecorder breadcrumbs + background Worker watchdog uploads main-thread freeze report
    const unauthDiag = await api(baseUrl, "/api/client-diag", {
      method: "POST",
      body: JSON.stringify({ kind: "main-thread-freeze", hungMs: 3000 })
    });
    assert(unauthDiag.status === 401, `unauth /api/client-diag must return 401, got ${unauthDiag.status}`);
    const bobAdminDiag = await api(baseUrl, "/api/admin/client-diag", {}, bobToken);
    assert(bobAdminDiag.status === 403, `non-admin /api/admin/client-diag must return 403, got ${bobAdminDiag.status}`);

    const preFreezeTrail = await chrome.cdp.eval(`window.__folioDiag?.getTrail() || []`);
    assert(
      Array.isArray(preFreezeTrail) && preFreezeTrail.some((line) => line.includes("doc:select")),
      `flightRecorder missing doc:select trail: ${JSON.stringify(preFreezeTrail)}`
    );
    await chrome.cdp.eval(`(() => {
      const start = performance.now();
      while (performance.now() - start < 3100) {}
    })()`);
    await sleep(350);
    const diagListRes = await api(baseUrl, "/api/admin/client-diag", {}, adminToken);
    assert(diagListRes.status === 200, `admin client-diag status=${diagListRes.status}`);
    const freezeReport = (diagListRes.json?.items || []).find(
      (item) => item.kind === "main-thread-freeze" && item.userId === "admin"
    );
    assert(
      freezeReport &&
        freezeReport.hungMs >= 2400 &&
        Array.isArray(freezeReport.trail) &&
        freezeReport.trail.length >= 2,
      `Worker watchdog did not report simulated 3.1s freeze: ${JSON.stringify(diagListRes.json)}`
    );
    const diagDiskPath = path.join(wsDir, "logs", "client-diag.jsonl");
    assert(
      fs.existsSync(diagDiskPath) &&
        fs.readFileSync(diagDiskPath, "utf8").includes("main-thread-freeze"),
      `expected persisted diagnostic JSONL at ${diagDiskPath}`
    );
    console.log("M9-11. Backspace body-start -> title end & Worker main-thread freeze blackbox OK");

    assert(pageExceptions.length === 0, `unexpected browser exceptions: ${JSON.stringify(pageExceptions)}`);
    chrome.cdp.ws.removeEventListener("message", onRuntimeException);

    // Viewer ACL opening ?mode=edit directly must downgrade cleanly to read and drop ?mode=edit
    const grantViewer = await api(baseUrl, `/api/docs/${richDoc.meta.id}/permissions`, {
      method: "PATCH",
      body: JSON.stringify({
        visibility: "private",
        acl: [{ principalId: bobUser.id, role: "viewer" }]
      })
    }, adminToken);
    assert(grantViewer.status === 200, `grant viewer failed: ${grantViewer.status}`);
    await chrome.cdp.eval(`(async () => {
      await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "bob", password: "bobpassword" })
      });
    })()`);
    await waitForFreshLoad(directEditUrl, ".doc-title-readonly");
    await sleep(400);
    const viewerEditCheck = await chrome.cdp.eval(`({
      search: window.location.search,
      hasInputTitle: Boolean(document.querySelector("input.doc-title-input")),
      readonlyTitle: document.querySelector(".doc-title-readonly")?.textContent || "",
      editable: document.querySelector(".ProseMirror")?.getAttribute("contenteditable")
    })`);
    assert(
      viewerEditCheck.search === "" &&
        !viewerEditCheck.hasInputTitle &&
        viewerEditCheck.readonlyTitle.includes("EditMode和NodeView回归") &&
        viewerEditCheck.editable === "false",
      `viewer ?mode=edit was not downgraded cleanly: ${JSON.stringify(viewerEditCheck)}`
    );

    await chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false
    });
    await sleep(200);
    const layoutPolishCheck = await chrome.cdp.eval(`(() => {
      const metaEl = document.querySelector(".doc-read-meta");
      const metaStyle = metaEl ? getComputedStyle(metaEl) : null;
      const wrappers = Array.from(document.querySelectorAll(".ProseMirror .tableWrapper"));
      const tables = wrappers.map((w) => {
        const t = w.querySelector("table");
        return {
          inlineWidth: t?.style.width || "",
          cols: t?.querySelectorAll("colgroup > col").length ?? 0,
          tableW: t ? Math.round(t.getBoundingClientRect().width) : 0,
          wrapperClientW: w.clientWidth,
          wrapperScrollW: w.scrollWidth
        };
      });
      return {
        metaFontSize: metaStyle?.fontSize ?? null,
        metaColor: metaStyle?.color ?? null,
        tables
      };
    })()`);
    assert(
      layoutPolishCheck.metaFontSize === "12px" &&
        layoutPolishCheck.metaColor === "rgba(0, 0, 0, 0.48)",
      `unexpected .doc-read-meta style: ${JSON.stringify(layoutPolishCheck)}`
    );
    assert(layoutPolishCheck.tables.length === 3, `expected 3 tables in richDoc: ${JSON.stringify(layoutPolishCheck)}`);
    const [sixCol960, sixCol1500, twoCol360] = layoutPolishCheck.tables;
    assert(
      sixCol960.cols === 6 &&
        sixCol960.inlineWidth === "960px" &&
        sixCol960.tableW >= 958 &&
        sixCol960.tableW <= 962,
      `6-col 960px table did not preserve free inline width: ${JSON.stringify(sixCol960)}`
    );
    assert(
      sixCol1500.cols === 6 &&
        sixCol1500.tableW >= 1498 &&
        sixCol1500.wrapperScrollW > sixCol1500.wrapperClientW,
      `6-col 1500px table lost horizontal overflow scroll: ${JSON.stringify(sixCol1500)}`
    );
    assert(
      twoCol360.cols === 2 &&
        twoCol360.tableW <= 362 &&
        twoCol360.tableW < twoCol360.wrapperClientW - 100,
      `2-col 360px table was unexpectedly forced to 100% width: ${JSON.stringify(twoCol360)}`
    );
    console.log("M9-10. Shared NodeView editable hook, rapid edit switching, viewer ?mode=edit downgrade, free table width & .doc-read-meta polish OK");

    // Verify first-child heading resets top margin while subsequent headings preserve 30px breathing room (Chrome session is logged in as bob)
    const headingFirstDoc = (await api(baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({
        title: "首行章节标题紧凑测试",
        content: {
          type: "doc",
          content: [
            { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "一、首章紧凑" }] },
            { type: "paragraph", content: [{ type: "text", text: "章节正文" }] },
            { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "二、后续章节" }] }
          ]
        }
      })
    }, bobToken)).json;
    assert(headingFirstDoc?.meta?.docNumber, `create headingFirstDoc failed: ${JSON.stringify(headingFirstDoc)}`);
    await waitForFreshLoad(`${baseUrl}/page/${headingFirstDoc.meta.docNumber}`, ".doc-title-readonly");
    await sleep(250);
    const headingSpacing = await chrome.cdp.eval(`(() => {
      const firstH2 = document.querySelector(".ProseMirror > h2:first-child");
      const allH2 = Array.from(document.querySelectorAll(".ProseMirror > h2"));
      const secondH2 = allH2[1] || null;
      const metaEl = document.querySelector(".doc-read-meta");
      return {
        firstH2Mt: firstH2 ? getComputedStyle(firstH2).marginTop : null,
        secondH2Mt: secondH2 ? getComputedStyle(secondH2).marginTop : null,
        metaMb: metaEl ? getComputedStyle(metaEl).marginBottom : null
      };
    })()`);
    assert(
      headingSpacing.firstH2Mt === "0px" &&
        headingSpacing.secondH2Mt === "30px" &&
        headingSpacing.metaMb === "18px",
      `unexpected heading top margin spacing: ${JSON.stringify(headingSpacing)}`
    );
    console.log("M9-12. First-child ProseMirror margin-top reset & subsequent heading margin preserved OK");

    // M9-13: Cached switch back in edit mode on CodeBlock & ToggleBlock must not infinite-loop/freeze + cross-day draft banner shows date
    const m913Exceptions = [];
    const onM913Exception = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.method === "Runtime.exceptionThrown") {
          m913Exceptions.push(msg.params?.exceptionDetails?.text || "exception");
        }
      } catch {}
    };
    chrome.cdp.ws.addEventListener("message", onM913Exception);

    const cachedBlockDoc = (await api(baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({
        title: "M9-13 代码折叠防卡死",
        content: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "BLOCK_DOC_INTRO" }] },
            {
              type: "codeBlock",
              attrs: { language: "cpp", wrap: false, lineNumbers: true },
              content: [{ type: "text", text: "int alpha = 1;\nint beta = 2;" }]
            },
            {
              type: "toggleBlock",
              attrs: { summary: "折叠区块标题", open: true },
              content: [{ type: "paragraph", content: [{ type: "text", text: "TOGGLE_INNER_SEED" }] }]
            }
          ]
        }
      })
    }, bobToken)).json;
    const plainSwitchDoc = (await api(baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({
        title: "M9-13 中转纯文本",
        content: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "PLAIN_SWITCH_SEED" }] }]
        }
      })
    }, bobToken)).json;
    assert(cachedBlockDoc?.meta?.docNumber && plainSwitchDoc?.meta?.docNumber, "create M9-13 docs failed");

    await waitForFreshLoad(`${baseUrl}/page/${cachedBlockDoc.meta.docNumber}?mode=edit`, '.ProseMirror[contenteditable="true"]');
    await waitForSelector(chrome.cdp, `.tree-scroll .tree-row[data-doc-id="${plainSwitchDoc.meta.id}"]`);
    await sleep(400);

    // Switch away to plainSwitchDoc in edit mode, then switch back to cachedBlockDoc (hits docCache with collab=false & isInitialized=false)
    await chrome.cdp.eval(`document.querySelector('.tree-scroll .tree-row[data-doc-id="${plainSwitchDoc.meta.id}"]')?.click()`);
    for (let i = 0; i < 40; i += 1) {
      const text = await chrome.cdp.eval(`document.querySelector(".ProseMirror")?.textContent || ""`);
      if (text.includes("PLAIN_SWITCH_SEED")) break;
      await sleep(80);
    }
    await sleep(450);

    await chrome.cdp.eval(`document.querySelector('.tree-scroll .tree-row[data-doc-id="${cachedBlockDoc.meta.id}"]')?.click()`);
    await sleep(650);
    const cachedReturnCheck = await Promise.race([
      chrome.cdp.eval(`(() => {
        const pm = document.querySelector(".ProseMirror");
        return {
          alive: true,
          editable: pm?.getAttribute("contenteditable"),
          hasCode: Boolean(pm?.querySelector(".folio-code-block pre code")),
          hasToggle: Boolean(pm?.querySelector(".folio-toggle-block .toggle-body")),
          text: pm?.textContent || ""
        };
      })()`),
      sleep(2500).then(() => ({ alive: false }))
    ]);
    assert(
      cachedReturnCheck.alive &&
        cachedReturnCheck.editable === "true" &&
        cachedReturnCheck.hasCode &&
        cachedReturnCheck.hasToggle &&
        cachedReturnCheck.text.includes("BLOCK_DOC_INTRO"),
      `cached edit switch onto CodeBlock/ToggleBlock froze or failed: ${JSON.stringify(cachedReturnCheck)}`
    );

    // Verify editing inside CodeBlock and ToggleBlock + toggling chevron still works without freeze
    await chrome.cdp.eval(`(() => {
      const codeP = document.querySelector(".folio-code-block pre.code-block-pre code");
      if (codeP) {
        const range = document.createRange();
        range.selectNodeContents(codeP);
        range.collapse(false);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
    })()`);
    await chrome.cdp.send("Input.insertText", { text: "\nint gamma = 3;" });
    await sleep(120);
    await chrome.cdp.eval(`(() => {
      const toggleP = document.querySelector(".folio-toggle-block .toggle-body p");
      if (toggleP) {
        const range = document.createRange();
        range.selectNodeContents(toggleP);
        range.collapse(false);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
    })()`);
    await chrome.cdp.send("Input.insertText", { text: "_EDITED" });
    await sleep(150);
    await chrome.cdp.eval(`document.querySelector(".folio-toggle-block .toggle-chevron-btn")?.click()`);
    await sleep(120);
    const nodeViewEditCheck = await chrome.cdp.eval(`(() => {
      const json = document.querySelector(".ProseMirror")?.editor?.getJSON();
      const body = document.querySelector(".ProseMirror")?.textContent || "";
      const toggleHidden = getComputedStyle(document.querySelector(".folio-toggle-block .toggle-content")).display === "none";
      return { body, toggleHidden, jsonStr: JSON.stringify(json || {}) };
    })()`);
    assert(
      nodeViewEditCheck.body.includes("gamma = 3") &&
        nodeViewEditCheck.body.includes("TOGGLE_INNER_SEED_EDITED") &&
        nodeViewEditCheck.toggleHidden &&
        nodeViewEditCheck.jsonStr.includes("gamma = 3"),
      `CodeBlock/ToggleBlock live editing failed after cached mount: ${JSON.stringify(nodeViewEditCheck)}`
    );

    const postM913Diag = await api(baseUrl, "/api/admin/client-diag", {}, adminToken);
    const bobFreeze = (postM913Diag.json?.items || []).find((item) => item.userId === bobUser.id);
    assert(!bobFreeze, `unexpected freeze diagnostic reported for bob: ${JSON.stringify(bobFreeze)}`);

    // Verify cross-day draft in recovery-banner includes date prefix alongside HH:mm:ss
    await chrome.cdp.eval(`(async () => {
      const req = indexedDB.open("folio_local_drafts", 1);
      await new Promise((resolve, reject) => {
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("drafts")) {
            db.createObjectStore("drafts", { keyPath: "docId" });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("drafts", "readwrite");
          tx.objectStore("drafts").put({
            docId: ${JSON.stringify(`${bobUser.id}::${plainSwitchDoc.meta.id}`)},
            realDocId: ${JSON.stringify(plainSwitchDoc.meta.id)},
            userId: ${JSON.stringify(bobUser.id)},
            title: "M9-13 中转纯文本",
            content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "OLD_DAY_DRAFT_BODY" }] }] },
            baseRevision: 1,
            savedAt: new Date(2025, 11, 24, 22, 43, 39).toISOString(),
            synced: false
          });
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => { db.close(); reject(tx.error); };
        };
        req.onerror = () => reject(req.error);
      });
    })()`);
    await chrome.cdp.eval(`document.querySelector('.tree-scroll .tree-row[data-doc-id="${plainSwitchDoc.meta.id}"]')?.click()`);
    await waitForSelector(chrome.cdp, ".recovery-banner", 6000);
    const oldDraftBanner = await chrome.cdp.eval(`(async () => {
      const banner = document.querySelector(".recovery-banner");
      const text = banner?.textContent || "";
      const ignoreBtn = Array.from(banner?.querySelectorAll("button") || [])
        .find((b) => b.textContent.includes("忽略草稿"));
      ignoreBtn?.click();
      await new Promise((r) => setTimeout(r, 150));
      return { text, bannerStillOpen: Boolean(document.querySelector(".recovery-banner")) };
    })()`);
    assert(
      oldDraftBanner.text.includes("2025/12/24 22:43:39") && !oldDraftBanner.bannerStillOpen,
      `expected cross-day draft banner to display date+time and dismiss on click: ${JSON.stringify(oldDraftBanner)}`
    );
    assert(m913Exceptions.length === 0, `unexpected browser exceptions in M9-13: ${JSON.stringify(m913Exceptions)}`);
    chrome.cdp.ws.removeEventListener("message", onM913Exception);
    console.log("M9-13. Cached CodeBlock/ToggleBlock edit switching freeze guard & cross-day draft date OK");

    console.log("\nALL M9 REMOTE MCP, OAUTH & UX GATES PASSED.");
  } finally {
    try { chrome?.cdp.close(); } catch {}
    try { chrome?.proc.kill("SIGKILL"); } catch {}
    try { srv.kill("SIGKILL"); } catch {}
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
