import type { DocumentRecord } from "@folio/shared";
import { fetchDoc } from "../api";

const MAX_CACHE_ENTRIES = 12;
const docLru = new Map<string, DocumentRecord>();
const inflightPrefetch = new Map<string, Promise<DocumentRecord | null>>();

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

export function invalidateCachedDoc(docId: string): void {
  docLru.delete(docId);
}

export function clearDocCache(): void {
  docLru.clear();
  inflightPrefetch.clear();
}

export function prefetchDoc(docId: string): void {
  if (!docId || docLru.has(docId) || inflightPrefetch.has(docId)) return;
  const p = fetchDoc(docId)
    .then((record) => {
      setCachedDoc(record);
      return record;
    })
    .catch(() => null)
    .finally(() => {
      inflightPrefetch.delete(docId);
    });
  inflightPrefetch.set(docId, p);
}
