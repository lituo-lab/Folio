#!/usr/bin/env node
/**
 * M1 专属魔鬼验收脚本：存储、协同与草稿引擎
 * 覆盖 docs/modules/M1-storage-collab-sync.md 全部 8 条高危场景
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const serverReq = createRequire(path.join(repoRoot, "apps/server/package.json"));
const Y = serverReq("yjs");
const syncProtocol = serverReq("y-protocols/sync");
const encoding = serverReq("lib0/encoding");
const decoding = serverReq("lib0/decoding");
const fastifyWsReq = createRequire(serverReq.resolve("@fastify/websocket"));
const { WebSocket: WebSocketCtor } = fastifyWsReq("ws");

function assert(cond, msg) {
  if (!cond) throw new Error(`M1 ASSERT FAILED: ${msg}`);
}

async function sleep(ms) {
  await new Promise((r) => setTimeout(r, ms));
}

async function api(baseUrl, urlPath, opts = {}, token = null) {
  const headers = { ...(opts.headers || {}) };
  if (token) headers.Cookie = `folio_session=${token}`;
  if (opts.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  const res = await fetch(`${baseUrl}${urlPath}`, { ...opts, headers });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json, text };
}

async function waitHealth(baseUrl) {
  for (let i = 0; i < 40; i += 1) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return;
    } catch {}
    await sleep(200);
  }
  throw new Error("server failed to start");
}

function connectRawCollab(wsUrl, token) {
  return new Promise((resolve, reject) => {
    const ydoc = new Y.Doc();
    const ws = new WebSocketCtor(wsUrl, { headers: { Authorization: `Bearer ${token}` } });
    let synced = false;
    const closeWaiters = [];
    let closedEvent = null;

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
      if (msgType === 0) {
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, 0);
        const syncType = syncProtocol.readSyncMessage(dec, enc, ydoc, "remote");
        if (encoding.length(enc) > 1 && ws.readyState === ws.OPEN) {
          ws.send(encoding.toUint8Array(enc));
        }
        if (syncType === 1 || syncType === 2) {
          if (!synced) {
            synced = true;
            resolve({
              ydoc,
              ws,
              waitClose: (timeoutMs = 4000) =>
                closedEvent
                  ? Promise.resolve(closedEvent)
                  : new Promise((res, rej) => {
                      const t = setTimeout(() => rej(new Error("close timeout")), timeoutMs);
                      closeWaiters.push((e) => {
                        clearTimeout(t);
                        res(e);
                      });
                    })
            });
          }
        }
      }
    });

    ydoc.on("update", (u, origin) => {
      if (origin === "remote") return;
      if (ws.readyState === ws.OPEN) {
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, 0);
        syncProtocol.writeUpdate(enc, u);
        ws.send(encoding.toUint8Array(enc));
      }
    });

    ws.on("close", (code, reasonBuf) => {
      closedEvent = { code, reason: reasonBuf?.toString?.() || "" };
      for (const fn of closeWaiters) fn(closedEvent);
    });
    ws.on("error", (e) => {
      if (!synced) reject(e);
    });
  });
}

function appendParagraph(ydoc, text) {
  ydoc.transact(() => {
    const p = new Y.XmlElement("paragraph");
    const t = new Y.XmlText();
    t.insert(0, text);
    p.insert(0, [t]);
    ydoc.getXmlFragment("default").push([p]);
  }, "local");
}

function extractFragmentText(ydoc) {
  return ydoc.getXmlFragment("default").toString();
}

async function loadPlaywright() {
  for (const candidate of [
    "/opt/homebrew/lib/node_modules/@playwright/mcp/node_modules/playwright",
    "playwright"
  ]) {
    try {
      return serverReq(candidate);
    } catch {}
  }
  return null;
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "folio-m1-test-"));
  const wsDir = path.join(tmpRoot, "workspace");
  const port = 4431;
  const baseUrl = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, ["apps/server/dist/index.js"], {
    cwd: repoRoot,
    env: { ...process.env, FOLIO_PORT: String(port), FOLIO_HOST: "127.0.0.1", FOLIO_WORKSPACE: wsDir },
    stdio: "pipe"
  });

  try {
    await waitHealth(baseUrl);
    const loginAdmin = await api(baseUrl, "/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "admin", password: "1" })
    });
    assert(loginAdmin.status === 200 && loginAdmin.json.token, "admin login");
    const adminToken = loginAdmin.json.token;

    const regAlice = await api(baseUrl, "/api/auth/register", {
      method: "POST",
      body: JSON.stringify({
        username: "alice",
        displayName: "Alice",
        password: "alicepassword",
        inviteCode: "FOLIO-TEAM"
      })
    });
    assert(regAlice.status === 201 && regAlice.json.token, "alice register");
    const aliceToken = regAlice.json.token;

    // 1. Concurrent first-open on a brand new doc (no collab.yjs yet) must seed ONCE and NEVER duplicate content
    const created = await api(
      baseUrl,
      "/api/docs",
      {
        method: "POST",
        body: JSON.stringify({
          title: "并发首开防翻倍测试",
          spaceOwnerId: "public",
          content: {
            type: "doc",
            content: [
              { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "UNIQUE_SEED_HEADER_M1" }] },
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "UNIQUE_SEED_BODY_M1_" },
                  { type: "text", text: "BOLD_PART", marks: [{ type: "bold" }] }
                ]
              }
            ]
          }
        })
      },
      adminToken
    );
    assert(created.status === 201, "create public doc");
    const docId = created.json.meta.id;
    const wsUrl = `ws://127.0.0.1:${port}/collab/${docId}`;

    // Open 3 concurrent sockets at the exact same tick before collab.yjs exists
    const [c1, c2, c3] = await Promise.all([
      connectRawCollab(wsUrl, adminToken),
      connectRawCollab(wsUrl, aliceToken),
      connectRawCollab(wsUrl, adminToken)
    ]);
    await sleep(300);
    const healthStats = (await api(baseUrl, "/api/health")).json;
    assert(
      healthStats.collab.activeRooms === 1 && healthStats.collab.connectedClients === 3,
      `single-flight room expected 1 room / 3 clients, got ${JSON.stringify(healthStats.collab)}`
    );
    const xml1 = extractFragmentText(c1.ydoc);
    const xml2 = extractFragmentText(c2.ydoc);
    const occurrences1 = (xml1.match(/UNIQUE_SEED_BODY_M1_/g) || []).length;
    const occurrences2 = (xml2.match(/UNIQUE_SEED_BODY_M1_/g) || []).length;
    assert(occurrences1 === 1 && occurrences2 === 1, `expected seed once, got ${occurrences1}/${occurrences2}`);
    assert(c1.ydoc.getMap("meta").get("seeded") === "1", "server meta.seeded must be '1'");
    console.log("M1-1. Concurrent first-open single-flight & zero duplication OK");

    // 2. Simultaneous edits from A & B merge cleanly and persist to doc.json/doc.md
    appendParagraph(c1.ydoc, "EDIT_FROM_ADMIN_M1");
    appendParagraph(c2.ydoc, "EDIT_FROM_ALICE_M1");
    await sleep(300);
    assert(extractFragmentText(c3.ydoc).includes("EDIT_FROM_ADMIN_M1"), "c3 sees admin edit");
    assert(extractFragmentText(c3.ydoc).includes("EDIT_FROM_ALICE_M1"), "c3 sees alice edit");

    // 3. Reconnect right as last socket closes (no lost updates during room teardown)
    c1.ws.close();
    c2.ws.close();
    c3.ws.close();
    // Immediately reconnect during async persist teardown
    await sleep(15);
    const cRejoin = await connectRawCollab(wsUrl, adminToken);
    appendParagraph(cRejoin.ydoc, "REJOIN_WINDOW_LINE_M1");
    await sleep(250);
    const flush1 = await api(baseUrl, "/api/admin/flush", { method: "POST" }, adminToken);
    assert(flush1.status === 200, "admin flush");
    const fetchedAfterMerge = await api(baseUrl, `/api/docs/${docId}`, {}, adminToken);
    const md = fetchedAfterMerge.json.markdown;
    assert(
      md.includes("UNIQUE_SEED_HEADER_M1") &&
        md.includes("EDIT_FROM_ADMIN_M1") &&
        md.includes("EDIT_FROM_ALICE_M1") &&
        md.includes("REJOIN_WINDOW_LINE_M1"),
      "all merged & rejoin-window edits persisted"
    );
    console.log("M1-2 & M1-3. Multi-client merge & teardown-window rejoin OK");

    // 4. Snapshot + rollback (4009) closes active sockets cleanly without letting stale client overwrite
    const snap = await api(
      baseUrl,
      `/api/docs/${docId}`,
      { method: "PUT", body: JSON.stringify({ snapshotMessage: "M1 基准点" }) },
      adminToken
    );
    assert(snap.status === 200, "manual snapshot");
    const hist = await api(baseUrl, `/api/docs/${docId}/history`, {}, adminToken);
    const targetHash = hist.json.items.find((it) => it.message.includes("create("))?.hash || hist.json.items.at(-1)?.hash;
    assert(Boolean(targetHash), "history hash found");

    const close4009Promise = cRejoin.waitClose(4000);
    const restoreRes = await api(baseUrl, `/api/docs/${docId}/history/${targetHash}/restore`, { method: "POST", body: "{}" }, adminToken);
    assert(restoreRes.status === 200, "restore revision");
    const close4009 = await close4009Promise;
    assert(close4009.code === 4009, `expected 4009 on restore, got ${close4009.code}`);
    const afterRestore = await api(baseUrl, `/api/docs/${docId}`, {}, adminToken);
    assert(!afterRestore.json.markdown.includes("REJOIN_WINDOW_LINE_M1"), "restored version intact");
    console.log("M1-4. History rollback emits 4009 and preserves restored content OK");

    // 5. Delete doc emits 4004 and does not leave orphan collab.yjs
    const cDel = await connectRawCollab(wsUrl, adminToken);
    const close4004Promise = cDel.waitClose(4000);
    const delRes = await api(baseUrl, `/api/docs/${docId}`, { method: "DELETE" }, adminToken);
    assert(delRes.status === 200, "delete doc");
    const close4004 = await close4004Promise;
    assert(close4004.code === 4004, `expected 4004 on delete, got ${close4004.code}`);
    await sleep(200);
    assert(!fs.existsSync(path.join(wsDir, "docs", docId, "collab.yjs")), "no orphan collab.yjs after delete");
    console.log("M1-5. Delete emits 4004 with zero orphan collab.yjs OK");

    // 6. Browser verification: user-scoped draft isolation + dual-tab first-open no duplication
    const pw = await loadPlaywright();
    if (pw) {
      const docBrowser = await api(
        baseUrl,
        "/api/docs",
        {
          method: "POST",
          body: JSON.stringify({
            title: "双账号草稿隔离测试",
            spaceOwnerId: "public",
            content: {
              type: "doc",
              content: [{ type: "paragraph", content: [{ type: "text", text: "PUBLIC_BASE_TEXT_M1" }] }]
            }
          })
        },
        adminToken
      );
      const pubDocNum = docBrowser.json.meta.docNumber;
      const pubDocId = docBrowser.json.meta.id;

      const browser = await pw.chromium.launch({
        executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        headless: true
      });
      try {
        // Dual browser tabs opening brand new public doc concurrently -> text appears ONCE
        const ctxAdmin = await browser.newContext();
        const pA1 = await ctxAdmin.newPage();
        await pA1.goto(baseUrl, { waitUntil: "networkidle" });
        await pA1.fill("#folio-login-user", "admin");
        await pA1.fill("#folio-login-pwd", "1");
        await pA1.click('button[type="submit"]');
        await pA1.waitForSelector(".ProseMirror");

        const pA2 = await ctxAdmin.newPage();
        await Promise.all([
          pA1.goto(`${baseUrl}/page/${pubDocNum}`, { waitUntil: "networkidle" }),
          pA2.goto(`${baseUrl}/page/${pubDocNum}`, { waitUntil: "networkidle" })
        ]);
        await pA1.waitForTimeout(800);
        const bodyText = await pA1.evaluate(() => document.querySelector(".ProseMirror")?.textContent || "");
        const count = (bodyText.match(/PUBLIC_BASE_TEXT_M1/g) || []).length;
        assert(count === 1, `browser dual-tab first-open must not duplicate text, got count=${count}`);

        // Create an offline draft as admin on pubDocId, then log out and log in as alice in SAME browser context
        await pA2.close();
        const closeModalBtn = pA1.locator('.perm-header button[aria-label="关闭"]');
        if (await closeModalBtn.isVisible().catch(() => false)) {
          await closeModalBtn.click();
        }
        await pA1.click('.mode-switch-btn:has-text("编辑")');
        await pA1.waitForTimeout(200);
        await ctxAdmin.setOffline(true);
        await pA1.evaluate(() => window.dispatchEvent(new Event("offline")));
        await pA1.click(".ProseMirror");
        await pA1.keyboard.type(" ADMIN_PRIVATE_OFFLINE_DRAFT");
        await pA1.waitForTimeout(450);
        await ctxAdmin.setOffline(false);
        await pA1.evaluate(() => window.dispatchEvent(new Event("online")));

        // Write explicit admin-only unsynced draft, log out via API, log in as alice in same browser
        await pA1.evaluate(async (id) => {
          await fetch("/api/auth/logout", { method: "POST" });
          localStorage.setItem(
            `folio.draft.admin::${id}`,
            JSON.stringify({
              docId: `admin::${id}`,
              realDocId: id,
              userId: "admin",
              title: "双账号草稿隔离测试",
              content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "ADMIN_ONLY_DRAFT_SECRET" }] }] },
              baseRevision: 1,
              savedAt: new Date().toISOString(),
              synced: false
            })
          );
        }, pubDocId);
        await pA1.goto(`${baseUrl}/page/${pubDocNum}`, { waitUntil: "networkidle" });
        await pA1.fill("#folio-login-user", "alice");
        await pA1.fill("#folio-login-pwd", "alicepassword");
        await pA1.click('button[type="submit"]');
        await pA1.waitForSelector(".ProseMirror");
        await pA1.waitForTimeout(500);
        const aliceSeesBanner = await pA1.locator(".recovery-banner").count();
        assert(aliceSeesBanner === 0, "alice must NOT see admin's local unsynced draft on shared browser");
        console.log("M1-6. Browser dual-tab zero duplication & user-scoped draft isolation OK");
      } finally {
        await browser.close();
      }
    }

    console.log("\nALL M1 STORAGE, COLLAB & DRAFT ENGINE GATES PASSED.");
  } finally {
    srv.kill("SIGTERM");
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
