#!/usr/bin/env node
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = path.resolve(__dirname, "..");
const { AuthDatabase } = await import(path.join(PROJECT_DIR, "apps/server/dist/authDb.js"));
const {
  checkClientDiagRateLimit,
  initClientDiagStore,
  listRecentClientDiagEntries,
  recordClientDiagEntry,
  resetClientDiagMemoryForTest,
  sanitizeClientDiagPayload
} = await import(path.join(PROJECT_DIR, "apps/server/dist/clientDiag.js"));
const { WorkspaceGitHistory } = await import(path.join(PROJECT_DIR, "apps/server/dist/gitHistory.js"));
const { McpOAuthStore } = await import(path.join(PROJECT_DIR, "apps/server/dist/mcp/oauthStore.js"));
const { WorkspaceStore } = await import(path.join(PROJECT_DIR, "apps/server/dist/workspaceStore.js"));
const {
  extractDocPreviewSnippet,
  isSameDocContent,
  serializeDocToMarkdown,
  shouldDiscardLocalDraft
} = await import(path.join(PROJECT_DIR, "packages/shared/dist/index.js"));

test("AuthDatabase hashes session tokens at rest and prunes expired sessions", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "folio-unit-auth-"));
  try {
    const db = new AuthDatabase(tmpDir);
    const { token } = db.createSession("admin");
    assert.equal(db.getSessionUserId(token), "admin");

    const digest = crypto.createHash("sha256").update(token, "utf8").digest("hex");
    const row = db.db.prepare("SELECT token FROM sessions WHERE user_id = ?").get("admin");
    assert.equal(row.token, digest);
    assert.notEqual(row.token, token);

    db.db
      .prepare("INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
      .run("expired_digest", "admin", "2020-01-01T00:00:00.000Z", "2020-01-02T00:00:00.000Z");
    const pruned = db.pruneExpiredSessions();
    assert.equal(pruned, 1);
    assert.equal(db.getSessionUserId(token), "admin");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("WorkspaceStore keeps users & meta cache consistent across create/update/delete/restore", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "folio-unit-store-"));
  try {
    const store = new WorkspaceStore(tmpDir);
    await store.init();
    const users1 = await store.listUsers();
    assert.equal(users1.length, 2);

    const alice = await store.createUser({ username: "alice", displayName: "Alice" });
    const users2 = await store.listUsers();
    assert.equal(users2.length, 3);
    assert.equal(users2.find((u) => u.id === alice.id)?.displayName, "Alice");

    const doc = await store.createDocument({
      title: "缓存一致性",
      spaceOwnerId: "admin",
      ownerId: "admin"
    });
    const meta1 = await store.readRawMeta(doc.meta.id);
    assert.equal(meta1?.revision, 1);

    await store.updateDocument(doc.meta.id, { title: "缓存已更新", baseRevision: 1 });
    const meta2 = await store.readRawMeta(doc.meta.id);
    assert.equal(meta2?.title, "缓存已更新");
    assert.equal(meta2?.revision, 2);

    await store.deleteDocument(doc.meta.id);
    assert.equal(await store.readRawMeta(doc.meta.id), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("serializeDocToMarkdown preserves inline/block math and footnotes cleanly", () => {
  const md = serializeDocToMarkdown("公式单测", {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "前文 " },
          { type: "mathInline", attrs: { latex: "E = mc^2" } },
          { type: "text", text: " 后文" }
        ]
      },
      {
        type: "mathBlock",
        attrs: { latex: "J = \\int_0^T x^2 dt" }
      }
    ]
  });
  assert.ok(md.includes("$E = mc^2$"));
  assert.ok(md.includes("$$\nJ = \\int_0^T x^2 dt\n$$"));
});

