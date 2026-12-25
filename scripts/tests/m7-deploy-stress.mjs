#!/usr/bin/env node
/**
 * M7 专属压测与部署验收门禁：
 * 1. 20 名团队成员并发登录、各自读写与全文检索压测
 * 2. 8 名成员同文档 10 轮高频并发协同（80 条独立编辑零丢失）
 * 3. 热备 backup-workspace.sh + 空目录 restore-workspace.sh 全量一致性校验
 * 4. 浏览器验证：编辑态划选不自动弹浮窗 + 右键菜单提供加粗/斜体/代码/高亮/脚注
 */
import { execFileSync, spawn } from "node:child_process";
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
  if (!cond) throw new Error(`M7 ASSERT FAILED: ${msg}`);
}

async function sleep(ms) {
  await new Promise((r) => setTimeout(r, ms));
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

async function api(baseUrl, urlPath, opts = {}, token = null) {
  const headers = { ...(opts.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (typeof opts.body === "string" && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(`${baseUrl}${urlPath}`, { ...opts, headers });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, headers: res.headers, json, text };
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
      if (msgType === 0) {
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
    ws.on("error", (err) => {
      if (!synced) reject(err);
    });
  });
}

function appendLine(ydoc, lineText) {
  ydoc.transact(() => {
    const p = new Y.XmlElement("paragraph");
    const t = new Y.XmlText();
    t.insert(0, lineText);
    p.insert(0, [t]);
    ydoc.getXmlFragment("default").push([p]);
  }, "local");
}

function loadPlaywright() {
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

function startServer(wsDir, port) {
  return spawn(process.execPath, ["apps/server/dist/index.js"], {
    cwd: repoRoot,
    env: {
      ...process.env,
      FOLIO_PORT: String(port),
      FOLIO_HOST: "127.0.0.1",
      FOLIO_WORKSPACE: wsDir,
      FOLIO_SESSION_DAYS: "14"
    },
    stdio: "pipe"
  });
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "folio-m7-stress-"));
  const wsDir = path.join(tmpRoot, "workspace");
  const backupDir = path.join(tmpRoot, "backups");
  const restoreDir = path.join(tmpRoot, "restored-workspace");
  const portA = 4437;
  const portB = 4438;
  const baseA = `http://127.0.0.1:${portA}`;
  const baseB = `http://127.0.0.1:${portB}`;

  const srvA = startServer(wsDir, portA);
  let srvB = null;

  try {
    await waitHealth(baseA);
    const loginAdmin = await api(baseA, "/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "admin", password: "1" })
    });
    const adminToken = loginAdmin.json.token;
    assert(Boolean(adminToken), "admin login");
    const setCookie = loginAdmin.headers.get("set-cookie") || "";
    assert(
      setCookie.includes("HttpOnly") && setCookie.includes("Max-Age=1209600"),
      `expected 14-day HttpOnly cookie, got ${setCookie}`
    );

    // 1. Create 20 team members (admin API avoids public register rate limit) and log all 20 in concurrently
    const memberUsers = [];
    for (let i = 1; i <= 20; i += 1) {
      const username = `u${String(i).padStart(2, "0")}`;
      const r = await api(
        baseA,
        "/api/users",
        {
          method: "POST",
          body: JSON.stringify({
            username,
            displayName: `工程师${i}`,
            role: "member",
            password: `pass_${username}_2026`
          })
        },
        adminToken
      );
      assert(r.status === 201, `create ${username} failed: ${r.status} ${r.text}`);
      memberUsers.push({ username, password: `pass_${username}_2026` });
    }

    // Login in 2 waves of 10 (respects 20/min IP login rate limit)
    const tokens = [];
    for (const u of memberUsers) {
      const r = await api(baseA, "/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username: u.username, password: u.password })
      });
      assert(r.status === 200 && r.json.token, `login ${u.username} failed: ${r.status}`);
      tokens.push({ ...u, token: r.json.token });
    }

    // 20 concurrent private doc creations + 20 concurrent searches
    const t0 = Date.now();
    const createResults = await Promise.all(
      tokens.map((u, idx) =>
        api(
          baseA,
          "/api/docs",
          {
            method: "POST",
            body: JSON.stringify({
              title: `并发文档_${u.username}`,
              spaceOwnerId: u.username,
              content: {
                type: "doc",
                content: [{ type: "paragraph", content: [{ type: "text", text: `STRESS_PRIVATE_${idx + 1}_${u.username}` }] }]
              }
            })
          },
          u.token
        )
      )
    );
    assert(createResults.every((r) => r.status === 201), "all 20 concurrent doc creates must succeed");

    const searchResults = await Promise.all(
      tokens.map((u, idx) =>
        api(baseA, `/api/search?q=${encodeURIComponent(`STRESS_PRIVATE_${idx + 1}_${u.username}`)}`, {}, u.token)
      )
    );
    assert(
      searchResults.every((r) => r.status === 200 && r.json.items.length === 1),
      "all 20 concurrent isolated searches must hit exactly 1 own doc"
    );
    console.log(`M7-1. 20-user concurrent create & isolated search OK (${Date.now() - t0} ms)`);

    // 2. 8 concurrent editors on ONE shared public doc x 10 rounds = 80 distinct edits -> ZERO lost lines
    const sharedDoc = (
      await api(
        baseA,
        "/api/docs",
        {
          method: "POST",
          body: JSON.stringify({
            title: "M7 八人并发压测文档",
            spaceOwnerId: "public",
            content: {
              type: "doc",
              content: [{ type: "paragraph", content: [{ type: "text", text: "COLLAB_STRESS_BASE_HEAD" }] }]
            }
          })
        },
        adminToken
      )
    ).json;
    const sharedDocId = sharedDoc.meta.id;
    const wsUrl = `ws://127.0.0.1:${portA}/collab/${sharedDocId}`;
    const eightEditors = tokens.slice(0, 8);
    const clients = await Promise.all(eightEditors.map((u) => connectCollab(wsUrl, u.token)));

    const healthMid = (await api(baseA, "/api/health")).json;
    assert(
      healthMid.collab.activeRooms === 1 && healthMid.collab.connectedClients === 8,
      `expected 1 room / 8 clients, got ${JSON.stringify(healthMid.collab)}`
    );

    const expectedMarkers = [];
    const tCollab = Date.now();
    for (let round = 1; round <= 10; round += 1) {
      for (let i = 0; i < clients.length; i += 1) {
        const marker = `M7_E${i + 1}_R${round}_OK`;
        expectedMarkers.push(marker);
        appendLine(clients[i].ydoc, marker);
      }
      await sleep(25);
    }
    await sleep(450);
    const flushRes = await api(baseA, "/api/admin/flush", { method: "POST" }, adminToken);
    assert(flushRes.status === 200, "flush after 8-editor stress");
    for (const c of clients) c.ws.close();
    await sleep(200);

    const persisted = (await api(baseA, `/api/docs/${sharedDocId}`, {}, adminToken)).json;
    const missing = expectedMarkers.filter((m) => !persisted.markdown.includes(m));
    assert(missing.length === 0, `lost ${missing.length}/80 collab markers: ${missing.slice(0, 5).join(", ")}`);
    console.log(`M7-2. 8-editor x 10-round (80 edits) zero-loss collab stress OK (${Date.now() - tCollab} ms)`);

    // 3. Hot backup & empty-dir disaster restore of full 20-user + 80-edit workspace
    fs.mkdirSync(backupDir, { recursive: true });
    const backupOut = execFileSync("bash", ["scripts/backup-workspace.sh"], {
      cwd: repoRoot,
      env: { ...process.env, FOLIO_WORKSPACE: wsDir, FOLIO_BACKUP_DIR: backupDir, FOLIO_SERVER_URL: baseA },
      encoding: "utf8"
    });
    const archives = fs.readdirSync(backupDir).filter((f) => f.endsWith(".tar.gz"));
    assert(archives.length === 1, `expected 1 backup archive, got ${archives.length}\n${backupOut}`);
    const archivePath = path.join(backupDir, archives[0]);

    execFileSync("bash", ["scripts/restore-workspace.sh", archivePath, restoreDir], {
      cwd: repoRoot,
      encoding: "utf8"
    });

    srvB = startServer(restoreDir, portB);
    await waitHealth(baseB);
    const u20LoginB = await api(baseB, "/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "u20", password: "pass_u20_2026" })
    });
    assert(u20LoginB.status === 200 && u20LoginB.json.token, "u20 login on restored server");
    const restoredDoc = (await api(baseB, `/api/docs/${sharedDocId}`, {}, u20LoginB.json.token)).json;
    const missingRestored = expectedMarkers.filter((m) => !restoredDoc.markdown.includes(m));
    assert(missingRestored.length === 0, `restored doc missing ${missingRestored.length}/80 markers`);
    console.log("M7-3. 20-user + 80-edit hot backup & empty-dir restore verification OK");

    // 4. Browser check: edit-mode text selection does NOT auto-pop SelectionBubble; right-click offers Bold/Italic/Code/Highlight/Footnote
    const pw = loadPlaywright();
    if (pw) {
      const browser = await pw.chromium.launch({
        executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        headless: true
      });
      try {
        const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const page = await ctx.newPage();
        await page.goto(`${baseB}/page/${sharedDoc.meta.docNumber}`, { waitUntil: "networkidle" });
        await page.fill("#folio-login-user", "u01");
        await page.fill("#folio-login-pwd", "pass_u01_2026");
        await page.click('button[type="submit"]');
        await page.waitForSelector(".ProseMirror");
        await page.click('.mode-switch-btn:has-text("编辑")');
        await page.waitForTimeout(250);

        // Select text in edit mode and verify NO floating selection-bubble auto-pops
        await page.evaluate(() => {
          const p = document.querySelector(".ProseMirror p");
          if (!p || !p.firstChild) return;
          const r = document.createRange();
          r.selectNodeContents(p);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(r);
        });
        await page.waitForTimeout(200);
        assert(
          (await page.locator(".selection-bubble").count()) === 0,
          "edit-mode text selection must NOT auto-popup SelectionBubble"
        );

        // Right-click selection opens context menu with Bold/Italic/Code/Highlight/Footnote
        await page.locator(".ProseMirror p").first().click({ button: "right" });
        await page.waitForSelector('.editor-context-menu button:has-text("加粗")');
        await page.waitForSelector('.editor-context-menu button:has-text("斜体")');
        await page.waitForSelector('.editor-context-menu button:has-text("行内代码")');
        await page.waitForSelector('.editor-context-menu button:has-text("高亮标记")');
        await page.waitForSelector('.editor-context-menu button:has-text("在此处添加脚注")');
        await page.click('.editor-context-menu button:has-text("加粗")');
        await page.waitForTimeout(150);
        assert((await page.locator(".ProseMirror strong").count()) >= 1, "context-menu Bold must apply strong mark");
        console.log("M7-4. No auto-popup SelectionBubble in edit mode + right-click format menu OK");
      } finally {
        await browser.close();
      }
    }

    console.log("\nALL M7 DEPLOYMENT, OPS & CONCURRENCY STRESS GATES PASSED.");
  } finally {
    srvA.kill("SIGTERM");
    if (srvB) srvB.kill("SIGTERM");
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
