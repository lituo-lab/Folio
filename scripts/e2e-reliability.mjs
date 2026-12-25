#!/usr/bin/env node
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = path.resolve(__dirname, "..");
const serverReq = createRequire(path.join(PROJECT_DIR, "apps/server/package.json"));
const Y = serverReq("yjs");
const syncProtocol = serverReq("y-protocols/sync");
const encoding = serverReq("lib0/encoding");
const decoding = serverReq("lib0/decoding");
const fastifyWsReq = createRequire(serverReq.resolve("@fastify/websocket"));
const { WebSocket } = fastifyWsReq("ws");

const MSG_SYNC = 0;

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`ASSERT FAILED: ${msg}`);
  }
}

function startServer(wsDir, port) {
  const child = spawn("node", ["apps/server/dist/index.js"], {
    cwd: PROJECT_DIR,
    env: {
      ...process.env,
      FOLIO_WORKSPACE: wsDir,
      FOLIO_PORT: String(port),
      FOLIO_HOST: "127.0.0.1"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let logs = "";
  child.stdout.on("data", (d) => (logs += d.toString()));
  child.stderr.on("data", (d) => (logs += d.toString()));
  return { child, getLogs: () => logs };
}

async function waitHealth(baseUrl, getLogs) {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return await res.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Server failed to boot:\n${getLogs()}`);
}

async function api(baseUrl, pathname, opts = {}, token = null) {
  const headers = { ...(opts.headers || {}) };
  if (opts.body !== undefined && typeof opts.body === "string" && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${pathname}`, { ...opts, headers });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, headers: res.headers, json, text };
}

function connectCollabClient(wsUrl, token) {
  return new Promise((resolve, reject) => {
    const ydoc = new Y.Doc();
    const ws = new WebSocket(wsUrl, {
      headers: { Authorization: `Bearer ${token}` }
    });
    let closeInfo = null;
    const closeWaiters = [];
    ws.on("close", (code, reasonBuf) => {
      closeInfo = { code, reason: reasonBuf?.toString?.() || "" };
      for (const w of closeWaiters.splice(0)) w(closeInfo);
    });
    ws.on("error", (err) => reject(err));
    ws.on("message", (raw) => {
      const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      const decoder = decoding.createDecoder(new Uint8Array(buf));
      const msgType = decoding.readVarUint(decoder);
      if (msgType === MSG_SYNC) {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MSG_SYNC);
        syncProtocol.readSyncMessage(decoder, encoder, ydoc, "remote");
        if (encoding.length(encoder) > 1 && ws.readyState === ws.OPEN) {
          ws.send(encoding.toUint8Array(encoder));
        }
      }
    });
    ydoc.on("update", (update, origin) => {
      if (origin === "remote" || ws.readyState !== ws.OPEN) return;
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      ws.send(encoding.toUint8Array(encoder));
    });
    ws.on("open", () => {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_SYNC);
      syncProtocol.writeSyncStep1(encoder, ydoc);
      ws.send(encoding.toUint8Array(encoder));
      resolve({
        ws,
        ydoc,
        waitClose: (timeoutMs = 4000) => {
          if (closeInfo) return Promise.resolve(closeInfo);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error("WS close timeout")), timeoutMs);
            closeWaiters.push((info) => {
              clearTimeout(timer);
              res(info);
            });
          });
        }
      });
    });
  });
}

function appendParagraphToYdoc(ydoc, text) {
  ydoc.transact(() => {
    const frag = ydoc.getXmlFragment("default");
    const p = new Y.XmlElement("paragraph");
    const t = new Y.XmlText();
    t.insert(0, text);
    p.insert(0, [t]);
    frag.push([p]);
  }, "local");
}

