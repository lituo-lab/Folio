import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync
} from "node:fs";
import path from "node:path";

export type ClientDiagKind =
  | "main-thread-freeze"
  | "main-thread-longtask"
  | "main-thread-recovered"
  | "client-error"
  | "server-error";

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
const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024;

let recentEvents: ClientDiagEntry[] = [];
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

let diagLogPath: string | null = null;
let diagRotatedPath: string | null = null;
let diagMaxBytes = DEFAULT_MAX_FILE_BYTES;

function clipStr(value: unknown, maxLen: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\r\n\t]+/g, " ").trim().slice(0, maxLen);
}

function clipNum(value: unknown, max: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(Math.round(n * 10) / 10, max);
}

function parseJsonlFile(filePath: string): ClientDiagEntry[] {
  if (!existsSync(filePath)) return [];
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed: ClientDiagEntry[] = [];
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const obj = JSON.parse(trimmed) as ClientDiagEntry;
        if (obj && typeof obj === "object" && typeof obj.receivedAt === "string") {
          parsed.push(obj);
        }
      } catch {
        // skip corrupted partial line
      }
    }
    return parsed;
  } catch {
    return [];
  }
}

export function initClientDiagStore(
  workspaceDir: string,
  options?: { maxFileBytes?: number }
): void {
  const logsDir = path.join(workspaceDir, "logs");
  mkdirSync(logsDir, { recursive: true });
  diagLogPath = path.join(logsDir, "client-diag.jsonl");
  diagRotatedPath = path.join(logsDir, "client-diag.jsonl.1");
  diagMaxBytes =
    typeof options?.maxFileBytes === "number" && options.maxFileBytes > 256
      ? options.maxFileBytes
      : DEFAULT_MAX_FILE_BYTES;

  const combined = [
    ...parseJsonlFile(diagRotatedPath),
    ...parseJsonlFile(diagLogPath)
  ];
  recentEvents = combined.slice(-MAX_STORED_EVENTS);
}

export function resetClientDiagMemoryForTest(): void {
  recentEvents = [];
  rateBuckets.clear();
  diagLogPath = null;
  diagRotatedPath = null;
  diagMaxBytes = DEFAULT_MAX_FILE_BYTES;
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
    rawKind === "client-error" ||
    rawKind === "server-error"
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
  if (!diagLogPath) return;
  try {
    const line = `${JSON.stringify(entry)}\n`;
    const lineBytes = Buffer.byteLength(line, "utf8");
    if (existsSync(diagLogPath)) {
      const size = statSync(diagLogPath).size;
      if (size + lineBytes > diagMaxBytes && diagRotatedPath) {
        renameSync(diagLogPath, diagRotatedPath);
      }
    }
    appendFileSync(diagLogPath, line, "utf8");
  } catch {
    // Do not let diagnostic disk I/O break request handling
  }
}

export function listRecentClientDiagEntries(): ClientDiagEntry[] {
  return [...recentEvents].reverse();
}
