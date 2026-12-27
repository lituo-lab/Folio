import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Code2,
  History,
  Loader2,
  X
} from "lucide-react";
import type { Editor } from "@tiptap/react";
import {
  extractDocPreviewSnippet,
  isSameDocContent,
  serializeDocToMarkdown,
  shouldDiscardLocalDraft,
  type CommentThread,
  type DocumentRecord,
  type DocumentRevisionDetail,
  type ProseMirrorNode,
  type SpaceHomePayload,
  type TreeItemSummary,
  type UserProfile
} from "@folio/shared";
import {
  addMyFavorite,
  clearMyRecents,
  createComment,
  createDoc,
  deleteComment,
  deleteDoc,
  DocAccessDeniedError,
  duplicateDoc,
  fetchAuthMe,
  fetchComments,
  fetchDoc,
  fetchHealth,
  fetchMyDocLists,
  fetchSpaceHome,
  fetchUsers,
  fetchTree,
  logoutSession,
  moveDoc,
  recordMyRecent,
  removeMyFavorite,
  replyComment,
  restoreDocRevision,
  saveDoc,
  updateComment,
  updateSpaceHome
} from "./api";
import { AccessDeniedCard, type DeniedStateInfo } from "./components/AccessDeniedCard";
import { AccountModal } from "./components/AccountModal";
import { LoginScreen } from "./components/LoginScreen";
import { PublicShareView } from "./components/PublicShareView";
import { SharePermissionModal } from "./components/SharePermissionModal";
import { SharesModal } from "./components/SharesModal";
import { SidebarTree } from "./components/SidebarTree";
import { SpaceHomeView } from "./components/SpaceHomeView";
import { FolioEditor, type FolioEditorHandle, type OutlineItem } from "./components/FolioEditor";
import { EditorToolbar } from "./components/EditorToolbar";
import { TopBar } from "./components/TopBar";
import { useApprovals } from "./hooks/useApprovals";
import { isEffectivelyEmptyDoc, useDocumentSync } from "./hooks/useDocumentSync";
import { useOutlineObserver } from "./hooks/useOutlineObserver";
import { copyTextWithFallback } from "./utils/clipboard";
import {
  awaitInflightOrFetchDoc,
  clearDocCache,
  getCachedDoc,
  invalidateCachedDoc,
  setCachedDoc
} from "./utils/docCache";
import { formatRelativeUpdate } from "./utils/time";
import {
  countDescendantDocsById,
  findBreadcrumbPath,
  findFirstDocId,
  flattenTreeDocs
} from "./utils/tree";
import { ConfirmDialog, type ConfirmDialogOptions } from "./components/ConfirmDialog";
import { DocumentOutlineRail } from "./components/DocumentOutlineRail";
import { ImageLightbox, type LightboxImageItem } from "./components/ImageLightbox";
import { SearchModal, type FavoriteDocEntry } from "./components/SearchModal";
import { CommentsPanel, type PendingCommentDraft } from "./components/CommentsPanel";
import { recordFlightEvent, setFlightContext } from "./utils/flightRecorder";
import { HistoryPanel } from "./components/HistoryPanel";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { SnapshotPreviewModal } from "./components/SnapshotPreviewModal";
import { TrashModal } from "./components/TrashModal";
import type { CommentAnchorStatus } from "./editor/commentHighlights";
import { focusRightOfBlockAtPoint } from "./editor/blockDeleteGuard";
import { parseMarkdownFileToDocument } from "./editor/markdownImport";
function collectDocImages(node: ProseMirrorNode | null | undefined, out: LightboxImageItem[] = []): LightboxImageItem[] {
  if (!node) return out;
  if (node.type === "inlineImage" && node.attrs?.src) {
    out.push({
      src: String(node.attrs.src),
      alt: String(node.attrs.alt ?? "")
    });
  } else if (node.type === "drawioBlock" && node.attrs?.svgUrl) {
    out.push({
      src: String(node.attrs.svgUrl),
      alt: String(node.attrs.title ?? "架构图")
    });
  }
  for (const child of node.content ?? []) {
    collectDocImages(child, out);
  }
  return out;
}

export function App() {
  const shareRouteMatch = window.location.pathname.match(/^\/share\/([a-zA-Z0-9_-]+)$/);
  if (shareRouteMatch) {
    return <PublicShareView token={shareRouteMatch[1]} />;
  }
  return <FolioWorkspace />;
}

const CACHED_USER_KEY = "folio.cachedUser";

