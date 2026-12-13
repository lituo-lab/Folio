import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { DocumentShareConfig, EffectiveDocRole, UserProfile } from "@folio/shared";
import { AuthDatabase, SESSION_TTL_DAYS } from "./authDb.js";
import type { CollabHub } from "./collabHub.js";
import type { WorkspaceGitHistory } from "./gitHistory.js";
import type { WorkspaceStore } from "./workspaceStore.js";

export interface ServerHttpContext {
  store: WorkspaceStore;
  gitHistory: WorkspaceGitHistory;
  authDb: AuthDatabase;
  collabHub: CollabHub;
  cookieSecureFlag: string;
  checkRateLimit: (bucketKey: string, maxRequests: number, windowMs: number) => boolean;
  pruneRateLimits: () => void;
  matchesBackupToken: (headerVal: unknown) => boolean;
  signShareUnlockCookie: (token: string, passwordHash: string) => string;
  verifyShareUnlockCookie: (cookieVal: string | undefined, token: string, passwordHash: string) => boolean;
  parseCookies: (cookieHeader?: string) => Record<string, string>;
  extractBearerOrCookie: (request: FastifyRequest) => string | null;
  resolveDocId: (ref: string) => Promise<string | null>;
  resolveRequestUser: (request: FastifyRequest) => Promise<UserProfile | null>;
  setSessionCookie: (reply: FastifyReply, token: string) => void;
  clearSessionCookie: (reply: FastifyReply) => void;
  authorizeDoc: (
    request: FastifyRequest,
    reply: FastifyReply,
    docRef: string,
    requiredRole: EffectiveDocRole
  ) => Promise<{ docId: string; user: UserProfile; effectiveRole: EffectiveDocRole } | null>;
  isShareAuthorizedForDoc: (
    request: FastifyRequest,
    docId: string,
    shareCfg?: DocumentShareConfig
  ) => boolean;
}