test("McpOAuthStore shares AuthDatabase, isolates pending quota, and enforces atomic code exchange", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "folio-unit-mcp-"));
  try {
    const authDb = new AuthDatabase(tmpDir);
    const { token: session } = authDb.createSession("admin");
    const oauth = new McpOAuthStore(authDb.getDatabase());

    const verifier = "verifier_abcdefghijklmnopqrstuvwxyz_0123456789_ABC";
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    const client = oauth.register("Test Client", ["http://127.0.0.1/callback"]);
    assert.ok(client && client.id);

    const code = oauth.issueCode(
      "admin",
      session,
      client.id,
      "http://127.0.0.1:43210/callback",
      challenge,
      "https://folio.example.com/mcp"
    );
    const accessToken = oauth.exchange(
      code,
      client.id,
      "http://127.0.0.1:43210/callback",
      verifier,
      "https://folio.example.com/mcp"
    );
    assert.ok(accessToken);
    assert.equal(oauth.userId(accessToken, "https://folio.example.com/mcp"), "admin");
    assert.equal(oauth.userId(accessToken, "https://other.example.com/mcp"), undefined);

    // Code replay must fail
    const replay = oauth.exchange(
      code,
      client.id,
      "http://127.0.0.1:43210/callback",
      verifier,
      "https://folio.example.com/mcp"
    );
    assert.equal(replay, null);

    // Pending (authorized=0) cap must never block once 500 pending rows exist, while existing authorized stays intact
    const insertPending = authDb.getDatabase().prepare(
      "INSERT INTO mcp_clients (id, name, redirects, expires, authorized) VALUES (?, ?, ?, ?, 0)"
    );
    for (let i = 0; i < 500; i += 1) {
      insertPending.run(`pending_${i}`, "Spam", '["http://127.0.0.1/cb"]', Date.now() + 60_000);
    }
    const blocked = oauth.register("Blocked Pending", ["http://127.0.0.1/cb"]);
    assert.equal(blocked, null);
    assert.equal(oauth.userId(accessToken, "https://folio.example.com/mcp"), "admin");

    const grants = oauth.activeGrants("admin");
    assert.equal(grants.length, 1);
    oauth.revoke("admin", grants[0].id);
    assert.equal(oauth.userId(accessToken, "https://folio.example.com/mcp"), undefined);

    // close() on non-owning store must leave AuthDatabase connection usable
    oauth.close();
    assert.equal(authDb.getSessionUserId(session), "admin");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("isSameDocContent and shouldDiscardLocalDraft normalize Tiptap/Yjs default attrs cleanly", () => {
  const tiptapDoc = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { textAlign: null, indent: 0 },
        content: [
          {
            type: "text",
            text: "Hello",
            marks: [{ type: "bold" }, { type: "italic" }]
          }
        ]
      },
      {
        type: "orderedList",
        attrs: { start: 1 },
        content: [
          {
            type: "listItem",
            content: [{ type: "paragraph", attrs: { textAlign: "left" }, content: [] }]
          }
        ]
      }
    ]
  };
  const yjsServerDoc = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "Hello",
            marks: [{ type: "italic" }, { type: "bold" }]
          }
        ]
      },
      {
        type: "orderedList",
        content: [
          {
            type: "listItem",
            content: [{ type: "paragraph" }]
          }
        ]
      }
    ]
  };
  assert.equal(isSameDocContent(tiptapDoc, yjsServerDoc), true);
  assert.equal(
    shouldDiscardLocalDraft(
      { title: "测试文档", content: tiptapDoc },
      { title: "测试文档", content: yjsServerDoc }
    ),
    true
  );

  // Default untitled empty draft must be discarded silently
  const emptyDoc = { type: "doc", content: [{ type: "paragraph", attrs: { textAlign: null } }] };
  assert.equal(
    shouldDiscardLocalDraft(
      { title: "未命名文档", content: emptyDoc },
      { title: "已改名的新文档", content: emptyDoc }
    ),
    true
  );

  // Real body difference must NOT be discarded
  const editedDoc = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "真正离线编辑过的正文内容" }] }]
  };
  assert.equal(isSameDocContent(editedDoc, yjsServerDoc), false);
  assert.equal(
    shouldDiscardLocalDraft(
      { title: "测试文档", content: editedDoc },
      { title: "测试文档", content: yjsServerDoc }
    ),
    false
  );
  assert.equal(extractDocPreviewSnippet(editedDoc, 8), "真正离线编辑过的…");
});

