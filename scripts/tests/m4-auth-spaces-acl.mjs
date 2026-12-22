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
    assert(
      (await api(baseUrl, "/api/docs", { method: "POST", body: JSON.stringify({ title: "越权子文档", parentId: docId }) }, bobToken)).status === 403,
      "editor cannot create child doc under non-managed parent"
    );

    // Export pure Markdown (.md)
    const exportMdRes = await fetch(`${baseUrl}/api/docs/${docId}/export-md`, {
      headers: { Authorization: `Bearer ${bobToken}` }
    });
    assert(exportMdRes.status === 200, `export-md expected 200, got ${exportMdRes.status}`);
    assert(
      (exportMdRes.headers.get("content-type") || "").includes("text/markdown"),
      `export-md expected text/markdown content-type`
    );
    const exportMdBody = await exportMdRes.text();
    assert(exportMdBody.includes("Admin 机密方案 v2"), "export-md should contain document title");

    // Duplicate username & displayName registration return 409 with 01 suffix reminder
    const dupUserRes = await api(baseUrl, "/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ username: "bob", displayName: "Bob Dup", password: "password123", inviteCode: "FOLIO-TEAM" })
    });
    assert(dupUserRes.status === 409 && String(dupUserRes.json?.error || "").includes("bob01"), `dup username expected 409 w/ bob01, got ${dupUserRes.status} ${JSON.stringify(dupUserRes.json)}`);
    const dupNameRes = await api(baseUrl, "/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ username: "bob_other", displayName: "Bob", password: "password123", inviteCode: "FOLIO-TEAM" })
    });
    assert(dupNameRes.status === 409 && String(dupNameRes.json?.error || "").includes("Bob01"), `dup displayName expected 409 w/ Bob01, got ${dupNameRes.status} ${JSON.stringify(dupNameRes.json)}`);
    const dupRenameRes = await api(baseUrl, "/api/users/charlie", {
      method: "PATCH",
      body: JSON.stringify({ displayName: "bob" })
    }, charlieToken);
    assert(dupRenameRes.status === 409 && String(dupRenameRes.json?.error || "").includes("bob01"), `dup rename expected 409 w/ bob01, got ${dupRenameRes.status} ${JSON.stringify(dupRenameRes.json)}`);
    const selfRenameSameRes = await api(baseUrl, "/api/users/charlie", {
      method: "PATCH",
      body: JSON.stringify({ displayName: "Charlie" })
    }, charlieToken);
    assert(selfRenameSameRes.status === 200, `self keeping own displayName expected 200, got ${selfRenameSameRes.status}`);

    // Visibility: workspace-read (logged-in member can GET, cannot PUT; unauthenticated cannot GET)
    const wsReadDoc = (
      await api(baseUrl, "/api/docs", { method: "POST", body: JSON.stringify({ title: "团队全员只读规范" }) }, adminToken)
    ).json;
    await api(
      baseUrl,
      `/api/docs/${wsReadDoc.meta.id}/permissions`,
      { method: "PATCH", body: JSON.stringify({ visibility: "workspace-read", acl: [] }) },
      adminToken
    );
    assert((await api(baseUrl, `/api/docs/${wsReadDoc.meta.id}`, {}, charlieToken)).status === 200, "workspace-read allows logged-in member GET");
    assert((await api(baseUrl, `/api/docs/${wsReadDoc.meta.id}`, { method: "PUT", body: JSON.stringify({ title: "hack" }) }, charlieToken)).status === 403, "workspace-read blocks member PUT");
    assert((await api(baseUrl, `/api/docs/${wsReadDoc.meta.id}`)).status === 401, "workspace-read requires login");

    // Parent private + child shared: tree promotes child without leaking parent title, and applyToChildren cascades ACL
    const hiddenParent = (
      await api(baseUrl, "/api/docs", { method: "POST", body: JSON.stringify({ title: "PRIVATE_PARENT_NO_LEAK" }) }, adminToken)
    ).json;
    const sharedChild = (
      await api(
        baseUrl,
        "/api/docs",
        { method: "POST", body: JSON.stringify({ title: "SHARED_CHILD_PROMOTED", parentId: hiddenParent.meta.id }) },
        adminToken
      )
    ).json;
    await api(
      baseUrl,
      `/api/docs/${sharedChild.meta.id}/permissions`,
      { method: "PATCH", body: JSON.stringify({ visibility: "private", acl: [{ principalId: "bob", role: "viewer" }] }) },
      adminToken
    );
    const bobViewAdminTree = await api(baseUrl, "/api/tree?owner=admin", {}, bobToken);
    assert(bobViewAdminTree.status === 200, "bob can fetch filtered tree of admin space");
    const bobAdminTreeJson = JSON.stringify(bobViewAdminTree.json.items || []);
    assert(!bobAdminTreeJson.includes("PRIVATE_PARENT_NO_LEAK"), `private parent leaked in tree: ${bobAdminTreeJson}`);
    assert(bobAdminTreeJson.includes("SHARED_CHILD_PROMOTED"), `shared child should be promoted: ${bobAdminTreeJson}`);

    // applyToChildren cascade test
    await api(
      baseUrl,
      `/api/docs/${hiddenParent.meta.id}/permissions`,
      {
        method: "PATCH",
        body: JSON.stringify({
          visibility: "workspace-read",
          acl: [{ principalId: "charlie", role: "viewer" }],
          applyToChildren: true
        })
      },
      adminToken
    );
    assert((await api(baseUrl, `/api/docs/${sharedChild.meta.id}`, {}, charlieToken)).status === 200, "applyToChildren should grant charlie access to child");
    // Restore hiddenParent & sharedChild back to private for subsequent checks (charlie has 0 docs visible to bob, etc.)
    await api(
      baseUrl,
      `/api/docs/${hiddenParent.meta.id}/permissions`,
      { method: "PATCH", body: JSON.stringify({ visibility: "private", acl: [], applyToChildren: true }) },
      adminToken
    );

    // Space home & visibleDocCount + recents API check
    const usersAsBob = await api(baseUrl, "/api/users", {}, bobToken);
    assert(usersAsBob.status === 200, "bob can list users");
    const adminProfile = usersAsBob.json.items.find((u) => u.id === "admin");
    const charlieProfile = usersAsBob.json.items.find((u) => u.id === "charlie");
    assert((adminProfile?.visibleDocCount ?? 0) >= 1, "bob should see admin has >= 1 visible doc");
    assert((charlieProfile?.visibleDocCount ?? 0) === 0, "bob should see charlie has 0 visible docs");
    assert((await api(baseUrl, "/api/spaces/admin/home", {}, bobToken)).status === 200, "bob can open admin space home when >=1 doc visible");
    assert((await api(baseUrl, "/api/spaces/charlie/home", {}, bobToken)).status === 403, "bob cannot open charlie space home with 0 visible docs");

    await api(baseUrl, `/api/me/recent/${docId}`, { method: "POST" }, bobToken);
    const bobLists = await api(baseUrl, "/api/me/lists", {}, bobToken);
    assert((bobLists.json.recents || []).some((r) => r.id === docId), "recent visit persisted");

    // Permission request flow: 403 ACCESS_DENIED without title leak -> submit -> list -> approve -> GET 200
    const bobDeniedGet = await api(baseUrl, `/api/docs/${hiddenParent.meta.id}`, {}, bobToken);
    assert(bobDeniedGet.status === 403, `private doc must return 403, got ${bobDeniedGet.status}`);
    assert(bobDeniedGet.json.code === "ACCESS_DENIED", `expected ACCESS_DENIED code`);
    assert(
      !JSON.stringify(bobDeniedGet.json).includes("PRIVATE_PARENT_NO_LEAK"),
      "403 denied payload must not leak doc title"
    );
    assert(bobDeniedGet.json.denied?.docNumber === hiddenParent.meta.docNumber, "denied info includes docNumber");

    const reqSubmit = await api(
      baseUrl,
      `/api/docs/${hiddenParent.meta.id}/permission-requests`,
      { method: "POST", body: JSON.stringify({ requestedRole: "commenter", reason: "需要协同审阅" }) },
      bobToken
    );
    assert(reqSubmit.status === 201, `permission request submit expected 201, got ${reqSubmit.status}`);
    const requestId = reqSubmit.json.request?.id;
    assert(requestId, "permission request id returned");

    // Re-checking 403 shows myRequest pending
    const bobDeniedAfterReq = await api(baseUrl, `/api/docs/${hiddenParent.meta.id}`, {}, bobToken);
    assert(bobDeniedAfterReq.json.denied?.myRequest?.id === requestId, "403 includes pending myRequest");

    // Admin sees request in global inbox & per-doc list
    const adminInbox = await api(baseUrl, "/api/permission-requests", {}, adminToken);
    assert(adminInbox.status === 200 && adminInbox.json.items.some((r) => r.id === requestId), "admin inbox includes request");
    const docInbox = await api(baseUrl, `/api/docs/${hiddenParent.meta.id}/permission-requests`, {}, adminToken);
    assert(docInbox.status === 200 && docInbox.json.items.some((r) => r.id === requestId), "doc inbox includes request");

    // Non-manager cannot resolve
    const charlieResolve = await api(
      baseUrl,
      `/api/permission-requests/${requestId}/resolve`,
      { method: "POST", body: JSON.stringify({ action: "approve" }) },
      charlieToken
    );
    assert(charlieResolve.status === 403, "unauthorized user cannot resolve permission request");

    // Admin approves with role override to editor
    const resolveApprove = await api(
      baseUrl,
      `/api/permission-requests/${requestId}/resolve`,
      { method: "POST", body: JSON.stringify({ action: "approve", role: "editor" }) },
      adminToken
    );
    assert(resolveApprove.status === 200, `resolve approve expected 200, got ${resolveApprove.status}`);
    const bobAfterApprove = await api(baseUrl, `/api/docs/${hiddenParent.meta.id}`, {}, bobToken);
    assert(bobAfterApprove.status === 200, "approved requester can read doc");
    assert(bobAfterApprove.json.effectiveRole === "editor", "approved role override applied");
    assert(bobAfterApprove.json.meta.updatedBy === "admin", "initial owner tracked as updatedBy");

    // Non-owner edit updates updatedBy while preserving ownerId
    const bobEditRes = await api(
      baseUrl,
      `/api/docs/${hiddenParent.meta.id}`,
      { method: "PUT", body: JSON.stringify({ title: "PRIVATE_PARENT_EDITED_BY_BOB", force: true }) },
      bobToken
    );
    assert(bobEditRes.status === 200, "approved bob can edit doc");
    assert(bobEditRes.json.meta.ownerId === "admin", "ownerId must remain admin");
    assert(bobEditRes.json.meta.updatedBy === "bob", "updatedBy must record non-owner editor bob");

    // Reset hiddenParent back to private without bob so subsequent charlie/bob checks remain clean
    await api(
      baseUrl,
      `/api/docs/${hiddenParent.meta.id}/permissions`,
      { method: "PATCH", body: JSON.stringify({ visibility: "private", acl: [] }) },
      adminToken
    );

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

    // GET /api/shares: admin sees enabled share in mine & all; unauthorized bob does not
    const adminSharesMine = await api(baseUrl, "/api/shares?scope=mine", {}, adminToken);
    assert(
      adminSharesMine.status === 200 && adminSharesMine.json.items.some((s) => s.docId === privSecretSibling.meta.id && s.isExpired),
      "admin /api/shares includes expired share with isExpired=true"
    );
    const bobShares = await api(baseUrl, "/api/shares?scope=all", {}, bobToken);
    assert(
      bobShares.status === 200 && !bobShares.json.items.some((s) => s.docId === privSecretSibling.meta.id),
      "non-admin bob cannot see admin's external share via /api/shares?scope=all"
    );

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
            spaces.includes("admin") &&
            !spaces.includes("charlie"),
          `bob space switcher filter mismatch: ${JSON.stringify(spaces)}`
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
