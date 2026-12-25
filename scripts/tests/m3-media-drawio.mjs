#!/usr/bin/env node
/**
 * M3 专属验收脚本：媒体、附件与 DrawIO
 * 覆盖 docs/modules/M3-media-drawio.md 全部高危场景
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

// Minimal valid 1x1 transparent PNG
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64"
);
const SAMPLE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80"><rect width="200" height="80" fill="#eef3ff"/><text x="20" y="45" font-size="14">Folio DrawIO M3</text></svg>`;
const SAMPLE_XML = `<mxfile host="folio"><diagram id="m3" name="Page-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>`;

function assert(cond, msg) {
  if (!cond) throw new Error(`M3 ASSERT FAILED: ${msg}`);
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
  return null;
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "folio-m3-test-"));
  const wsDir = path.join(tmpRoot, "workspace");
  const port = 4433;
  const baseUrl = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, ["apps/server/dist/index.js"], {
    cwd: repoRoot,
    env: { ...process.env, FOLIO_PORT: String(port), FOLIO_HOST: "127.0.0.1", FOLIO_WORKSPACE: wsDir },
    stdio: "pipe"
  });

  try {
    await waitHealth(baseUrl);
    const login = await api(baseUrl, "/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "admin", password: "1" })
    });
    const token = login.json.token;
    assert(Boolean(token), "admin login");

    const docRes = await api(
      baseUrl,
      "/api/docs",
      { method: "POST", body: JSON.stringify({ title: "M3 媒体与流程图测试" }) },
      token
    );
    const docId = docRes.json.meta.id;
    const docNumber = docRes.json.meta.docNumber;

    // 1. Upload PNG image, Chinese-named attachment, and binary video payload
    const imgForm = new FormData();
    imgForm.append("file", new Blob([TINY_PNG], { type: "image/png" }), "测试截图.png");
    const imgUp = await api(baseUrl, `/api/docs/${docId}/assets`, { method: "POST", body: imgForm }, token);
    assert(imgUp.status === 201 && imgUp.json.url, "PNG upload ok");

    const cnForm = new FormData();
    cnForm.append("file", new Blob(["飞控调参记录 M3"], { type: "text/plain" }), "飞控参数说明.txt");
    const cnUp = await api(baseUrl, `/api/docs/${docId}/assets`, { method: "POST", body: cnForm }, token);
    assert(cnUp.status === 201 && cnUp.json.originalName === "飞控参数说明.txt", "Chinese attachment upload ok");

    const dlRes = await fetch(
      `${baseUrl}${cnUp.json.url}?download=1&name=${encodeURIComponent("飞控参数说明.txt")}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    assert(dlRes.status === 200, "Chinese download 200");
    const disp = dlRes.headers.get("content-disposition") || "";
    assert(
      disp.includes(encodeURIComponent("飞控参数说明.txt")),
      `Content-Disposition must restore Chinese filename, got ${disp}`
    );
    console.log("M3-1. Image & Chinese-named attachment upload/download OK");

    // 2. Video Range 206 Partial Content
    const vidBytes = Buffer.alloc(64, 0x42);
    const vidForm = new FormData();
    vidForm.append("file", new Blob([vidBytes], { type: "video/mp4" }), "demo.mp4");
    const vidUp = await api(baseUrl, `/api/docs/${docId}/assets`, { method: "POST", body: vidForm }, token);
    assert(vidUp.status === 201, "video upload ok");
    const rangeRes = await fetch(`${baseUrl}${vidUp.json.url}`, {
      headers: { Authorization: `Bearer ${token}`, Range: "bytes=0-15" }
    });
    assert(rangeRes.status === 206, `expected 206 Partial Content, got ${rangeRes.status}`);
    assert(
      (rangeRes.headers.get("content-range") || "").startsWith("bytes 0-15/64"),
      `bad Content-Range: ${rangeRes.headers.get("content-range")}`
    );
    console.log("M3-2. Video Range 206 Partial Content OK");

    // 3. DrawIO XML + SVG save
    const drawioSave = await api(
      baseUrl,
      `/api/docs/${docId}/drawio`,
      { method: "POST", body: JSON.stringify({ diagramId: "diag_m3", xml: SAMPLE_XML, svg: SAMPLE_SVG }) },
      token
    );
    assert(drawioSave.status === 201 && drawioSave.json.svgUrl, "drawio save ok");

    // Embed image, attachment, video & drawio in document content
    const putDoc = await api(
      baseUrl,
      `/api/docs/${docId}`,
      {
        method: "PUT",
        body: JSON.stringify({
          title: "M3 媒体与流程图测试",
          force: true,
          content: {
            type: "doc",
            content: [
              { type: "paragraph", content: [{ type: "inlineImage", attrs: { src: imgUp.json.url, alt: "测试截图.png", width: 220 } }] },
                  { type: "paragraph", content: [{ type: "fileAttachment", attrs: { src: cnUp.json.url, name: "飞控参数说明.txt", size: 22, sizeLabel: "22 B", mimeType: "text/plain" } }, { type: "text", text: " 附件右侧同行说明" }] },
              { type: "videoBlock", attrs: { src: vidUp.json.url, name: "demo.mp4" } },
              { type: "drawioBlock", attrs: { diagramId: "diag_m3", title: "M3 流程图", xml: SAMPLE_XML, svgUrl: drawioSave.json.svgUrl, version: 2 } }
            ]
          }
        })
      },
      token
    );
    assert(putDoc.status === 200, "save media doc ok");

    // 3b. Export ZIP bundle: verify .md + assets/ (image, Chinese attachment, video, DrawIO .drawio/.svg) & relative links!
    const zipRes = await fetch(`${baseUrl}/api/docs/${docId}/export-zip`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert(zipRes.status === 200, `export-zip expected 200, got ${zipRes.status}`);
    const zipBuf = Buffer.from(await zipRes.arrayBuffer());
    const zipPath = path.join(tmpRoot, "export-verify.zip");
    const unzipDir = path.join(tmpRoot, "unzipped");
    fs.writeFileSync(zipPath, zipBuf);
    fs.mkdirSync(unzipDir, { recursive: true });
    execFileSync("unzip", ["-q", zipPath, "-d", unzipDir]);
    const rootFolders = fs.readdirSync(unzipDir);
    assert(rootFolders.length === 1, `expected 1 root folder in export zip, got ${JSON.stringify(rootFolders)}`);
    const folderPath = path.join(unzipDir, rootFolders[0]);
    const mdFiles = fs.readdirSync(folderPath).filter((f) => f.endsWith(".md"));
    assert(mdFiles.length === 1, "exported zip must contain 1 .md file");
    const exportedMd = fs.readFileSync(path.join(folderPath, mdFiles[0]), "utf8");
    const exportedAssets = fs.readdirSync(path.join(folderPath, "assets"));
    assert(
      exportedAssets.some((f) => f.includes("测试截图") && f.endsWith(".png")) &&
        exportedAssets.some((f) => f.includes("飞控参数说明") && f.endsWith(".txt")) &&
        exportedAssets.some((f) => f.endsWith(".mp4")) &&
        exportedAssets.some((f) => f.endsWith(".svg")) &&
        exportedAssets.some((f) => f.endsWith(".drawio")),
      `exported zip assets incomplete: ${JSON.stringify(exportedAssets)}`
    );
    assert(
      exportedMd.includes("./assets/") && !exportedMd.includes("/api/docs/"),
      `exported markdown must rewrite asset paths to ./assets/: ${exportedMd}`
    );
    console.log("M3-2b. Export ZIP bundle (.md + image/attachment/video/DrawIO + ./assets/ rewrite) OK");

    // 4. Password-protected public share: unauthenticated asset -> 401; after HMAC password unlock -> ALL assets & DrawIO SVG return 200!
    const sharePatch = await api(
      baseUrl,
      `/api/docs/${docId}/permissions`,
      {
        method: "PATCH",
        body: JSON.stringify({
          visibility: "private",
          acl: [],
          share: { enabled: true, allowComment: false, password: "m3-password" }
        })
      },
      token
    );
    const shareToken = sharePatch.json.meta.share.token;
    assert(Boolean(shareToken), "share token generated");

    // Unauthenticated asset access must fail
    const unauthImg = await fetch(`${baseUrl}${imgUp.json.url}?share=${encodeURIComponent(shareToken)}`);
    assert(unauthImg.status === 401, `expected 401 without password unlock, got ${unauthImg.status}`);

    // Unlock password share and collect Set-Cookie headers
    const verifyRes = await fetch(`${baseUrl}/api/share/${encodeURIComponent(shareToken)}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "m3-password" })
    });
    assert(verifyRes.status === 200, "share password verify ok");
    const setCookies = verifyRes.headers.getSetCookie ? verifyRes.headers.getSetCookie() : [];
    const cookieHeader = setCookies.map((c) => c.split(";")[0]).join("; ");
    assert(cookieHeader.includes(`folio_share_${shareToken}=`), "signed share cookie issued");

    // Fetch unlocked share document and verify rewritten image & drawio SVG URLs load 200 (even with &v=2)
    const shareDocRes = await fetch(`${baseUrl}/api/share/${encodeURIComponent(shareToken)}`, {
      headers: { Cookie: cookieHeader }
    });
    const shareDoc = await shareDocRes.json();
    assert(shareDoc.share?.unlocked === true && shareDoc.document, "share unlocked");
    const sharedImgSrc = shareDoc.document.content.content[0].content[0].attrs.src;
    const sharedSvgUrl = shareDoc.document.content.content[3].attrs.svgUrl;
    assert(sharedImgSrc.includes(`share=${shareToken}`), `img src missing share param: ${sharedImgSrc}`);
    assert(sharedSvgUrl.includes(`share=${shareToken}`), `svg url missing share param: ${sharedSvgUrl}`);

    const img200 = await fetch(`${baseUrl}${sharedImgSrc}`, { headers: { Cookie: cookieHeader } });
    assert(img200.status === 200, `unlocked share image expected 200, got ${img200.status}`);
    const svgWithV = `${sharedSvgUrl}${sharedSvgUrl.includes("?") ? "&" : "?"}v=2`;
    const svg200 = await fetch(`${baseUrl}${svgWithV}`, { headers: { Cookie: cookieHeader } });
    assert(svg200.status === 200, `unlocked share drawio SVG expected 200, got ${svg200.status}`);
    assert((svg200.headers.get("content-security-policy") || "").includes("sandbox"), "SVG CSP sandbox header");
    console.log("M3-3. Password-protected share image & DrawIO SVG HMAC unlock (200) OK");

    // 5. Browser verification: DrawIO preview (no double-? broken img), Esc closes modal, video delete in edit mode, attachment download URL
    const pw = loadPlaywright();
    if (pw) {
      const browser = await pw.chromium.launch({
        executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        headless: true
      });
      try {
        // 5a. Password share view in real browser -> DrawIO SVG & Image actually render (naturalWidth > 0)
        const shareCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const sharePage = await shareCtx.newPage();
        await sharePage.goto(`${baseUrl}/share/${shareToken}`, { waitUntil: "networkidle" });
        await sharePage.fill('input[type="password"]', "m3-password");
        await sharePage.click('button[type="submit"]');
        await sharePage.waitForSelector(".drawio-svg-img");
        await sharePage.waitForTimeout(400);
        const shareMediaCheck = await sharePage.evaluate(() => {
          const img = document.querySelector(".folio-inline-image img");
          const svg = document.querySelector(".drawio-svg-img");
          const dl = document.querySelector('.folio-file-card a[download]');
          return {
            imgLoaded: Boolean(img && img.complete && img.naturalWidth > 0),
            svgLoaded: Boolean(svg && svg.complete && svg.naturalWidth > 0),
            svgSrc: svg?.getAttribute("src") || "",
            dlHref: dl?.getAttribute("href") || ""
          };
        });
        assert(shareMediaCheck.imgLoaded, `shared page image broken: ${JSON.stringify(shareMediaCheck)}`);
        assert(shareMediaCheck.svgLoaded, `shared page DrawIO SVG broken: ${JSON.stringify(shareMediaCheck)}`);
        assert(!shareMediaCheck.svgSrc.includes("?share=" + shareToken + "?v="), `double ? bug still present: ${shareMediaCheck.svgSrc}`);
        assert(shareMediaCheck.dlHref.includes("name="), `download href missing original name: ${shareMediaCheck.dlHref}`);
        await shareCtx.close();

        // 5b. Authenticated edit mode: DrawIO XML modal Esc close & video delete button works
        const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const page = await adminCtx.newPage();
        await page.goto(`${baseUrl}/page/${docNumber}`, { waitUntil: "networkidle" });
        await page.fill("#folio-login-user", "admin");
        await page.fill("#folio-login-pwd", "1");
        await page.click('button[type="submit"]');
        await page.waitForSelector(".ProseMirror");
        const closeAcc = page.locator('.perm-header button[aria-label="关闭"]');
        if (await closeAcc.isVisible().catch(() => false)) {
          await closeAcc.click();
        }
        await page.goto(`${baseUrl}/page/${docNumber}`, { waitUntil: "networkidle" });
        await page.waitForSelector(".folio-drawio-block");
        const closeAcc2 = page.locator('.perm-header button[aria-label="关闭"]');
        if (await closeAcc2.isVisible().catch(() => false)) {
          await closeAcc2.click();
        }
        await page.click('.mode-switch-btn:has-text("编辑")');
        await page.waitForTimeout(250);

        // Open XML editor modal, verify import button present & Esc closes it
        await page.click('.folio-drawio-block button:has-text("XML")');
        await page.waitForSelector(".drawio-xml-textarea");
        assert((await page.locator('.drawio-modal button:has-text("导入 .drawio")').count()) === 1, "import .drawio button present");
        await page.keyboard.press("Escape");
        await page.waitForTimeout(150);
        assert((await page.locator(".drawio-modal-backdrop").count()) === 0, "Esc must close DrawIO modal");

        // Video block has no header/delete button, is non-draggable (seek safe), resizable, and deletes via Backspace
        assert((await page.locator(".folio-video-block").count()) === 1, "video block rendered");
        assert((await page.locator(".video-block-header").count()) === 0, "video block should not have title/delete header");
        assert((await page.locator(".video-resize-handle").count()) === 1, "video block should expose resize handle in edit mode");
        assert((await page.locator(".video-drag-handle").count()) === 1, "video block should expose top-center drag handle in edit mode");
        const videoDraggable = await page.locator(".folio-video-block").getAttribute("draggable");
        assert(videoDraggable === "false", `video block must not be draggable while seeking, got ${videoDraggable}`);

        // Clicking video selects it so Backspace deletes cleanly (no custom video context menu)
        await page.locator(".folio-video-block video").first().click();
        await page.waitForTimeout(100);
        await page.keyboard.press("Backspace");
        await page.waitForTimeout(150);
        assert((await page.locator(".folio-video-block").count()) === 0, "selected video must delete via Backspace");

        // Source/text file attachment is inline (~1/3 width), has no text hint/delete icon, and clicking opens wide full-text viewer
        assert((await page.locator(".folio-file-card button.danger").count()) === 0, "file card should not show delete icon");
        assert((await page.locator('.folio-file-card button:has-text("查看全文")').count()) === 0, "no text button on file card");
        assert((await page.locator(".file-click-hint").count()) === 0, "no '点击查看全文' hint text");
        assert((await page.locator('.folio-file-card a[aria-label="下载附件"]').count()) === 1, "icon-only download button present");
        const cardW = await page.evaluate(() => Math.round(document.querySelector(".folio-file-card")?.getBoundingClientRect().width || 999));
        assert(cardW <= 480, `inline file card should be compact (~40-45% width), got ${cardW}px`);
        await page.locator(".folio-file-card .file-card-name").first().click();
        await page.waitForSelector(".file-text-pre");
        const previewBody = await page.locator(".file-text-pre").textContent();
        assert(previewBody && previewBody.includes("飞控调参记录 M3"), `file text viewer mismatch: ${previewBody}`);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(150);
        assert((await page.locator(".file-text-modal").count()) === 0, "Esc closes file text modal");

        // Image right-click offers download + crop in toolbar, and no corner delete button
        assert((await page.locator(".image-delete-corner-btn").count()) === 0, "image corner delete button removed");
        await page.locator(".folio-inline-image img").first().click({ button: "right" });
        await page.waitForSelector('.editor-context-menu button:has-text("下载图片")');
        await page.keyboard.press("Escape");
        await adminCtx.close();
        console.log("M3-4. Browser share media, DrawIO Esc, clean video resize/no-drag, text viewer & image right-click download OK");
      } finally {
        await browser.close();
      }
    }

    console.log("\nALL M3 MEDIA, ATTACHMENTS & DRAWIO GATES PASSED.");
  } finally {
    srv.kill("SIGTERM");
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
