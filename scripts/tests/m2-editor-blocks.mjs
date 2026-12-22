#!/usr/bin/env node
/**
 * M2 专属真机魔鬼验收脚本：富文本编辑器核心与基础块
 * 覆盖 docs/modules/M2-editor-blocks.md 全部 9 条高危场景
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
  if (!cond) throw new Error(`M2 ASSERT FAILED: ${msg}`);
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

async function dispatchPaste(page, { plainText = "", html = "" }) {
  await page.evaluate(
    ({ p, h }) => {
      const dt = new DataTransfer();
      if (p) dt.setData("text/plain", p);
      if (h) dt.setData("text/html", h);
      const pm = document.querySelector(".ProseMirror");
      pm.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: dt,
          bubbles: true,
          cancelable: true
        })
      );
    },
    { p: plainText, h: html }
  );
}

async function main() {
  const pw = loadPlaywright();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "folio-m2-test-"));
  const wsDir = path.join(tmpRoot, "workspace");
  const port = 4432;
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
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      permissions: ["clipboard-read", "clipboard-write"]
    });
    const page = await ctx.newPage();
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    try {
      // Login as admin
      await page.goto(baseUrl, { waitUntil: "networkidle" });
      await page.fill("#folio-login-user", "admin");
      await page.fill("#folio-login-pwd", "1");
      await page.click('button[type="submit"]');
      await page.waitForSelector(".ProseMirror");
      const closeModal = page.locator('.perm-header button[aria-label="关闭"]');
      if (await closeModal.isVisible().catch(() => false)) {
        await closeModal.click();
      }

      // Create a fresh blank doc for clean M2 testing
      await page.click('.sidebar-section-actions button[data-tip="新建文档"]');
      await page.waitForSelector('.sidebar-context-menu button:has-text("新建文档")');
      await page.click('.sidebar-context-menu button:has-text("新建文档")');
      await page.waitForTimeout(500);
      // Newly created doc enters edit mode directly; verify title input & edit mode
      await page.waitForSelector('.mode-switch-btn.active:has-text("编辑")');
      await page.fill(".doc-title-input", "M2 编辑器专项验收");

      // 1. Markdown paste (headings, inline/block math, currency safety, code block, table)
      await page.click(".ProseMirror");
      const mdSample = [
        "",
        "## M2 章节标题",
        "",
        "预算在 $100 到 $200 之间，但阻尼比公式为 $\\zeta = 0.707$。",
        "",
        "$$",
        "G(s) = \\frac{\\omega_n^2}{s^2 + 2\\zeta\\omega_n s + \\omega_n^2}",
        "$$",
        "",
        "```cpp",
        "double torque = kp * err + kd * derr;",
        "```",
        "",
        "| 参数 | 数值 | 说明 |",
        "| --- | --- | --- |",
        "| Kp | 3.0 | 刚度 |",
        "| D | 0.16 | 阻尼 |"
      ].join("\n");
      await dispatchPaste(page, { plainText: mdSample });
      await page.waitForTimeout(450);
      const mdCheck = await page.evaluate(() => {
        const pm = document.querySelector(".ProseMirror");
        return {
          firstTag: pm.firstElementChild?.tagName,
          h2Count: pm.querySelectorAll("h2").length,
          inlineMathCount: pm.querySelectorAll("[data-folio-math-inline]").length,
          blockMathCount: pm.querySelectorAll("[data-folio-math-block]").length,
          codeBlockCount: pm.querySelectorAll(".folio-code-block").length,
          tableCount: pm.querySelectorAll("table").length,
          hasCurrency: (pm.textContent || "").includes("$100 到 $200")
        };
      });
      assert(mdCheck.h2Count >= 1, `h2 missing: ${JSON.stringify(mdCheck)}`);
      assert(mdCheck.inlineMathCount >= 1, `inline math missing: ${JSON.stringify(mdCheck)}`);
      assert(mdCheck.blockMathCount >= 1, `block math missing: ${JSON.stringify(mdCheck)}`);
      assert(mdCheck.codeBlockCount >= 1, `code block missing: ${JSON.stringify(mdCheck)}`);
      assert(mdCheck.tableCount >= 1, `table missing: ${JSON.stringify(mdCheck)}`);
      assert(mdCheck.hasCurrency, `currency $100-$200 should not be mangled as math: ${JSON.stringify(mdCheck)}`);
      console.log("M2-1. Markdown paste (headings/math/currency/code/table) OK");

      // 2. Code block local toggle (default line numbers + icon-only auto-wrap) + copy toast feedback
      const hasLineNumbersDefault = await page.locator(".folio-code-block .code-line-numbers").count();
      assert(hasLineNumbersDefault === 1, "code block should show line numbers by default");
      await page.click(".folio-code-block .code-wrap-btn");
      await page.waitForTimeout(120);
      const wrappedClass = await page.locator(".folio-code-block.is-wrapped").count();
      assert(wrappedClass === 1, "code block should toggle is-wrapped class");
      await page.click(".folio-code-block .code-wrap-btn");
      await page.click(".folio-code-block .code-copy-btn");
      await page.waitForSelector('.toast-banner:has-text("已复制代码")');
      console.log("M2-2. Code block zero-lag view toggle & copy toast OK");

      // 3. Rich HTML with KaTeX pasted from web/ChatGPT -> converted to native mathInline & mathBlock
      await page.locator(".ProseMirror p").first().click();
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      const katexHtml = `<p>网页公式 <span class="katex"><annotation encoding="application/x-tex">\\alpha + \\beta</annotation></span> 结束</p><div class="katex-display"><annotation encoding="application/x-tex">E = mc^2</annotation></div>`;
      await dispatchPaste(page, { plainText: "网页公式 alpha+beta 结束", html: katexHtml });
      await page.waitForTimeout(350);
      const katexCheck = await page.evaluate(() => ({
        hasAlpha: Boolean(document.querySelector('[data-folio-math-inline][data-latex*="alpha"]')),
        hasEmc2: Boolean(document.querySelector('[data-folio-math-block][data-latex*="E = mc^2"]'))
      }));
      assert(katexCheck.hasAlpha && katexCheck.hasEmc2, `KaTeX HTML paste failed: ${JSON.stringify(katexCheck)}`);
      console.log("M2-3. Rich KaTeX HTML paste -> native math nodes OK");

      // 4. Plain URL paste even with wrapper <span> HTML -> opens rename popover cleanly
      await page.locator(".ProseMirror p").first().click();
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      await dispatchPaste(page, {
        plainText: "https://example.com/folio-m2",
        html: "<span>https://example.com/folio-m2</span>"
      });
      await page.waitForSelector(".link-hover-popover input");
      await page.keyboard.press("Escape");
      const linkExists = await page.locator('.ProseMirror a[href="https://example.com/folio-m2"]').count();
      assert(linkExists === 1, "URL with wrapper HTML should become link and open rename popover");
      console.log("M2-4. Single URL paste (with HTML wrapper) + rename popover OK");

      // 5. Trailing $$ Enter creates mathBlock + trailing paragraph & closes editor on read mode switch
      await page.locator(".ProseMirror p").first().click();
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      await page.keyboard.type("$$");
      await page.keyboard.press("Enter");
      await page.waitForSelector(".math-block-textarea");
      await page.fill(".math-block-textarea", "F = ma");
      // Switch to read mode while math editor is open -> editor box must auto-close!
      await page.click('.mode-switch-btn:has-text("浏览")');
      await page.waitForTimeout(250);
      const openMathAfterRead = await page.locator(".math-block-textarea").count();
      assert(openMathAfterRead === 0, "math block editor must auto-close when switching to read mode");
      console.log("M2-5. Trailing $$ mathBlock & auto-close on read switch OK");

      // 6. Tab indent + Backspace outdent at line start
      await page.click('.mode-switch-btn:has-text("编辑")');
      await page.waitForTimeout(200);
      await page.locator(".ProseMirror p").first().click();
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      await page.keyboard.type("INDENT_TEST_LINE");
      await page.keyboard.press("Meta+ArrowLeft");
      await page.keyboard.press("Tab");
      await page.waitForTimeout(100);
      const indentAfterTab = await page.evaluate(() => {
        const ps = Array.from(document.querySelectorAll(".ProseMirror p"));
        const target = ps.find((p) => p.textContent?.includes("INDENT_TEST_LINE"));
        return Number(target?.getAttribute("data-indent") || "0");
      });
      assert(indentAfterTab === 1, `expected data-indent=1 after Tab, got ${indentAfterTab}`);
      await page.keyboard.press("Backspace");
      await page.waitForTimeout(100);
      const indentAfterBs = await page.evaluate(() => {
        const ps = Array.from(document.querySelectorAll(".ProseMirror p"));
        const target = ps.find((p) => p.textContent?.includes("INDENT_TEST_LINE"));
        return Number(target?.getAttribute("data-indent") || "0");
      });
      assert(indentAfterBs === 0, `expected data-indent=0 after Backspace at start, got ${indentAfterBs}`);
      console.log("M2-6. Tab indent & start-of-line Backspace outdent OK");

      // 7. Table structure: wrapper overflow-x auto + non-sticky th + floating bar + edit right-click menu
      await page.locator(".ProseMirror td").first().click();
      await page.waitForSelector(".folio-table-subbar-drawer.is-open .folio-table-subbar");
      const tblVerify = await page.evaluate(() => {
        const wrap = document.querySelector(".ProseMirror .tableWrapper");
        const th = document.querySelector(".ProseMirror th");
        return {
          hasWrapper: Boolean(wrap),
          wrapOverflowX: wrap ? getComputedStyle(wrap).overflowX : null,
          thPos: th ? getComputedStyle(th).position : null
        };
      });
      assert(tblVerify.hasWrapper && tblVerify.wrapOverflowX === "auto", `tableWrapper invalid: ${JSON.stringify(tblVerify)}`);
      assert(tblVerify.thPos === "relative", `table th must not be sticky, got ${tblVerify.thPos}`);

      // 7b. Table subbar: unified vertical align dropdown & paint-bucket selected cell background color
      await page.click('.folio-table-subbar button[aria-label="垂直对齐"]');
      await page.click('.folio-valign-menu button:has-text("居中对齐")');
      await page.waitForTimeout(100);
      const tdValign = await page.evaluate(() => document.querySelector(".ProseMirror td")?.getAttribute("data-valign"));
      assert(tdValign === "middle", `expected td data-valign=middle, got ${tdValign}`);
      await page.click('.folio-table-subbar button[aria-label="表格底色"]');
      await page.locator('.folio-table-subbar .color-swatch-item[title="浅蓝"]').click();
      await page.waitForTimeout(100);
      const cellBg = await page.evaluate(() => document.querySelector(".ProseMirror td")?.getAttribute("data-bg"));
      assert(cellBg === "#eff6ff", `expected selected cell colored #eff6ff, got ${cellBg}`);

      // 7c. Table independent column resize: dragging col 2 right edge must NOT shrink col 1
      const col1Before = await page.evaluate(() => Math.round(document.querySelectorAll(".ProseMirror tr")[0].children[0].getBoundingClientRect().width));
      const col2Rect = await page.evaluate(() => {
        const r = document.querySelectorAll(".ProseMirror tr")[0].children[1].getBoundingClientRect();
        return { right: r.right, y: r.top + r.height / 2, width: Math.round(r.width) };
      });
      await page.mouse.move(col2Rect.right - 2, col2Rect.y);
      await page.waitForTimeout(100);
      await page.mouse.down();
      await page.mouse.move(col2Rect.right + 90, col2Rect.y, { steps: 6 });
      await page.mouse.up();
      await page.waitForTimeout(150);
      const afterDrag = await page.evaluate(() => ({
        col1W: Math.round(document.querySelectorAll(".ProseMirror tr")[0].children[0].getBoundingClientRect().width),
        col2W: Math.round(document.querySelectorAll(".ProseMirror tr")[0].children[1].getBoundingClientRect().width)
      }));
      assert(
        afterDrag.col2W >= col2Rect.width + 60 && Math.abs(afterDrag.col1W - col1Before) <= 4,
        `independent table col resize failed: before=(${col1Before},${col2Rect.width}) after=(${afterDrag.col1W},${afterDrag.col2W})`
      );

      // 7d. Formatbar has Clear Format, combined Sup/Sub dropdown, and flattened Bullet/Ordered/Task list buttons + 1. -> a. -> i. nested ol CSS
      assert((await page.locator('.folio-top-formatbar button[data-tip="清除文字样式"]').count()) === 1, "clear text style btn");
      assert((await page.locator('.folio-top-formatbar button[data-tip="上标 / 下标"]').count()) === 1, "sup/sub dropdown btn");
      assert((await page.locator('.folio-top-formatbar button[data-tip="有序列表"]').count()) === 1, "ordered list btn");
      assert((await page.locator('.folio-top-formatbar button[data-tip="无序列表"]').count()) === 1, "bullet list btn");
      const olStyles = await page.evaluate(() => {
        const wrap = document.createElement("div");
        wrap.className = "folio-prosemirror";
        wrap.innerHTML = `<div class="ProseMirror"><ol><li>1<ol><li>a<ol><li>i</li></ol></li></ol></li></ol></div>`;
        document.body.appendChild(wrap);
        const ols = wrap.querySelectorAll("ol");
        const res = [
          getComputedStyle(ols[0]).listStyleType,
          getComputedStyle(ols[1]).listStyleType,
          getComputedStyle(ols[2]).listStyleType
        ];
        wrap.remove();
        return res;
      });
      assert(
        olStyles[0] === "decimal" && olStyles[1] === "lower-alpha" && olStyles[2] === "lower-roman",
        `expected decimal/lower-alpha/lower-roman, got ${JSON.stringify(olStyles)}`
      );

      await page.locator(".ProseMirror td").first().click({ button: "right" });
      await page.waitForSelector('.editor-context-menu button:has-text("在下方插入行")');
      await page.keyboard.press("Escape");
      console.log("M2-7. Table subbar (valign/row-bg), independent col resize, toolbar & 1/a/i lists OK");

      // 8. Print PDF produces full non-blank output
      await page.click('.mode-switch-btn:has-text("浏览")');
      await page.waitForTimeout(200);
      const pdfBuf = await page.pdf({ format: "A4", printBackground: true });
      assert(pdfBuf.length > 25000, `expected rich PDF >25KB, got ${pdfBuf.length}`);
      assert(pageErrors.length === 0, `page errors detected: ${pageErrors.join("; ")}`);
      console.log(`M2-8. Print PDF full output OK (${pdfBuf.length} bytes, zero page errors)`);

      console.log("\nALL M2 EDITOR & CORE BLOCKS GATES PASSED.");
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
