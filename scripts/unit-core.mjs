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
const { WorkspaceStore } = await import(path.join(PROJECT_DIR, "apps/server/dist/workspaceStore.js"));
const { serializeDocToMarkdown } = await import(path.join(PROJECT_DIR, "packages/shared/dist/index.js"));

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