async function runPlaywrightChecks(baseUrl, adminToken, targetDocNumber) {
  let playwrightMod = null;
  const candidatePaths = [
    "/opt/homebrew/lib/node_modules/@playwright/mcp/node_modules/playwright",
    "playwright"
  ];
  for (const candidate of candidatePaths) {
    try {
      playwrightMod = serverReq(candidate);
      break;
    } catch {}
  }
  if (!playwrightMod) {
    console.log("[SKIP] Playwright not installed; skipping browser checks");
    return;
  }
  const chromePaths = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/chromium",
    "/usr/bin/google-chrome"
  ];
  const executablePath = chromePaths.find((p) => fs.existsSync(p));
  const browser = await playwrightMod.chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {})
  });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addCookies([{
      name: "folio_session",
      value: adminToken,
      domain: "127.0.0.1",
      path: "/"
    }]);
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto(`${baseUrl}/page/${targetDocNumber}`, { waitUntil: "networkidle" });
    // First-login default password prompt opens AccountModal; close it before UI checks
    const closeBtn = page.locator('.perm-header button[aria-label="关闭"]');
    if (await closeBtn.isVisible().catch(() => false)) {
      await closeBtn.click();
    }
    await page.waitForSelector(".ProseMirror");
    // In read mode, save-status-pill is intentionally hidden while doc-read-meta & topbar more menu render
    await page.waitForSelector(".doc-read-meta");
    await page.waitForSelector('button[aria-label="更多操作"]');
    // Left sidebar resize handle + edge toggle + default floating left TOC minibar + collapsed right drawer
    await page.waitForSelector(".sidebar-resize-handle");
    await page.waitForSelector(".left-toc-floating");
    const rightRailInitialVisible = await page.locator(".right-rail").isVisible().catch(() => false);
    assert(!rightRailInitialVisible, "right drawer should default to collapsed");

    // Pin left TOC then unpin, and test edge collapse/expand of sidebar
    const edgeVisibleOpacity = await page.evaluate(() => {
      const el = document.querySelector(".sidebar-edge-toggle.is-open");
      return el ? getComputedStyle(el).opacity : null;
    });
    assert(edgeVisibleOpacity === "1", `sidebar edge toggle must stay visible, got ${edgeVisibleOpacity}`);
    // Hover minibar opens floating TOC preview popover
    await page.hover(".left-toc-minibar");
    await page.waitForSelector(".left-toc-popover");
    // Click Pin button inside hover popover to dock TOC, then close via X
    await page.click('button[aria-label="固定文档大纲"]');
    await page.waitForSelector(".left-toc-rail");
    await page.click('button[aria-label="关闭文档大纲"]');
    await page.waitForSelector(".left-toc-floating");
    await page.click('button[aria-label="收起左侧目录树"]');
    await page.waitForSelector(".sidebar-edge-toggle.is-collapsed");
    await page.click(".sidebar-edge-toggle.is-collapsed");
    await page.waitForSelector(".sidebar-shell");

    // Verify More menu contains Export Markdown & Star Favorite
    await page.click('button[aria-label="更多操作"]');
    await page.waitForSelector('.topbar-more-menu button:has-text("导出文档与附件 (.zip)")');
    await page.click('.topbar-more-menu button:has-text("加入星标收藏")');
    await page.waitForSelector(".sidebar-quick-sections");

    // Verify no lock icon clutter on tree rows & custom right-click context menu on tree + favorites
    const lockIconsCount = await page.locator(".tree-status-icons").count();
    assert(lockIconsCount === 0, "tree rows should not show confusing lock icons");
    await page.locator(".tree-row").first().click({ button: "right" });
    await page.waitForSelector('.sidebar-context-menu button:has-text("移动到...")');
    await page.waitForSelector('.sidebar-context-menu button:has-text("导出压缩包 (.zip)")');
    await page.waitForSelector('.sidebar-context-menu button:has-text("复制文档副本")');
    await page.waitForSelector('.sidebar-context-menu button:has-text("导入 .md 为子文档")');
    // Clicking delete opens custom Folio ConfirmDialog instead of native window.confirm
    await page.click('.sidebar-context-menu button:has-text("删除")');
    await page.waitForSelector(".confirm-dialog");
    await page.click('.confirm-dialog button:has-text("取消")');
    await page.locator(".sidebar-quick-item").first().click({ button: "right" });
    await page.waitForSelector('.sidebar-context-menu button:has-text("取消星标收藏")');
    await page.keyboard.press("Escape");

    // In read mode, selecting text must NOT auto-open selection-bubble; right-click opens Copy + Comment
    const readBubbleAfterSelect = await page.evaluate(() => {
      const p = document.querySelector(".ProseMirror p");
      if (!p || !p.firstChild) return false;
      const range = document.createRange();
      range.selectNodeContents(p);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
      return Boolean(document.querySelector(".selection-bubble"));
    });
    assert(!readBubbleAfterSelect, "read mode selection must not immediately pop up bubble");
    await page.locator(".ProseMirror p").first().click({ button: "right" });
    await page.waitForSelector('.selection-bubble button:has-text("复制")');
    await page.waitForSelector('.selection-bubble button:has-text("评论")');
    const hasQuestionBtn = await page.locator('.selection-bubble button:has-text("划词提问")').count();
    assert(hasQuestionBtn === 0, "quick comment and question should be merged into single Comment button");
    await page.keyboard.press("Escape");

    // Clicking '+' opens lightweight side popover (New Document / Import .md) instead of creating silently
    const docCountBefore = await page.locator(".tree-row").count();
    await page.click('.sidebar-section-actions button[data-tip="新建文档"]');
    await page.waitForSelector('.sidebar-context-menu button:has-text("新建文档")');
    await page.waitForSelector('.sidebar-context-menu button:has-text("从 .md 文档导入")');
    await page.keyboard.press("Escape");
    const docCountAfterCancel = await page.locator(".tree-row").count();
    assert(docCountAfterCancel === docCountBefore, "canceling create popover must not create a document");

    // In default always-on collab mode, verify shortcuts, offline IndexedDB draft & recovery banner after reload
    const collabPillGone = (await page.locator(".collab-pill").count()) === 0;
    assert(collabPillGone, "standalone/collab toggle pill should be removed from top bar");
    // Test Ctrl+E enters edit mode & double-Esc exits edit mode (and double-click does NOT enter edit)
    await page.locator(".ProseMirror").dblclick();
    const stillReadAfterDblClick = await page.locator('.mode-switch-btn.active:has-text("浏览")').isVisible();
    assert(stillReadAfterDblClick, "double click must not enter edit mode");
    await page.keyboard.press("Control+e");
    await page.waitForSelector('.mode-switch-btn.active:has-text("编辑")');
    // In normal synced edit state, save-status-pill stays hidden so top bar does not flicker
    const syncedPillHidden = !(await page.locator(".save-status-pill").isVisible().catch(() => false));
    assert(syncedPillHidden, "save-status-pill should stay hidden when synced");
    // Pressing Ctrl+S gives brief visual feedback (save-flash + subtle toast)
    await page.keyboard.press("Control+s");
    await page.waitForSelector(".save-status-pill.save-flash");
    await page.waitForTimeout(1250);
    const flashGone = !(await page.locator(".save-status-pill.save-flash").isVisible().catch(() => false));
    assert(flashGone, "save-flash should auto-hide after brief confirmation");
    // Double Esc exits edit mode back to read
    await page.keyboard.press("Escape");
    await page.waitForTimeout(80);
    await page.keyboard.press("Escape");
    await page.waitForSelector('.mode-switch-btn.active:has-text("浏览")');
    // Enter edit mode via button for offline test
    await page.click('.mode-switch-btn:has-text("编辑")');
    await page.waitForTimeout(150);
    // In edit mode, right-clicking selected text opens custom EditorContextMenu
    await page.evaluate(() => {
      const p = document.querySelector(".ProseMirror p");
      if (!p || !p.firstChild) return;
      const range = document.createRange();
      range.selectNodeContents(p);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    });
    await page.locator(".ProseMirror p").first().click({ button: "right" });
    await page.waitForSelector('.editor-context-menu button:has-text("清除文字格式")');
    await page.keyboard.press("Escape");
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await page.click(".ProseMirror");
    await page.keyboard.type(" OFFLINE_DRAFT_MARKER_991");
    await page.waitForTimeout(450);
    await page.waitForSelector(".save-status-pill");
    const offlineStatus = await page.locator(".save-status-pill").textContent();
    assert(
      offlineStatus && offlineStatus.includes("离线草稿"),
      `expected offline draft indicator, got ${offlineStatus}`
    );

    // Close tab while STILL offline (simulates abrupt tab/laptop crash before reconnect)
    await page.close();
    await context.setOffline(false);
    const page2 = await context.newPage();
    page2.on("pageerror", (err) => pageErrors.push(err.message));
    await page2.goto(`${baseUrl}/page/${targetDocNumber}`, { waitUntil: "networkidle" });
    const closeBtn2 = page2.locator('.perm-header button[aria-label="关闭"]');
    if (await closeBtn2.isVisible().catch(() => false)) {
      await closeBtn2.click();
    }
    await page2.waitForSelector(".recovery-banner");
    await page2.click('.recovery-banner button:has-text("恢复并同步")');
    await page2.waitForTimeout(500);

    // Also verify online auto-replay without closing tab
    await page2.click('.mode-switch-btn:has-text("编辑")');
    await page2.waitForTimeout(150);
    await context.setOffline(true);
    await page2.evaluate(() => window.dispatchEvent(new Event("offline")));
    await page2.click(".ProseMirror");
    await page2.keyboard.type(" AUTO_REPLAY_MARKER_992");
    await page2.waitForTimeout(400);
    await context.setOffline(false);
    await page2.evaluate(() => window.dispatchEvent(new Event("online")));
    await page2.waitForTimeout(800);

    const ironRules = await page2.evaluate(() => {
      const htmlOverflow = document.documentElement.scrollHeight > window.innerHeight + 2;
      const bodyOverflow = document.body.scrollHeight > window.innerHeight + 2;
      const titleEl = document.querySelector(".doc-title-input");
      const paperEl = document.querySelector(".paper-container");
      const pmEl = document.querySelector(".ProseMirror");
      return {
        htmlOverflow,
        bodyOverflow,
        titleMb: titleEl ? getComputedStyle(titleEl).marginBottom : null,
        paperMaxW: paperEl ? getComputedStyle(paperEl).maxWidth : null,
        paperRectW: paperEl ? Math.round(paperEl.getBoundingClientRect().width) : 0,
        pmMinH: pmEl ? getComputedStyle(pmEl).minHeight : null,
        bodyHasDraft: (pmEl?.textContent || "").includes("OFFLINE_DRAFT_MARKER_991"),
        bodyHasReplay: (pmEl?.textContent || "").includes("AUTO_REPLAY_MARKER_992")
      };
    });
    assert(!ironRules.htmlOverflow && !ironRules.bodyOverflow, "no double scrollbar");
    assert(ironRules.titleMb === "24px", `titleMb=${ironRules.titleMb}`);
    assert(ironRules.paperMaxW === "1440px", `paperMaxW=${ironRules.paperMaxW}`);
    assert(ironRules.paperRectW >= 900, `paper-container must stretch to full container width, got ${ironRules.paperRectW}`);
    assert(ironRules.pmMinH === "0px", `pmMinH=${ironRules.pmMinH}`);
    assert(ironRules.bodyHasDraft, "recovered draft text must be rendered");
    assert(ironRules.bodyHasReplay, "auto-replayed text must be rendered");

    // Verify print media unlocks html/body overflow (prevents blank print output)
    await page2.emulateMedia({ media: "print" });
    const printState = await page2.evaluate(() => ({
      htmlOverflow: getComputedStyle(document.documentElement).overflow,
      sidebarDisp: getComputedStyle(document.querySelector(".sidebar-shell") || document.body).display
    }));
    assert(printState.htmlOverflow === "visible", `print html overflow=${printState.htmlOverflow}`);
    assert(printState.sidebarDisp === "none", `print sidebar display=${printState.sidebarDisp}`);
    await page2.emulateMedia({ media: "screen" });

    // Verify empty local draft does not pop recovery banner or wipe non-empty doc
    await page2.evaluate(async () => {
      const tr = await fetch("/api/tree").then((r) => r.json());
      const id = tr.items?.[0]?.id;
      if (!id) return;
      localStorage.setItem(
        "folio.draft.v1." + id,
        JSON.stringify({
          docId: id,
          title: "空草稿",
          content: { type: "doc", content: [{ type: "paragraph" }] },
          baseRevision: 1,
          savedAt: new Date().toISOString(),
          synced: false
        })
      );
    });
    await page2.reload({ waitUntil: "networkidle" });
    await page2.waitForSelector(".ProseMirror");
    const closeAfterReload = page2.locator('.perm-header button[aria-label="关闭"]');
    if (await closeAfterReload.isVisible().catch(() => false)) {
      await closeAfterReload.click();
    }
    assert(
      (await page2.locator(".recovery-banner").count()) === 0,
      "empty stale draft must be auto-discarded"
    );

    // Verify SearchModal scope tabs + keyword highlight
    await page2.click('button[aria-label="全局搜索"]');
    await page2.waitForSelector(".search-scope-bar");
    await page2.fill(".search-input", "BOB_COLLAB_LINE_BETA");
    await page2.waitForSelector(".search-hit-mark");
    // Pressing Enter jumps directly to the search match inside the document
    await page2.keyboard.press("Enter");
    await page2.waitForSelector(".in-doc-search-hit.current-hit");

    // Verify Snapshot side-by-side diff + hunk navigation button render cleanly
    await page2.click('button[aria-label="更多操作"]');
    await page2.click('.topbar-more-menu button:has-text("历史版本")');
    await page2.waitForSelector(".history-item");
    // Target original docA if navigated away or compare oldest revision against current
    const revCount = await page2.locator(".history-item").count();
    await page2.locator('.history-item button[title="打开完整排版预览"]').last().click();
    await page2.waitForSelector(".snapshot-view-switch");
    await page2.click('.snapshot-view-switch button:has-text("并排对比")');
    await page2.waitForSelector(".snapshot-diff-wrap");
    const diffCountText = await page2.locator('.snapshot-view-switch button:has-text("并排对比")').textContent();
    if (revCount >= 2 && diffCountText && !diffCountText.includes("(0)")) {
      await page2.waitForSelector(".snapshot-hunk-nav");
    }
    await page2.click('button[aria-label="关闭快照预览"]');

    await page2.setViewportSize({ width: 390, height: 844 });
    await page2.waitForTimeout(150);
    // In narrow viewport, sidebar backdrop renders when sidebar is open and closes drawer on click
    if (!(await page2.locator(".mobile-sidebar-backdrop").isVisible().catch(() => false))) {
      await page2.click('button[aria-label="切换左侧目录"]');
    }
    await page2.waitForSelector(".mobile-sidebar-backdrop");
    await page2.click(".mobile-sidebar-backdrop", { position: { x: 340, y: 300 } });
    const backdropGone = !(await page2.locator(".mobile-sidebar-backdrop").isVisible().catch(() => false));
    assert(backdropGone, "clicking mobile backdrop must close sidebar drawer");
    const mobileOverflow = await page2.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
    assert(!mobileOverflow, "mobile viewport overflow");
    assert(pageErrors.length === 0, `page errors: ${pageErrors.join("; ")}`);
    console.log("11. Playwright offline IndexedDB draft recovery + UI iron rules + mobile OK");
  } finally {
    await browser.close();
  }
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "folio-reliability-"));
  const wsDir = path.join(tmpRoot, "workspace");
  const backupDir = path.join(tmpRoot, "backups");
  const restoredDir = path.join(tmpRoot, "restored-workspace");
  const portA = 4411;
  const portB = 4412;
  const baseUrlA = `http://127.0.0.1:${portA}`;
  const baseUrlB = `http://127.0.0.1:${portB}`;

  let procA = startServer(wsDir, portA);
  let procB = null;

  try {
    const health = await waitHealth(baseUrlA, procA.getLogs);
    assert(health.ok && health.git && health.git.ready === true, "health + git status");
    console.log("1. Boot & health OK");

    const login = await api(baseUrlA, "/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "admin", password: "1" })
    });
    assert(login.status === 200 && login.json.token, "admin login");
    const adminToken = login.json.token;

    // 2. Concurrent doc creation + concurrent comments
    const created = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        api(baseUrlA, "/api/docs", {
          method: "POST",
          body: JSON.stringify({ title: `压测文档-${idx + 1}`, spaceOwnerId: "admin" })
        }, adminToken)
      )
    );
    const numbers = new Set(created.map((r) => {
      assert(r.status === 201, `doc create ${r.status}`);
      return r.json.meta.docNumber;
    }));
    assert(numbers.size === 10, "unique doc numbers");
    const docA = created[0].json;
    await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        api(baseUrlA, `/api/docs/${docA.meta.id}/comments`, {
          method: "POST",
          body: JSON.stringify({ quote: "并发", body: `评论-${idx + 1}` })
        }, adminToken)
      )
    );
    const cList = await api(baseUrlA, `/api/docs/${docA.meta.id}/comments`, {}, adminToken);
    assert(cList.json.items.length === 8, "all 8 concurrent comments preserved");
    console.log("2. Concurrent doc & comment creation OK");

    // 3. Optimistic revision conflict protection (409)
    const rev1 = docA.meta.revision;
    assert(rev1 === 1, `initial revision=${rev1}`);
    const putOk = await api(baseUrlA, `/api/docs/${docA.meta.id}`, {
      method: "PUT",
      body: JSON.stringify({
        title: "版本演进测试",
        baseRevision: rev1,
        content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "v2 content" }] }] }
      })
    }, adminToken);
    assert(putOk.status === 200 && putOk.json.meta.revision === 2, "revision incremented to 2");
    // No-op save (identical title & content) should not bump revision or create redundant git commit
    const putNoop = await api(baseUrlA, `/api/docs/${docA.meta.id}`, {
      method: "PUT",
      body: JSON.stringify({
        title: "版本演进测试",
        baseRevision: 2,
        content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "v2 content" }] }] }
      })
    }, adminToken);
    assert(putNoop.status === 200 && putNoop.json.meta.revision === 2, "no-op save must not bump revision");
    const putStale = await api(baseUrlA, `/api/docs/${docA.meta.id}`, {
      method: "PUT",
      body: JSON.stringify({
        title: "陈旧覆盖尝试",
        baseRevision: 1,
        content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "stale content" }] }] }
      })
    }, adminToken);
    assert(
      putStale.status === 409 && putStale.json.code === "REVISION_CONFLICT" && putStale.json.currentRevision === 2,
      `expected 409 conflict, got ${putStale.status}`
    );
    console.log("3. Optimistic concurrency control (409 Conflict) OK");

    // 4. Register member + grant editor on docA -> multi-client Yjs collab -> authoritative doc.json/doc.md + FTS5
    const reg = await api(baseUrlA, "/api/auth/register", {
      method: "POST",
      body: JSON.stringify({
        username: "bob",
        displayName: "Bob",
        password: "bobpassword",
        inviteCode: "FOLIO-TEAM"
      })
    });
    assert(reg.status === 201 && reg.json.token, "bob register");
    const bobToken = reg.json.token;
    const bobForbiddenTree = await api(baseUrlA, "/api/tree?owner=admin", {}, bobToken);
    assert(
      bobForbiddenTree.status === 403,
      `regular member must not list another user's private space tree, got ${bobForbiddenTree.status}`
    );
    const bobPublicTree = await api(baseUrlA, "/api/tree?owner=public", {}, bobToken);
    assert(bobPublicTree.status === 200, `regular member can list public space tree, got ${bobPublicTree.status}`);
    const grant = await api(baseUrlA, `/api/docs/${docA.meta.id}/permissions`, {
      method: "PATCH",
      body: JSON.stringify({
        visibility: "private",
        acl: [{ principalId: "bob", role: "editor" }]
      })
    }, adminToken);
    assert(grant.status === 200, "grant bob editor");
    const bobSharedTree = await api(baseUrlA, "/api/tree?owner=__shared__", {}, bobToken);
    assert(
      bobSharedTree.status === 200 &&
        Array.isArray(bobSharedTree.json.items) &&
        bobSharedTree.json.items.some((item) => item.id === docA.meta.id),
      "bob must see ACL-shared private doc in __shared__ tree"
    );
    // Verify public-space trash symmetry & private trash isolation for regular member
    const bobPubDoc = await api(
      baseUrlA,
      "/api/docs",
      { method: "POST", body: JSON.stringify({ title: "Bob 公共空间测试", spaceOwnerId: "public" }) },
      bobToken
    );
    assert(bobPubDoc.status === 201, "bob creates doc in public space");
    const bobDelPub = await api(baseUrlA, `/api/docs/${bobPubDoc.json.meta.id}`, { method: "DELETE" }, bobToken);
    assert(bobDelPub.status === 200, "bob deletes own public-space doc");
    const bobPubTrash = await api(baseUrlA, "/api/trash?owner=public", {}, bobToken);
    assert(
      bobPubTrash.status === 200 &&
        bobPubTrash.json.items.some((it) => it.id === bobPubDoc.json.meta.id),
      "bob can find own deleted public-space doc in public trash"
    );
    const bobAdminTrash = await api(baseUrlA, "/api/trash?owner=admin", {}, bobToken);
    assert(bobAdminTrash.status === 403, `bob must not view admin trash, got ${bobAdminTrash.status}`);

    // Verify password-protected share cannot be bypassed by forged plain cookie "ok"
    const shareSet = await api(
      baseUrlA,
      `/api/docs/${docA.meta.id}/permissions`,
      {
        method: "PATCH",
        body: JSON.stringify({
          visibility: "private",
          acl: [{ principalId: "bob", role: "editor" }],
          share: { enabled: true, allowComment: true, password: "secret-pw" }
        })
      },
      adminToken
    );
    const shareToken = shareSet.json?.meta?.share?.token;
    assert(Boolean(shareToken), "share token created");
    const forgedShare = await fetch(`${baseUrlA}/api/share/${encodeURIComponent(shareToken)}`, {
      headers: { Cookie: `folio_share_${shareToken}=ok` }
    });
    const forgedJson = await forgedShare.json();
    assert(
      forgedJson?.share?.unlocked === false && !forgedJson.document,
      "forged plain cookie 'ok' must NOT bypass password share protection"
    );

    const wsUrl = `ws://127.0.0.1:${portA}/collab/${docA.meta.id}`;
    const clientAdmin = await connectCollabClient(wsUrl, adminToken);
    const clientBob = await connectCollabClient(wsUrl, bobToken);
    appendParagraphToYdoc(clientAdmin.ydoc, "ADMIN_COLLAB_LINE_ALPHA");
    appendParagraphToYdoc(clientBob.ydoc, "BOB_COLLAB_LINE_BETA");
    clientAdmin.ydoc.transact(() => {
      clientAdmin.ydoc.getMap("meta").set("title", "协同实时标题更新");
    }, "local-title");
    await new Promise((r) => setTimeout(r, 400));
    assert(
      clientBob.ydoc.getMap("meta").get("title") === "协同实时标题更新",
      "bob received live collab title sync via Y.Map"
    );

    // Unauthenticated flush must be rejected (403) even from 127.0.0.1 (prevents reverse-proxy bypass)
    const unauthFlush = await api(baseUrlA, "/api/admin/flush", { method: "POST" });
    assert(unauthFlush.status === 403, `expected 403 on unauth local flush, got ${unauthFlush.status}`);

    // Flush server rooms -> verify doc.json, doc.md, FTS5 all reflect BOTH collab edits + synced title
    const flushRes = await api(baseUrlA, "/api/admin/flush", { method: "POST" }, adminToken);
    assert(flushRes.status === 200 && flushRes.json.ok, "admin flush OK");
    const fetchedAfterCollab = await api(baseUrlA, `/api/docs/${docA.meta.id}`, {}, adminToken);
    assert(
      fetchedAfterCollab.json.meta.title === "协同实时标题更新" &&
      fetchedAfterCollab.json.markdown.includes("ADMIN_COLLAB_LINE_ALPHA") &&
      fetchedAfterCollab.json.markdown.includes("BOB_COLLAB_LINE_BETA"),
      "authoritative doc.md contains both collab clients' edits and synced title"
    );
    const ftsHit = await api(baseUrlA, `/api/search?q=${encodeURIComponent("BOB_COLLAB_LINE_BETA")}`, {}, adminToken);
    assert(ftsHit.json.items.some((x) => x.id === docA.meta.id), "FTS5 indexed collab edit");

    // Duplicate doc API check (copies content + generates new docNumber & title suffix)
    const dupRes = await api(baseUrlA, `/api/docs/${docA.meta.id}/duplicate`, {
      method: "POST",
      body: JSON.stringify({})
    }, adminToken);
    assert(
      dupRes.status === 201 &&
      dupRes.json.meta.id !== docA.meta.id &&
      dupRes.json.meta.title.includes("副本") &&
      dupRes.json.markdown.includes("ADMIN_COLLAB_LINE_ALPHA"),
      "duplicate doc API preserved content and generated new doc"
    );
    console.log("4. Single-source Yjs -> doc.json/doc.md/FTS5 + trailing Git flush OK");

    // 5. Real-time WS revocation on ACL downgrade + account disable
    const bobClosePromise = clientBob.waitClose(4000);
    const revokeAcl = await api(baseUrlA, `/api/docs/${docA.meta.id}/permissions`, {
      method: "PATCH",
      body: JSON.stringify({
        visibility: "private",
        acl: [{ principalId: "bob", role: "viewer" }]
      })
    }, adminToken);
    assert(revokeAcl.status === 200, "downgrade bob to viewer");
    const bobClose = await bobClosePromise;
    assert(bobClose.code === 4003, `expected WS close 4003 on ACL downgrade, got ${bobClose.code}`);

    // Re-grant & connect bob, then disable bob -> must also close WS immediately
    await api(baseUrlA, `/api/docs/${docA.meta.id}/permissions`, {
      method: "PATCH",
      body: JSON.stringify({ visibility: "private", acl: [{ principalId: "bob", role: "editor" }] })
    }, adminToken);
    const clientBob2 = await connectCollabClient(wsUrl, bobToken);
    const bobDisableClose = clientBob2.waitClose(4000);
    await api(baseUrlA, "/api/users/bob", {
      method: "PATCH",
      body: JSON.stringify({ disabled: true })
    }, adminToken);
    const close2 = await bobDisableClose;
    assert(close2.code === 4003, `expected WS close 4003 on disable, got ${close2.code}`);
    clientAdmin.ws.close();
    console.log("5. Real-time WS permission & disable revocation (4003) OK");

    // 6. Attachment security headers (nosniff, HTML forced attachment, SVG CSP sandbox)
    const htmlForm = new FormData();
    htmlForm.append("file", new Blob(["<script>alert(1)</script>"], { type: "text/html" }), "evil.html");
    const htmlUpload = await fetch(`${baseUrlA}/api/docs/${docA.meta.id}/assets`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: htmlForm
    });
    assert(htmlUpload.status === 201, "html asset upload");
    const htmlAsset = await htmlUpload.json();
    const htmlGet = await fetch(`${baseUrlA}${htmlAsset.url}`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert(htmlGet.headers.get("x-content-type-options") === "nosniff", "nosniff header");
    assert(
      (htmlGet.headers.get("content-disposition") || "").includes("attachment"),
      "html forced attachment"
    );
    const svgForm = new FormData();
    svgForm.append("file", new Blob(["<svg xmlns='http://www.w3.org/2000/svg'></svg>"], { type: "image/svg+xml" }), "diagram.svg");
    const svgUpload = await fetch(`${baseUrlA}/api/docs/${docA.meta.id}/assets`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: svgForm
    });
    const svgAsset = await svgUpload.json();
    const svgGet = await fetch(`${baseUrlA}${svgAsset.url}`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert((svgGet.headers.get("content-security-policy") || "").includes("sandbox"), "svg sandbox CSP");
    console.log("6. Attachment security headers (nosniff / HTML attachment / SVG sandbox) OK");

    // 7. Browser checks (offline IndexedDB draft recovery + iron rules + mobile)
    await runPlaywrightChecks(baseUrlA, adminToken, docA.meta.docNumber);

    // 8. Backup with live server flush -> kill -9 crash simulation -> restart & verify zero data loss
    const backupOut = execFileSync("bash", [path.join(PROJECT_DIR, "scripts/backup-workspace.sh")], {
      env: {
        ...process.env,
        FOLIO_WORKSPACE: wsDir,
        FOLIO_BACKUP_DIR: backupDir,
        FOLIO_SERVER_URL: baseUrlA
      },
      encoding: "utf8"
    });
    assert(backupOut.includes("Pre-backup flush OK"), "backup triggered live pre-flush");
    const archives = fs.readdirSync(backupDir).filter((f) => f.endsWith(".tar.gz"));
    assert(archives.length === 1, "one backup archive");
    const archivePath = path.join(backupDir, archives[0]);
    console.log("7. Live pre-flush backup OK");

    // Simulate abrupt kill -9 crash on Server A
    procA.child.kill("SIGKILL");
    await new Promise((r) => setTimeout(r, 350));
    procA = startServer(wsDir, portA);
    await waitHealth(baseUrlA, procA.getLogs);
    const afterKillLogin = await api(baseUrlA, "/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "admin", password: "1" })
    });
    const afterKillDoc = await api(baseUrlA, `/api/docs/${docA.meta.id}`, {}, afterKillLogin.json.token);
    assert(
      afterKillDoc.json.markdown.includes("BOB_COLLAB_LINE_BETA"),
      "confirmed content survived kill -9 restart"
    );
    const afterKillHistory = await api(baseUrlA, `/api/docs/${docA.meta.id}/history`, {}, afterKillLogin.json.token);
    assert(afterKillHistory.json.items.length >= 2, "Git history survived kill -9");
    console.log("8. kill -9 crash restart recovery OK (zero confirmed data loss)");

    // 9. Restore backup into brand-new empty directory & boot independent Server B to verify full DR drill
    const restoreOut = execFileSync(
      "bash",
      [path.join(PROJECT_DIR, "scripts/restore-workspace.sh"), archivePath, restoredDir],
      { encoding: "utf8" }
    );
    assert(restoreOut.includes("Restore verification OK"), "restore integrity check passed");
    procB = startServer(restoredDir, portB);
    const healthB = await waitHealth(baseUrlB, procB.getLogs);
    assert(healthB.ok && healthB.stats.docs >= 11, "restored server docs count intact");
    const loginB = await api(baseUrlB, "/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "admin", password: "1" })
    });
    const docB = await api(baseUrlB, `/api/docs/${docA.meta.id}`, {}, loginB.json.token);
    assert(
      docB.json.markdown.includes("ADMIN_COLLAB_LINE_ALPHA") &&
      docB.json.markdown.includes("BOB_COLLAB_LINE_BETA") &&
      docB.json.comments.length === 8,
      "restored workspace has exact docs & comments"
    );
    const searchB = await api(baseUrlB, `/api/search?q=${encodeURIComponent("ADMIN_COLLAB_LINE_ALPHA")}`, {}, loginB.json.token);
    assert(searchB.json.items.some((x) => x.id === docA.meta.id), "restored FTS5 search works");
    console.log("9. Empty-directory disaster recovery drill OK");

    // 10. Rate limit sanity check (last so bucket saturation does not affect earlier steps)
    let hit429 = false;
    for (let i = 0; i < 25; i++) {
      const r = await api(baseUrlB, "/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username: "probe", password: "wrong" })
      });
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    assert(hit429, "login rate limit 429");
    console.log("10. Rate limit check OK");
    console.log("\nALL FOLIO RELIABILITY & RECOVERY GATES PASSED.");
  } finally {
    procA?.child?.kill("SIGTERM");
    procB?.child?.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 350));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
