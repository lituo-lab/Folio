import { useCallback, useEffect, useRef, useState } from "react";
import {
  isEffectivelyEmptyDoc,
  isSameDocContent,
  shouldDiscardLocalDraft,
  type DocumentRecord,
  type ProseMirrorNode,
  type UserProfile
} from "@folio/shared";
import { fetchTree, RevisionConflictApiError, saveDoc } from "../api";
import { setCachedDoc } from "../utils/docCache";
import { loadLocalDraft, removeLocalDraft, saveLocalDraft, type LocalDocDraft } from "../draftStore";
import type { FolioEditorHandle } from "../components/FolioEditor";
import type { SaveStatusKind } from "../components/TopBar";

export { isEffectivelyEmptyDoc, isSameDocContent, shouldDiscardLocalDraft };

interface UseDocumentSyncParams {
  activeDocIdRef: React.MutableRefObject<string | null>;
  activeDocTitleRef: React.MutableRefObject<string>;
  activeDocRevisionRef: React.MutableRefObject<number>;
  activeUserIdRef: React.MutableRefObject<string>;
  activeUserRef: React.MutableRefObject<UserProfile>;
  latestTitleRef: React.MutableRefObject<string>;
  latestContentRef: React.MutableRefObject<ProseMirrorNode | null>;
  editorHandleRef: React.RefObject<FolioEditorHandle | null>;
  collabActiveSyncedRef: React.MutableRefObject<boolean>;
  setActiveDoc: React.Dispatch<React.SetStateAction<DocumentRecord | null>>;
  setTreeItems: React.Dispatch<React.SetStateAction<import("@folio/shared").TreeItemSummary[]>>;
  setHistoryRefreshKey: React.Dispatch<React.SetStateAction<number>>;
  setErrorMessage: React.Dispatch<React.SetStateAction<string | null>>;
}

