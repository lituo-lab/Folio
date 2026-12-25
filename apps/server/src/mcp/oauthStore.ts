import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const oauthSecret = () => randomBytes(32).toString("base64url");
const digest = (secret: string) => createHash("sha256").update(secret).digest("base64url");
const RAW_MCP_TOKEN_DAYS = Number(process.env.FOLIO_MCP_TOKEN_DAYS || 14);
export const MCP_TOKEN_TTL_DAYS =
  Number.isFinite(RAW_MCP_TOKEN_DAYS) && RAW_MCP_TOKEN_DAYS >= 1 && RAW_MCP_TOKEN_DAYS <= 365
    ? Math.floor(RAW_MCP_TOKEN_DAYS)
    : 14;
export const ACCESS_TTL = MCP_TOKEN_TTL_DAYS * 24 * 60 * 60;
const PENDING_CLIENT_TTL_MS = 2 * 60 * 60 * 1000;
const AUTHORIZED_CLIENT_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_PENDING_CLIENTS = 500;
const MAX_TOTAL_CLIENTS = 5000;
const CODE_TTL_MS = 120_000;

export interface Client {
  id: string;
  name: string;
  redirects: string[];
}

interface Grant {
  user_id: string;
  session_hash: string;
  client_id: string;
  redirect_uri: string;
  challenge: string;
  resource: string;
}

export class McpOAuthStore {
  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;

  constructor(dbOrRootDir: DatabaseSync | string) {
    this.ownsDb = typeof dbOrRootDir === "string";
    this.db = typeof dbOrRootDir === "string"
      ? new DatabaseSync(path.join(dbOrRootDir, "folio.db"))
      : dbOrRootDir;
    this.db.exec(`
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS mcp_clients (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, redirects TEXT NOT NULL, expires INTEGER NOT NULL,
        authorized INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS mcp_codes (
        hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, session_hash TEXT NOT NULL,
        client_id TEXT NOT NULL, redirect_uri TEXT NOT NULL, challenge TEXT NOT NULL,
        resource TEXT NOT NULL, expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS mcp_access (
        hash TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL,
        session_hash TEXT NOT NULL, client_id TEXT NOT NULL, resource TEXT NOT NULL,
        expires INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS mcp_access_user ON mcp_access(user_id);
      CREATE INDEX IF NOT EXISTS mcp_clients_expires ON mcp_clients(expires);
    `);
    const columns = this.db.prepare("PRAGMA table_info(mcp_clients)").all();
    if (!columns.some((column) => column.name === "authorized")) {
      this.migrateClientExpiry();
    }
  }

