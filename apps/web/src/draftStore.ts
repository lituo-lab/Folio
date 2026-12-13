import type { ProseMirrorNode } from "@folio/shared";

export interface LocalDocDraft {
  docId: string;
  userId?: string;
  title: string;
  content: ProseMirrorNode;
  baseRevision: number;
  savedAt: string;
  synced: boolean;
}

const DB_NAME = "folio_local_drafts";
const STORE_NAME = "drafts";
const DB_VERSION = 1;
const LS_PREFIX = "folio.draft.";

function makeStorageKey(docId: string, userId?: string): string {
  return userId ? `${userId}::${docId}` : docId;
}

function openDraftDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "docId" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveLocalDraft(draft: LocalDocDraft, userId?: string): Promise<void> {
  const effectiveUserId = userId ?? draft.userId;
  const key = makeStorageKey(draft.docId, effectiveUserId);
  const stored: LocalDocDraft & { docId: string; realDocId?: string } = {
    ...draft,
    userId: effectiveUserId,
    realDocId: draft.docId,
    docId: key
  };
  const db = await openDraftDb();
  if (db) {
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).put(stored);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return;
    } catch {
      db.close();
    }
  }
  try {
    window.localStorage.setItem(`${LS_PREFIX}${key}`, JSON.stringify(stored));
  } catch {
    // ignore quota errors
  }
}

function normalizeLoadedDraft(
  raw: (LocalDocDraft & { realDocId?: string }) | null,
  expectedDocId: string
): LocalDocDraft | null {
  if (!raw) return null;
  return {
    ...raw,
    docId: raw.realDocId || expectedDocId
  };
}

export async function loadLocalDraft(docId: string, userId?: string): Promise<LocalDocDraft | null> {
  const key = makeStorageKey(docId, userId);
  const db = await openDraftDb();
  if (db) {
    try {
      const result = await new Promise<(LocalDocDraft & { realDocId?: string }) | null>((resolve) => {
        const tx = db.transaction(STORE_NAME, "readonly");
        const req = tx.objectStore(STORE_NAME).get(key);
        req.onsuccess = () =>
          resolve((req.result as (LocalDocDraft & { realDocId?: string }) | undefined) ?? null);
        req.onerror = () => resolve(null);
      });
      db.close();
      if (result) return normalizeLoadedDraft(result, docId);
    } catch {
      db.close();
    }
  }
  try {
    const raw = window.localStorage.getItem(`${LS_PREFIX}${key}`);
    if (raw) {
      return normalizeLoadedDraft(JSON.parse(raw) as LocalDocDraft & { realDocId?: string }, docId);
    }
    // 清理旧版未带 userId 的遗留 key，避免升级后残留脏草稿
    if (userId) {
      const legacy = window.localStorage.getItem(`${LS_PREFIX}${docId}`);
      if (legacy) {
        window.localStorage.removeItem(`${LS_PREFIX}${docId}`);
      }
    }
    return null;
  } catch {
    return null;
  }
}

export async function removeLocalDraft(docId: string, userId?: string): Promise<void> {
  const key = makeStorageKey(docId, userId);
  const db = await openDraftDb();
  if (db) {
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).delete(key);
        if (userId) {
          tx.objectStore(STORE_NAME).delete(docId);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
      db.close();
    } catch {
      db.close();
    }
  }
  try {
    window.localStorage.removeItem(`${LS_PREFIX}${key}`);
    if (userId) {
      window.localStorage.removeItem(`${LS_PREFIX}${docId}`);
    }
  } catch {
    // ignore
  }
}