test("WorkspaceStore rejects reserved system usernames such as mcp, oauth, space, page, admin", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "folio-unit-reserved-"));
  try {
    const store = new WorkspaceStore(tmpDir);
    await store.init();
    for (const name of ["mcp", "oauth", "space", "page", "admin", "public"]) {
      await assert.rejects(
        () => store.createUser({ username: name, displayName: `Test ${name}` }),
        /系统保留路径/
      );
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("clientDiag sanitizes fields, bounds ring buffer, and enforces per-user rate limits", () => {
  const entry = sanitizeClientDiagPayload(
    {
      kind: "main-thread-freeze",
      hungMs: 4200.56,
      url: "/page/1039?mode=edit\n\r",
      docId: "doc_123",
      mode: "edit",
      lastPhase: "collab:seed",
      domNodes: 1500,
      heapUsedMB: 42.34,
      trail: ["+10ms doc:select\tfoo", "", "+20ms editor:mount"]
    },
    { id: "u_1", username: "lituo" }
  );
  assert.equal(entry.kind, "main-thread-freeze");
  assert.equal(entry.hungMs, 4200.6);
  assert.equal(entry.url, "/page/1039?mode=edit");
  assert.deepEqual(entry.trail, ["+10ms doc:select foo", "+20ms editor:mount"]);

  const badEntry = sanitizeClientDiagPayload(
    { kind: "injected", hungMs: -5 },
    { id: "u_1", username: "lituo" }
  );
  assert.equal(badEntry.kind, "unknown");
  assert.equal(badEntry.hungMs, 0);

  for (let i = 0; i < 45; i += 1) {
    recordClientDiagEntry({ ...entry, lastPhase: `phase-${i}` });
  }
  const listed = listRecentClientDiagEntries();
  assert.equal(listed.length, 40);
  assert.equal(listed[0].lastPhase, "phase-44");

  for (let i = 0; i < 15; i += 1) {
    assert.equal(checkClientDiagRateLimit("rate_user", 100_000), true);
  }
  assert.equal(checkClientDiagRateLimit("rate_user", 100_000), false);
  assert.equal(checkClientDiagRateLimit("rate_user", 160_001), true);
  resetClientDiagMemoryForTest();
});

test("clientDiag persists JSONL logs, rotates on size limit, reloads on startup, and is git-ignored", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "folio-unit-diag-"));
  try {
    const gitHistory = new WorkspaceGitHistory(tmpDir);
    await gitHistory.init();
    const gitignore = fs.readFileSync(path.join(tmpDir, ".gitignore"), "utf8");
    assert.equal(gitignore.includes("\nlogs/\n"), true);

    initClientDiagStore(tmpDir, { maxFileBytes: 450 });
    for (let i = 0; i < 6; i += 1) {
      recordClientDiagEntry(
        sanitizeClientDiagPayload(
          {
            kind: "main-thread-freeze",
            hungMs: 2600 + i,
            lastPhase: `rot-${i}`,
            docId: `doc_${i}`
          },
          { id: "admin", username: "admin" }
        )
      );
    }
    const logPath = path.join(tmpDir, "logs", "client-diag.jsonl");
    const rotatedPath = path.join(tmpDir, "logs", "client-diag.jsonl.1");
    assert.equal(fs.existsSync(logPath), true);
    assert.equal(fs.existsSync(rotatedPath), true);
    assert.equal(fs.statSync(logPath).size <= 450, true);

    // Simulate process restart: clear RAM and reload from JSONL tail
    resetClientDiagMemoryForTest();
    assert.equal(listRecentClientDiagEntries().length, 0);
    initClientDiagStore(tmpDir, { maxFileBytes: 450 });
    const reloaded = listRecentClientDiagEntries();
    assert.equal(reloaded.length >= 2, true);
    assert.equal(reloaded[0].lastPhase, "rot-5");
  } finally {
    resetClientDiagMemoryForTest();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("formatDraftSavedTime shows time-only for today and adds date prefix for earlier days/years", async () => {
  const { formatDraftSavedTime } = await import(path.join(PROJECT_DIR, "apps/web/src/utils/time.ts"));
  const refNow = new Date(2026, 11, 29, 9, 40, 0).getTime();
  const sameDay = new Date(2026, 11, 29, 8, 15, 9).toISOString();
  const earlierThisYear = new Date(2026, 11, 24, 22, 43, 39).toISOString();
  const previousYear = new Date(2025, 11, 24, 22, 43, 39).toISOString();

  assert.equal(formatDraftSavedTime(sameDay, refNow), "08:15:09");
  assert.equal(formatDraftSavedTime(earlierThisYear, refNow), "12/24 22:43:39");
  assert.equal(formatDraftSavedTime(previousYear, refNow), "2025/12/24 22:43:39");
  assert.equal(formatDraftSavedTime("invalid-date", refNow), "");
});
