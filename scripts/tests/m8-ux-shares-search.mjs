import { spawn } from "node:child_process";
import fs from "node:fs";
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

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(currentDir, "../..");

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "folio-m8-test-"));
  const wsDir = path.join(tmpRoot, "workspace");
  const port = 4468;
  const baseUrl = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, ["apps/server/dist/index.js"], {
    cwd: repoRoot,
    env: { ...process.env, FOLIO_PORT: String(port), FOLIO_HOST: "127.0.0.1", FOLIO_WORKSPACE: wsDir },
    stdio: "pipe"
  });

  let chrome = null;
  try {
    await waitHealth(baseUrl);
    const login = await api(baseUrl, "/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "admin", password: "1" })
    });
    const token = login.json.token;

    const rootA = (await api(baseUrl, "/api/docs", { method: "POST", body: JSON.stringify({ title: "RootA" }) }, token)).json;
    const childA = (await api(baseUrl, "/api/docs", { method: "POST", body: JSON.stringify({ title: "ChildA", parentId: rootA.meta.id }) }, token)).json;
    const rootB = (await api(baseUrl, "/api/docs", { method: "POST", body: JSON.stringify({ title: "RootB" }) }, token)).json;
    await api(baseUrl, "/api/docs", { method: "POST", body: JSON.stringify({ title: "ChildB", parentId: rootB.meta.id }) }, token);
    for (let i = 1; i <= 10; i += 1) {
      await api(baseUrl, "/api/docs", { method: "POST", body: JSON.stringify({ title: `ExtraRoot ${i}` }) }, token);
    }

    const form = new FormData();
    form.append("file", new Blob(["#include <iostream>\nint main() { return 0; }\n"], { type: "text/plain" }), "demo.cpp");
    const uploadRes = await fetch(`${baseUrl}/api/docs/${childA.meta.id}/assets`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form
    });
    const uploadData = await uploadRes.json();

    await api(
      baseUrl,
      `/api/docs/${childA.meta.id}`,
      {
        method: "PUT",
        body: JSON.stringify({
          title: "ChildA",
          force: true,
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "Inline " },
                  { type: "text", text: "foo_bar()", marks: [{ type: "code" }] },
                  { type: "text", text: " file " },
                  { type: "fileAttachment", attrs: { src: uploadData.url, name: "demo.cpp", size: 42, sizeLabel: "42 B", mimeType: "text/plain" } }
                ]
              },
              {
                type: "orderedList",
                content: [
                  { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "BoldItem", marks: [{ type: "bold" }] }] }] }
                ]
              }
            ]
          }
        })
      },
      token
    );
    await api(
      baseUrl,
      `/api/docs/${rootB.meta.id}/permissions`,
      { method: "PATCH", body: JSON.stringify({ share: { enabled: true, allowComment: false } }) },
      token
    );

    chrome = await launchChromeTab(9368, path.join(tmpRoot, "prof"), `${baseUrl}/page/${childA.meta.docNumber}`);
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
    await sleep(600);
    await chrome.cdp.eval(`document.querySelector('.perm-header button[aria-label="关闭"]')?.click()`);
    await waitForSelector(chrome.cdp, ".doc-title-readonly");
    await sleep(400);

    // 1. Tree collapsed by default except active path
    const treeCheck = await chrome.cdp.eval(`(() => {
      const rows = Array.from(document.querySelectorAll(".tree-scroll .tree-row")).map(el => el.textContent.trim());
      return { hasChildA: rows.some(t => t.includes("ChildA")), hasChildB: rows.some(t => t.includes("ChildB")) };
    })()`);
    assert(treeCheck.hasChildA && !treeCheck.hasChildB, `tree default collapse failed: ${JSON.stringify(treeCheck)}`);
    console.log("M8-1. Default collapsed tree (active path only) OK");

    // 2. Empty SearchModal must NOT dump all 14 docs (only recent <= 5 or empty hint)
    await chrome.cdp.eval(`document.querySelector('button[aria-label="全局搜索"]')?.click()`);
    await waitForSelector(chrome.cdp, ".search-modal");
    await sleep(250);
    const searchEmpty = await chrome.cdp.eval(`({
      count: document.querySelectorAll(".search-result-item").length,
      text: document.querySelector(".search-results")?.textContent || ""
    })`);
    assert(searchEmpty.count <= 5 && !searchEmpty.text.includes("ExtraRoot 10"), `empty search dumped all docs: ${JSON.stringify(searchEmpty)}`);
    await chrome.cdp.eval(`document.querySelector('.search-modal button[aria-label="关闭"]')?.click()`);
    console.log("M8-2. SearchModal empty state (no full wiki dump) OK");

    // 3. Inline code borderless charcoal & C++ attachment highlight
    const inlineStyle = await chrome.cdp.eval(`(() => {
      const el = Array.from(document.querySelectorAll(".ProseMirror code")).find(c => !c.closest("pre"));
      const cs = getComputedStyle(el);
      return { border: cs.borderTopWidth, color: cs.color };
    })()`);
    assert(inlineStyle.border === "0px" && inlineStyle.color === "rgba(0, 0, 0, 0.9)", `inline code mismatch: ${JSON.stringify(inlineStyle)}`);
    await chrome.cdp.eval(`document.querySelector(".folio-file-card")?.click()`);
    await waitForSelector(chrome.cdp, ".file-text-code-shell");
    const hlSpans = await chrome.cdp.eval(`document.querySelectorAll(".file-text-pre [class*='hljs-']").length`);
    assert(hlSpans > 0, "expected highlighted C++ tokens in file preview");
    await chrome.cdp.eval(`document.querySelector('.file-text-modal button[aria-label="关闭"]')?.click()`);
    console.log("M8-3. Inline code & C++ attachment highlight OK");

    // 4. Reload single fetchDoc (no duplicate waterfall)
    chrome.cdp.events = [];
    await chrome.cdp.send("Page.reload");
    await waitForSelector(chrome.cdp, ".doc-title-readonly");
    await sleep(350);
    const docGets = chrome.cdp.events.filter(
      (ev) =>
        ev.method === "Network.requestWillBeSent" &&
        ev.params?.request?.method === "GET" &&
        /\/api\/docs\/(doc_|[0-9]+)/.test(ev.params?.request?.url || "") &&
        !ev.params.request.url.includes("/assets/")
    );
    assert(docGets.length === 1, `expected 1 GET /api/docs on reload, got ${docGets.length}`);
    console.log("M8-4. Single fetchDoc on reload (no duplicate waterfall) OK");

    // 5. Clear text style keeps ordered list
    await chrome.cdp.eval(`Array.from(document.querySelectorAll(".mode-switch button")).find(b => b.textContent.trim() === "编辑")?.click()`);
    await waitForSelector(chrome.cdp, ".folio-top-formatbar");
    await sleep(300);
    await chrome.cdp.eval(`(() => {
      const strong = document.querySelector(".ProseMirror ol li strong");
      const range = document.createRange();
      range.selectNodeContents(strong);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    })()`);
    await sleep(100);
    await chrome.cdp.eval(`document.querySelector('.folio-top-formatbar button[data-tip="清除文字样式"]')?.click()`);
    await sleep(200);
    const cleared = await chrome.cdp.eval(`({
      hasOl: Boolean(document.querySelector(".ProseMirror ol li")),
      hasStrong: Boolean(document.querySelector(".ProseMirror ol li strong"))
    })`);
    assert(cleared.hasOl && !cleared.hasStrong, `clear text style failed: ${JSON.stringify(cleared)}`);
    console.log("M8-5. Clear text style preserves ordered list OK");

    // 6. Redesigned SharesModal v2 list & revoke
    await chrome.cdp.eval(`document.querySelector(".topbar-user-btn")?.click()`);
    await waitForSelector(chrome.cdp, ".topbar-user-menu");
    await chrome.cdp.eval(`Array.from(document.querySelectorAll(".topbar-user-menu button")).find(b => b.textContent.includes("外链分享管理"))?.click()`);
    await waitForSelector(chrome.cdp, ".shares-modal-v2 .shares-v2-row");
    const sharesText = await chrome.cdp.eval(`document.querySelector(".shares-v2-list")?.textContent || ""`);
    assert(sharesText.includes("RootB"), `expected RootB in SharesModal v2, got ${sharesText}`);
    await chrome.cdp.eval(`document.querySelector(".shares-v2-revoke-btn")?.click()`);
    await sleep(350);
    assert((await chrome.cdp.eval(`document.querySelectorAll(".shares-v2-row").length`)) === 0, "share row should be removed after revoke");
    await chrome.cdp.eval(`document.querySelector('.shares-modal-v2 button[aria-label="关闭"]')?.click()`);
    console.log("M8-6. SharesModal v2 list & revoke OK");

    // 7. Streamlined SpaceHomeView, /username URL & desktop viewport meta check
    await chrome.cdp.eval(`document.querySelector(".topbar-user-btn")?.click()`);
    await waitForSelector(chrome.cdp, ".topbar-user-menu");
    await chrome.cdp.eval(`Array.from(document.querySelectorAll(".topbar-user-menu button")).find(b => b.textContent.includes("我的空间主页"))?.click()`);
    await waitForSelector(chrome.cdp, ".space-home-hero");
    const homeStats = await chrome.cdp.eval(`({
      rows: document.querySelectorAll(".space-home-tree-row").length,
      expandBtn: Array.from(document.querySelectorAll(".space-home-inline-btn")).some(b => b.textContent.includes("展开全部")),
      pathname: window.location.pathname,
      viewport: document.querySelector('meta[name="viewport"]')?.getAttribute("content") || ""
    })`);
    assert(homeStats.rows === 10 && homeStats.expandBtn, `unexpected SpaceHome preview: ${JSON.stringify(homeStats)}`);
    assert(/^\/space\/[a-zA-Z0-9_-]+$/.test(homeStats.pathname), `expected /space/username path, got ${homeStats.pathname}`);
    assert(homeStats.viewport === "width=1280", `expected desktop viewport width=1280, got ${homeStats.viewport}`);
    console.log("M8-7. SpaceHome cap, /space/username URL & desktop viewport OK");

    console.log("\nALL M8 UX, SHARES V2, SEARCH & PERF GATES PASSED.");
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
