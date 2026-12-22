#!/usr/bin/env node
/**
 * M6 专属真机验收脚本：CSS 架构与全站一致性
 * 覆盖 docs/modules/M6-css-consistency.md 全部视觉铁律与响应式规范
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
  if (!cond) throw new Error(`M6 ASSERT FAILED: ${msg}`);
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
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "folio-m6-test-"));
  const wsDir = path.join(tmpRoot, "workspace");
  const port = 4436;
  const baseUrl = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, ["apps/server/dist/index.js"], {
    cwd: repoRoot,
    env: { ...process.env, FOLIO_PORT: String(port), FOLIO_HOST: "127.0.0.1", FOLIO_WORKSPACE: wsDir },
    stdio: "pipe"
  });

  try {
    await waitHealth(baseUrl);
    const browser = await pw.chromium.launch({
      executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      headless: true
    });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));

    try {
      await page.goto(baseUrl, { waitUntil: "networkidle" });
      await page.fill("#folio-login-user", "admin");
      await page.fill("#folio-login-pwd", "1");
      await page.click('button[type="submit"]');
      await page.waitForSelector(".space-home-hero");

      // Open AccountModal from TopBar avatar menu to check soft enterprise blue primary button
      await page.click('.perm-header button[aria-label="关闭"]').catch(() => {});
      await page.click(".topbar-user-btn");
      await page.click('.topbar-user-menu button:has-text("账号与成员管理")');
      await page.waitForSelector(".account-modal .popover-btn.primary");
      const accPrimaryBg = await page.evaluate(() => {
        const btn = document.querySelector(".account-modal .popover-btn.primary");
        return btn ? getComputedStyle(btn).backgroundColor : null;
      });
      assert(accPrimaryBg === "rgb(70, 124, 243)", `expected soft enterprise blue primary btn, got ${accPrimaryBg}`);
      await page.click('.perm-header button[aria-label="关闭"]');
      await page.waitForTimeout(200);

      // Navigate into a document before asserting doc layout iron rules
      await page.click('.sidebar-section-actions button[data-tip="新建文档"]');
      await page.click('.sidebar-context-menu button:has-text("新建文档")');
      await page.waitForSelector(".doc-title-input");
      await page.click('.mode-switch-btn:has-text("浏览")');
      await page.waitForSelector(".doc-title-readonly");

      // 2. Zero drag-handle (+ ⋮⋮) DOM in both read and edit mode
      assert((await page.locator(".folio-drag-handle-floating").count()) === 0, "drag handle must be removed in read mode");
      await page.click('.mode-switch-btn:has-text("编辑")');
      await page.waitForTimeout(200);
      assert((await page.locator(".folio-drag-handle-floating").count()) === 0, "drag handle must be removed in edit mode");
      await page.click('.mode-switch-btn:has-text("浏览")');
      await page.waitForTimeout(150);
      console.log("M6-1. Removed +/6-dots drag handle & soft enterprise blue primary button OK");

      // 3. Verify all 6 layout iron rules on 1440x900 desktop
      const iron = await page.evaluate(() => {
        const sidebar = document.querySelector(".sidebar");
        const title = document.querySelector(".doc-title-input");
        const paper = document.querySelector(".paper-container");
        const pm = document.querySelector(".ProseMirror");
        return {
          htmlOverflow: document.documentElement.scrollHeight > window.innerHeight + 2,
          bodyOverflow: document.body.scrollHeight > window.innerHeight + 2,
          sidebarBg: sidebar ? getComputedStyle(sidebar).backgroundColor : null,
          sidebarBorderRight: sidebar ? getComputedStyle(sidebar).borderRightColor : null,
          titleMb: title ? getComputedStyle(title).marginBottom : null,
          titleWeight: title ? getComputedStyle(title).fontWeight : null,
          paperMaxW: paper ? getComputedStyle(paper).maxWidth : null,
          pmMinH: pm ? getComputedStyle(pm).minHeight : null,
          pmFontSize: pm ? getComputedStyle(pm).fontSize : null,
          pmLineHeight: pm ? getComputedStyle(pm).lineHeight : null
        };
      });
      assert(!iron.htmlOverflow && !iron.bodyOverflow, `double scrollbar detected: ${JSON.stringify(iron)}`);
      assert(iron.sidebarBg === "rgb(254, 254, 254)", `sidebarBg=${iron.sidebarBg}`);
      assert(iron.sidebarBorderRight === "rgb(233, 235, 239)", `sidebarBorderRight=${iron.sidebarBorderRight}`);
      assert(iron.titleMb === "24px", `titleMb=${iron.titleMb}`);
      assert(iron.titleWeight === "500", `titleWeight=${iron.titleWeight}`);
      assert(iron.paperMaxW === "960px", `paperMaxW=${iron.paperMaxW}`);
      assert(iron.pmMinH === "0px", `pmMinH=${iron.pmMinH}`);
      assert(iron.pmFontSize === "15px" && iron.pmLineHeight === "25px", `typography mismatch: ${JSON.stringify(iron)}`);

      // Toggle wide page (960px -> 1440px -> 960px)
      await page.click('button[aria-label="更多操作"]');
      await page.click('.topbar-more-menu button:has-text("宽屏页宽")');
      await page.waitForTimeout(300);
      const wideMaxW = await page.evaluate(() => getComputedStyle(document.querySelector(".paper-container")).maxWidth);
      assert(wideMaxW === "1440px", `expected wide-mode 1440px, got ${wideMaxW}`);
      await page.click('button[aria-label="更多操作"]');
      await page.click('.topbar-more-menu button:has-text("切回标准页宽")');
      await page.waitForTimeout(300);
      const stdMaxW = await page.evaluate(() => getComputedStyle(document.querySelector(".paper-container")).maxWidth);
      assert(stdMaxW === "960px", `expected standard 960px, got ${stdMaxW}`);
      console.log("M6-2. All 6 desktop layout iron rules & 960/1440 wide toggle OK");

      // 4. Right drawer only shows Comments & History (no doc.md tab) + lightweight create popover
      await page.click('button[aria-label="评论与问答"]');
      await page.waitForSelector(".right-rail-tabs");
      const railTabs = await page.evaluate(() =>
        Array.from(document.querySelectorAll(".right-rail-tabs button")).map((b) => (b.textContent || "").trim())
      );
      assert(
        railTabs.length === 2 && railTabs.every((t) => !t.includes("doc.md")),
        `right rail should only have Comments & History tabs, got ${JSON.stringify(railTabs)}`
      );
      await page.click('button[aria-label="收起右侧抽屉"]');

      await page.click('.sidebar-section-actions button[data-tip="新建文档"]');
      await page.waitForSelector('.sidebar-context-menu button:has-text("新建文档")');
      await page.waitForSelector('.sidebar-context-menu button:has-text("从 .md 文档导入")');
      assert((await page.locator(".create-doc-modal").count()) === 0, "large create modal should not pop up");
      await page.keyboard.press("Escape");

      // 5. Mobile 390x844 touch target sizing (>= 36px) & zero horizontal overflow
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(200);
      const mobileMetrics = await page.evaluate(() => {
        const searchBtn = document.querySelector('button[aria-label="全局搜索"]');
        const toggleBtn = document.querySelector('button[aria-label="切换左侧目录"]');
        return {
          overflowX: document.documentElement.scrollWidth > window.innerWidth + 2,
          searchH: searchBtn ? Math.round(searchBtn.getBoundingClientRect().height) : 0,
          toggleH: toggleBtn ? Math.round(toggleBtn.getBoundingClientRect().height) : 0
        };
      });
      assert(!mobileMetrics.overflowX, `mobile horizontal overflow: ${JSON.stringify(mobileMetrics)}`);
      assert(mobileMetrics.searchH >= 36 && mobileMetrics.toggleH >= 36, `mobile touch target < 36px: ${JSON.stringify(mobileMetrics)}`);
      console.log("M6-3. Mobile 390px touch targets (>=36px) & zero horizontal overflow OK");

      // 6. Print media check
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.emulateMedia({ media: "print" });
      const printCheck = await page.evaluate(() => ({
        htmlOv: getComputedStyle(document.documentElement).overflow,
        bodyOv: getComputedStyle(document.body).overflow,
        sidebarDisp: getComputedStyle(document.querySelector(".sidebar-shell")).display,
        topbarDisp: getComputedStyle(document.querySelector(".top-bar")).display
      }));
      assert(
        printCheck.htmlOv === "visible" &&
          printCheck.bodyOv === "visible" &&
          printCheck.sidebarDisp === "none" &&
          printCheck.topbarDisp === "none",
        `print CSS regression: ${JSON.stringify(printCheck)}`
      );
      await page.emulateMedia({ media: "screen" });
      assert(pageErrors.length === 0, `page errors: ${pageErrors.join("; ")}`);
      console.log("M6-4. Print media CSS & zero page errors OK");

      console.log("\nALL M6 CSS ARCHITECTURE & CONSISTENCY GATES PASSED.");
    } finally {
      await browser.close();
    }
  } finally {
    srv.kill("SIGTERM");
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
