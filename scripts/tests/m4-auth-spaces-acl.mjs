#!/usr/bin/env node
/**
 * M4 专属验收脚本：账号、空间、目录树与权限
 * 覆盖 docs/modules/M4-auth-spaces-acl.md 全部高危场景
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
  if (!cond) throw new Error(`M4 ASSERT FAILED: ${msg}`);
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
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "folio-m4-test-"));
  const wsDir = path.join(tmpRoot, "workspace");
  const port = 4434;
  const baseUrl = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, ["apps/server/dist/index.js"], {
    cwd: repoRoot,
    env: { ...process.env, FOLIO_PORT: String(port), FOLIO_HOST: "127.0.0.1", FOLIO_WORKSPACE: wsDir },
    stdio: "pipe"
  });

  try {
    await waitHealth(baseUrl);

    // 1. Virtual public space account MUST NOT be loggable
    const pubLogin = await api(baseUrl, "/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "public", password: "1" })
    });
    assert(pubLogin.status === 403, `virtual public account login must be 403, got ${pubLogin.status}`);

    const loginAdmin = await api(baseUrl, "/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "admin", password: "1" })
    });
    assert(loginAdmin.status === 200 && loginAdmin.json.token, "admin login");
    const adminToken = loginAdmin.json.token;

    // Last admin protection: cannot disable or demote sole admin
    const demoteSelf = await api(
      baseUrl,
      "/api/users/admin",
      { method: "PATCH", body: JSON.stringify({ role: "member" }) },
      adminToken
    );
    assert(demoteSelf.status === 400, `demoting sole admin must fail 400, got ${demoteSelf.status}`);
    const disableSelf = await api(
      baseUrl,
      "/api/users/admin",
      { method: "PATCH", body: JSON.stringify({ disabled: true }) },
      adminToken
    );
    assert(disableSelf.status === 400, `disabling sole admin must fail 400, got ${disableSelf.status}`);
    console.log("M4-1. Virtual public login block & sole-admin protection OK");

    // Register regular member bob & charlie
    const regBob = await api(baseUrl, "/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ username: "bob", displayName: "Bob", password: "bobpassword", inviteCode: "FOLIO-TEAM" })
    });
    assert(regBob.status === 201 && regBob.json.token, "bob register");
    const bobToken = regBob.json.token;

    const regCharlie = await api(baseUrl, "/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ username: "charlie", displayName: "Charlie", password: "charliepassword", inviteCode: "FOLIO-TEAM" })
    });
    assert(regCharlie.status === 201 && regCharlie.json.token, "charlie register");
    const charlieToken = regCharlie.json.token;

    // 2. Full ACL role ladder matrix: none -> viewer -> commenter -> editor -> admin
    const privDoc = (
      await api(baseUrl, "/api/docs", { method: "POST", body: JSON.stringify({ title: "Admin 机密方案" }) }, adminToken)
    ).json;
    const privSecretSibling = (
      await api(baseUrl, "/api/docs", { method: "POST", body: JSON.stringify({ title: "TOP_SECRET_SIBLING_DOC" }) }, adminToken)
    ).json;
    const docId = privDoc.meta.id;

    // Role: none
    assert((await api(baseUrl, `/api/docs/${docId}`, {}, bobToken)).status === 403, "none cannot GET");

    // Role: viewer
    await api(baseUrl, `/api/docs/${docId}/permissions`, { method: "PATCH", body: JSON.stringify({ visibility: "private", acl: [{ principalId: "bob", role: "viewer" }] }) }, adminToken);
    assert((await api(baseUrl, `/api/docs/${docId}`, {}, bobToken)).status === 200, "viewer can GET");
    assert((await api(baseUrl, `/api/docs/${docId}/comments`, { method: "POST", body: JSON.stringify({ quote: "", body: "hi" }) }, bobToken)).status === 403, "viewer cannot comment");
    assert((await api(baseUrl, `/api/docs/${docId}`, { method: "PUT", body: JSON.stringify({ title: "x" }) }, bobToken)).status === 403, "viewer cannot edit");

    // Role: commenter
    await api(baseUrl, `/api/docs/${docId}/permissions`, { method: "PATCH", body: JSON.stringify({ visibility: "private", acl: [{ principalId: "bob", role: "commenter" }] }) }, adminToken);
    assert((await api(baseUrl, `/api/docs/${docId}/comments`, { method: "POST", body: JSON.stringify({ quote: "", body: "comment ok" }) }, bobToken)).status === 201, "commenter can comment");
    assert((await api(baseUrl, `/api/docs/${docId}`, { method: "PUT", body: JSON.stringify({ title: "x" }) }, bobToken)).status === 403, "commenter cannot edit");

    // Role: editor
    await api(baseUrl, `/api/docs/${docId}/permissions`, { method: "PATCH", body: JSON.stringify({ visibility: "private", acl: [{ principalId: "bob", role: "editor" }] }) }, adminToken);
    assert((await api(baseUrl, `/api/docs/${docId}`, { method: "PUT", body: JSON.stringify({ title: "Admin 机密方案 v2", force: true }) }, bobToken)).status === 200, "editor can edit");
    assert((await api(baseUrl, `/api/docs/${docId}/permissions`, { method: "PATCH", body: JSON.stringify({ visibility: "public" }) }, bobToken)).status === 403, "editor cannot change permissions");
    assert((await api(baseUrl, `/api/docs/${docId}`, { method: "DELETE" }, bobToken)).status === 403, "editor cannot delete");

    // 3. Move leak protection + cycle protection
    const moveRes = await api(
      baseUrl,
      `/api/docs/${docId}/move`,
      { method: "PATCH", body: JSON.stringify({ parentId: null, index: 0 }) },
      bobToken
    );
    assert(moveRes.status === 200, `editor move expected 200, got ${moveRes.status}`);
    const flatTitles = JSON.stringify(moveRes.json.items || []);
    assert(
      !flatTitles.includes("TOP_SECRET_SIBLING_DOC"),
      `moveDocument MUST NOT leak unauthorized sibling docs: ${flatTitles}`
    );

    // Cycle check: cannot move parent into its own child
    const bobParent = (await api(baseUrl, "/api/docs", { method: "POST", body: JSON.stringify({ title: "Bob 父文档", spaceOwnerId: "public" }) }, bobToken)).json;
    const bobChild = (await api(baseUrl, "/api/docs", { method: "POST", body: JSON.stringify({ title: "Bob 子文档", parentId: bobParent.meta.id, spaceOwnerId: "public" }) }, bobToken)).json;
    const cycleMove = await api(
      baseUrl,
      `/api/docs/${bobParent.meta.id}/move`,
      { method: "PATCH", body: JSON.stringify({ parentId: bobChild.meta.id }) },
      bobToken
    );
    assert(cycleMove.status === 400, `cycle move must fail 400, got ${cycleMove.status}`);
    console.log("M4-2 & M4-3. Full ACL role ladder, move leak filter & cycle guard OK");

    // 4. Subtree delete protection: charlie creates a private child under bob's public parent; bob cannot delete parent and wipe charlie's doc
    const charlieChild = (
      await api(
        baseUrl,
        "/api/docs",
        { method: "POST", body: JSON.stringify({ title: "Charlie 子文档", parentId: bobParent.meta.id, spaceOwnerId: "public" }) },
        charlieToken
      )
    ).json;
    // Make charlie's child private (only charlie & admin have admin role)
    await api(
      baseUrl,
      `/api/docs/${charlieChild.meta.id}/permissions`,
      { method: "PATCH", body: JSON.stringify({ visibility: "private", acl: [] }) },
      charlieToken
    );
    const bobDeleteParent = await api(baseUrl, `/api/docs/${bobParent.meta.id}`, { method: "DELETE" }, bobToken);
    assert(
      bobDeleteParent.status === 403,
      `deleting parent with unauthorized descendant must be 403, got ${bobDeleteParent.status}`
    );
    console.log("M4-4. Subtree delete authorization guard OK");

    // 5. External share matrix: expired -> 410; allowComment=false -> 403; unlocked + allowComment=true -> 201
    const expiredShare = await api(
      baseUrl,
      `/api/docs/${privSecretSibling.meta.id}/permissions`,
      {
        method: "PATCH",
        body: JSON.stringify({
          visibility: "private",
          acl: [],
          share: { enabled: true, allowComment: false, expiresAt: "2020-01-01T00:00:00.000Z" }
        })
      },
      adminToken
    );
    const expToken = expiredShare.json.meta.share.token;
    assert((await api(baseUrl, `/api/share/${expToken}`)).status === 410, "expired share returns 410");

    // Active share with comment disabled -> 403 on comment
    await api(
      baseUrl,
      `/api/docs/${privSecretSibling.meta.id}/permissions`,
      {
        method: "PATCH",
        body: JSON.stringify({
          visibility: "private",
          acl: [],
          share: { enabled: true, allowComment: false, expiresAt: "" }
        })
      },
      adminToken
    );
    assert(
      (await api(baseUrl, `/api/share/${expToken}/comments`, { method: "POST", body: JSON.stringify({ body: "guest" }) })).status === 403,
      "comment disabled share returns 403"
    );
    // Enable guest comment -> 201
    await api(
      baseUrl,
      `/api/docs/${privSecretSibling.meta.id}/permissions`,
      {
        method: "PATCH",
        body: JSON.stringify({
          visibility: "private",
          acl: [],
          share: { enabled: true, allowComment: true, expiresAt: "" }
        })
      },
      adminToken
    );
    assert(
      (await api(baseUrl, `/api/share/${expToken}/comments`, { method: "POST", body: JSON.stringify({ body: "guest ok", authorName: "访客A" }) })).status === 201,
      "comment enabled share returns 201"
    );
    console.log("M4-5. External share expiry (410) & guest comment toggle (403/201) OK");

    // 6. Password change invalidates old token immediately
    const oldBobToken = bobToken;
    const pwdChange = await api(
      baseUrl,
      "/api/auth/password",
      { method: "POST", body: JSON.stringify({ oldPassword: "bobpassword", newPassword: "bobpassword2" }) },
      oldBobToken
    );
    assert(pwdChange.status === 200, "bob password update ok");
    const oldMe = await api(baseUrl, "/api/auth/me", {}, oldBobToken);
    assert(oldMe.json.user === null, "old session token must be revoked after password change");
    console.log("M4-6. Password change session revocation OK");

    // 7. Browser check: regular member sees only public/own/shared spaces & can open shared-with-me doc
    const pw = loadPlaywright();
    if (pw) {
      const browser = await pw.chromium.launch({
        executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        headless: true
      });
      try {
        const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const page = await ctx.newPage();
        await page.goto(baseUrl, { waitUntil: "networkidle" });
        await page.fill("#folio-login-user", "bob");
        await page.fill("#folio-login-pwd", "bobpassword2");
        await page.click('button[type="submit"]');
        await page.waitForSelector(".space-select");
        await page.waitForTimeout(300);
        const spaces = await page.evaluate(() =>
          Array.from(document.querySelectorAll(".space-select option")).map((o) => o.value)
        );
        assert(
          spaces.includes("public") &&
            spaces.includes("bob") &&
            spaces.includes("__shared__") &&
            !spaces.includes("admin") &&
            !spaces.includes("charlie"),
          `bob space switcher leak: ${JSON.stringify(spaces)}`
        );
        // Switch to "与我共享" and verify ACL-shared doc appears
        await page.selectOption(".space-select", "__shared__");
        await page.waitForTimeout(450);
        const sharedTitles = await page.evaluate(() =>
          Array.from(document.querySelectorAll(".tree-row")).map((el) => el.textContent || "")
        );
        assert(
          sharedTitles.some((t) => t.includes("Admin 机密方案 v2")),
          `expected shared doc in __shared__ tree, got ${JSON.stringify(sharedTitles)}`
        );
        console.log("M4-7. Browser regular-member space isolation & shared-with-me UI OK");
      } finally {
        await browser.close();
      }
    }

    console.log("\nALL M4 AUTH, SPACES, TREE & ACL GATES PASSED.");
  } finally {
    srv.kill("SIGTERM");
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
