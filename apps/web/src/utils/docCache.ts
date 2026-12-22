import type { DocumentRecord } from "@folio/shared";
import { fetchDoc } from "../api";

const MAX_CACHE_ENTRIES = 12;
const PREFETCH_DEBOUNCE_MS = 120;

const docLru = new Map<string, DocumentRecord>();
const inflightPrefetch = new Map<string, Promise<DocumentRecord>>();
let cacheEpoch = 0;
let prefetchTimer: number | null = null;
let pendingPrefetchId: string | null = null;

export function getCachedDoc(docId: string): DocumentRecord | null {
  const hit = docLru.get(docId);
  if (!hit) return null;
  // Refresh LRU recency
  docLru.delete(docId);
  docLru.set(docId, hit);
  return hit;
}

export function setCachedDoc(record: DocumentRecord): void {
  const id = record.meta.id;
  if (docLru.has(id)) {
    docLru.delete(id);
  }
  docLru.set(id, record);
  if (docLru.size > MAX_CACHE_ENTRIES) {
    const oldestKey = docLru.keys().next().value;
    if (oldestKey) docLru.delete(oldestKey);
  }
}

export function cancelScheduledPrefetch(docId?: string): void {
  if (prefetchTimer === null) return;
  if (docId && pendingPrefetchId !== docId) return;
  window.clearTimeout(prefetchTimer);
  prefetchTimer = null;
  pendingPrefetchId = null;
}

export function invalidateCachedDoc(docId: string): void {
  docLru.delete(docId);
  inflightPrefetch.delete(docId);
  cancelScheduledPrefetch(docId);
}

export function clearDocCache(): void {
  cacheEpoch += 1;
  cancelScheduledPrefetch();
  docLru.clear();
  inflightPrefetch.clear();
}

function startDocFetch(docId: string): Promise<DocumentRecord> {
  const existing = inflightPrefetch.get(docId);
  if (existing) return existing;
  const epoch = cacheEpoch;
  const p = fetchDoc(docId).then((record) => {
    if (epoch === cacheEpoch) {
      setCachedDoc(record);
    }
    return record;
  });
  p.finally(() => {
    if (inflightPrefetch.get(docId) === p) {
      inflightPrefetch.delete(docId);
    }
  }).catch(() => {});
  inflightPrefetch.set(docId, p);
  return p;
}

export function prefetchDoc(docId: string): void {
  if (!docId || docLru.has(docId) || inflightPrefetch.has(docId)) return;
  startDocFetch(docId).catch(() => {});
}

export function schedulePrefetchDoc(docId: string): void {
  if (!docId || docLru.has(docId) || inflightPrefetch.has(docId)) return;
  cancelScheduledPrefetch();
  pendingPrefetchId = docId;
  prefetchTimer = window.setTimeout(() => {
    prefetchTimer = null;
    pendingPrefetchId = null;
    prefetchDoc(docId);
  }, PREFETCH_DEBOUNCE_MS);
}

export function awaitInflightOrFetchDoc(docId: string): Promise<DocumentRecord> {
  if (pendingPrefetchId === docId) {
    cancelScheduledPrefetch(docId);
  }
  return startDocFetch(docId);
}