export function useDocumentSync(params: UseDocumentSyncParams) {
  const {
    activeDocIdRef,
    activeDocTitleRef,
    activeDocRevisionRef,
    activeUserIdRef,
    activeUserRef,
    latestTitleRef,
    latestContentRef,
    editorHandleRef,
    collabActiveSyncedRef,
    setActiveDoc,
    setTreeItems,
    setHistoryRefreshKey,
    setErrorMessage
  } = params;

  const [saveState, setSaveState] = useState<SaveStatusKind>("idle");
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [recoverableDraft, setRecoverableDraft] = useState<LocalDocDraft | null>(null);
  const [conflictState, setConflictState] = useState<{
    docId: string;
    baseRevision: number;
    currentRevision: number;
    latest: DocumentRecord | null;
  } | null>(null);
  const [saveFlash, setSaveFlash] = useState(false);

  const hasUnsavedChangesRef = useRef(false);
  const hasLocalDraftWrittenRef = useRef(false);
  const pendingTitleOnlyRef = useRef(false);
  const saveInFlightRef = useRef(false);
  const saveInFlightPromiseRef = useRef<Promise<boolean> | null>(null);
  const saveQueuedRef = useRef(false);
  const saveQueuedTitleOnlyRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const saveFlashTimerRef = useRef<number | null>(null);

  const triggerSaveFlash = useCallback(() => {
    if (saveFlashTimerRef.current !== null) {
      window.clearTimeout(saveFlashTimerRef.current);
    }
    setSaveFlash(true);
    saveFlashTimerRef.current = window.setTimeout(() => {
      saveFlashTimerRef.current = null;
      setSaveFlash(false);
    }, 1100);
  }, []);

  const persistDraftLocally = useCallback(
    (docId: string, content: ProseMirrorNode, synced = false) => {
      // 严禁把协同初始化阶段短暂产生的空白编辑器状态写入草稿，覆盖已有正文
      if (isEffectivelyEmptyDoc(content) && !isEffectivelyEmptyDoc(latestContentRef.current)) {
        return;
      }
      if (!synced) {
        hasLocalDraftWrittenRef.current = true;
      }
      const uid = activeUserRef.current?.id;
      void saveLocalDraft(
        {
          docId,
          userId: uid,
          title: latestTitleRef.current,
          content,
          baseRevision: activeDocRevisionRef.current,
          savedAt: new Date().toISOString(),
          synced
        },
        uid
      );
    },
    [activeDocRevisionRef, activeUserRef, latestContentRef, latestTitleRef]
  );

  const flushSave = useCallback(
    async (
      docId: string,
      options?: {
        snapshotMessage?: string;
        force?: boolean;
        titleOnly?: boolean;
        overrideContent?: ProseMirrorNode;
      }
    ): Promise<boolean> => {
      if (options?.overrideContent) {
        latestContentRef.current = options.overrideContent;
      } else if (activeDocIdRef.current === docId) {
        const freshJson = editorHandleRef.current?.getLatestJSON();
        if (freshJson) {
          latestContentRef.current = freshJson;
        }
      }
      // 入口立即快照当前文档的标题、正文与版本号，防止异步请求期间切换文档导致新内容串写进旧 docId
      const snapshotContent = options?.overrideContent ?? latestContentRef.current;
      const snapshotTitle = latestTitleRef.current;
      const snapshotRevision = activeDocRevisionRef.current;
      const snapshotAuthor = activeUserRef.current.displayName;
      const snapshotUserId = activeUserRef.current.id;
      if (!snapshotContent) {
        return false;
      }
      if (!navigator.onLine) {
        hasUnsavedChangesRef.current = true;
        persistDraftLocally(docId, snapshotContent, false);
        setSaveState("offline-draft");
        return false;
      }
      if (saveInFlightRef.current) {
        saveQueuedRef.current = true;
        saveQueuedTitleOnlyRef.current = Boolean(options?.titleOnly) && saveQueuedTitleOnlyRef.current;
        return saveInFlightPromiseRef.current ?? false;
      }
      saveInFlightRef.current = true;
      saveQueuedTitleOnlyRef.current = true;
      setSaveState("saving");
      const prevSavedTitle = activeDocIdRef.current === docId ? activeDocTitleRef.current : "";
      const sendingCollabTitleOnly =
        Boolean(options?.titleOnly) ||
        (collabActiveSyncedRef.current && !options?.force && !options?.snapshotMessage);

      const runPromise = (async (): Promise<boolean> => {
        try {
          const updated = await saveDoc(docId, {
            title: snapshotTitle,
            content: sendingCollabTitleOnly ? undefined : snapshotContent,
            authorName: snapshotAuthor,
            snapshotMessage: options?.snapshotMessage,
            baseRevision: sendingCollabTitleOnly ? undefined : snapshotRevision,
            force: options?.force
          });
          setCachedDoc(updated);
          if (activeDocIdRef.current === docId) {
            activeDocTitleRef.current = updated.meta.title;
            activeDocRevisionRef.current = updated.meta.revision ?? activeDocRevisionRef.current + 1;
            setActiveDoc((prev) =>
              prev ? { ...prev, meta: updated.meta, markdown: updated.markdown } : updated
            );
          }
          if (prevSavedTitle !== updated.meta.title) {
            const items = await fetchTree(activeUserIdRef.current);
            setTreeItems(items);
          }
          if (!saveQueuedRef.current && saveTimerRef.current === null) {
            hasUnsavedChangesRef.current = false;
            pendingTitleOnlyRef.current = false;
          }
          hasLocalDraftWrittenRef.current = false;
          setConflictState(null);
          setRecoverableDraft(null);
          void removeLocalDraft(docId, snapshotUserId);
          setSaveState("saved");
          setLastSavedAt(
            new Date(updated.meta.updatedAt).toLocaleTimeString("zh-CN", {
              hour: "2-digit",
              minute: "2-digit"
            })
          );
          setHistoryRefreshKey((prev) => prev + 1);
          setErrorMessage(null);
          return true;
        } catch (error) {
          hasUnsavedChangesRef.current = true;
          persistDraftLocally(docId, snapshotContent, false);
          if (error instanceof RevisionConflictApiError) {
            setSaveState("conflict");
            setConflictState({
              docId,
              baseRevision: error.baseRevision,
              currentRevision: error.currentRevision,
              latest: error.latest
            });
            setErrorMessage(error.message);
            return false;
          }
          setSaveState(navigator.onLine ? "error" : "offline-draft");
          setErrorMessage(error instanceof Error ? error.message : "保存失败");
          return false;
        } finally {
          saveInFlightRef.current = false;
          saveInFlightPromiseRef.current = null;
          if (saveQueuedRef.current) {
            const queuedTitleOnly = saveQueuedTitleOnlyRef.current;
            saveQueuedRef.current = false;
            saveQueuedTitleOnlyRef.current = true;
            if (activeDocIdRef.current === docId) {
              void flushSave(docId, { titleOnly: queuedTitleOnly });
            }
          }
        }
      })();

      saveInFlightPromiseRef.current = runPromise;
      return runPromise;
    },
    [
      activeDocIdRef,
      activeDocRevisionRef,
      activeDocTitleRef,
      activeUserIdRef,
      activeUserRef,
      collabActiveSyncedRef,
      editorHandleRef,
      latestContentRef,
      latestTitleRef,
      persistDraftLocally,
      setActiveDoc,
      setErrorMessage,
      setHistoryRefreshKey,
      setTreeItems
    ]
  );

  const scheduleSave = useCallback(
    (docId: string, options?: { titleOnly?: boolean; localOnly?: boolean }) => {
      const hadPendingTimer = saveTimerRef.current !== null;
      hasUnsavedChangesRef.current = true;
      if (options?.titleOnly) {
        if (!hadPendingTimer && !saveInFlightRef.current) {
          pendingTitleOnlyRef.current = true;
        }
      } else {
        pendingTitleOnlyRef.current = false;
      }

      // 仅在真正离线或协同尚未建连（localOnly）时写入本机草稿；正常在线防抖不提前写假草稿
      if (!navigator.onLine || options?.localOnly) {
        if (latestContentRef.current) {
          persistDraftLocally(docId, latestContentRef.current, false);
        }
        setSaveState(!navigator.onLine ? "offline-draft" : "local-draft");
        return;
      }
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      setSaveState("saving");
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        const titleOnly = pendingTitleOnlyRef.current;
        pendingTitleOnlyRef.current = false;
        void flushSave(docId, { titleOnly });
      }, 700);
    },
    [flushSave, latestContentRef, persistDraftLocally]
  );

  const clearPendingSaveTimerAndFlush = useCallback(async () => {
    if (saveTimerRef.current !== null && activeDocIdRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      const titleOnly = pendingTitleOnlyRef.current;
      pendingTitleOnlyRef.current = false;
      await flushSave(activeDocIdRef.current, { titleOnly });
    }
    let guard = 0;
    while (saveInFlightPromiseRef.current && guard < 3) {
      guard += 1;
      await saveInFlightPromiseRef.current;
    }
  }, [activeDocIdRef, flushSave]);

  const checkDraftAfterLoad = useCallback(async (record: DocumentRecord) => {
    const uid = activeUserRef.current?.id;
    const draft = await loadLocalDraft(record.meta.id, uid);
    if (draft && !draft.synced) {
      if (shouldDiscardLocalDraft(draft, { title: record.meta.title, content: record.content })) {
        void removeLocalDraft(record.meta.id, uid);
        hasLocalDraftWrittenRef.current = false;
        setRecoverableDraft(null);
      } else {
        setRecoverableDraft(draft);
      }
    } else if (draft) {
      void removeLocalDraft(record.meta.id, uid);
      hasLocalDraftWrittenRef.current = false;
    }
  }, [activeUserRef]);

  useEffect(() => {
    const flushOnHide = () => {
      if (
        document.visibilityState === "hidden" &&
        (saveTimerRef.current !== null || hasUnsavedChangesRef.current) &&
        activeDocIdRef.current
      ) {
        if (saveTimerRef.current !== null) {
          window.clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        const titleOnly = pendingTitleOnlyRef.current;
        pendingTitleOnlyRef.current = false;
        void flushSave(activeDocIdRef.current, { titleOnly });
      }
    };
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if ((saveTimerRef.current !== null || hasUnsavedChangesRef.current) && activeDocIdRef.current) {
        const docId = activeDocIdRef.current;
        if (saveTimerRef.current !== null) {
          window.clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        if (navigator.onLine && collabActiveSyncedRef.current) {
          // 协同已连通时正文已由 WebSocket 实时同步：仅对未落盘的标题改动发 keepalive 轻量请求，不往 IndexedDB 写假草稿
          const titleChanged =
            pendingTitleOnlyRef.current ||
            latestTitleRef.current !== activeDocTitleRef.current;
          pendingTitleOnlyRef.current = false;
          if (titleChanged) {
            void fetch(`/api/docs/${encodeURIComponent(docId)}`, {
              method: "PUT",
              credentials: "include",
              keepalive: true,
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                title: latestTitleRef.current,
                authorName: activeUserRef.current.displayName
              })
            });
          }
          return;
        }
        const freshJson = editorHandleRef.current?.getLatestJSON() ?? latestContentRef.current;
        if (freshJson) {
          persistDraftLocally(docId, freshJson, false);
          if (navigator.onLine) {
            void fetch(`/api/docs/${encodeURIComponent(docId)}`, {
              method: "PUT",
              credentials: "include",
              keepalive: true,
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                title: latestTitleRef.current,
                content: freshJson,
                baseRevision: activeDocRevisionRef.current,
                authorName: activeUserRef.current.displayName
              })
            });
          }
        }
        event.preventDefault();
        event.returnValue = "";
      }
    };
    document.addEventListener("visibilitychange", flushOnHide);
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      document.removeEventListener("visibilitychange", flushOnHide);
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [
    activeDocIdRef,
    activeDocRevisionRef,
    activeDocTitleRef,
    activeUserRef,
    collabActiveSyncedRef,
    editorHandleRef,
    flushSave,
    latestContentRef,
    latestTitleRef,
    persistDraftLocally
  ]);

  const loadScopedDraft = useCallback(
    (docId: string) => loadLocalDraft(docId, activeUserRef.current?.id),
    [activeUserRef]
  );
  const removeScopedDraft = useCallback(
    (docId: string) => {
      hasLocalDraftWrittenRef.current = false;
      return removeLocalDraft(docId, activeUserRef.current?.id);
    },
    [activeUserRef]
  );

  const hasPendingSaveTimer = useCallback(
    () => saveTimerRef.current !== null || saveInFlightRef.current,
    []
  );

  return {
    saveState,
    setSaveState,
    lastSavedAt,
    setLastSavedAt,
    recoverableDraft,
    setRecoverableDraft,
    conflictState,
    setConflictState,
    saveFlash,
    triggerSaveFlash,
    hasUnsavedChangesRef,
    hasLocalDraftWrittenRef,
    hasPendingSaveTimer,
    flushSave,
    scheduleSave,
    clearPendingSaveTimerAndFlush,
    checkDraftAfterLoad,
    loadLocalDraft: loadScopedDraft,
    removeLocalDraft: removeScopedDraft
  };
}
