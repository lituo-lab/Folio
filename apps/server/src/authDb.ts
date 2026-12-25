import crypto from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  DocumentAclEntry,
  DocumentMeta,
  EffectiveDocRole,
  PermissionRequestItem,
  PermissionRequestRole,
  UserProfile
} from "@folio/shared";

const RAW_SESSION_DAYS = Number(process.env.FOLIO_SESSION_DAYS || 14);
export const SESSION_TTL_DAYS =
  Number.isFinite(RAW_SESSION_DAYS) && RAW_SESSION_DAYS >= 1 && RAW_SESSION_DAYS <= 365
    ? Math.floor(RAW_SESSION_DAYS)
    : 14;
const SESSION_TTL_MS = SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;

function hashSessionToken(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

const ROLE_RANK: Record<EffectiveDocRole, number> = {
  none: 0,
  viewer: 1,
  commenter: 2,
  editor: 3,
  admin: 4
};

export function hashSecret(secret: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(secret, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export function verifySecret(secret: string, storedHash?: string | null): boolean {
  if (!storedHash || !storedHash.startsWith("scrypt$")) {
    return false;
  }
  const parts = storedHash.split("$");
  if (parts.length !== 3) {
    return false;
  }
  const [, salt, expectedHex] = parts;
  const actualBuf = crypto.scryptSync(secret, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

interface UserAuthRow {
  user_id: string;
  password_hash: string;
  must_change_password: number;
  updated_at: string;
}

interface SessionRow {
  token: string;
  user_id: string;
  expires_at: string;
}

export class AuthDatabase {
  private readonly db: DatabaseSync;

  constructor(workspaceDir: string) {
    const dbPath = path.join(path.resolve(workspaceDir), "folio.db");
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS user_auth (
        user_id TEXT PRIMARY KEY,
        password_hash TEXT NOT NULL,
        must_change_password INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS share_index (
        token TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS auth_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS search_index (
        doc_id TEXT PRIMARY KEY,
        doc_number TEXT NOT NULL,
        space_owner_id TEXT NOT NULL,
        title TEXT NOT NULL,
        tags TEXT NOT NULL,
        body_text TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
        doc_id UNINDEXED,
        doc_number,
        title,
        tags,
        body_text,
        tokenize='unicode61'
      );
      CREATE TABLE IF NOT EXISTS user_doc_lists (
        user_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        doc_id TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, kind, doc_id)
      );
      CREATE TABLE IF NOT EXISTS permission_requests (
        id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL,
        doc_number INTEGER NOT NULL,
        space_owner_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        requester_id TEXT NOT NULL,
        requester_name TEXT NOT NULL,
        requested_role TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        resolved_by TEXT,
        resolved_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_share_doc ON share_index(doc_id);
      CREATE INDEX IF NOT EXISTS idx_search_space ON search_index(space_owner_id);
      CREATE INDEX IF NOT EXISTS idx_user_doc_lists_lookup ON user_doc_lists(user_id, kind, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_perm_req_doc_status ON permission_requests(doc_id, status);
      CREATE INDEX IF NOT EXISTS idx_perm_req_status_created ON permission_requests(status, created_at DESC);
    `);
    this.pruneExpiredSessions();
  }

  ensureInviteCode(defaultCode = process.env.FOLIO_INVITE_CODE || "FOLIO-TEAM"): string {
    const existing = this.db
      .prepare("SELECT value FROM auth_settings WHERE key = 'invite_code'")
      .get() as { value: string } | undefined;
    if (existing?.value) {
      return existing.value;
    }
    const now = new Date().toISOString();
    this.db
      .prepare("INSERT OR REPLACE INTO auth_settings (key, value, updated_at) VALUES ('invite_code', ?, ?)")
      .run(defaultCode, now);
    return defaultCode;
  }

  getInviteCode(): string {
    return this.ensureInviteCode();
  }

  setInviteCode(nextCode: string): string {
    const cleaned = nextCode.trim();
    if (cleaned.length < 4 || cleaned.length > 64) {
      throw new Error("团队邀请码长度需在 4-64 位之间");
    }
    const now = new Date().toISOString();
    this.db
      .prepare("INSERT OR REPLACE INTO auth_settings (key, value, updated_at) VALUES ('invite_code', ?, ?)")
      .run(cleaned, now);
    return cleaned;
  }

  verifyInviteCode(inputCode: string): boolean {
    const expected = this.getInviteCode();
    const actual = inputCode.trim();
    if (!expected || !actual) return false;
    const a = Buffer.from(actual, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  ensureUserCredentials(users: UserProfile[], defaultPassword = process.env.FOLIO_DEFAULT_PASSWORD || "1"): void {
    const now = new Date().toISOString();
    const checkStmt = this.db.prepare("SELECT user_id FROM user_auth WHERE user_id = ?");
    const insertStmt = this.db.prepare(
      "INSERT INTO user_auth (user_id, password_hash, must_change_password, updated_at) VALUES (?, ?, ?, ?)"
    );
    for (const user of users) {
      const existing = checkStmt.get(user.id) as { user_id: string } | undefined;
      if (!existing) {
        insertStmt.run(user.id, hashSecret(defaultPassword), 1, now);
      }
    }
  }

  setUserPassword(userId: string, newPassword: string, mustChange = false): void {
    const now = new Date().toISOString();
    const existing = this.db.prepare("SELECT user_id FROM user_auth WHERE user_id = ?").get(userId);
    if (existing) {
      this.db
        .prepare("UPDATE user_auth SET password_hash = ?, must_change_password = ?, updated_at = ? WHERE user_id = ?")
        .run(hashSecret(newPassword), mustChange ? 1 : 0, now, userId);
    } else {
      this.db
        .prepare("INSERT INTO user_auth (user_id, password_hash, must_change_password, updated_at) VALUES (?, ?, ?, ?)")
        .run(userId, hashSecret(newPassword), mustChange ? 1 : 0, now);
    }
  }

  verifyUserPassword(userId: string, password: string): { ok: boolean; mustChangePassword: boolean } {
    const row = this.db
      .prepare("SELECT user_id, password_hash, must_change_password, updated_at FROM user_auth WHERE user_id = ?")
      .get(userId) as UserAuthRow | undefined;
    if (!row) {
      return { ok: false, mustChangePassword: false };
    }
    return {
      ok: verifySecret(password, row.password_hash),
      mustChangePassword: row.must_change_password === 1
    };
  }

  getMustChangePassword(userId: string): boolean {
    const row = this.db
      .prepare("SELECT must_change_password FROM user_auth WHERE user_id = ?")
      .get(userId) as { must_change_password: number } | undefined;
    return row ? row.must_change_password === 1 : false;
  }

  createSession(userId: string): { token: string; expiresAt: string } {
    const token = crypto.randomBytes(32).toString("base64url");
    const tokenDigest = hashSessionToken(token);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
    this.db
      .prepare("INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
      .run(tokenDigest, userId, now.toISOString(), expiresAt);
    return { token, expiresAt };
  }

  getSessionUserId(token?: string | null): string | null {
    if (!token) {
      return null;
    }
    const tokenDigest = hashSessionToken(token);
    const row = this.db
      .prepare("SELECT token, user_id, expires_at FROM sessions WHERE token = ?")
      .get(tokenDigest) as SessionRow | undefined;
    if (!row) {
      return null;
    }
    if (Date.parse(row.expires_at) <= Date.now()) {
      this.db.prepare("DELETE FROM sessions WHERE token = ?").run(tokenDigest);
      return null;
    }
    return row.user_id;
  }

  deleteSession(token?: string | null): void {
    if (!token) return;
    this.db.prepare("DELETE FROM sessions WHERE token = ?").run(hashSessionToken(token));
  }

  deleteUserSessions(userId: string): void {
    this.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  }

  pruneExpiredSessions(): number {
    const info = this.db
      .prepare("DELETE FROM sessions WHERE expires_at <= ?")
      .run(new Date().toISOString());
    return Number(info.changes ?? 0);
  }

  upsertSearchDoc(entry: {
    docId: string;
    docNumber: number;
    spaceOwnerId: string;
    title: string;
    tags: string[];
    bodyText: string;
    updatedAt: string;
  }): void {
    const tagsStr = entry.tags.join(" ");
    this.db
      .prepare(
        `INSERT OR REPLACE INTO search_index
         (doc_id, doc_number, space_owner_id, title, tags, body_text, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.docId,
        String(entry.docNumber),
        entry.spaceOwnerId,
        entry.title,
        tagsStr,
        entry.bodyText,
        entry.updatedAt
      );
    this.db.prepare("DELETE FROM search_fts WHERE doc_id = ?").run(entry.docId);
    this.db
      .prepare(
        "INSERT INTO search_fts (doc_id, doc_number, title, tags, body_text) VALUES (?, ?, ?, ?, ?)"
      )
      .run(entry.docId, String(entry.docNumber), entry.title, tagsStr, entry.bodyText);
  }

  removeSearchDoc(docId: string): void {
    this.db.prepare("DELETE FROM search_index WHERE doc_id = ?").run(docId);
    this.db.prepare("DELETE FROM search_fts WHERE doc_id = ?").run(docId);
  }

  querySearchDocs(
    rawQuery: string,
    spaceOwnerId?: string,
    limit = 60
  ): Array<{
    doc_id: string;
    doc_number: string;
    space_owner_id: string;
    title: string;
    body_text: string;
    updated_at: string;
  }> {
    const query = rawQuery.trim();
    const cleanedNum = query.replace(/^#/, "");
    if (!query) {
      if (spaceOwnerId) {
        return this.db
          .prepare(
            "SELECT doc_id, doc_number, space_owner_id, title, body_text, updated_at FROM search_index WHERE space_owner_id = ? ORDER BY updated_at DESC LIMIT ?"
          )
          .all(spaceOwnerId, limit) as Array<{
          doc_id: string;
          doc_number: string;
          space_owner_id: string;
          title: string;
          body_text: string;
          updated_at: string;
        }>;
      }
      return this.db
        .prepare(
          "SELECT doc_id, doc_number, space_owner_id, title, body_text, updated_at FROM search_index ORDER BY updated_at DESC LIMIT ?"
        )
        .all(limit) as Array<{
        doc_id: string;
        doc_number: string;
        space_owner_id: string;
        title: string;
        body_text: string;
        updated_at: string;
      }>;
    }

    const escapeLike = (val: string) => val.replace(/[\\%_]/g, (ch) => `\\${ch}`);
    const likePattern = `%${escapeLike(cleanedNum.toLowerCase())}%`;
    const rawLikePattern = `%${escapeLike(query.toLowerCase())}%`;
    // 包含 % / _ 等特殊字面符号时直接走转义后的精确子串检索，避免 FTS5 分词忽略符号导致把 "100%" 当成 "100" 误匹配 docNumber=1001
    const hasLiteralSpecial = /[%_]/.test(query);
    const tokens = hasLiteralSpecial
      ? []
      : query
          .replace(/["'*():^]/g, " ")
          .split(/\s+/)
          .filter(Boolean);
    const ftsQuery = tokens.map((tok) => `"${tok}"*`).join(" AND ");

    const merged = new Map<
      string,
      {
        doc_id: string;
        doc_number: string;
        space_owner_id: string;
        title: string;
        body_text: string;
        updated_at: string;
      }
    >();

    if (ftsQuery) {
      try {
        const ftsSql = spaceOwnerId
          ? `SELECT s.doc_id, s.doc_number, s.space_owner_id, s.title, s.body_text, s.updated_at
             FROM search_fts f
             JOIN search_index s ON s.doc_id = f.doc_id
             WHERE search_fts MATCH ? AND s.space_owner_id = ?
             ORDER BY bm25(search_fts) LIMIT ?`
          : `SELECT s.doc_id, s.doc_number, s.space_owner_id, s.title, s.body_text, s.updated_at
             FROM search_fts f
             JOIN search_index s ON s.doc_id = f.doc_id
             WHERE search_fts MATCH ?
             ORDER BY bm25(search_fts) LIMIT ?`;
        const ftsRows = (spaceOwnerId
          ? this.db.prepare(ftsSql).all(ftsQuery, spaceOwnerId, limit)
          : this.db.prepare(ftsSql).all(ftsQuery, limit)) as Array<{
          doc_id: string;
          doc_number: string;
          space_owner_id: string;
          title: string;
          body_text: string;
          updated_at: string;
        }>;
        for (const row of ftsRows) {
          merged.set(row.doc_id, row);
        }
      } catch {
        // Fallback to substring search below (handles CJK bigrams/substrings smoothly)
      }
    }

    if (merged.size < limit) {
      const subSql = spaceOwnerId
        ? `SELECT doc_id, doc_number, space_owner_id, title, body_text, updated_at
           FROM search_index
           WHERE space_owner_id = ?
             AND (doc_number LIKE ? ESCAPE '\\' OR lower(title) LIKE ? ESCAPE '\\' OR lower(tags) LIKE ? ESCAPE '\\' OR lower(body_text) LIKE ? ESCAPE '\\')
           ORDER BY updated_at DESC LIMIT ?`
        : `SELECT doc_id, doc_number, space_owner_id, title, body_text, updated_at
           FROM search_index
           WHERE doc_number LIKE ? ESCAPE '\\' OR lower(title) LIKE ? ESCAPE '\\' OR lower(tags) LIKE ? ESCAPE '\\' OR lower(body_text) LIKE ? ESCAPE '\\'
           ORDER BY updated_at DESC LIMIT ?`;
      const subRows = (spaceOwnerId
        ? this.db
            .prepare(subSql)
            .all(spaceOwnerId, likePattern, rawLikePattern, rawLikePattern, rawLikePattern, limit)
        : this.db
            .prepare(subSql)
            .all(likePattern, rawLikePattern, rawLikePattern, rawLikePattern, limit)) as Array<{
        doc_id: string;
        doc_number: string;
        space_owner_id: string;
        title: string;
        body_text: string;
        updated_at: string;
      }>;
      for (const row of subRows) {
        if (!merged.has(row.doc_id)) {
          merged.set(row.doc_id, row);
        }
      }
    }

    return Array.from(merged.values()).slice(0, limit);
  }

  getSearchDocCount(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS cnt FROM search_index").get() as { cnt: number };
    return row?.cnt ?? 0;
  }

  getDatabase(): DatabaseSync {
    return this.db;
  }

  walCheckpoint(): void {
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    } catch {
      // ignore checkpoint contention
    }
  }

  upsertShareIndex(docId: string, token?: string): void {
    this.db.prepare("DELETE FROM share_index WHERE doc_id = ?").run(docId);
    if (token) {
      this.db
        .prepare("INSERT INTO share_index (token, doc_id, updated_at) VALUES (?, ?, ?)")
        .run(token, docId, new Date().toISOString());
    }
  }

  resolveDocIdByShareToken(token: string): string | null {
    const row = this.db
      .prepare("SELECT doc_id FROM share_index WHERE token = ?")
      .get(token) as { doc_id: string } | undefined;
    return row?.doc_id ?? null;
  }

  listAllShareEntries(): Array<{ token: string; docId: string; updatedAt: string }> {
    const rows = this.db
      .prepare("SELECT token, doc_id, updated_at FROM share_index ORDER BY updated_at DESC")
      .all() as Array<{ token: string; doc_id: string; updated_at: string }>;
    return rows.map((row) => ({
      token: row.token,
      docId: row.doc_id,
      updatedAt: row.updated_at
    }));
  }

  listUserDocIds(userId: string, kind: "favorite" | "recent", limit = 20): Array<{ docId: string; updatedAt: string }> {
    const rows = this.db
      .prepare(
        "SELECT doc_id, updated_at FROM user_doc_lists WHERE user_id = ? AND kind = ? ORDER BY updated_at DESC LIMIT ?"
      )
      .all(userId, kind, limit) as Array<{ doc_id: string; updated_at: string }>;
    return rows.map((row) => ({ docId: row.doc_id, updatedAt: row.updated_at }));
  }

  upsertUserDocItem(userId: string, kind: "favorite" | "recent", docId: string, maxKeep = 30): void {
    const now = new Date().toISOString();
    this.db
      .prepare("INSERT OR REPLACE INTO user_doc_lists (user_id, kind, doc_id, updated_at) VALUES (?, ?, ?, ?)")
      .run(userId, kind, docId, now);
    if (kind === "recent") {
      this.db
        .prepare(
          `DELETE FROM user_doc_lists
           WHERE user_id = ? AND kind = 'recent' AND doc_id NOT IN (
             SELECT doc_id FROM user_doc_lists
             WHERE user_id = ? AND kind = 'recent'
             ORDER BY updated_at DESC LIMIT ?
           )`
        )
        .run(userId, userId, maxKeep);
    }
  }

  removeUserDocItem(userId: string, kind: "favorite" | "recent", docId: string): void {
    this.db
      .prepare("DELETE FROM user_doc_lists WHERE user_id = ? AND kind = ? AND doc_id = ?")
      .run(userId, kind, docId);
  }

  clearUserDocList(userId: string, kind: "favorite" | "recent"): void {
    this.db
      .prepare("DELETE FROM user_doc_lists WHERE user_id = ? AND kind = ?")
      .run(userId, kind);
  }

  purgeDocFromAllUserLists(docId: string): void {
    this.db.prepare("DELETE FROM user_doc_lists WHERE doc_id = ?").run(docId);
  }

  private mapPermissionRequestRow(row: {
    id: string;
    doc_id: string;
    doc_number: number;
    space_owner_id: string;
    owner_id: string;
    requester_id: string;
    requester_name: string;
    requested_role: string;
    reason: string;
    status: string;
    resolved_by?: string | null;
    resolved_at?: string | null;
    created_at: string;
  }): PermissionRequestItem {
    return {
      id: row.id,
      docId: row.doc_id,
      docNumber: Number(row.doc_number),
      spaceOwnerId: row.space_owner_id,
      ownerId: row.owner_id,
      requesterId: row.requester_id,
      requesterName: row.requester_name,
      requestedRole: (row.requested_role as PermissionRequestRole) || "viewer",
      reason: row.reason || "",
      status: (row.status as PermissionRequestItem["status"]) || "pending",
      resolvedBy: row.resolved_by ?? undefined,
      resolvedAt: row.resolved_at ?? undefined,
      createdAt: row.created_at
    };
  }

  upsertPermissionRequest(input: {
    docId: string;
    docNumber: number;
    spaceOwnerId: string;
    ownerId: string;
    requesterId: string;
    requesterName: string;
    requestedRole: PermissionRequestRole;
    reason?: string;
  }): PermissionRequestItem {
    const now = new Date().toISOString();
    const cleanedReason = (input.reason ?? "").trim().slice(0, 240);
    const existing = this.db
      .prepare(
        "SELECT * FROM permission_requests WHERE doc_id = ? AND requester_id = ? AND status = 'pending' LIMIT 1"
      )
      .get(input.docId, input.requesterId) as
      | {
          id: string;
          doc_id: string;
          doc_number: number;
          space_owner_id: string;
          owner_id: string;
          requester_id: string;
          requester_name: string;
          requested_role: string;
          reason: string;
          status: string;
          resolved_by?: string | null;
          resolved_at?: string | null;
          created_at: string;
        }
      | undefined;

    if (existing) {
      this.db
        .prepare(
          "UPDATE permission_requests SET requested_role = ?, reason = ?, requester_name = ?, created_at = ? WHERE id = ?"
        )
        .run(input.requestedRole, cleanedReason, input.requesterName, now, existing.id);
      return this.mapPermissionRequestRow({
        ...existing,
        requested_role: input.requestedRole,
        reason: cleanedReason,
        requester_name: input.requesterName,
        created_at: now
      });
    }

    const id = `preq_${crypto.randomBytes(8).toString("hex")}`;
    this.db
      .prepare(
        `INSERT INTO permission_requests
         (id, doc_id, doc_number, space_owner_id, owner_id, requester_id, requester_name, requested_role, reason, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
      )
      .run(
        id,
        input.docId,
        input.docNumber,
        input.spaceOwnerId,
        input.ownerId,
        input.requesterId,
        input.requesterName,
        input.requestedRole,
        cleanedReason,
        now
      );
    return {
      id,
      docId: input.docId,
      docNumber: input.docNumber,
      spaceOwnerId: input.spaceOwnerId,
      ownerId: input.ownerId,
      requesterId: input.requesterId,
      requesterName: input.requesterName,
      requestedRole: input.requestedRole,
      reason: cleanedReason,
      status: "pending",
      createdAt: now
    };
  }

  getMyPendingPermissionRequest(docId: string, requesterId: string): PermissionRequestItem | null {
    const row = this.db
      .prepare(
        "SELECT * FROM permission_requests WHERE doc_id = ? AND requester_id = ? AND status = 'pending' LIMIT 1"
      )
      .get(docId, requesterId) as Parameters<AuthDatabase["mapPermissionRequestRow"]>[0] | undefined;
    return row ? this.mapPermissionRequestRow(row) : null;
  }

  listPendingPermissionRequestsForDoc(docId: string): PermissionRequestItem[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM permission_requests WHERE doc_id = ? AND status = 'pending' ORDER BY created_at DESC"
      )
      .all(docId) as Array<Parameters<AuthDatabase["mapPermissionRequestRow"]>[0]>;
    return rows.map((row) => this.mapPermissionRequestRow(row));
  }

  listAllPendingPermissionRequests(limit = 50): PermissionRequestItem[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM permission_requests WHERE status = 'pending' ORDER BY created_at DESC LIMIT ?"
      )
      .all(limit) as Array<Parameters<AuthDatabase["mapPermissionRequestRow"]>[0]>;
    return rows.map((row) => this.mapPermissionRequestRow(row));
  }

  getPermissionRequestById(id: string): PermissionRequestItem | null {
    const row = this.db
      .prepare("SELECT * FROM permission_requests WHERE id = ?")
      .get(id) as Parameters<AuthDatabase["mapPermissionRequestRow"]>[0] | undefined;
    return row ? this.mapPermissionRequestRow(row) : null;
  }

  resolvePermissionRequest(
    id: string,
    status: "approved" | "rejected",
    resolvedBy: string
  ): PermissionRequestItem | null {
    const now = new Date().toISOString();
    this.db
      .prepare(
        "UPDATE permission_requests SET status = ?, resolved_by = ?, resolved_at = ? WHERE id = ?"
      )
      .run(status, resolvedBy, now, id);
    return this.getPermissionRequestById(id);
  }

  purgePermissionRequestsForDoc(docId: string): void {
    this.db.prepare("DELETE FROM permission_requests WHERE doc_id = ?").run(docId);
  }

  static resolveEffectiveRole(user: UserProfile | null, meta: DocumentMeta): EffectiveDocRole {
    if (!user) {
      return meta.visibility === "public" ? "viewer" : "none";
    }
    if (user.role === "admin") {
      return "admin";
    }
    if (meta.ownerId === user.id || meta.spaceOwnerId === user.id) {
      return "admin";
    }
    const aclHit = (meta.acl ?? []).find(
      (entry: DocumentAclEntry) => entry.principalId === user.id
    );
    if (aclHit) {
      return aclHit.role;
    }
    if (meta.visibility === "workspace") {
      return "editor";
    }
    if (meta.visibility === "workspace-read" || meta.visibility === "public") {
      return "viewer";
    }
    return "none";
  }

  static hasRole(actual: EffectiveDocRole, required: EffectiveDocRole): boolean {
    return ROLE_RANK[actual] >= ROLE_RANK[required];
  }
}
