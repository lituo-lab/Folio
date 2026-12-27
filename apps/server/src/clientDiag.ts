export type ClientDiagKind =
  | "main-thread-freeze"
  | "main-thread-longtask"
  | "main-thread-recovered"
  | "client-error";

export interface ClientDiagEntry {
  receivedAt: string;
  userId: string;
  username: string;
  kind: ClientDiagKind | "unknown";
  hungMs: number;
  url: string;
  docId: string;
  mode: string;
  lastPhase: string;
  domNodes: number;
  heapUsedMB: number;
  trail: string[];
}

const MAX_STORED_EVENTS = 40;
const RATE_WINDOW_MS = 60_000;
const MAX_EVENTS_PER_WINDOW = 15;

const recentEvents: ClientDiagEntry[] = [];
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function clipStr(value: unknown, maxLen: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\r\n\t]+/g, " ").trim().slice(0, maxLen);
}

function clipNum(value: unknown, max: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(Math.round(n * 10) / 10, max);
}

export function checkClientDiagRateLimit(key: string, now = Date.now()): boolean {
  if (rateBuckets.size > 200) {
    for (const [k, bucket] of rateBuckets.entries()) {
      if (bucket.resetAt <= now) {
        rateBuckets.delete(k);
      }
    }
  }
  const existing = rateBuckets.get(key);
  if (!existing || existing.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return true;
  }
  if (existing.count >= MAX_EVENTS_PER_WINDOW) {
    return false;
  }
  existing.count += 1;
  return true;
}

export function sanitizeClientDiagPayload(
  raw: unknown,
  actor: { id: string; username: string }
): ClientDiagEntry {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const rawKind = clipStr(obj.kind, 40);
  const kind: ClientDiagEntry["kind"] =
    rawKind === "main-thread-freeze" ||
    rawKind === "main-thread-longtask" ||
    rawKind === "main-thread-recovered" ||
    rawKind === "client-error"
      ? rawKind
      : "unknown";

  const rawTrail = Array.isArray(obj.trail) ? obj.trail : [];
  const trail = rawTrail
    .slice(-45)
    .map((item) => clipStr(item, 180))
    .filter(Boolean);

  return {
    receivedAt: new Date().toISOString(),
    userId: actor.id,
    username: actor.username,
    kind,
    hungMs: clipNum(obj.hungMs, 3_600_000),
    url: clipStr(obj.url, 256),
    docId: clipStr(obj.docId, 80),
    mode: clipStr(obj.mode, 16),
    lastPhase: clipStr(obj.lastPhase, 120),
    domNodes: clipNum(obj.domNodes, 1_000_000),
    heapUsedMB: clipNum(obj.heapUsedMB, 16_384),
    trail
  };
}

export function recordClientDiagEntry(entry: ClientDiagEntry): void {
  recentEvents.push(entry);
  if (recentEvents.length > MAX_STORED_EVENTS) {
    recentEvents.splice(0, recentEvents.length - MAX_STORED_EVENTS);
  }
}

export function listRecentClientDiagEntries(): ClientDiagEntry[] {
  return [...recentEvents].reverse();
}