export function createServerHttpContext(params: {
  store: WorkspaceStore;
  gitHistory: WorkspaceGitHistory;
  authDb: AuthDatabase;
  collabHub: CollabHub;
  activeBackupToken: string;
  cookieSecureFlag: string;
}): ServerHttpContext {
  const { store, gitHistory, authDb, collabHub, activeBackupToken, cookieSecureFlag } = params;
  const rateBuckets = new Map<string, number[]>();

  const checkRateLimit = (bucketKey: string, maxRequests: number, windowMs: number): boolean => {
    const now = Date.now();
    const cutoff = now - windowMs;
    const recent = (rateBuckets.get(bucketKey) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= maxRequests) {
      rateBuckets.set(bucketKey, recent);
      return false;
    }
    recent.push(now);
    rateBuckets.set(bucketKey, recent);
    return true;
  };

  const pruneRateLimits = (): void => {
    const cutoff = Date.now() - 5 * 60_000;
    for (const [key, list] of rateBuckets.entries()) {
      const fresh = list.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        rateBuckets.delete(key);
      } else {
        rateBuckets.set(key, fresh);
      }
    }
  };

  const matchesBackupToken = (headerVal: unknown): boolean => {
    if (typeof headerVal !== "string" || !headerVal) return false;
    const expected = Buffer.from(activeBackupToken, "utf8");
    const actual = Buffer.from(headerVal.trim(), "utf8");
    if (expected.length !== actual.length) return false;
    return timingSafeEqual(expected, actual);
  };

  const signShareUnlockCookie = (token: string, passwordHash: string): string =>
    createHmac("sha256", activeBackupToken)
      .update(`share:${token}:${passwordHash}`)
      .digest("hex");

  const verifyShareUnlockCookie = (
    cookieVal: string | undefined,
    token: string,
    passwordHash: string
  ): boolean => {
    if (!cookieVal) return false;
    const expected = Buffer.from(signShareUnlockCookie(token, passwordHash), "utf8");
    const actual = Buffer.from(cookieVal, "utf8");
    if (expected.length !== actual.length) return false;
    return timingSafeEqual(expected, actual);
  };

  const parseCookies = (cookieHeader?: string): Record<string, string> => {
    const out: Record<string, string> = {};
    if (!cookieHeader) return out;
    for (const part of cookieHeader.split(";")) {
      const idx = part.indexOf("=");
      if (idx <= 0) continue;
      const key = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      if (key) {
        try {
          out[key] = decodeURIComponent(val);
        } catch {
          out[key] = val;
        }
      }
    }
    return out;
  };

  const extractBearerOrCookie = (request: FastifyRequest): string | null => {
    const auth = request.headers.authorization;
    if (auth && auth.startsWith("Bearer ")) {
      return auth.slice(7).trim();
    }
    const cookies = parseCookies(request.headers.cookie);
    return cookies.folio_session ?? null;
  };

  const resolveDocId = async (ref: string): Promise<string | null> => store.resolveDocRef(ref);

  const resolveRequestUser = async (request: FastifyRequest): Promise<UserProfile | null> => {
    const token = extractBearerOrCookie(request);
    const userId = authDb.getSessionUserId(token);
    if (!userId) {
      return null;
    }
    const users = await store.listUsers();
    const found = users.find((item) => item.id === userId);
    if (!found || found.disabled || found.spaceType === "public") {
      return null;
    }
    return {
      ...found,
      mustChangePassword: authDb.getMustChangePassword(found.id)
    };
  };

  const setSessionCookie = (reply: FastifyReply, token: string): void => {
    reply.header(
      "Set-Cookie",
      `folio_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax${cookieSecureFlag}; Max-Age=${SESSION_TTL_DAYS * 24 * 3600}`
    );
  };

  const clearSessionCookie = (reply: FastifyReply): void => {
    reply.header(
      "Set-Cookie",
      `folio_session=; Path=/; HttpOnly; SameSite=Lax${cookieSecureFlag}; Max-Age=0`
    );
  };

  const authorizeDoc = async (
    request: FastifyRequest,
    reply: FastifyReply,
    docRef: string,
    requiredRole: EffectiveDocRole
  ): Promise<{ docId: string; user: UserProfile; effectiveRole: EffectiveDocRole } | null> => {
    const user = await resolveRequestUser(request);
    if (!user) {
      void reply.code(401).send({ error: "请先登录 Folio 账号" });
      return null;
    }
    const docId = await resolveDocId(docRef);
    if (!docId) {
      void reply.code(404).send({ error: "Document not found" });
      return null;
    }
    const meta = await store.readRawMeta(docId);
    if (!meta) {
      void reply.code(404).send({ error: "Document not found" });
      return null;
    }
    const effectiveRole = AuthDatabase.resolveEffectiveRole(user, meta);
    if (!AuthDatabase.hasRole(effectiveRole, requiredRole)) {
      void reply.code(403).send({ error: "没有权限执行此操作" });
      return null;
    }
    return { docId, user, effectiveRole };
  };

  const isShareAuthorizedForDoc = (
    request: FastifyRequest,
    docId: string,
    shareCfg?: DocumentShareConfig
  ): boolean => {
    if (!shareCfg?.enabled || !shareCfg.token) {
      return false;
    }
    if (shareCfg.expiresAt && Date.parse(shareCfg.expiresAt) <= Date.now()) {
      return false;
    }
    const q = request.query as Record<string, string | undefined>;
    const shareTokenHeader = request.headers["x-folio-share-token"];
    const token =
      q?.share ||
      (typeof shareTokenHeader === "string" ? shareTokenHeader : undefined) ||
      parseCookies(request.headers.cookie)[`folio_share_token_${docId}`];
    if (!token || token !== shareCfg.token) {
      return false;
    }
    if (shareCfg.passwordHash) {
      const unlockCookie = parseCookies(request.headers.cookie)[`folio_share_${shareCfg.token}`];
      return verifyShareUnlockCookie(unlockCookie, shareCfg.token, shareCfg.passwordHash);
    }
    return true;
  };

  return {
    store,
    gitHistory,
    authDb,
    collabHub,
    cookieSecureFlag,
    checkRateLimit,
    pruneRateLimits,
    matchesBackupToken,
    signShareUnlockCookie,
    verifyShareUnlockCookie,
    parseCookies,
    extractBearerOrCookie,
    resolveDocId,
    resolveRequestUser,
    setSessionCookie,
    clearSessionCookie,
    authorizeDoc,
    isShareAuthorizedForDoc
  };
}
