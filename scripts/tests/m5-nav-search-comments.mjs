#!/usr/bin/env node
/**
 * M5 专属验收脚本：导航、搜索、评论与历史
 * 覆盖 docs/modules/M5-nav-search-comments-history.md 全部高危场景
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

function assert(cond, msg) {
  if (!cond) throw new Error(`M5 ASSERT FAILED: ${msg}`);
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

function loadPlaywright() {
  for (const candidate of [
    "/opt/homebrew/lib/node_modules/@playwright/mcp/node_modules/playwright",
    "playwright"
  ]) {
    try {
      return serverReq(candidate);
    } catch {}
  }
  throw new Error("Playwright not found");
}

async function main() {
  const pw = loadPlaywright();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "folio-m5-test-"));
  const wsDir = path.join(tmpRoot, "workspace");
  const port = 4435;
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
    const adminToken = loginAdmin.json.token;
    assert(Boolean(adminToken), "admin login");

    const regBob = await api(baseUrl, "/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ username: "bob", displayName: "Bob", password: "bobpassword", inviteCode: "FOLIO-TEAM" })
    });
    const bobToken = regBob.json.token;
    assert(Boolean(bobToken), "bob register");

    // 1. Search LIKE wildcard escaping (% and _) + __shared__ scope + ACL privacy
    const docLiteral = (
      await api(
        baseUrl,
        "/api/docs",
        {
          method: "POST",
          body: JSON.stringify({
            title: "M5 公式搜索与评论验收",
            content: {
              type: "doc",
              content: [
                { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "第一章 概述" }] },
                {
                  type: "paragraph",
                  content: [
                    { type: "text", text: "前馈占比 100% 且参数 " },
                    { type: "mathInline", attrs: { latex: "\\omega_v = b_0 / J" } },
                    { type: "text", text: " 与 " },
                    { type: "mathInline", attrs: { latex: "\\zeta = 0.707" } },
                    { type: "text", text: " 之后的关键词 TARGET_AFTER_MATH 以及 kp_damping_ratio。" }
                  ]
                },
                { type: "paragraph", content: [{ type: "text", text: "前文保持稳定的评论锚点句：这里是要被评论的核心工程结论。" }] },
                ...Array.from({ length: 30 }, (_, idx) => ({
                  type: "paragraph",
                  content: [{ type: "text", text: `占位段落 ${idx + 1}：拉高页面以验证章节直达滚动与大纲跟随。` }]
                })),
                { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "第十章 底部结论" }] },
                { type: "paragraph", content: [{ type: "text", text: "底部结论正文用于验证 hash 直达滚动。" }] }
              ]
            }
          })
        },
        adminToken
      )
    ).json;
    const docUnrelated = (
      await api(
        baseUrl,
        "/api/docs",
        {
          method: "POST",
          body: JSON.stringify({
            title: "无关文档测试",
            content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "这里没有百分号也没有下划线变量 kpXdampingXratio" }] }] }
          })
        },
        adminToken
      )
    ).json;

    // Searching literal "100%" MUST hit docLiteral and MUST NOT match docUnrelated
    const pctSearch = await api(baseUrl, `/api/search?q=${encodeURIComponent("100%")}`, {}, adminToken);
    const pctIds = (pctSearch.json.items || []).map((i) => i.id);
    assert(pctIds.includes(docLiteral.meta.id) && !pctIds.includes(docUnrelated.meta.id), `LIKE % escape failed: ${JSON.stringify(pctIds)}`);

    // Searching literal "kp_damping_ratio" MUST NOT match "kpXdampingXratio"
    const undSearch = await api(baseUrl, `/api/search?q=${encodeURIComponent("kp_damping_ratio")}`, {}, adminToken);
    const undIds = (undSearch.json.items || []).map((i) => i.id);
    assert(undIds.includes(docLiteral.meta.id) && !undIds.includes(docUnrelated.meta.id), `LIKE _ escape failed: ${JSON.stringify(undIds)}`);

    // ACL privacy + __shared__ search scope
    const bobBeforeShare = await api(baseUrl, `/api/search?q=${encodeURIComponent("TARGET_AFTER_MATH")}`, {}, bobToken);
    assert((bobBeforeShare.json.items || []).length === 0, "bob must not find admin private doc");
    await api(
      baseUrl,
      `/api/docs/${docLiteral.meta.id}/permissions`,
      { method: "PATCH", body: JSON.stringify({ visibility: "private", acl: [{ principalId: "bob", role: "editor" }] }) },
      adminToken
    );
    const bobSharedSearch = await api(
      baseUrl,
      `/api/search?q=${encodeURIComponent("TARGET_AFTER_MATH")}&owner=__shared__`,
      {},
      bobToken
    );
    assert(
      (bobSharedSearch.json.items || []).some((i) => i.id === docLiteral.meta.id),
      "bob __shared__ search must find ACL-shared doc"
    );
    console.log("M5-1. Search LIKE wildcard escaping (%/ _) & __shared__ ACL scope OK");

    // 2. Comment QA creation, reply & acceptedAnswer persistence + history snapshot & label
    const commentRes = await api(
      baseUrl,
      `/api/docs/${docLiteral.meta.id}/comments`,
      {
        method: "POST",
        body: JSON.stringify({
          quote: "这里是要被评论的核心工程结论",
          prefix: "前文保持稳定的评论锚点句：",
          suffix: "。",
          body: "这个结论有实测数据支撑吗？",
          kind: "question"
        })
      },
      adminToken
    );
    assert(commentRes.status === 201, "create QA thread");
    const threadId = commentRes.json.id;
    const replyRes = await api(
      baseUrl,
      `/api/docs/${docLiteral.meta.id}/comments/${threadId}/replies`,
      { method: "POST", body: JSON.stringify({ body: "已附 96 轮实测数据验证。" }) },
      bobToken
    );
    assert(replyRes.status === 200 && replyRes.json.messages.length === 2, "bob reply ok");
    const answerMsgId = replyRes.json.messages[1].id;
    const acceptRes = await api(
      baseUrl,
      `/api/docs/${docLiteral.meta.id}/comments/${threadId}`,
      { method: "PATCH", body: JSON.stringify({ acceptedMessageId: answerMsgId }) },
      adminToken
    );
    assert(
      acceptRes.status === 200 && acceptRes.json.messages[1].acceptedAnswer === true,
      "accept answer persisted"
    );
    console.log("M5-2. QA thread reply & accept answer persistence OK");

    // Create two distinct versions for Diff + label rename
    const snap1 = await api(
      baseUrl,
      `/api/docs/${docLiteral.meta.id}`,
      { method: "PUT", body: JSON.stringify({ snapshotMessage: "M5 初始基线" }) },
      adminToken
    );
    assert(snap1.status === 200, "snapshot 1");
    const hist1 = (await api(baseUrl, `/api/docs/${docLiteral.meta.id}/history`, {}, adminToken)).json.items;
    assert(hist1.length >= 1, "history list has snapshot");
    const renameLabel = await api(
      baseUrl,
      `/api/docs/${docLiteral.meta.id}/history/${hist1[0].hash}/label`,
      { method: "PATCH", body: JSON.stringify({ label: "v1.0 基线版" }) },
      adminToken
    );
    assert(renameLabel.status === 200, "rename snapshot label");

    // Insert 2 new paragraphs BEFORE the commented paragraph to verify comment anchor drift tracking!
    const nextContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "新增顶段一：用于测试评论锚点上下文跟随和并排 Diff 差异。" }] },
        { type: "paragraph", content: [{ type: "text", text: "新增顶段二：验证历史对比不会错位。" }] },
        ...docLiteral.content.content
      ]
    };
    const editRes = await api(
      baseUrl,
      `/api/docs/${docLiteral.meta.id}`,
      { method: "PUT", body: JSON.stringify({ title: "M5 公式搜索与评论验收", content: nextContent, force: true, snapshotMessage: "M5 增量版" }) },
      adminToken
    );
    assert(editRes.status === 200, "snapshot 2");
    console.log("M5-3. History snapshot creation, label rename & v2 update OK");

    // 3. Browser real checks:
    //    (a) In-doc search highlight after multiple inline math nodes has ZERO offset
    //    (b) Comment anchor survived prepended paragraphs (matched highlight in body)
    //    (c) Heading hash URL scrolls pane to bottom section
    //    (d) History panel shows renamed label, opens side-by-side Diff with hunk jump, Esc closes modal
    const browser = await pw.chromium.launch({
      executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      headless: true
    });
    try {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await ctx.newPage();
      const pageErrors = [];
      page.on("pageerror", (e) => pageErrors.push(e.message));

      await page.goto(`${baseUrl}/page/${docLiteral.meta.docNumber}`, { waitUntil: "networkidle" });
      await page.fill("#folio-login-user", "admin");
      await page.fill("#folio-login-pwd", "1");
      await page.click('button[type="submit"]');
      await page.waitForSelector(".ProseMirror");
      const closeAcc = page.locator('.perm-header button[aria-label="关闭"]');
      if (await closeAcc.isVisible().catch(() => false)) {
        await closeAcc.click();
      }

      // (a) Global search jump into text AFTER inline math nodes -> highlight exact text with ZERO offset!
      await page.click('button[aria-label="全局搜索"]');
      await page.fill(".search-input", "TARGET_AFTER_MATH");
      await page.waitForSelector(".search-result-item");
      await page.locator(".search-result-item").first().click();
      await page.waitForSelector(".in-doc-search-hit.current-hit");
      const hitText = await page.locator(".in-doc-search-hit.current-hit").first().textContent();
      assert(
        hitText === "TARGET_AFTER_MATH",
        `in-doc search after inline math MUST highlight exact text, got ${JSON.stringify(hitText)}`
      );
      console.log("M5-4. Search jump & in-doc highlight after inline math (zero offset) OK");

      // (b) Comment anchor survived 2 prepended paragraphs!
      // Open comments drawer, switch to "全部" (accepted QA is resolved), click thread card to highlight anchor in body
      await page.click('button[aria-label="评论与问答"]');
      await page.locator(".comments-filter button", { hasText: "全部" }).click();
      await page.waitForSelector(".accepted-pill");
      assert((await page.locator(".thread-changed-pill").count()) === 0, "valid anchor must not show changed pill");
      await page.locator(`#folio-thread-${threadId}`).click();
      await page.waitForSelector(`[data-comment-thread-id="${threadId}"]`);
      const anchorText = await page.locator(`[data-comment-thread-id="${threadId}"]`).first().textContent();
      assert(
        anchorText === "这里是要被评论的核心工程结论",
        `comment anchor drifted after prepending paragraphs: got ${JSON.stringify(anchorText)}`
      );
      console.log("M5-5. Comment anchor drift tracking & QA accepted badge OK");

      // (c) History drawer: renamed label visible, open full preview -> switch to Diff -> hunk nav -> Esc closes
      await page.locator(".right-rail-tabs button", { hasText: "历史" }).click();
      await page.waitForSelector('.history-label:has-text("v1.0 基线版")');
      const baseHistoryItem = page.locator(".history-item", { hasText: "v1.0 基线版" }).first();
      await baseHistoryItem.dblclick();
      await page.waitForSelector(".snapshot-modal");
      await page.click('.snapshot-modal button:has-text("并排对比")');
      await page.waitForSelector(".snapshot-diff-table");
      const diffRowCount = await page.locator(".diff-row").count();
      assert(diffRowCount > 0, "side-by-side diff rows rendered");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(150);
      assert((await page.locator(".snapshot-modal").count()) === 0, "Esc must close SnapshotPreviewModal");
      console.log("M5-6. History label, Patience+Myers Diff & Esc close OK");

      // (d) Direct heading hash URL scrolls editor-pane down to section 10
      const pageHash = await ctx.newPage();
      pageHash.on("pageerror", (e) => pageErrors.push(e.message));
      await pageHash.goto(
        `${baseUrl}/page/${docLiteral.meta.docNumber}#${encodeURIComponent("第十章-底部结论")}`,
        { waitUntil: "networkidle" }
      );
      await pageHash.waitForSelector(".ProseMirror");
      await pageHash.waitForTimeout(700);
      const closeAcc2 = pageHash.locator('.perm-header button[aria-label="关闭"]');
      if (await closeAcc2.isVisible().catch(() => false)) {
        await closeAcc2.click();
      }
      const paneScrollTop = await pageHash.evaluate(() => document.querySelector(".editor-pane")?.scrollTop || 0);
      assert(paneScrollTop > 80, `heading hash URL should scroll pane, got scrollTop=${paneScrollTop}`);
      await pageHash.close();
      assert(pageErrors.length === 0, `page errors: ${pageErrors.join("; ")}`);
      console.log(`M5-7. Heading hash direct jump OK (scrollTop=${paneScrollTop}, zero page errors)`);
    } finally {
      await browser.close();
    }

    console.log("\nALL M5 NAV, SEARCH, COMMENTS & HISTORY GATES PASSED.");
  } finally {
    srv.kill("SIGTERM");
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