function readCachedUser(): UserProfile | null {
  try {
    const raw = window.localStorage.getItem(CACHED_USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UserProfile>;
    if (parsed?.id && parsed?.username && parsed?.displayName && parsed?.role) {
      return parsed as UserProfile;
    }
    return null;
  } catch {
    return null;
  }
}

function writeCachedUser(user: UserProfile | null): void {
  try {
    if (!user) {
      window.localStorage.removeItem(CACHED_USER_KEY);
      return;
    }
    window.localStorage.setItem(CACHED_USER_KEY, JSON.stringify(user));
  } catch {
    // ignore storage quota errors
  }
}

function FolioWorkspace() {
  const initialCachedUser = useMemo(() => readCachedUser(), []);
  const [authChecking, setAuthChecking] = useState(!initialCachedUser);
  const [loggedInUser, setLoggedInUser] = useState<UserProfile | null>(initialCachedUser);
  const [docLoading, setDocLoading] = useState(() => /^\/page\/[a-zA-Z0-9_-]+$/.test(window.location.pathname));
  const loadRequestIdRef = useRef(0);
  const [workspaceDir, setWorkspaceDir] = useState("");
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [activeUserId, setActiveUserId] = useState("admin");
  const [activeView, setActiveView] = useState<"home" | "doc" | "denied">("home");
  const [spaceHome, setSpaceHome] = useState<SpaceHomePayload | null>(null);
  const [deniedInfo, setDeniedInfo] = useState<DeniedStateInfo | null>(null);
  const [treeItems, setTreeItems] = useState<TreeItemSummary[]>([]);
  const [activeDoc, setActiveDoc] = useState<DocumentRecord | null>(null);
  const [docRevisionKey, setDocRevisionKey] = useState(0);
  const [titleDraft, setTitleDraft] = useState("");
  const [mode, setMode] = useState<"edit" | "read">(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("mode") === "edit" ? "edit" : "read";
  });
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const [leftSidebarOpen, setLeftSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState<number>(256);
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const [tocPinned, setTocPinned] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("folio.tocPinned") === "true";
    } catch {
      return false;
    }
  });
  const [rightRailOpen, setRightRailOpen] = useState(false);
  const [widePage, setWidePage] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("folio.widePage") !== "false";
    } catch {
      return true;
    }
  });
  const [activeEditor, setActiveEditor] = useState<Editor | null>(null);
  const [uploadingAsset, setUploadingAsset] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{
    fileName: string;
    percent: number;
    loadedLabel?: string;
    totalLabel?: string;
    onCancel?: () => void;
  } | null>(null);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [collabStatus, setCollabStatus] = useState<{
    connected: boolean;
    synced: boolean;
    peers: Array<{ clientId: number; name: string; color: string; isSelf: boolean }>;
  }>({ connected: false, synced: false, peers: [] });
  const [railTab, setRailTab] = useState<"comments" | "history">("comments");
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0);
  const [previewRevision, setPreviewRevision] = useState<DocumentRevisionDetail | null>(null);
  const [restoringRevision, setRestoringRevision] = useState(false);
  const [comments, setComments] = useState<CommentThread[]>([]);
  const [pendingComment, setPendingComment] = useState<PendingCommentDraft | null>(null);
  const [activeCommentId, setActiveCommentId] = useState<string | null>(null);
  const [commentAnchorStatuses, setCommentAnchorStatuses] = useState<
    Record<string, CommentAnchorStatus>
  >({});
  const pendingHashSlugRef = useRef<string | null>(
    window.location.hash ? window.location.hash.slice(1) : null
  );
  const pendingSearchJumpRef = useRef<string | null>(null);
  const [outline, setOutline] = useState<OutlineItem[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const showToast = useCallback((message: string, durationMs = 1400) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToastMessage(message);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToastMessage(null);
    }, durationMs);
  }, []);
  const [isOffline, setIsOffline] = useState(() => !navigator.onLine);
  const [searchOpen, setSearchOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [sharesOpen, setSharesOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogOptions | null>(null);
  const [lightboxState, setLightboxState] = useState<{
    images: LightboxImageItem[];
    index: number;
  } | null>(null);
  const [favoriteDocs, setFavoriteDocs] = useState<FavoriteDocEntry[]>([]);
  const [recentDocs, setRecentDocs] = useState<FavoriteDocEntry[]>([]);

  const loadUserScopedLists = useCallback((userId: string) => {
    void fetchMyDocLists()
      .then((res) => {
        setFavoriteDocs(res.favorites);
        setRecentDocs(res.recents ?? []);
      })
      .catch(() => {
        try {
          const rawFav = window.localStorage.getItem(`folio.favoriteDocs.${userId}`);
          setFavoriteDocs(rawFav ? (JSON.parse(rawFav) as FavoriteDocEntry[]) : []);
        } catch {
          setFavoriteDocs([]);
        }
        setRecentDocs([]);
      });
  }, []);

  const canAccessSpace = useCallback(
    (viewer: UserProfile, targetSpaceId: string, userList: UserProfile[]) => {
      if (targetSpaceId === "__shared__") return true;
      if (viewer.role === "admin" || targetSpaceId === viewer.id) return true;
      const target = userList.find((u) => u.id === targetSpaceId);
      if (!target) return false;
      if (target.spaceType === "public") return true;
      return (target.visibleDocCount ?? 0) > 0;
    },
    []
  );

  const latestTitleRef = useRef("");
  const latestContentRef = useRef<ProseMirrorNode | null>(null);
  const activeDocIdRef = useRef<string | null>(null);
  const activeDocTitleRef = useRef("");
  const activeDocRevisionRef = useRef<number>(1);
  const collabActiveSyncedRef = useRef(false);
  const lastSSaveTimeRef = useRef(0);
  const lastEscTimeRef = useRef(0);
  const activeUserIdRef = useRef("admin");
  const editorHandleRef = useRef<FolioEditorHandle | null>(null);
  const editorPaneRef = useRef<HTMLElement | null>(null);

  const {
    pendingApprovals,
    setPendingApprovals,
    refreshPendingApprovals,
    handleResolveApproval
  } = useApprovals({
    activeDocIdRef,
    activeUserIdRef,
    setActiveDoc,
    setTreeItems,
    setUsers,
    showToast
  });

  const allDocs = useMemo(() => flattenTreeDocs(treeItems), [treeItems]);
  const breadcrumbItems = useMemo(() => {
    if (!activeDoc) return [];
    return findBreadcrumbPath(treeItems, activeDoc.meta.id);
  }, [treeItems, activeDoc]);
  const activeSpaceUser = useMemo(
    () =>
      activeUserId === "__shared__"
        ? {
            id: "__shared__",
            username: "shared",
            displayName: "与我共享",
            role: "member" as const,
            color: "#467cf3",
            createdAt: ""
          }
        :
      users.find((item) => item.id === activeUserId) ?? {
        id: activeUserId,
        username: activeUserId,
        displayName: "管理员",
        role: "admin" as const,
        color: "#2563eb",
        createdAt: ""
      },
    [users, activeUserId]
  );
  const currentActor = loggedInUser ?? activeSpaceUser;
  const loggedInUserRef = useRef(loggedInUser);
  loggedInUserRef.current = loggedInUser;
  const activeUserRef = useRef(currentActor);
  activeUserRef.current = currentActor;
  activeUserIdRef.current = activeUserId;

  const { activeOutlineIndex, setActiveOutlineIndex } = useOutlineObserver(
    editorPaneRef,
    outline,
    activeDoc?.meta.id
  );

  const {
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
    loadLocalDraft,
    removeLocalDraft
  } = useDocumentSync({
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
  });

  const canEditActiveDoc = useMemo(() => {
    if (!activeDoc) {
      return false;
    }
    if (activeDoc.effectiveRole) {
      return activeDoc.effectiveRole === "admin" || activeDoc.effectiveRole === "editor";
    }
    if (currentActor.role === "admin") {
      return true;
    }
    if (activeDoc.meta.ownerId === currentActor.id || activeDoc.meta.spaceOwnerId === currentActor.id) {
      return true;
    }
    if (activeDoc.meta.visibility === "workspace") {
      return true;
    }
    const aclEntry = activeDoc.meta.acl.find((item) => item.principalId === currentActor.id);
    return aclEntry?.role === "admin" || aclEntry?.role === "editor";
  }, [activeDoc, currentActor]);

  const activeDocChildCount = useMemo(() => {
    if (!activeDoc) return 0;
    return countDescendantDocsById(treeItems, activeDoc.meta.id);
  }, [activeDoc, treeItems]);

  const canManageActiveDoc = useMemo(() => {
    if (!activeDoc) return false;
    if (activeDoc.effectiveRole === "admin") return true;
    return currentActor.role === "admin" || activeDoc.meta.ownerId === currentActor.id;
  }, [activeDoc, currentActor]);

  const canCommentActiveDoc = useMemo(() => {
    if (!activeDoc) return false;
    if (activeDoc.effectiveRole) {
      return (
        activeDoc.effectiveRole === "admin" ||
        activeDoc.effectiveRole === "editor" ||
        activeDoc.effectiveRole === "commenter"
      );
    }
    return canEditActiveDoc;
  }, [activeDoc, canEditActiveDoc]);

  useEffect(() => {
    if (((activeDoc && !canEditActiveDoc) || activeView === "denied") && mode === "edit") {
      setMode("read");
    }
  }, [activeDoc, activeView, canEditActiveDoc, mode]);

  useEffect(() => {
    setFlightContext({ docId: activeDoc?.meta.id ?? "", mode });
  }, [activeDoc?.meta.id, mode]);

  useEffect(() => {
    if (activeView === "home" && spaceHome) {
      const label =
        spaceHome.owner.spaceType === "public"
          ? spaceHome.owner.displayName
          : `${spaceHome.owner.displayName} 的空间`;
      document.title = `${label} - Folio`;
      return;
    }
    const cleanTitle = (titleDraft || activeDoc?.meta.title || "").trim();
    document.title = cleanTitle ? `${cleanTitle} - Folio` : "Folio — 团队知识库";
  }, [activeView, spaceHome, activeDoc?.meta.title, titleDraft]);

  useEffect(() => {
    const pane = editorPaneRef.current;
    if (!pane) return;
    const onScroll = () => {
      setShowScrollTop(pane.scrollTop > 360);
    };
    pane.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => pane.removeEventListener("scroll", onScroll);
  }, [activeDoc?.meta.id]);

  const downloadDocZipBundle = useCallback(
    async (docId: string, fallbackTitle: string, docNumber: number) => {
      try {
        if (activeDocIdRef.current === docId) {
          await clearPendingSaveTimerAndFlush();
        }
        const safeName = (fallbackTitle || `doc-${docNumber}`)
          .replace(/[\\/:*?"<>|]+/g, "_")
          .slice(0, 64);
        const res = await fetch(`/api/docs/${encodeURIComponent(docId)}/export-zip`, {
          credentials: "include"
        });
        if (!res.ok) {
          const errText = await res.text().catch(() => "");
          throw new Error(errText || `导出失败 (${res.status})`);
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = `${safeName}.zip`;
        anchor.click();
        URL.revokeObjectURL(url);
        showToast(`已导出 ${safeName}.zip（含文档与附件）`);
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : "导出压缩包失败");
      }
    },
    [clearPendingSaveTimerAndFlush, showToast]
  );

  const downloadDocMarkdownFile = useCallback(
    async (docId: string, fallbackTitle: string, docNumber: number) => {
      try {
        if (activeDocIdRef.current === docId) {
          await clearPendingSaveTimerAndFlush();
        }
        const safeName = (fallbackTitle || `doc-${docNumber}`)
          .replace(/[\\/:*?"<>|]+/g, "_")
          .slice(0, 64);
        const res = await fetch(`/api/docs/${encodeURIComponent(docId)}/export-md`, {
          credentials: "include"
        });
        if (!res.ok) {
          const errText = await res.text().catch(() => "");
          throw new Error(errText || `导出失败 (${res.status})`);
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = `${safeName}.md`;
        anchor.click();
        URL.revokeObjectURL(url);
        showToast(`已导出 ${safeName}.md`);
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : "导出 Markdown 失败");
      }
    },
    [clearPendingSaveTimerAndFlush, showToast]
  );

  const handleExportPureMarkdown = () => {
    if (!activeDoc) return;
    void downloadDocMarkdownFile(
      activeDoc.meta.id,
      titleDraft || activeDoc.meta.title,
      activeDoc.meta.docNumber
    );
  };

  const handleExportMarkdown = () => {
    if (!activeDoc) return;
    void downloadDocZipBundle(
      activeDoc.meta.id,
      titleDraft || activeDoc.meta.title,
      activeDoc.meta.docNumber
    );
  };

  const liveMarkdownPreview = useMemo(() => {
    if (!activeDoc) return "";
    const needsFullMarkdown = Boolean(previewRevision);
    if (!needsFullMarkdown) {
      return activeDoc.markdown || "";
    }
    const currentJson = editorHandleRef.current?.getLatestJSON() ?? latestContentRef.current ?? activeDoc.content;
    return serializeDocToMarkdown(titleDraft || activeDoc.meta.title, currentJson);
  }, [activeDoc, titleDraft, previewRevision]);

  const handleToggleFavorite = useCallback((doc: FavoriteDocEntry) => {
    const currentlyFav = favoriteDocs.some((item) => item.id === doc.id);
    setFavoriteDocs((prev) => {
      const exists = prev.some((item) => item.id === doc.id);
      return exists ? prev.filter((item) => item.id !== doc.id) : [doc, ...prev];
    });
    const op = currentlyFav ? removeMyFavorite(doc.id) : addMyFavorite(doc.id);
    void op
      .then((list) => setFavoriteDocs(list))
      .catch(() => {});
  }, [favoriteDocs]);

  const handleExportAnyDocMd = useCallback(
    async (docId: string, fallbackTitle: string, docNumber: number) => {
      const title =
        activeDoc && activeDoc.meta.id === docId
          ? titleDraft || activeDoc.meta.title
          : fallbackTitle;
      await downloadDocMarkdownFile(docId, title, docNumber);
    },
    [activeDoc, titleDraft, downloadDocMarkdownFile]
  );

  const handleExportAnyDocMarkdown = useCallback(
    async (docId: string, fallbackTitle: string, docNumber: number) => {
      const title =
        activeDoc && activeDoc.meta.id === docId
          ? titleDraft || activeDoc.meta.title
          : fallbackTitle;
      await downloadDocZipBundle(docId, title, docNumber);
    },
    [activeDoc, titleDraft, downloadDocZipBundle]
  );

  const handleOpenShareForDoc = useCallback(
    async (docId: string) => {
      if (activeDocIdRef.current !== docId) {
        await handleSelectDoc(docId);
      }
      setShareOpen(true);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hasUnsavedChangesRef, loadLocalDraft, removeLocalDraft, setLastSavedAt, setRecoverableDraft, setSaveState]
  );

  const handleOpenImagePreview = useCallback(
    (src: string, alt: string) => {
      const liveJson = editorHandleRef.current?.getLatestJSON() ?? latestContentRef.current;
      const list = collectDocImages(liveJson);
      const foundIdx = list.findIndex((item) => item.src === src);
      if (foundIdx >= 0) {
        setLightboxState({ images: list, index: foundIdx });
      } else {
        setLightboxState({ images: [{ src, alt }], index: 0 });
      }
    },
    []
  );

  useEffect(() => {
    if (!moreMenuOpen) return;
    const onDocMouseDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest(".topbar-more-anchor")) {
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocMouseDown);
    return () => document.removeEventListener("mousedown", onDocMouseDown);
  }, [moreMenuOpen]);

  const loadDocument = useCallback(
    async (
      docId: string,
      options?: { historyMode?: "push" | "replace"; preloadedRecord?: DocumentRecord; requestId?: number }
    ) => {
      const reqId = options?.requestId ?? ++loadRequestIdRef.current;
      const cachedRecord = options?.preloadedRecord ?? getCachedDoc(docId);
      recordFlightEvent("doc:load", { ref: docId, cached: Boolean(cachedRecord) });
      if (!cachedRecord) {
        setDocLoading(true);
      }
      try {
        setErrorMessage(null);
        setConflictState(null);
        setRecoverableDraft(null);
        setDeniedInfo(null);
        const applyRecord = async (
          record: DocumentRecord,
          applyOptions?: { deferDraftCheck?: boolean }
        ) => {
          setCachedDoc(record);
          recordFlightEvent("doc:apply", { docId: record.meta.id, num: record.meta.docNumber });
          activeDocIdRef.current = record.meta.id;
          activeDocTitleRef.current = record.meta.title;
          activeDocRevisionRef.current = record.meta.revision ?? 1;
          latestTitleRef.current = record.meta.title;
          latestContentRef.current = record.content;
          hasUnsavedChangesRef.current = false;
          hasLocalDraftWrittenRef.current = false;
          collabActiveSyncedRef.current = false;
          setActiveView("doc");
          setActiveDoc(record);
          setTitleDraft(record.meta.title);
          setComments(record.comments ?? []);
          setPendingComment(null);
          setSaveState("saved");
          setLastSavedAt(
            new Date(record.meta.updatedAt).toLocaleTimeString("zh-CN", {
              hour: "2-digit",
              minute: "2-digit"
            })
          );
          if (record.meta.docNumber) {
            const keepHash =
              pendingHashSlugRef.current && window.location.pathname === `/page/${record.meta.docNumber}`
                ? `#${pendingHashSlugRef.current}`
                : "";
            const modeSearch = window.location.search;
            const nextUrl = `/page/${record.meta.docNumber}${modeSearch}${keepHash}`;
            if (options?.historyMode === "push" && window.location.pathname !== `/page/${record.meta.docNumber}`) {
              window.history.pushState(null, "", nextUrl);
            } else {
              window.history.replaceState(null, "", nextUrl);
            }
          }
          if (!applyOptions?.deferDraftCheck) {
            await checkDraftAfterLoad(record);
          }
        };

        if (cachedRecord) {
          await applyRecord(cachedRecord, { deferDraftCheck: !options?.preloadedRecord });
          if (reqId !== loadRequestIdRef.current) return;
          setDocLoading(false);
          void recordMyRecent(cachedRecord.meta.id)
            .then(setRecentDocs)
            .catch((err) => console.warn("[Folio] recordMyRecent failed:", err));
          // Revalidate cached doc in background when not explicitly preloaded this turn;
          // wait for the authoritative server doc before checking local drafts to avoid false cache diffs.
          if (!options?.preloadedRecord) {
            void fetchDoc(docId)
              .then(async (fresh) => {
                setCachedDoc(fresh);
                if (activeDocIdRef.current !== fresh.meta.id || reqId !== loadRequestIdRef.current) {
                  return;
                }
                if (
                  !hasUnsavedChangesRef.current &&
                  (fresh.meta.revision !== cachedRecord.meta.revision ||
                    fresh.meta.updatedAt !== cachedRecord.meta.updatedAt)
                ) {
                  await applyRecord(fresh);
                } else {
                  await checkDraftAfterLoad(fresh);
                }
              })
              .catch((err) => {
                if (err instanceof DocAccessDeniedError) {
                  invalidateCachedDoc(docId);
                  activeDocIdRef.current = null;
                  setActiveDoc(null);
                  setActiveView("denied");
                  setDeniedInfo({
                    ref: docId,
                    message: err.message,
                    denied: err.denied
                  });
                } else if (
                  activeDocIdRef.current === cachedRecord.meta.id &&
                  reqId === loadRequestIdRef.current
                ) {
                  void checkDraftAfterLoad(cachedRecord);
                }
              });
          }
          return;
        }

        const record = await awaitInflightOrFetchDoc(docId);
        if (reqId !== loadRequestIdRef.current) return;
        await applyRecord(record);
        if (reqId !== loadRequestIdRef.current) return;
        void recordMyRecent(record.meta.id)
          .then(setRecentDocs)
          .catch((err) => console.warn("[Folio] recordMyRecent failed:", err));
      } catch (error) {
        if (reqId !== loadRequestIdRef.current) return;
        const msg = error instanceof Error ? error.message : "加载文档失败";
        const deniedPayload = error instanceof DocAccessDeniedError ? error.denied : null;
        if (
          deniedPayload ||
          msg.includes("权限") ||
          msg.includes("403") ||
          msg.includes("not found") ||
          msg.includes("不存在")
        ) {
          invalidateCachedDoc(docId);
          activeDocIdRef.current = null;
          setActiveDoc(null);
          setActiveView("denied");
          setDeniedInfo({ ref: docId, message: msg, denied: deniedPayload });
        } else {
          setErrorMessage(msg);
        }
      } finally {
        if (reqId === loadRequestIdRef.current) {
          setDocLoading(false);
        }
      }
    },
    [checkDraftAfterLoad, setConflictState, setLastSavedAt, setRecoverableDraft, setSaveState]
  );

  const openSpaceHome = useCallback(
    async (
      spaceId: string,
      options?: { historyMode?: "push" | "replace"; userList?: UserProfile[] }
    ) => {
      const reqId = ++loadRequestIdRef.current;
      recordFlightEvent("nav:spaceHome", { spaceId });
      setDocLoading(true);
      try {
        await clearPendingSaveTimerAndFlush();
        if (reqId !== loadRequestIdRef.current) return;
        setErrorMessage(null);
        setDeniedInfo(null);
        activeUserIdRef.current = spaceId;
        setActiveUserId(spaceId);
        if (loggedInUserRef.current) {
          window.localStorage.setItem(`folio.activeUserId.${loggedInUserRef.current.id}`, spaceId);
        }

        if (spaceId === "__shared__") {
          const items = await fetchTree("__shared__");
          if (reqId !== loadRequestIdRef.current) return;
          setTreeItems(items);
          setSpaceHome(null);
          const firstId = findFirstDocId(items);
          if (firstId) {
            await loadDocument(firstId, { historyMode: options?.historyMode ?? "replace", requestId: reqId });
          } else {
            activeDocIdRef.current = null;
            setActiveDoc(null);
            setTitleDraft("");
            setOutline([]);
            setActiveView("doc");
          }
          return;
        }

        const [items, homeResult] = await Promise.all([
          fetchTree(spaceId),
          fetchSpaceHome(spaceId).catch((err) => err as Error)
        ]);
        if (reqId !== loadRequestIdRef.current) return;
        setTreeItems(items);
        if (homeResult instanceof Error) {
          activeDocIdRef.current = null;
          setActiveDoc(null);
          setTitleDraft("");
          setOutline([]);
          setSpaceHome(null);
          setActiveView("denied");
          setDeniedInfo({ ref: `/space/${spaceId}`, message: homeResult.message });
          return;
        }
        activeDocIdRef.current = null;
        setActiveDoc(null);
        setTitleDraft("");
        setOutline([]);
        setSpaceHome(homeResult);
        setActiveView("home");
        const targetPath = `/space/${encodeURIComponent(homeResult.owner.username)}`;
        if (options?.historyMode === "push" && window.location.pathname !== targetPath) {
          window.history.pushState(null, "", targetPath);
        } else {
          window.history.replaceState(null, "", targetPath);
        }
      } finally {
        if (reqId === loadRequestIdRef.current) {
          setDocLoading(false);
        }
      }
    },
    [clearPendingSaveTimerAndFlush, loadDocument]
  );

  const refreshTree = useCallback(
    async (
      selectId?: string | null,
      ownerOverride?: string,
      preloadedRecord?: DocumentRecord
    ) => {
      const ownerId = ownerOverride ?? activeUserIdRef.current;
      const items = await fetchTree(ownerId);
      setTreeItems(items);
      const targetId = selectId ?? activeDocIdRef.current;
      if (targetId) {
        await loadDocument(targetId, { preloadedRecord });
      } else if (ownerId !== "__shared__") {
        const home = await fetchSpaceHome(ownerId).catch(() => null);
        if (home) {
          setSpaceHome(home);
          setActiveView("home");
          activeDocIdRef.current = null;
          setActiveDoc(null);
          setTitleDraft("");
          setOutline([]);
          return;
        }
        const fallbackId = findFirstDocId(items);
        if (fallbackId) {
          await loadDocument(fallbackId);
        } else {
          activeDocIdRef.current = null;
          setActiveDoc(null);
          setTitleDraft("");
          setOutline([]);
        }
      } else {
        const fallbackId = findFirstDocId(items);
        if (fallbackId) {
          await loadDocument(fallbackId);
        } else {
          activeDocIdRef.current = null;
          setActiveDoc(null);
          setTitleDraft("");
          setOutline([]);
        }
      }
    },
    [loadDocument]
  );

  const navigateByLocation = useCallback(
    async (
      me: UserProfile,
      userList: UserProfile[],
      prefetchedDoc?: { ref: string; result: DocumentRecord | Error }
    ) => {
      const pathname = window.location.pathname;
      const docMatch = pathname.match(/^\/page\/([a-zA-Z0-9_-]+)$/);
      if (docMatch) {
        const ref = docMatch[1];
        setDocLoading(true);
        try {
          let deepDoc: DocumentRecord;
          if (prefetchedDoc && prefetchedDoc.ref === ref) {
            if (prefetchedDoc.result instanceof Error) throw prefetchedDoc.result;
            deepDoc = prefetchedDoc.result;
          } else {
            deepDoc = await fetchDoc(ref);
          }
          const owner = deepDoc.meta.spaceOwnerId || me.id;
          activeUserIdRef.current = owner;
          setActiveUserId(owner);
          window.localStorage.setItem(`folio.activeUserId.${me.id}`, owner);
          // Immediately render document content while fetching sidebar tree in parallel
          await Promise.all([
            loadDocument(deepDoc.meta.id, { preloadedRecord: deepDoc }),
            fetchTree(owner).then(setTreeItems).catch(() => {})
          ]);
        } catch (err) {
          activeUserIdRef.current = me.id;
          setActiveUserId(me.id);
          const items = await fetchTree(me.id).catch(() => []);
          setTreeItems(items);
          activeDocIdRef.current = null;
          setActiveDoc(null);
          setActiveView("denied");
          setDeniedInfo({
            ref: `#${ref}`,
            message: err instanceof Error ? err.message : "文档不存在或无访问权限",
            denied: err instanceof DocAccessDeniedError ? err.denied : null
          });
          setDocLoading(false);
        }
        return;
      }

      const spaceMatch = pathname.match(/^\/space\/([a-zA-Z0-9_-]+)$/);
      if (spaceMatch) {
        const seg = spaceMatch[1].toLowerCase();
        const targetSpaceUser = userList.find(
          (u) => u.username.toLowerCase() === seg || u.id.toLowerCase() === seg
        );
        if (targetSpaceUser) {
          await openSpaceHome(targetSpaceUser.id, { historyMode: "replace", userList });
          return;
        }
      }

      const savedUserId = window.localStorage.getItem(`folio.activeUserId.${me.id}`);
      const initialUserId =
        savedUserId &&
        (savedUserId === "__shared__" || userList.some((u) => u.id === savedUserId)) &&
        canAccessSpace(me, savedUserId, userList)
          ? savedUserId
          : me.id;
      await openSpaceHome(initialUserId, { historyMode: "replace", userList });
    },
    [canAccessSpace, loadDocument, openSpaceHome]
  );

  useEffect(() => {
    const bootWorkspace = async () => {
      try {
        fetchHealth()
          .then((health) => setWorkspaceDir(health.workspaceDir))
          .catch(() => {});
        const docMatch = window.location.pathname.match(/^\/page\/([a-zA-Z0-9_-]+)$/);
        const docPromise = docMatch
          ? fetchDoc(docMatch[1]).catch((err: unknown) =>
              err instanceof Error ? err : new Error("加载文档失败")
            )
          : null;
        const usersPromise = fetchUsers().catch(() => null);
        const me = await fetchAuthMe();
        if (!me) {
          writeCachedUser(null);
          setLoggedInUser(null);
          setDocLoading(false);
          return;
        }
        writeCachedUser(me);
        setLoggedInUser(me);
        setAuthChecking(false);
        loadUserScopedLists(me.id);
        refreshPendingApprovals();
        if (me.mustChangePassword) {
          setAccountOpen(true);
        }
        const [resolvedUsers, prefetchedResult] = await Promise.all([
          usersPromise,
          docPromise ?? Promise.resolve(null)
        ]);
        const userList = resolvedUsers ?? (await fetchUsers());
        setUsers(userList);
        await navigateByLocation(
          me,
          userList,
          docMatch && prefetchedResult
            ? { ref: docMatch[1], result: prefetchedResult }
            : undefined
        );
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : "初始化失败");
        setDocLoading(false);
      } finally {
        setAuthChecking(false);
      }
    };
    void bootWorkspace();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const handlePopState = () => {
      if (!loggedInUser || users.length === 0) return;
      void navigateByLocation(loggedInUser, users);
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [loggedInUser, users, navigateByLocation]);

  useEffect(() => {
    const handleUnauthorized = () => {
      setLoggedInUser(null);
      setErrorMessage("登录状态已过期，请重新登录");
    };
    const handleOnline = () => {
      setIsOffline(false);
      if (hasUnsavedChangesRef.current && activeDocIdRef.current) {
        void flushSave(activeDocIdRef.current, { force: true });
      }
    };
    const handleOffline = () => {
      setIsOffline(true);
      collabActiveSyncedRef.current = false;
      if (hasUnsavedChangesRef.current) {
        setSaveState("offline-draft");
      }
    };
    window.addEventListener("folio:unauthorized", handleUnauthorized);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    window.addEventListener("focus", refreshPendingApprovals);
    return () => {
      window.removeEventListener("folio:unauthorized", handleUnauthorized);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("focus", refreshPendingApprovals);
    };
  }, [flushSave, hasUnsavedChangesRef, refreshPendingApprovals, setSaveState]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (activeDocIdRef.current) {
          const currentId = activeDocIdRef.current;
          const now = Date.now();
          if (now - lastSSaveTimeRef.current < 800) {
            lastSSaveTimeRef.current = 0;
            const stamp = new Date().toLocaleTimeString("zh-CN", { hour12: false });
            void flushSave(currentId, { snapshotMessage: `手动快照 ${stamp}` }).then((ok) => {
              if (ok) {
                triggerSaveFlash();
                showToast(`已创建快照（${stamp}）`);
              }
            });
          } else {
            lastSSaveTimeRef.current = now;
            void flushSave(currentId).then((ok) => {
              if (ok) {
                triggerSaveFlash();
                showToast("已保存", 1100);
              }
            });
          }
        }
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        editorHandleRef.current?.openInDocSearch();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen((prev) => !prev);
      } else if ((event.metaKey || event.ctrlKey) && event.key === "/") {
        event.preventDefault();
        setShortcutsOpen((prev) => !prev);
      } else if ((event.metaKey || event.ctrlKey) && event.key === "\\") {
        event.preventDefault();
        setLeftSidebarOpen((prev) => !prev);
      } else if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "e" &&
        !event.altKey &&
        !event.shiftKey &&
        canEditActiveDoc
      ) {
        event.preventDefault();
        if (mode === "read") {
          setMode("edit");
        }
      } else if (event.key === "Escape") {
        if (lightboxState) {
          lastEscTimeRef.current = 0;
          setLightboxState(null);
        } else if (moreMenuOpen) {
          lastEscTimeRef.current = 0;
          setMoreMenuOpen(false);
        } else if (previewRevision) {
          lastEscTimeRef.current = 0;
          setPreviewRevision(null);
        } else if (shortcutsOpen) {
          lastEscTimeRef.current = 0;
          setShortcutsOpen(false);
        } else if (accountOpen) {
          lastEscTimeRef.current = 0;
          setAccountOpen(false);
        } else if (shareOpen) {
          lastEscTimeRef.current = 0;
          setShareOpen(false);
        } else if (trashOpen) {
          lastEscTimeRef.current = 0;
          setTrashOpen(false);
        } else if (searchOpen) {
          lastEscTimeRef.current = 0;
          setSearchOpen(false);
        } else if (confirmDialog) {
          lastEscTimeRef.current = 0;
          setConfirmDialog(null);
        } else if (mode === "edit") {
          const now = Date.now();
          if (now - lastEscTimeRef.current < 500) {
            lastEscTimeRef.current = 0;
            if (activeDocIdRef.current && hasUnsavedChangesRef.current) {
              void flushSave(activeDocIdRef.current);
            }
            setMode("read");
          } else {
            lastEscTimeRef.current = now;
          }
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    lightboxState,
    moreMenuOpen,
    previewRevision,
    shortcutsOpen,
    accountOpen,
    shareOpen,
    trashOpen,
    searchOpen,
    confirmDialog,
    mode,
    canEditActiveDoc,
    flushSave,
    showToast,
    triggerSaveFlash
  ]);

  const handleSelectDoc = async (docId: string) => {
    if (window.innerWidth <= 900) {
      setLeftSidebarOpen(false);
    }
    if (docId === activeDocIdRef.current && activeView === "doc") {
      return;
    }
    recordFlightEvent("doc:select", { docId });
    const requestId = ++loadRequestIdRef.current;
    if (!getCachedDoc(docId)) {
      if (activeDocIdRef.current) {
        const freshJson = editorHandleRef.current?.getLatestJSON();
        if (freshJson) {
          latestContentRef.current = freshJson;
        }
      }
      setDocLoading(true);
    }
    try {
      await clearPendingSaveTimerAndFlush();
      if (requestId !== loadRequestIdRef.current) {
        return;
      }
      await loadDocument(docId, { historyMode: "push", requestId });
    } finally {
      if (requestId === loadRequestIdRef.current) {
        setDocLoading(false);
      }
    }
  };

  const handleRequestCreateDoc = async (parentId: string | null) => {
    try {
      const created = await createDoc({
        title: "未命名文档",
        parentId,
        spaceOwnerId: activeUserIdRef.current,
        ownerId: currentActor.id
      });
      setMode("edit");
      await refreshTree(created.meta.id, created.meta.spaceOwnerId || activeUserIdRef.current);
      void fetchUsers().then(setUsers).catch(() => {});
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "新建文档失败");
    }
  };

  const handleDuplicateDoc = async (docId: string) => {
    try {
      const duplicated = await duplicateDoc(docId, {
        spaceOwnerId: activeUserIdRef.current
      });
      showToast(`已创建副本：${duplicated.meta.title}`);
      await refreshTree(duplicated.meta.id, activeUserIdRef.current);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "复制文档副本失败");
    }
  };

  const handleImportMarkdownFile = async (file: File, parentId: string | null) => {
    try {
      const rawText = await file.text();
      const { title, content } = parseMarkdownFileToDocument(rawText, file.name);
      const created = await createDoc({
        title,
        parentId,
        spaceOwnerId: activeUserIdRef.current,
        ownerId: currentActor.id,
        content
      });
      setMode("read");
      showToast(`已导入：${created.meta.title}`);
      await refreshTree(created.meta.id, activeUserIdRef.current);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "导入 Markdown 失败");
    }
  };

  const handleRenameFromTree = async (docId: string, nextTitle: string) => {
    try {
      const updated = await saveDoc(docId, {
        title: nextTitle,
        authorName: activeUserRef.current.displayName
      });
      const items = await fetchTree(activeUserIdRef.current);
      setTreeItems(items);
      if (activeDocIdRef.current === docId) {
        latestTitleRef.current = updated.meta.title;
        setTitleDraft(updated.meta.title);
        setActiveDoc((prev) => (prev ? { ...prev, meta: updated.meta, markdown: updated.markdown } : updated));
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "重命名失败");
    }
  };

  const handleMoveToRoot = async (docId: string) => {
    const items = await moveDoc(docId, {
      parentId: null,
      spaceOwnerId: activeUserIdRef.current
    });
    setTreeItems(items);
  };

  const handleMoveDoc = async (
    docId: string,
    targetParentId: string | null,
    targetIndex?: number
  ) => {
    try {
      const items = await moveDoc(docId, {
        parentId: targetParentId,
        index: targetIndex,
        spaceOwnerId: activeUserIdRef.current
      });
      setTreeItems(items);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "移动文档失败");
    }
  };

  const handleSelectCommentFromBody = useCallback((threadId: string) => {
    setActiveCommentId(threadId);
    setRailTab("comments");
    setRightRailOpen(true);
    window.setTimeout(() => {
      document.getElementById(`folio-thread-${threadId}`)?.scrollIntoView({
        behavior: "smooth",
        block: "center"
      });
    }, 60);
  }, []);

  const handleDeleteDoc = (docId: string, title: string) => {
    setConfirmDialog({
      title: "移入回收站",
      description: `确认将「${title}」移入回收站吗？`,
      detail: "若包含子文档会一并移入回收站，可随时在左下角回收站中恢复或彻底删除。",
      confirmText: "移入回收站",
      tone: "danger",
      icon: "trash",
      onConfirm: async () => {
        try {
          const deletedIds = await deleteDoc(docId);
          for (const id of deletedIds) invalidateCachedDoc(id);
          const items = await fetchTree(activeUserIdRef.current);
          setTreeItems(items);
          showToast(`已移入回收站`);
          if (activeDocIdRef.current && deletedIds.includes(activeDocIdRef.current)) {
            const fallbackId = findFirstDocId(items);
            if (fallbackId) {
              await loadDocument(fallbackId);
            } else {
              activeDocIdRef.current = null;
              setActiveDoc(null);
            }
          }
        } catch (error) {
          setErrorMessage(error instanceof Error ? error.message : "删除文档失败");
        }
      }
    });
  };

  const handleSwitchUser = async (nextUserId: string) => {
    await openSpaceHome(nextUserId, { historyMode: "push" });
  };

  const handleOpenFromSearch = async (docId: string, searchQuery?: string) => {
    if (searchQuery && searchQuery.trim()) {
      pendingSearchJumpRef.current = searchQuery.trim();
    }
    if (docId === activeDocIdRef.current && activeView === "doc") {
      if (pendingSearchJumpRef.current) {
        editorHandleRef.current?.jumpToSearchText(pendingSearchJumpRef.current);
        pendingSearchJumpRef.current = null;
      }
      return;
    }
    const requestId = ++loadRequestIdRef.current;
    const cached = getCachedDoc(docId);
    if (!cached) {
      setDocLoading(true);
    }
    try {
      await clearPendingSaveTimerAndFlush();
      if (requestId !== loadRequestIdRef.current) return;
      const record = cached ?? (await awaitInflightOrFetchDoc(docId));
      if (requestId !== loadRequestIdRef.current) return;
      const owner = record.meta.spaceOwnerId || activeUserIdRef.current;
      if (owner !== activeUserIdRef.current) {
        if (loggedInUser) {
          window.localStorage.setItem(`folio.activeUserId.${loggedInUser.id}`, owner);
        }
        activeUserIdRef.current = owner;
        setActiveUserId(owner);
        void fetchTree(owner)
          .then((items) => {
            if (activeUserIdRef.current === owner) {
              setTreeItems(items);
            }
          })
          .catch(() => {});
      }
      await loadDocument(docId, {
        historyMode: "push",
        preloadedRecord: record,
        requestId
      });
    } catch (error) {
      if (requestId !== loadRequestIdRef.current) return;
      setActiveDoc(null);
      activeDocIdRef.current = null;
      setActiveView("denied");
      setDeniedInfo({
        ref: docId,
        message: error instanceof Error ? error.message : "文档不存在或无访问权限",
        denied: error instanceof DocAccessDeniedError ? error.denied : null
      });
    } finally {
      if (requestId === loadRequestIdRef.current) {
        setDocLoading(false);
      }
    }
  };

  useEffect(() => {
    if (!activeDoc || !activeEditor) return;
    const timer = window.setTimeout(() => {
      if (pendingSearchJumpRef.current) {
        const q = pendingSearchJumpRef.current;
        pendingSearchJumpRef.current = null;
        editorHandleRef.current?.jumpToSearchText(q);
        return;
      }
      if (pendingHashSlugRef.current) {
        const slug = pendingHashSlugRef.current;
        const ok = editorHandleRef.current?.scrollToHeadingSlug(slug);
        if (ok) {
          pendingHashSlugRef.current = null;
        }
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [activeDoc?.meta.id, activeEditor, outline.length]);

  useEffect(() => {
    const onHashChange = () => {
      const slug = window.location.hash.slice(1);
      if (slug) {
        editorHandleRef.current?.scrollToHeadingSlug(slug);
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const refreshComments = async (docId: string) => {
    const list = await fetchComments(docId);
    setComments(list);
  };

  const openCommentCount = comments.filter((item) => item.status === "open").length;

  const handleRestoreRevision = async (hash: string) => {
    if (!activeDoc) {
      return;
    }
    setRestoringRevision(true);
    try {
      const restored = await restoreDocRevision(
        activeDoc.meta.id,
        hash,
        currentActor.displayName
      );
      activeDocIdRef.current = restored.meta.id;
      activeDocTitleRef.current = restored.meta.title;
      latestTitleRef.current = restored.meta.title;
      latestContentRef.current = restored.content;
      setCachedDoc(restored);
      setActiveDoc(restored);
      setTitleDraft(restored.meta.title);
      setDocRevisionKey((prev) => prev + 1);
      setHistoryRefreshKey((prev) => prev + 1);
      setPreviewRevision(null);
      const items = await fetchTree(activeUserIdRef.current);
      setTreeItems(items);
      showToast("已恢复到选定快照");
    } finally {
      setRestoringRevision(false);
    }
  };

  const collabCurrentUser = useMemo(
    () => ({
      name: currentActor.displayName,
      color: currentActor.color
    }),
    [currentActor.displayName, currentActor.color]
  );

  const visiblePeers = useMemo(() => {
    if (collabStatus.peers.length > 0) {
      return collabStatus.peers;
    }
    return [
      {
        clientId: 0,
        name: currentActor.displayName,
        color: currentActor.color,
        isSelf: true
      }
    ];
  }, [collabStatus.peers, currentActor.displayName, currentActor.color]);

  const handleEditorReady = useCallback((editor: Editor | null) => {
    setActiveEditor(editor);
  }, []);

  const handleOutlineChange = useCallback((nextOutline: OutlineItem[]) => {
    setOutline(nextOutline);
  }, []);

  const handleCollabStatusChange = useCallback(
    (status: {
      connected: boolean;
      synced: boolean;
      peers: Array<{ clientId: number; name: string; color: string; isSelf: boolean }>;
      reason?: "init" | "status" | "initial-sync" | "reconnect-sync" | "awareness";
      preSyncMerged?: boolean;
    }) => {
      setCollabStatus({
        connected: status.connected,
        synced: status.synced,
        peers: status.peers
      });
      collabActiveSyncedRef.current = status.connected && status.synced;

      // 普通光标移动/心跳（awareness）仅更新在线协作者列表，绝不触发草稿比对或恢复弹窗
      if (status.reason === "awareness") {
        return;
      }
      recordFlightEvent("collab:status", {
        reason: status.reason ?? "status",
        connected: status.connected,
        synced: status.synced
      });

      if (status.connected && status.synced) {
        if (status.reason === "initial-sync") {
          // 首次握手同步完成：仅当本机临时草稿已被当前协同正文覆盖（或已标为已同步）时清理，避免误删历史未恢复的离线草稿
          if ((status.preSyncMerged || hasLocalDraftWrittenRef.current) && activeDocIdRef.current) {
            const targetDocId = activeDocIdRef.current;
            void loadLocalDraft(targetDocId).then((draft) => {
              if (!draft || draft.synced) {
                void removeLocalDraft(targetDocId);
                if (activeDocIdRef.current === targetDocId) {
                  setRecoverableDraft(null);
                }
                return;
              }
              const live = editorHandleRef.current?.getLatestJSON() ?? latestContentRef.current;
              if (
                live &&
                shouldDiscardLocalDraft(draft, {
                  title: latestTitleRef.current,
                  content: live
                })
              ) {
                void removeLocalDraft(targetDocId);
                if (activeDocIdRef.current === targetDocId) {
                  setRecoverableDraft(null);
                }
              } else if (activeDocIdRef.current === targetDocId) {
                setRecoverableDraft(draft);
              }
            });
            if (!hasPendingSaveTimer()) {
              hasUnsavedChangesRef.current = false;
            }
          }
          if (!hasPendingSaveTimer()) {
            setSaveState("saved");
          }
          setLastSavedAt(
            new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
          );
          return;
        }

        if (status.reason === "reconnect-sync") {
          if (hasLocalDraftWrittenRef.current && activeDocIdRef.current) {
            // 仅在确实经历过断线且写入了本机草稿时，重连成功后校对是否需要恢复
            const targetDocId = activeDocIdRef.current;
            void loadLocalDraft(targetDocId).then((draft) => {
              if (!draft || draft.synced || activeDocIdRef.current !== targetDocId) return;
              const live = editorHandleRef.current?.getLatestJSON() ?? latestContentRef.current;
              if (
                live &&
                shouldDiscardLocalDraft(draft, {
                  title: latestTitleRef.current,
                  content: live
                })
              ) {
                hasUnsavedChangesRef.current = false;
                void removeLocalDraft(draft.docId);
                setRecoverableDraft(null);
                setSaveState("saved");
                return;
              }
              setRecoverableDraft(draft);
            });
          } else if (!hasPendingSaveTimer()) {
            setSaveState("saved");
          }
          setLastSavedAt(
            new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
          );
          return;
        }

        if (!hasPendingSaveTimer()) {
          setSaveState("saved");
        }
        setLastSavedAt(
          new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
        );
      } else if (!status.connected && (hasUnsavedChangesRef.current || hasLocalDraftWrittenRef.current)) {
        setSaveState(navigator.onLine ? "local-draft" : "offline-draft");
      }
    },
    [
      hasLocalDraftWrittenRef,
      hasPendingSaveTimer,
      hasUnsavedChangesRef,
      loadLocalDraft,
      removeLocalDraft,
      setLastSavedAt,
      setRecoverableDraft,
      setSaveState
    ]
  );

  const handleRemoteTitleChange = useCallback((nextTitle: string) => {
    // 若本地刚修改了标题且仍在防抖/保存队列中，忽略协同首次同步回放的旧服务端标题，避免冲掉用户输入
    if (
      hasPendingSaveTimer() &&
      nextTitle === activeDocTitleRef.current &&
      latestTitleRef.current !== nextTitle
    ) {
      editorHandleRef.current?.setCollabTitle(latestTitleRef.current);
      return;
    }
    latestTitleRef.current = nextTitle;
    activeDocTitleRef.current = nextTitle;
    setTitleDraft(nextTitle);
    setActiveDoc((prev) =>
      prev ? { ...prev, meta: { ...prev.meta, title: nextTitle } } : prev
    );
    const targetDocId = activeDocIdRef.current;
    if (targetDocId) {
      const patchTreeTitle = (nodes: TreeItemSummary[]): TreeItemSummary[] =>
        nodes.map((node) => ({
          ...node,
          title: node.id === targetDocId ? nextTitle : node.title,
          children: patchTreeTitle(node.children)
        }));
      setTreeItems((prev) => patchTreeTitle(prev));
      setFavoriteDocs((prev) =>
        prev.map((item) => (item.id === targetDocId ? { ...item, title: nextTitle } : item))
      );
    }
  }, [hasPendingSaveTimer]);

  const handleRemoteCommentsUpdated = useCallback(() => {
    const targetDocId = activeDocIdRef.current;
    if (!targetDocId) return;
    void fetchComments(targetDocId)
      .then((next) => {
        if (activeDocIdRef.current === targetDocId) {
          setComments(next);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const docNumber = activeDoc?.meta.docNumber;
    if (!docNumber) return;
    const url = new URL(window.location.href);
    if (mode === "edit" && canEditActiveDoc) {
      url.searchParams.set("mode", "edit");
    } else {
      url.searchParams.delete("mode");
    }
    const nextUrl = `${url.pathname}${url.search}${url.hash}`;
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextUrl !== currentUrl) {
      window.history.replaceState(null, "", nextUrl);
    }
  }, [mode, canEditActiveDoc, activeDoc?.meta.docNumber]);

  const handleCollabRevoked = useCallback(
    (code: number, reason: string) => {
      collabActiveSyncedRef.current = false;
      setCollabStatus({ connected: false, synced: false, peers: [] });
      if (code === 4001) {
        setLoggedInUser(null);
        setErrorMessage("账号会话已失效，请重新登录");
        return;
      }
      if (code === 4009) {
        // 服务端发生历史版本恢复或强制重置：立刻重建编辑器并拉取最新权威版本，防止旧 Yjs 状态反写覆盖
        hasUnsavedChangesRef.current = false;
        if (activeDocIdRef.current) {
          void removeLocalDraft(activeDocIdRef.current);
          setDocRevisionKey((prev) => prev + 1);
          void loadDocument(activeDocIdRef.current);
        }
        showToast("文档已更新为其他协作者恢复的版本");
        return;
      }
      if (code === 4004) {
        hasUnsavedChangesRef.current = false;
        setMode("read");
        setErrorMessage("当前文档已被删除或移入回收站");
        void refreshTree(null, activeUserIdRef.current);
        return;
      }
      setMode("read");
      setErrorMessage(`协同编辑连接已断开（${reason || "权限已变更"}），已切换为只读浏览`);
      if (activeDocIdRef.current) {
        void loadDocument(activeDocIdRef.current);
      }
    },
    [hasUnsavedChangesRef, loadDocument, refreshTree, removeLocalDraft, showToast]
  );

  const handleRequestEditMode = useCallback(() => {
    setMode("edit");
  }, []);

  const handleFocusTitleFromStart = useCallback(() => {
    const input = titleInputRef.current;
    if (!input) return;
    input.focus();
    const len = input.value.length;
    input.setSelectionRange(len, len);
  }, []);

  const handleEditorNotice = useCallback(
    (message: string) => {
      showToast(message);
    },
    [showToast]
  );

  const handleEditorContentChange = useCallback(
    (
      nextContent: ProseMirrorNode,
      meta: { collabMode: boolean; collabSynced: boolean; isLocalEdit?: boolean }
    ) => {
      const targetDocId = activeDocIdRef.current;
      if (!targetDocId) return;
      latestContentRef.current = nextContent;
      if (meta.collabMode && meta.collabSynced && navigator.onLine) {
        if (!hasPendingSaveTimer()) {
          hasUnsavedChangesRef.current = false;
          setSaveState("saved");
        }
        setLastSavedAt(
          new Date().toLocaleTimeString("zh-CN", {
            hour: "2-digit",
            minute: "2-digit"
          })
        );
        if (meta.isLocalEdit) {
          const nowIso = new Date().toISOString();
          const actorId = activeUserRef.current.id;
          setActiveDoc((prev) =>
            prev && prev.meta.id === targetDocId
              ? {
                  ...prev,
                  meta: { ...prev.meta, updatedAt: nowIso, updatedBy: actorId }
                }
              : prev
          );
        }
        return;
      }
      scheduleSave(targetDocId, {
        localOnly: meta.collabMode && !meta.collabSynced
      });
    },
    [hasPendingSaveTimer, hasUnsavedChangesRef, scheduleSave, setLastSavedAt, setSaveState]
  );

  const handleNavigateDocFromEditor = useCallback(
    (targetId: string) => {
      const matched = allDocs.find((d) => d.id === targetId);
      const ref = matched?.docNumber ? String(matched.docNumber) : encodeURIComponent(targetId);
      window.open(`/page/${ref}`, "_blank", "noopener,noreferrer");
    },
    [allDocs]
  );

  const handleRequestCommentFromEditor = useCallback(
    (draft: PendingCommentDraft) => {
      if (!canCommentActiveDoc) return;
      setPendingComment(draft);
      setRailTab("comments");
      setRightRailOpen(true);
    },
    [canCommentActiveDoc]
  );

  const handleEditorError = useCallback((message: string) => {
    setErrorMessage(message);
  }, []);

  const openRailTab = (tab: "outline" | "comments" | "history") => {
    if (tab === "outline") {
      setTocPinned((prev) => {
        const next = !prev;
        try {
          window.localStorage.setItem("folio.tocPinned", String(next));
        } catch {
          // ignore
        }
        return next;
      });
      return;
    }
    if (rightRailOpen && railTab === tab) {
      setRightRailOpen(false);
      return;
    }
    setRailTab(tab);
    setRightRailOpen(true);
  };

  const handleToggleTocPinned = useCallback(() => {
    setTocPinned((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("folio.tocPinned", String(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const startSidebarResize = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = sidebarWidth;
    setResizingSidebar(true);
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    const onMouseMove = (moveEvent: MouseEvent) => {
      const nextWidth = Math.min(480, Math.max(200, Math.round(startWidth + (moveEvent.clientX - startX))));
      setSidebarWidth(nextWidth);
    };
    const onMouseUp = () => {
      setResizingSidebar(false);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  }, [sidebarWidth]);

  const handleLoggedIn = async (user: UserProfile) => {
    writeCachedUser(user);
    setLoggedInUser(user);
    loadUserScopedLists(user.id);
    refreshPendingApprovals();
    setAuthChecking(false);
    if (user.mustChangePassword) {
      setAccountOpen(true);
    }
    const userList = await fetchUsers();
    setUsers(userList);
    await navigateByLocation(user, userList);
  };

  const handleLogout = async () => {
    await clearPendingSaveTimerAndFlush();
    await logoutSession();
    clearDocCache();
    writeCachedUser(null);
    setAccountOpen(false);
    setShareOpen(false);
    setSharesOpen(false);
    setLoggedInUser(null);
    setActiveDoc(null);
    setSpaceHome(null);
    setTreeItems([]);
    setComments([]);
    setOutline([]);
    setFavoriteDocs([]);
    setRecentDocs([]);
    setPendingApprovals([]);
  };

  if (authChecking) {
    return (
      <div className="login-screen">
        <div className="boot-skeleton-card" aria-label="正在加载工作台">
          <div className="skeleton-line title" />
          <div className="skeleton-line" />
          <div className="skeleton-line short" />
        </div>
      </div>
    );
  }

  if (!loggedInUser) {
    return <LoginScreen onLoggedIn={(user) => void handleLoggedIn(user)} />;
  }

  return (
    <div
      className={`folio-shell ${leftSidebarOpen ? "" : "sidebar-collapsed"} ${resizingSidebar ? "is-resizing" : ""}`}
      style={{ ["--sidebar-width" as string]: `${sidebarWidth}px` }}
    >
      {leftSidebarOpen && (
        <div className="sidebar-shell">
          <SidebarTree
            items={treeItems}
            activeDocId={activeView === "doc" ? (activeDoc?.meta.id ?? null) : null}
            activeView={activeView}
            workspaceDir={workspaceDir}
            users={users}
            loggedInUser={loggedInUser}
            activeUserId={activeUserId}
            favoriteDocs={favoriteDocs}
            recentDocs={recentDocs}
            onToggleFavorite={handleToggleFavorite}
            onClearRecents={() => {
              void clearMyRecents()
                .then(setRecentDocs)
                .catch((err) => console.warn("[Folio] clearMyRecents failed:", err));
            }}
            onOpenSpaceHome={(spaceId) => void openSpaceHome(spaceId, { historyMode: "push" })}
            onOpenQuickDoc={(docId) => void handleOpenFromSearch(docId)}
            onExportDocMd={handleExportAnyDocMd}
            onExportDocMarkdown={handleExportAnyDocMarkdown}
            onDuplicateDoc={handleDuplicateDoc}
            onImportMarkdown={handleImportMarkdownFile}
            onOpenShareForDoc={handleOpenShareForDoc}
            onSwitchUser={(userId) => void handleSwitchUser(userId)}
            onOpenTrash={() => setTrashOpen(true)}
            onSelect={handleSelectDoc}
            onCreate={handleRequestCreateDoc}
            onRename={handleRenameFromTree}
            onMoveToRoot={handleMoveToRoot}
            onMoveDoc={handleMoveDoc}
            onDelete={handleDeleteDoc}
          />
          <div
            className={`sidebar-resize-handle ${resizingSidebar ? "active" : ""}`}
            onMouseDown={startSidebarResize}
            title="拖拽调整目录宽度（双击恢复默认）"
            onDoubleClick={() => {
              setSidebarWidth(256);
            }}
          />
          <button
            type="button"
            className="sidebar-edge-toggle is-open"
            aria-label="收起左侧目录树"
            title="收起左侧目录 (⌘\)"
            onClick={() => setLeftSidebarOpen(false)}
          >
            <ChevronLeft size={13} />
          </button>
        </div>
      )}
      {!leftSidebarOpen && (
        <button
          type="button"
          className="sidebar-edge-toggle is-collapsed"
          aria-label="展开左侧目录树"
          title="展开左侧目录 (⌘\)"
          onClick={() => setLeftSidebarOpen(true)}
        >
          <ChevronRight size={13} />
        </button>
      )}

      {leftSidebarOpen && (
        <div
          className="mobile-sidebar-backdrop"
          onClick={() => setLeftSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      <main className="main-stage">
        {docLoading && <div className="doc-loading-bar" aria-hidden="true" />}
        <TopBar
          activeView={activeView}
          activeDoc={activeDoc}
          titleDraft={titleDraft}
          spaceDisplayName={activeSpaceUser.displayName}
          breadcrumbItems={breadcrumbItems}
          leftSidebarOpen={leftSidebarOpen}
          rightRailOpen={rightRailOpen}
          railTab={railTab}
          tocPinned={tocPinned}
          widePage={widePage}
          mode={mode}
          canEditActiveDoc={canEditActiveDoc}
          canCommentActiveDoc={canCommentActiveDoc}
          canManageActiveDoc={canManageActiveDoc}
          visiblePeers={visiblePeers}
          saveState={saveState}
          saveFlash={saveFlash}
          lastSavedAt={lastSavedAt}
          openCommentCount={openCommentCount}
          moreMenuOpen={moreMenuOpen}
          isFavorite={Boolean(activeDoc && favoriteDocs.some((d) => d.id === activeDoc.meta.id))}
          pendingApprovals={pendingApprovals}
          currentUser={loggedInUser}
          onResolveApproval={handleResolveApproval}
          onToggleLeftSidebar={() => setLeftSidebarOpen((prev) => !prev)}
          onOpenSpaceHome={() => void openSpaceHome(activeUserIdRef.current, { historyMode: "push" })}
          onOpenMyHome={() => void openSpaceHome(loggedInUser.id, { historyMode: "push" })}
          onOpenShares={() => setSharesOpen(true)}
          onOpenAccount={() => setAccountOpen(true)}
          onLogout={() => void handleLogout()}
          onFocusCollabPeer={(clientId) => editorHandleRef.current?.scrollToCollabPeer(clientId)}
          onSelectDoc={(docId) => void handleSelectDoc(docId)}
          onCopyDocLink={(docNumber) => {
            const url = `${window.location.origin}/page/${docNumber}`;
            void copyTextWithFallback(url).then((ok) => {
              if (ok) {
                showToast(`已复制 /page/${docNumber}`);
              } else {
                setErrorMessage("复制链接失败，请手动复制地址栏");
              }
            });
          }}
          onChangeMode={setMode}
          onFlushSave={() => {
            if (activeDoc) void flushSave(activeDoc.meta.id);
          }}
          onOpenSearch={() => setSearchOpen(true)}
          onOpenShare={() => setShareOpen(true)}
          onOpenRailTab={openRailTab}
          onToggleRightRail={() => setRightRailOpen((prev) => !prev)}
          onToggleMoreMenu={() => setMoreMenuOpen((prev) => !prev)}
          onCloseMoreMenu={() => setMoreMenuOpen(false)}
          onToggleFavorite={handleToggleFavorite}
          onToggleWidePage={() =>
            setWidePage((prev) => {
              const next = !prev;
              try {
                window.localStorage.setItem("folio.widePage", String(next));
              } catch {}
              return next;
            })
          }
          onExportPureMarkdown={handleExportPureMarkdown}
          onExportMarkdown={handleExportMarkdown}
          onPrint={() => window.print()}
          onOpenShortcuts={() => setShortcutsOpen(true)}
          onDeleteDoc={handleDeleteDoc}
        />

        {activeDoc && mode === "edit" && activeEditor && (
          <EditorToolbar
            editor={activeEditor}
            uploadingAsset={uploadingAsset}
            onPickImage={() => editorHandleRef.current?.pickImage()}
            onPickVideo={() => editorHandleRef.current?.pickVideo()}
            onPickFile={() => editorHandleRef.current?.pickFile()}
            onInsertFootnote={() => editorHandleRef.current?.insertFootnote()}
            onInsertDrawio={() => editorHandleRef.current?.insertDrawio()}
          />
        )}

        {errorMessage && <div className="error-banner">{errorMessage}</div>}
        {isOffline && (
          <div className="offline-banner">
            当前网络已断开：所有编辑均已暂存本机 IndexedDB 草稿，恢复网络后将自动同步
          </div>
        )}
        {recoverableDraft && activeDoc && recoverableDraft.docId === activeDoc.meta.id && (() => {
          const savedTime = new Date(recoverableDraft.savedAt).toLocaleTimeString("zh-CN", {
            hour12: false
          });
          const draftTitle = recoverableDraft.title.trim();
          const serverTitle = activeDoc.meta.title.trim();
          const details: string[] = [];
          if (draftTitle && draftTitle !== serverTitle) {
            details.push(`草稿标题「${draftTitle}」`);
          }
          if (!isSameDocContent(recoverableDraft.content, activeDoc.content)) {
            const snippet = extractDocPreviewSnippet(recoverableDraft.content, 24);
            details.push(snippet ? `正文「${snippet}」` : "含正文改动");
          }
          const detailSuffix = details.length > 0 ? `，${details.join("，")}` : "";
          return (
          <div className="recovery-banner" role="alert">
            <span>
              检测到本机未同步草稿（保存于 {savedTime}{detailSuffix}），是否恢复并同步到服务器？
            </span>
            <div className="recovery-banner-actions">
              <button
                type="button"
                className="popover-btn primary"
                onClick={async () => {
                  const draft = recoverableDraft;
                  if (isEffectivelyEmptyDoc(draft.content) && !isEffectivelyEmptyDoc(activeDoc.content)) {
                    void removeLocalDraft(activeDoc.meta.id);
                    setRecoverableDraft(null);
                    showToast("检测到草稿为空白缓存，已自动忽略并保留正文");
                    return;
                  }
                  latestTitleRef.current = draft.title;
                  latestContentRef.current = draft.content;
                  setTitleDraft(draft.title);
                  setRecoverableDraft(null);
                  const ok = await flushSave(activeDoc.meta.id, {
                    force: true,
                    overrideContent: draft.content
                  });
                  if (ok) {
                    setActiveDoc((prev) =>
                      prev
                        ? {
                            ...prev,
                            meta: { ...prev.meta, title: draft.title },
                            content: draft.content
                          }
                        : prev
                    );
                    setDocRevisionKey((prev) => prev + 1);
                  }
                }}
              >
                恢复并同步
              </button>
              <button
                type="button"
                className="popover-btn ghost"
                onClick={() => {
                  void removeLocalDraft(activeDoc.meta.id);
                  setRecoverableDraft(null);
                }}
              >
                忽略草稿
              </button>
            </div>
          </div>
          );
        })()}
        {conflictState && activeDoc && conflictState.docId === activeDoc.meta.id && (
          <div className="recovery-banner conflict" role="alert">
            <span>
              版本冲突：本地基于 v{conflictState.baseRevision}，服务器已更新至 v
              {conflictState.currentRevision}（你的改动已保存在本机草稿）
            </span>
            <div className="recovery-banner-actions">
              <button
                type="button"
                className="popover-btn ghost"
                onClick={() => {
                  void removeLocalDraft(activeDoc.meta.id);
                  setConflictState(null);
                  setErrorMessage(null);
                  setDocRevisionKey((prev) => prev + 1);
                  void loadDocument(activeDoc.meta.id);
                }}
              >
                拉取服务器最新版
              </button>
              <button
                type="button"
                className="popover-btn primary"
                onClick={() => void flushSave(activeDoc.meta.id, { force: true })}
              >
                强制以本地覆盖
              </button>
            </div>
          </div>
        )}
        {uploadProgress && (
          <div className="upload-progress-card" role="status" aria-live="polite">
            <div className="upload-progress-top">
              <Loader2 size={13} className="spin" />
              <span className="upload-progress-name" title={uploadProgress.fileName}>
                正在上传 {uploadProgress.fileName}
              </span>
              <span className="upload-progress-pct">{uploadProgress.percent}%</span>
              {uploadProgress.onCancel && (
                <button
                  type="button"
                  className="upload-progress-cancel"
                  title="取消上传"
                  aria-label="取消上传"
                  onClick={uploadProgress.onCancel}
                >
                  <X size={13} />
                </button>
              )}
            </div>
            <div className="upload-progress-track">
              <div
                className="upload-progress-fill"
                style={{ width: `${Math.max(4, Math.min(100, uploadProgress.percent))}%` }}
              />
            </div>
            <div className="upload-progress-sub">
              <span>
                {uploadProgress.loadedLabel && uploadProgress.totalLabel
                  ? `${uploadProgress.loadedLabel} / ${uploadProgress.totalLabel}`
                  : "上传中..."}
              </span>
              <span>可继续编辑其他内容</span>
            </div>
          </div>
        )}
        {toastMessage && <div className="toast-banner">{toastMessage}</div>}

        <div className={`content-grid ${tocPinned && activeDoc ? "toc-pinned" : ""} ${rightRailOpen ? "" : "rail-collapsed"}`}>
          {activeDoc && (
            <DocumentOutlineRail
              outline={outline}
              activeIndex={activeOutlineIndex}
              pinned={tocPinned}
              onTogglePinned={handleToggleTocPinned}
              onSelectHeading={(index, pos) => {
                setActiveOutlineIndex(index);
                editorHandleRef.current?.scrollToPos(pos);
              }}
            />
          )}
          <section
            className="editor-pane"
            ref={editorPaneRef}
            onMouseDown={(event) => {
              if (mode !== "edit" || !activeEditor || activeEditor.isDestroyed) return;
              const target = event.target as HTMLElement | null;
              if (!target) return;
              if (target === event.currentTarget || target.classList.contains("paper-container")) {
                event.preventDefault();
                if (focusRightOfBlockAtPoint(activeEditor.view, event.clientX, event.clientY)) {
                  return;
                }
                const isEmpty = activeEditor.state.doc.textContent.trim().length === 0;
                activeEditor.commands.focus(isEmpty ? "start" : "end");
              }
            }}
          >
            {docLoading && !((activeView === "doc" && activeDoc) || (activeView === "home" && spaceHome)) ? (
              <div className={`paper-container ${widePage ? "wide-mode" : ""}`}>
                <div className="doc-skeleton" role="status" aria-label="正在加载文档">
                  <div className="skeleton-line title" />
                  <div className="skeleton-line meta" />
                  <div className="skeleton-spacer" />
                  <div className="skeleton-line" />
                  <div className="skeleton-line wide" />
                  <div className="skeleton-line medium" />
                  <div className="skeleton-line" />
                  <div className="skeleton-line short" />
                </div>
              </div>
            ) : activeView === "denied" ? (
              <AccessDeniedCard
                deniedInfo={deniedInfo}
                onUpdateDenied={setDeniedInfo}
                onRecheck={(docId) => void loadDocument(docId)}
                onGoHome={() => void openSpaceHome(loggedInUser.id, { historyMode: "push" })}
                onNotice={showToast}
                onError={setErrorMessage}
              />
            ) : activeView === "home" && spaceHome ? (
              <div className={`paper-container ${widePage ? "wide-mode" : ""} ${docLoading ? "is-loading-transition" : ""}`}>
                <SpaceHomeView
                  home={spaceHome}
                  canCreateInSpace={
                    loggedInUser.role === "admin" ||
                    activeUserId === loggedInUser.id ||
                    activeSpaceUser.spaceType === "public"
                  }
                  pendingApprovals={pendingApprovals}
                  onResolveApproval={handleResolveApproval}
                  onSelectDoc={(docId) => void handleSelectDoc(docId)}
                  onCreateDoc={() => void handleRequestCreateDoc(null)}
                  onNotice={showToast}
                  onSaveHome={async (patch) => {
                    const updated = await updateSpaceHome(spaceHome.owner.id, patch);
                    setSpaceHome(updated);
                    showToast("空间主页已保存");
                  }}
                />
              </div>
            ) : activeDoc ? (
              <div className={`paper-container ${widePage ? "wide-mode" : ""} ${docLoading ? "is-loading-transition" : ""}`}>
                {mode === "read" ? (
                  <h1 className="doc-title-input doc-title-readonly">
                    {titleDraft || activeDoc.meta.title || "未命名文档"}
                  </h1>
                ) : (
                  <input
                    ref={titleInputRef}
                    className="doc-title-input"
                    value={titleDraft}
                    placeholder="输入文档标题..."
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) return;
                      if (event.key === "Enter" || event.key === "ArrowDown") {
                        event.preventDefault();
                        editorHandleRef.current?.focusStart();
                      }
                    }}
                    onChange={(event) => {
                      const nextTitle = event.target.value;
                      setTitleDraft(nextTitle);
                      latestTitleRef.current = nextTitle;
                      if (collabStatus.connected && collabStatus.synced) {
                        editorHandleRef.current?.setCollabTitle(nextTitle);
                      }
                      scheduleSave(activeDoc.meta.id, {
                        titleOnly: collabStatus.connected && collabStatus.synced
                      });
                    }}
                  />
                )}
                {mode === "read" && (() => {
                  const ownerLabel =
                    users.find((u) => u.id === activeDoc.meta.ownerId)?.displayName ||
                    activeDoc.meta.ownerId;
                  const updaterId = activeDoc.meta.updatedBy;
                  const hasOtherUpdater = Boolean(updaterId && updaterId !== activeDoc.meta.ownerId);
                  const updaterLabel = hasOtherUpdater
                    ? users.find((u) => u.id === updaterId)?.displayName || updaterId
                    : null;
                  const timeLabel = formatRelativeUpdate(activeDoc.meta.updatedAt);
                  const tooltip = updaterLabel
                    ? `文档所有者：${ownerLabel} · 最后修改：${updaterLabel}`
                    : undefined;
                  return (
                    <div className="doc-read-meta" aria-label="文档信息" title={tooltip}>
                      <span>{ownerLabel}</span>
                      <span>·</span>
                      <span>
                        {updaterLabel ? `由 ${updaterLabel} ${timeLabel}` : timeLabel}
                      </span>
                      <span>·</span>
                      <span>
                        预计阅读{" "}
                        {Math.max(1, Math.ceil((liveMarkdownPreview.replace(/\s+/g, "").length || 1) / 360))}{" "}
                        分钟
                      </span>
                    </div>
                  );
                })()}

                <FolioEditor
                  key={`${activeDoc.meta.id}:${docRevisionKey}`}
                  ref={editorHandleRef}
                  docId={activeDoc.meta.id}
                  docNumber={activeDoc.meta.docNumber}
                  docRevisionKey={docRevisionKey}
                  mode={mode}
                  canEdit={canEditActiveDoc}
                  canComment={canCommentActiveDoc}
                  onRequestEditMode={handleRequestEditMode}
                  collabEnabled={canEditActiveDoc}
                  currentUser={collabCurrentUser}
                  initialContent={activeDoc.content}
                  initialTitle={activeDoc.meta.title}
                  onRemoteTitleChange={handleRemoteTitleChange}
                  onRemoteCommentsUpdated={handleRemoteCommentsUpdated}
                  onFocusTitleFromStart={handleFocusTitleFromStart}
                  allDocs={allDocs}
                  treeItems={treeItems}
                  comments={comments}
                  activeCommentId={activeCommentId}
                  onSelectCommentThread={handleSelectCommentFromBody}
                  onCommentAnchorStatusesChange={setCommentAnchorStatuses}
                  onNotice={handleEditorNotice}
                  onContentChange={handleEditorContentChange}
                  onOutlineChange={handleOutlineChange}
                  onEditorReady={handleEditorReady}
                  onUploadingChange={setUploadingAsset}
                  onUploadProgress={setUploadProgress}
                  onCollabStatusChange={handleCollabStatusChange}
                  onCollabRevoked={handleCollabRevoked}
                  onPreviewImage={handleOpenImagePreview}
                  onNavigateDoc={handleNavigateDocFromEditor}
                  onRequestComment={handleRequestCommentFromEditor}
                  onError={handleEditorError}
                />
              </div>
            ) : (
              <div className="empty-stage">在左侧选择或新建一篇文档开始写作</div>
            )}
            {showScrollTop && (
              <div className="scroll-top-anchor">
                <button
                  type="button"
                  className="scroll-top-btn"
                  title="回到顶部"
                  aria-label="回到顶部"
                  onClick={() => editorPaneRef.current?.scrollTo({ top: 0, behavior: "smooth" })}
                >
                  <ArrowUp size={14} />
                </button>
              </div>
            )}
          </section>

          {rightRailOpen && (
            <aside className="right-rail">
            <div className="right-rail-header">
              <div className="right-rail-tabs">
                <button
                  type="button"
                  className={railTab === "comments" ? "active" : ""}
                  onClick={() => setRailTab("comments")}
                >
                  评论{openCommentCount > 0 ? ` (${openCommentCount})` : ""}
                </button>
                <button
                  type="button"
                  className={railTab === "history" ? "active" : ""}
                  onClick={() => setRailTab("history")}
                >
                  历史
                </button>
              </div>
              <button
                type="button"
                className="folio-mini-btn"
                aria-label="收起右侧抽屉"
                onClick={() => setRightRailOpen(false)}
              >
                <X size={13} />
              </button>
            </div>
            {railTab === "history" && activeDoc ? (
              <HistoryPanel
                docId={activeDoc.meta.id}
                historyRefreshKey={historyRefreshKey}
                canEdit={canEditActiveDoc}
                onCreateManualSnapshot={async () => {
                  const stamp = new Date().toLocaleTimeString("zh-CN", { hour12: false });
                  await flushSave(activeDoc.meta.id, { snapshotMessage: `保存版本 ${stamp}` });
                  showToast(`已保存版本（${stamp}）`);
                }}
                onOpenSnapshotModal={(detail) => setPreviewRevision(detail)}
                onRestoreRevision={handleRestoreRevision}
              />
            ) : railTab === "comments" && activeDoc ? (
              <CommentsPanel
                threads={comments}
                pendingDraft={pendingComment}
                activeThreadId={activeCommentId}
                anchorStatuses={commentAnchorStatuses}
                mode={mode}
                canComment={canCommentActiveDoc}
                canDeleteThread={canEditActiveDoc}
                onSelectThread={(threadId) => {
                  setActiveCommentId(threadId);
                  editorHandleRef.current?.scrollToCommentThread(threadId);
                }}
                onClearDraft={() => setPendingComment(null)}
                onCreateThread={async (payload) => {
                  await createComment(activeDoc.meta.id, {
                    ...payload,
                    authorName: currentActor.displayName
                  });
                  await refreshComments(activeDoc.meta.id);
                }}
                onReplyThread={async (threadId, body) => {
                  await replyComment(activeDoc.meta.id, threadId, {
                    body,
                    authorName: currentActor.displayName
                  });
                  await refreshComments(activeDoc.meta.id);
                }}
                onToggleStatus={async (threadId, status) => {
                  await updateComment(activeDoc.meta.id, threadId, { status });
                  await refreshComments(activeDoc.meta.id);
                }}
                onAcceptAnswer={async (threadId, acceptedMessageId) => {
                  await updateComment(activeDoc.meta.id, threadId, { acceptedMessageId });
                  await refreshComments(activeDoc.meta.id);
                }}
                onDeleteThread={async (threadId) => {
                  await deleteComment(activeDoc.meta.id, threadId);
                  await refreshComments(activeDoc.meta.id);
                }}
              />
            ) : (
              <div className="rail-empty">选择一篇文档查看详情</div>
            )}
          </aside>
          )}
        </div>
      </main>

      <SearchModal
        open={searchOpen}
        users={users}
        activeSpaceId={activeUserId}
        recentDocs={recentDocs}
        onClose={() => setSearchOpen(false)}
        onSelectDoc={(docId, searchQuery) => void handleOpenFromSearch(docId, searchQuery)}
      />

      <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      <TrashModal
        open={trashOpen}
        spaceOwnerId={activeUserId}
        spaceOwnerName={activeSpaceUser.displayName}
        onClose={() => setTrashOpen(false)}
        onRestored={async (docId) => {
          await refreshTree(docId, activeUserIdRef.current);
        }}
      />

      {activeDoc && (
        <SharePermissionModal
          open={shareOpen}
          meta={activeDoc.meta}
          users={users}
          canManage={canManageActiveDoc}
          childDocCount={activeDocChildCount}
          onClose={() => setShareOpen(false)}
          onApprovalsChanged={refreshPendingApprovals}
          onUpdated={(nextMeta, updatedChildrenCount) => {
            invalidateCachedDoc(nextMeta.id);
            setActiveDoc((prev) => (prev ? { ...prev, meta: nextMeta } : prev));
            void fetchTree(activeUserIdRef.current).then(setTreeItems);
            void fetchUsers()
              .then(setUsers)
              .catch((err) => console.warn("[Folio] refresh users failed:", err));
            showToast(
              updatedChildrenCount && updatedChildrenCount > 0
                ? `权限已保存，同步应用到 ${updatedChildrenCount} 篇子文档`
                : "权限与分享已保存"
            );
          }}
        />
      )}

      <SharesModal
        open={sharesOpen}
        currentUser={loggedInUser}
        onClose={() => setSharesOpen(false)}
        onSelectDoc={(docId) => void handleOpenFromSearch(docId)}
        onShareRevoked={(docId) => {
          invalidateCachedDoc(docId);
          setActiveDoc((prev) =>
            prev && prev.meta.id === docId
              ? {
                  ...prev,
                  meta: {
                    ...prev.meta,
                    share: { ...prev.meta.share, enabled: false }
                  }
                }
              : prev
          );
          void fetchTree(activeUserIdRef.current).then(setTreeItems).catch(() => {});
        }}
        onNotice={showToast}
      />

      <AccountModal
        open={accountOpen}
        currentUser={loggedInUser}
        users={users}
        onClose={() => setAccountOpen(false)}
        onPasswordChanged={(nextUser) => {
          writeCachedUser(nextUser);
          setLoggedInUser(nextUser);
          showToast("登录密码已更新");
        }}
        onUsersUpdated={async () => {
          const updated = await fetchUsers();
          setUsers(updated);
        }}
        onLogout={handleLogout}
      />

      {activeDoc && (
        <SnapshotPreviewModal
          docId={activeDoc.meta.id}
          revision={previewRevision}
          currentMarkdown={liveMarkdownPreview}
          restoring={restoringRevision}
          canEdit={canEditActiveDoc}
          onClose={() => setPreviewRevision(null)}
          onRestore={async (hash, shortHash) => {
            setConfirmDialog({
              title: "恢复历史快照",
              description: `确认将文档恢复到快照 ${shortHash} 吗？`,
              detail: "当前最新内容会自动保留在 Git 历史中，之后仍可随时回切。",
              confirmText: "确认恢复",
              tone: "warning",
              icon: "restore",
              onConfirm: async () => {
                await handleRestoreRevision(hash);
              }
            });
          }}
        />
      )}

      <ConfirmDialog dialog={confirmDialog} onClose={() => setConfirmDialog(null)} />

      {lightboxState && (
        <ImageLightbox
          images={lightboxState.images}
          activeIndex={lightboxState.index}
          onChangeIndex={(nextIndex) =>
            setLightboxState((prev) => (prev ? { ...prev, index: nextIndex } : null))
          }
          onClose={() => setLightboxState(null)}
        />
      )}
    </div>
  );
}