  private migrateClientExpiry() {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const now = Date.now();
      this.db.exec("ALTER TABLE mcp_clients ADD COLUMN authorized INTEGER NOT NULL DEFAULT 0");
      this.db.prepare(`
        UPDATE mcp_clients SET authorized = 1 WHERE EXISTS (
          SELECT 1 FROM mcp_access WHERE client_id = mcp_clients.id AND expires > ?
        )
      `).run(now);
      // Legacy registrations had a 90-day TTL from creation, even before any exchange.
      this.db.prepare(`
        UPDATE mcp_clients SET expires = MAX(expires - ?, COALESCE((
          SELECT MAX(expires) FROM mcp_codes WHERE client_id = mcp_clients.id AND expires > ?
        ), 0)) WHERE authorized = 0
      `).run(AUTHORIZED_CLIENT_TTL_MS - PENDING_CLIENT_TTL_MS, now);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  close() {
    if (this.ownsDb) {
      this.db.close();
    }
  }

  prune() {
    const now = Date.now();
    this.db.prepare("DELETE FROM mcp_clients WHERE expires <= ?").run(now);
    this.db.prepare("DELETE FROM mcp_codes WHERE expires <= ?").run(now);
    this.db.prepare("DELETE FROM mcp_access WHERE expires <= ? OR session_hash NOT IN (SELECT token FROM sessions)").run(now);
  }

  register(name: string, redirects: string[]): Client | null {
    const id = oauthSecret();
    const now = Date.now();
    this.db.prepare("DELETE FROM mcp_clients WHERE expires <= ?").run(now);
    const row = this.db.prepare(`
      INSERT INTO mcp_clients (id, name, redirects, expires)
      SELECT ?, ?, ?, ?
      WHERE (SELECT count(*) FROM mcp_clients WHERE authorized = 0 AND expires > ?) < ?
        AND (SELECT count(*) FROM mcp_clients WHERE expires > ?) < ?
      RETURNING id
    `).get(
      id,
      name,
      JSON.stringify(redirects),
      now + PENDING_CLIENT_TTL_MS,
      now,
      MAX_PENDING_CLIENTS,
      now,
      MAX_TOTAL_CLIENTS
    );
    return row ? { id, name, redirects } : null;
  }

  client(id: string): Client | null {
    const row = this.db.prepare("SELECT name, redirects FROM mcp_clients WHERE id = ? AND expires > ?")
      .get(id, Date.now()) as { name: string; redirects: string } | undefined;
    return row ? { id, name: row.name, redirects: JSON.parse(row.redirects) as string[] } : null;
  }

  issueCode(userId: string, session: string, clientId: string, redirect: string, challenge: string, resource: string) {
    const code = oauthSecret();
    // Browser sessions use a hex SHA-256 digest in AuthDatabase.
    const sessionHash = createHash("sha256").update(session).digest("hex");
    const expires = Date.now() + CODE_TTL_MS;
    this.db.prepare("INSERT INTO mcp_codes VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(digest(code), userId, sessionHash, clientId, redirect, challenge, resource, expires);
    this.db.prepare("UPDATE mcp_clients SET expires = MAX(expires, ?) WHERE id = ?").run(expires, clientId);
    return code;
  }

  exchange(code: string, client: string, redirect: string, verifier: string, resource: string): string | null {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const now = Date.now();
      const grant = this.db.prepare(`
        DELETE FROM mcp_codes WHERE hash = ? AND client_id = ? AND redirect_uri = ?
          AND challenge = ? AND resource = ? AND expires > ?
          AND EXISTS (SELECT 1 FROM sessions WHERE token = mcp_codes.session_hash AND expires_at > ?)
        RETURNING *
      `).get(digest(code), client, redirect, digest(verifier), resource, now, new Date(now).toISOString()) as Grant | undefined;
      if (!grant) {
        this.db.exec("ROLLBACK");
        return null;
      }
      const token = oauthSecret();
      this.db.prepare("INSERT INTO mcp_access VALUES (?, ?, ?, ?, ?, ?, ?)").run(
        digest(token), oauthSecret(), grant.user_id, grant.session_hash, grant.client_id, grant.resource,
        now + ACCESS_TTL * 1000
      );
      this.db.prepare("UPDATE mcp_clients SET authorized = 1, expires = ? WHERE id = ?")
        .run(now + AUTHORIZED_CLIENT_TTL_MS, client);
      this.db.exec("COMMIT");
      return token;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  userId(token: string, resource: string): string | undefined {
    const now = Date.now();
    const row = this.db.prepare(`
      SELECT mcp_access.user_id FROM mcp_access
      JOIN sessions ON sessions.token = mcp_access.session_hash AND sessions.user_id = mcp_access.user_id
      WHERE hash = ? AND resource = ? AND expires > ? AND sessions.expires_at > ?
    `).get(digest(token), resource, now, new Date(now).toISOString());
    return row?.user_id as string | undefined;
  }

  activeGrants(userId: string) {
    return this.db.prepare(`
      SELECT mcp_access.id, COALESCE(mcp_clients.name, 'MCP 客户端') AS name, mcp_access.expires FROM mcp_access
      LEFT JOIN mcp_clients ON mcp_clients.id = mcp_access.client_id
      JOIN sessions ON sessions.token = mcp_access.session_hash AND sessions.user_id = mcp_access.user_id
      WHERE mcp_access.user_id = ? AND mcp_access.expires > ? AND sessions.expires_at > ?
      ORDER BY mcp_access.expires DESC
    `).all(userId, Date.now(), new Date().toISOString()) as Array<{ id: string; name: string; expires: number }>;
  }

  revoke(userId: string, id: string) {
    this.db.prepare("DELETE FROM mcp_access WHERE user_id = ? AND id = ?").run(userId, id);
  }
}
