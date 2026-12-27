import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, forwardRef } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import TableRow from "@tiptap/extension-table-row";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Highlight from "@tiptap/extension-highlight";
import TextStyle from "@tiptap/extension-text-style";
import Color from "@tiptap/extension-color";
import Underline from "@tiptap/extension-underline";
import TextAlign from "@tiptap/extension-text-align";
import Link from "@tiptap/extension-link";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCursor from "@tiptap/extension-collaboration-cursor";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import type { ProseMirrorNode } from "@folio/shared";
import type { CommentThread } from "@folio/shared";
import { uploadDocAsset } from "../api";
import { recordFlightEvent } from "../utils/flightRecorder";
import { CalloutBlock, InlineTag } from "../editor/calloutAndTags";
import { FolioCodeBlock } from "../editor/codeBlock";
import {
  FolioCommentHighlightKey,
  FolioCommentHighlights,
  resolveCommentAnchors,
  type CommentAnchorStatus
} from "../editor/commentHighlights";
import {
  clearTableResizeHandle,
  FolioTable,
  FolioTableCell,
  FolioTableColumnLock,
  FolioTableHeader
} from "../editor/tableExtensions";
import { FolioBlockDeleteGuard } from "../editor/blockDeleteGuard";
import {
  createDocLinkSuggestionExtension,
  DocLink,
  type DocLinkMenuState,
  type DocTitleEntry
} from "../editor/docLink";
import { DEFAULT_DRAWIO_XML, DrawioBlock } from "../editor/drawioBlock";
import { FOLIO_EDIT_FOOTNOTE_EVENT, Footnote, type FootnoteSummary } from "../editor/footnote";
import { InlineImage } from "../editor/inlineImage";
import { convertMarkdownToEditorHtml, looksLikeMarkdown } from "../editor/markdownPaste";
import { MathBlock, MathInline } from "../editor/math";
import { extractSelectedMarkdownWithLatex } from "../editor/mathCopy";
import {
  createSlashCommandExtension,
  type SlashMenuState
} from "../editor/slashCommand";
import { FolioIndentAndTab } from "../editor/tabIndent";
import { FolioSubscript, FolioSuperscript } from "../editor/subSuperScript";
import { FolioInDocSearch, highlightSearchMatchOnce, InDocSearchPanel } from "../editor/inDocSearch";
import { FolioRichPaste } from "../editor/richPaste";
import { ToggleBlock } from "../editor/toggleBlock";
import { FileAttachmentBlock, formatFileSize } from "../editor/fileAttachment";
import { VideoBlock } from "../editor/videoBlock";
import { FootnoteSection } from "./FootnoteSection";
import { SelectionBubble, type SelectionState } from "./SelectionBubble";
import { DocumentRelations } from "./DocumentRelations";
import { TableFloatingBar } from "./TableFloatingBar";
import { FOLIO_OPEN_LINK_EDITOR_EVENT, LinkHoverPopover } from "./LinkHoverPopover";
import { EditorContextMenu } from "./EditorContextMenu";
import { copyTextWithFallback } from "../utils/clipboard";
import { extractDocMetadata, isPlainSingleUrlPaste, slugifyHeading } from "../editor/editorHelpers";

export interface OutlineItem {
  level: number;
  text: string;
  pos: number;
}

export interface FolioEditorHandle {
  scrollToPos: (pos: number) => void;
  scrollToHeadingSlug: (slug: string) => boolean;
  jumpToSearchText: (query: string) => boolean;
  scrollToCommentThread: (threadId: string) => void;
  scrollToCollabPeer: (clientId: number) => void;
  pickImage: () => void;
  pickVideo: () => void;
  pickFile: () => void;
  insertFootnote: () => void;
  insertDrawio: () => void;
  openInDocSearch: () => void;
  getLatestJSON: () => ProseMirrorNode | null;
  setCollabTitle: (title: string) => void;
  focusStart: () => void;
}

interface FolioEditorProps {
  docId: string;
  docNumber?: number;
  docRevisionKey?: number;
  mode: "edit" | "read";
  canEdit: boolean;
  canComment?: boolean;
  onRequestEditMode: () => void;
  collabEnabled: boolean;
  currentUser: { name: string; color: string };
  initialContent: ProseMirrorNode;
  initialTitle?: string;
  onRemoteTitleChange?: (nextTitle: string) => void;
  onRemoteCommentsUpdated?: () => void;
  onFocusTitleFromStart?: () => void;
  allDocs: DocTitleEntry[];
  treeItems?: import("@folio/shared").TreeItemSummary[];
  comments?: CommentThread[];
  activeCommentId?: string | null;
  onSelectCommentThread?: (threadId: string) => void;
  onCommentAnchorStatusesChange?: (statuses: Record<string, CommentAnchorStatus>) => void;
  onNotice?: (message: string) => void;
  onContentChange: (
    content: ProseMirrorNode,
    meta: { collabMode: boolean; collabSynced: boolean; isLocalEdit?: boolean }
  ) => void;
  onOutlineChange: (outline: OutlineItem[]) => void;
  onEditorReady?: (editor: Editor | null) => void;
  onUploadingChange?: (uploading: boolean) => void;
  onUploadProgress?: (
    progress: {
      fileName: string;
      percent: number;
      loadedLabel?: string;
      totalLabel?: string;
      onCancel?: () => void;
    } | null
  ) => void;
  onCollabStatusChange?: (status: {
    connected: boolean;
    synced: boolean;
    peers: Array<{ clientId: number; name: string; color: string; isSelf: boolean }>;
    reason?: "init" | "status" | "initial-sync" | "reconnect-sync" | "awareness";
    preSyncMerged?: boolean;
  }) => void;
  onCollabRevoked?: (code: number, reason: string) => void;
  onPreviewImage: (src: string, alt: string) => void;
  onNavigateDoc: (docId: string) => void;
  onRequestComment: (payload: {
    quote: string;
    from: number;
    to: number;
    prefix?: string;
    suffix?: string;
    kind: "comment" | "question";
  }) => void;
  onError?: (message: string) => void;
}

const EMPTY_MENU: SlashMenuState = {
  open: false,
  query: "",
  items: [],
  selectedIndex: 0,
  coords: null,
  selectItem: () => {}
};

export const FolioEditor = forwardRef<FolioEditorHandle, FolioEditorProps>(function FolioEditor(
  props,
  ref
) {
  const {
    docId,
    docNumber = 0,
    docRevisionKey = 0,
    mode,
    canEdit,
    canComment = true,
    onRequestEditMode,
    collabEnabled,
    currentUser,
    initialContent,
    initialTitle,
    onRemoteTitleChange,
    onRemoteCommentsUpdated,
    onFocusTitleFromStart,
    allDocs,
    treeItems = [],
    comments = [],
    activeCommentId = null,
    onSelectCommentThread,
    onCommentAnchorStatusesChange,
    onNotice,
    onContentChange,
    onOutlineChange,
    onEditorReady,
    onUploadingChange,
    onUploadProgress,
    onCollabStatusChange,
    onCollabRevoked,
    onPreviewImage,
    onNavigateDoc,
    onRequestComment,
    onError
  } = props;
  const [slashMenu, setSlashMenu] = useState<SlashMenuState>(EMPTY_MENU);
  const [inDocSearchOpen, setInDocSearchOpen] = useState(false);
  const [docLinkMenu, setDocLinkMenu] = useState<DocLinkMenuState>({
    open: false,
    query: "",
    items: [],
    selectedIndex: 0,
    coords: null,
    selectItem: () => {}
  });
  const [selectionBubble, setSelectionBubble] = useState<SelectionState>({
    open: false,
    text: "",
    from: 0,
    to: 0,
    top: 0,
    left: 0
  });
  const [footnotes, setFootnotes] = useState<FootnoteSummary[]>([]);
  const [activeFootnoteId, setActiveFootnoteId] = useState<string | null>(null);
  const [relationsDocContent, setRelationsDocContent] = useState<ProseMirrorNode>(initialContent);
  const [hoverHeadingAnchor, setHoverHeadingAnchor] = useState<{
    top: number;
    left: number;
    slug: string;
    title: string;
  } | null>(null);
  const hideHeadingAnchorTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const docIdRef = useRef(docId);
  const allDocsRef = useRef(allDocs);
  const commentsRef = useRef<CommentThread[]>(comments);
  const activeCommentIdRef = useRef<string | null>(activeCommentId);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const updateDebounceRef = useRef<number | null>(null);

  docIdRef.current = docId;
  allDocsRef.current = allDocs;
  commentsRef.current = comments;
  activeCommentIdRef.current = activeCommentId;

  const insertFootnote = useCallback((targetEditor: Editor, initialText = "") => {
    const id = `fn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    targetEditor
      .chain()
      .focus()
      .insertContent({
        type: "footnote",
        attrs: { id, content: initialText }
      })
      .run();
    setActiveFootnoteId(id);
    window.setTimeout(() => {
      window.requestAnimationFrame(() => {
        window.dispatchEvent(
          new CustomEvent(FOLIO_EDIT_FOOTNOTE_EVENT, {
            detail: { id, initialContent: initialText }
          })
        );
      });
    }, 0);
  }, []);

  const insertDrawio = useCallback((targetEditor: Editor) => {
    targetEditor
      .chain()
      .focus()
      .insertContent({
        type: "drawioBlock",
        attrs: {
          diagramId: `diag_${Date.now().toString(36)}`,
          title: "架构 / 流程图",
          xml: DEFAULT_DRAWIO_XML,
          svgUrl: "",
          version: 1
        }
      })
      .run();
  }, []);

  const uploadAndInsertAssets = useCallback(
    async (files: File[]) => {
      const startEditor = editorRef.current;
      if (!startEditor || files.length === 0) {
        return;
      }
      const targetDocId = docIdRef.current;
      const insertAnchorPos = startEditor.state.selection.to;
      onUploadingChange?.(true);
      try {
        for (const file of files) {
          const fileName = file.name || "attachment";
          const totalLabel = formatFileSize(file.size);
          const controller = new AbortController();
          const cancelCurrent = () => controller.abort();
          onUploadProgress?.({
            fileName,
            percent: 0,
            loadedLabel: "0 B",
            totalLabel,
            onCancel: cancelCurrent
          });
          const uploaded = await uploadDocAsset(
            targetDocId,
            file,
            (percent, loaded, total) => {
              onUploadProgress?.({
                fileName,
                percent,
                loadedLabel: loaded !== undefined ? formatFileSize(loaded) : undefined,
                totalLabel: total !== undefined ? formatFileSize(total) : totalLabel,
                onCancel: cancelCurrent
              });
            },
            controller.signal
          );
          const liveEditor = editorRef.current;
          if (!liveEditor || liveEditor.isDestroyed || docIdRef.current !== targetDocId) {
            continue;
          }
          const safePos = Math.min(Math.max(1, insertAnchorPos), liveEditor.state.doc.content.size);
          const payload = file.type.startsWith("video/")
            ? {
                type: "videoBlock",
                attrs: {
                  src: uploaded.url,
                  name: file.name || "本地视频.mp4"
                }
              }
            : file.type.startsWith("image/")
              ? [
                  {
                    type: "inlineImage",
                    attrs: {
                      src: uploaded.url,
                      alt: file.name || "image",
                      width: 380
                    }
                  },
                  { type: "text", text: " " }
                ]
              : [
                  {
                    type: "fileAttachment",
                    attrs: {
                      src: uploaded.url,
                      name: uploaded.originalName || file.name || uploaded.fileName,
                      size: uploaded.size,
                      sizeLabel: formatFileSize(uploaded.size),
                      mimeType: uploaded.mimeType
                    }
                  },
                  { type: "text", text: " " }
                ];
          // 不抢走用户当前正在编辑的光标，安全插回触发上传的原始位置
          liveEditor.commands.insertContentAt(safePos, payload);
          onNoticeRef.current?.(`已上传 ${fileName}`);
        }
      } catch (error) {
        if (error instanceof Error && error.message === "UPLOAD_ABORTED") {
          onNoticeRef.current?.("已取消上传");
          return;
        }
        onError?.(error instanceof Error ? error.message : "附件上传失败");
      } finally {
        onUploadProgress?.(null);
        onUploadingChange?.(false);
      }
    },
    [onError, onUploadingChange, onUploadProgress]
  );

  const slashExtension = useMemo(
    () =>
      createSlashCommandExtension((nextState) => setSlashMenu(nextState), {
        onPickImage: () => fileInputRef.current?.click(),
        onPickVideo: () => videoInputRef.current?.click(),
        onPickFile: () => attachmentInputRef.current?.click(),
        onInsertFootnote: (targetEditor) => insertFootnote(targetEditor),
        onInsertDrawio: (targetEditor) => insertDrawio(targetEditor)
      }),
    [insertFootnote, insertDrawio]
  );

  const docLinkSuggestionExtension = useMemo(
    () =>
      createDocLinkSuggestionExtension(
        () => allDocsRef.current,
        (nextState) => setDocLinkMenu(nextState)
      ),
    []
  );

  const [collabBundle, setCollabBundle] = useState<{
    ydoc: Y.Doc;
    provider: WebsocketProvider;
  } | null>(null);
  const collabBundleRef = useRef(collabBundle);
  collabBundleRef.current = collabBundle;
  const collabReadyRef = useRef(true);
  const preSyncDirtyRef = useRef(false);
  const pendingPreSyncContentRef = useRef<ProseMirrorNode | null>(null);
  const pendingScrollTopRef = useRef<number | null>(null);
  const pendingRestoreSelectionRef = useRef<{ from: number; to: number } | null>(null);
  const didInitialAutoFocusRef = useRef(false);
  const prevModeRef = useRef(mode);
  const collabEnabledRef = useRef(collabEnabled);
  collabEnabledRef.current = collabEnabled;
  const initialContentRef = useRef(initialContent);
  initialContentRef.current = initialContent;
  const initialTitleRef = useRef(initialTitle ?? "");
  initialTitleRef.current = initialTitle ?? "";
  const currentUserRef = useRef(currentUser);
  currentUserRef.current = currentUser;
  const onContentChangeRef = useRef(onContentChange);
  const onOutlineChangeRef = useRef(onOutlineChange);
  const onEditorReadyRef = useRef(onEditorReady);
  const onCollabStatusChangeRef = useRef(onCollabStatusChange);
  const onCollabRevokedRef = useRef(onCollabRevoked);
  const onRemoteTitleChangeRef = useRef(onRemoteTitleChange);
  const onRemoteCommentsUpdatedRef = useRef(onRemoteCommentsUpdated);
  const onFocusTitleFromStartRef = useRef(onFocusTitleFromStart);
  const onPreviewImageRef = useRef(onPreviewImage);
  const onNavigateDocRef = useRef(onNavigateDoc);
  const onRequestCommentRef = useRef(onRequestComment);
  const onRequestEditModeRef = useRef(onRequestEditMode);
  const onSelectCommentThreadRef = useRef(onSelectCommentThread);
  const onCommentAnchorStatusesChangeRef = useRef(onCommentAnchorStatusesChange);
  const onErrorRef = useRef(onError);
  const onNoticeRef = useRef(onNotice);
  const modeRef = useRef(mode);
  const canEditRef = useRef(canEdit);

  onContentChangeRef.current = onContentChange;
  onOutlineChangeRef.current = onOutlineChange;
  onEditorReadyRef.current = onEditorReady;
  onCollabStatusChangeRef.current = onCollabStatusChange;
  onCollabRevokedRef.current = onCollabRevoked;
  onRemoteTitleChangeRef.current = onRemoteTitleChange;
  onRemoteCommentsUpdatedRef.current = onRemoteCommentsUpdated;
  onFocusTitleFromStartRef.current = onFocusTitleFromStart;
  onPreviewImageRef.current = onPreviewImage;
  onNavigateDocRef.current = onNavigateDoc;
  onRequestCommentRef.current = onRequestComment;
  onRequestEditModeRef.current = onRequestEditMode;
  onSelectCommentThreadRef.current = onSelectCommentThread;
  onCommentAnchorStatusesChangeRef.current = onCommentAnchorStatusesChange;
  onErrorRef.current = onError;
  onNoticeRef.current = onNotice;
  modeRef.current = mode;
  canEditRef.current = canEdit;

  useEffect(() => {
    preSyncDirtyRef.current = false;
    pendingPreSyncContentRef.current = null;
    pendingScrollTopRef.current = null;
    pendingRestoreSelectionRef.current = null;

    if (!collabEnabled) {
      collabReadyRef.current = true;
      setCollabBundle(null);
      onCollabStatusChangeRef.current?.({ connected: false, synced: false, peers: [] });
      return;
    }
    collabReadyRef.current = false;
    recordFlightEvent("collab:mount", { docId, rev: docRevisionKey ?? 0 });
    const ydoc = new Y.Doc();
    const protocol = window.location.protocol === "https:" ? "wss" : "ws";
    const wsBaseUrl = `${protocol}://${window.location.host}/collab`;
    const provider = new WebsocketProvider(wsBaseUrl, docId, ydoc, {
      connect: typeof navigator === "undefined" ? true : navigator.onLine,
      disableBc: true
    });
    provider.awareness.setLocalStateField("user", {
      name: currentUserRef.current.name,
      color: currentUserRef.current.color
    });
    const handlePageHide = () => {
      provider.awareness.setLocalState(null);
    };
    const handleOffline = () => {
      provider.disconnect();
    };
    const handleOnline = () => {
      if (!disposed) {
        provider.connect();
      }
    };
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("beforeunload", handlePageHide);
    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);

    const collectPeers = () => {
      const localClientId = ydoc.clientID;
      const peers: Array<{ clientId: number; name: string; color: string; isSelf: boolean }> = [];
      provider.awareness.getStates().forEach((state, clientId) => {
        const user = (state as { user?: { name?: string; color?: string } })?.user;
        if (user?.name) {
          peers.push({
            clientId,
            name: user.name,
            color: user.color || "#2563eb",
            isSelf: clientId === localClientId
          });
        }
      });
      peers.sort((a, b) => Number(b.isSelf) - Number(a.isSelf));
      return peers;
    };
    const emitStatus = (
      connectedOverride?: boolean,
      reason: "init" | "status" | "initial-sync" | "reconnect-sync" | "awareness" = "status"
    ) => {
      const connected = connectedOverride ?? provider.wsconnected;
      const synced = connected && collabReadyRef.current && provider.synced;
      onCollabStatusChangeRef.current?.({ connected, synced, peers: collectPeers(), reason });
    };
    let promoted = false;
    let disposed = false;
    let composeListenerTarget: HTMLElement | null = null;

    const promoteCollab = () => {
      if (disposed || promoted) return;
      const activeEd = editorRef.current;
      if (activeEd && !activeEd.isDestroyed && activeEd.view.composing) {
        if (!composeListenerTarget) {
          composeListenerTarget = activeEd.view.dom;
          composeListenerTarget.addEventListener("compositionend", onCompositionEnd, { once: true });
        }
        return;
      }
      const pane = surfaceRef.current?.closest(".editor-pane") as HTMLElement | null;
      pendingScrollTopRef.current = pane ? pane.scrollTop : null;
      if (activeEd && !activeEd.isDestroyed && modeRef.current === "edit" && activeEd.isFocused) {
        const { from, to } = activeEd.state.selection;
        pendingRestoreSelectionRef.current = { from, to };
      } else {
        pendingRestoreSelectionRef.current = null;
      }
      if (preSyncDirtyRef.current && activeEd && !activeEd.isDestroyed) {
        pendingPreSyncContentRef.current = activeEd.getJSON() as ProseMirrorNode;
      }
      recordFlightEvent("collab:promote", { docId, preSync: preSyncDirtyRef.current });
      promoted = true;
      setCollabBundle({ ydoc, provider });
    };

    const onCompositionEnd = () => {
      composeListenerTarget = null;
      if (!disposed && provider.synced) {
        window.setTimeout(promoteCollab, 0);
      }
    };

    const handleStatus = (event: { status: string }) => {
      const connected = event.status === "connected";
      if (!connected) {
        collabReadyRef.current = false;
      }
      emitStatus(connected, "status");
    };
    const handleConnectionClose = (event: CloseEvent | null) => {
      if (!event) return;
      if (
        event.code === 4001 ||
        event.code === 4003 ||
        event.code === 4004 ||
        event.code === 4009
      ) {
        recordFlightEvent("collab:close", { docId, code: event.code });
        provider.disconnect();
        onCollabRevokedRef.current?.(event.code, event.reason || "Permission revoked");
      }
    };
    const handleSynced = (synced: boolean) => {
      if (!synced) {
        collabReadyRef.current = false;
        emitStatus(provider.wsconnected, "status");
        return;
      }
      if (!promoted) {
        // Keep initialContent rendered until Y.Doc finishes initial sync so body never flashes blank
        promoteCollab();
      } else {
        collabReadyRef.current = true;
        emitStatus(provider.wsconnected, "reconnect-sync");
      }
    };

    const metaMap = ydoc.getMap<string>("meta");
    const handleMetaObserve = (event: Y.YMapEvent<string>, tr: Y.Transaction) => {
      if (event.keysChanged.has("commentsUpdatedAt")) {
        onRemoteCommentsUpdatedRef.current?.();
      }
      if (tr.origin === "local-title") return;
      if (event.keysChanged.has("title")) {
        const nextTitle = metaMap.get("title");
        if (typeof nextTitle === "string" && nextTitle.length > 0) {
          onRemoteTitleChangeRef.current?.(nextTitle);
        }
      }
    };
    metaMap.observe(handleMetaObserve);

    provider.on("status", handleStatus);
    provider.on("sync", handleSynced);
    provider.on("connection-close", handleConnectionClose);
    provider.awareness.on("change", () => emitStatus(undefined, "awareness"));
    emitStatus(undefined, "init");

    return () => {
      disposed = true;
      recordFlightEvent("collab:unmount", { docId });
      if (composeListenerTarget) {
        composeListenerTarget.removeEventListener("compositionend", onCompositionEnd);
        composeListenerTarget = null;
      }
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("beforeunload", handlePageHide);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
      metaMap.unobserve(handleMetaObserve);
      provider.off("status", handleStatus);
      provider.off("sync", handleSynced);
      provider.off("connection-close", handleConnectionClose);
      provider.awareness.setLocalState(null);
      provider.destroy();
      ydoc.destroy();
      setCollabBundle((prev) => (prev?.provider === provider ? null : prev));
    };
  }, [collabEnabled, docId, docRevisionKey, onCollabStatusChange]);

  const editorOptions = useMemo(() => ({
      shouldRerenderOnTransaction: false,
      extensions: [
        StarterKit.configure({
          heading: { levels: [1, 2, 3, 4] },
          codeBlock: false,
          history: collabBundle ? false : undefined
        }),
        ...(collabBundle
          ? [
              Collaboration.configure({ document: collabBundle.ydoc }),
              CollaborationCursor.configure({
                provider: collabBundle.provider,
                user: { name: currentUserRef.current.name, color: currentUserRef.current.color }
              })
            ]
          : []),
        FolioCodeBlock.configure({
          onNotice: (msg: string) => onNoticeRef.current?.(msg),
          onError: (msg: string) => onErrorRef.current?.(msg)
        }),
        Placeholder.configure({
          placeholder: "输入正文、直接粘贴 Markdown / 截图，键入 / 插入块或 [[ 引用其他文档..."
        }),
        Underline,
        FolioSubscript,
        FolioSuperscript,
        TextStyle,
        Color,
        Highlight.configure({ multicolor: true }),
        TextAlign.configure({ types: ["heading", "paragraph"] }),
        Link.configure({
          openOnClick: true,
          autolink: false,
          linkOnPaste: true,
          HTMLAttributes: {
            target: "_blank",
            rel: "noopener noreferrer"
          }
        }),
        // FolioTableColumnLock 必须排在 FolioTable 之前，确保拖拽前先锁定各列宽且不抢占拖拽事件
        FolioTableColumnLock,
        FolioTable.configure({
          resizable: true,
          renderWrapper: true,
          handleWidth: 8,
          cellMinWidth: 40,
          lastColumnResizable: true
        }),
        TableRow,
        FolioTableHeader,
        FolioTableCell,
        TaskList,
        TaskItem.configure({ nested: true }),
        CalloutBlock,
        ToggleBlock,
        InlineTag,
        InlineImage.configure({
          getDocId: () => docIdRef.current,
          onPreviewImage: (src, alt) => onPreviewImageRef.current(src, alt),
          onError: (msg) => onErrorRef.current?.(msg)
        }),
        VideoBlock,
        FileAttachmentBlock,
        DrawioBlock.configure({
          getDocId: () => docIdRef.current,
          onPreviewImage: (src, alt) => onPreviewImageRef.current(src, alt),
          onError: (msg) => onErrorRef.current?.(msg)
        }),
        DocLink.configure({
          getTitleById: (id) => allDocsRef.current.find((item) => item.id === id)?.title,
          onNavigateDoc: (id) => onNavigateDocRef.current(id)
        }),
        Footnote.configure({
          onFocusFootnote: (id) => {
            setActiveFootnoteId(id);
            if (modeRef.current === "read") {
              document.getElementById(`folio-fn-${id}`)?.scrollIntoView({
                behavior: "smooth",
                block: "center"
              });
            }
          }
        }),
        MathInline,
        MathBlock,
        FolioBlockDeleteGuard,
        FolioIndentAndTab,
        FolioRichPaste,
        FolioInDocSearch,
        FolioCommentHighlights.configure({
          getThreads: () => commentsRef.current,
          getActiveThreadId: () => activeCommentIdRef.current,
          onSelectThread: (threadId) => onSelectCommentThreadRef.current?.(threadId)
        }),
        slashExtension,
        docLinkSuggestionExtension
      ],
      editable: modeRef.current === "edit",
      content: collabBundle ? undefined : initialContentRef.current,
      editorProps: {
        handlePaste: (_view: unknown, event: ClipboardEvent) => {
          const clipboard = event.clipboardData;
          if (!clipboard) {
            return false;
          }
          const pastedFiles = Array.from(clipboard.files);
          if (pastedFiles.length > 0) {
            event.preventDefault();
            void uploadAndInsertAssets(pastedFiles);
            return true;
          }
          const html = clipboard.getData("text/html");
          const plainText = clipboard.getData("text/plain");
          const trimmedPlain = plainText.trim();
          // 支持右键「剪切/复制视频」后在任意位置直接 ⌘V / Ctrl+V 粘贴移动视频
          if (editorRef.current && trimmedPlain.startsWith("__FOLIO_VIDEO__")) {
            try {
              const parsed = JSON.parse(trimmedPlain.slice("__FOLIO_VIDEO__".length)) as {
                src?: string;
                name?: string;
                width?: number | null;
              };
              if (parsed?.src) {
                event.preventDefault();
                editorRef.current
                  .chain()
                  .focus()
                  .insertContent({
                    type: "videoBlock",
                    attrs: {
                      src: parsed.src,
                      name: parsed.name || "本地视频.mp4",
                      width: typeof parsed.width === "number" ? parsed.width : null
                    }
                  })
                  .run();
                return true;
              }
            } catch {
              // fall through
            }
          }
          if (
            editorRef.current &&
            isPlainSingleUrlPaste(trimmedPlain, html)
          ) {
            const { from, to, empty, $from } = editorRef.current.state.selection;
            const linkMarkType = editorRef.current.schema.marks.link;
            if ($from.parent.type.name === "codeBlock" || !linkMarkType) {
              return false;
            }
            event.preventDefault();
            const linkMark = linkMarkType.create({ href: trimmedPlain });
            if (!empty) {
              editorRef.current
                .chain()
                .focus()
                .setLink({ href: trimmedPlain })
                .run();
            } else {
              let insertedFrom = from;
              if ($from.parent.inlineContent && $from.parent.type.allowsMarkType(linkMarkType)) {
                const tr = editorRef.current.state.tr.replaceWith(
                  from,
                  to,
                  editorRef.current.schema.text(trimmedPlain, [linkMark])
                );
                editorRef.current.view.dispatch(tr);
              } else {
                editorRef.current
                  .chain()
                  .focus()
                  .insertContent({
                    type: "paragraph",
                    content: [
                      {
                        type: "text",
                        text: trimmedPlain,
                        marks: [{ type: "link", attrs: { href: trimmedPlain } }]
                      }
                    ]
                  })
                  .run();
                insertedFrom = Math.max(1, editorRef.current.state.selection.from - trimmedPlain.length);
              }
              window.dispatchEvent(
                new CustomEvent(FOLIO_OPEN_LINK_EDITOR_EVENT, {
                  detail: {
                    href: trimmedPlain,
                    from: insertedFrom,
                    to: insertedFrom + trimmedPlain.length
                  }
                })
              );
            }
            return true;
          }
          if (!html && plainText && looksLikeMarkdown(plainText) && editorRef.current) {
            event.preventDefault();
            const convertedHtml = convertMarkdownToEditorHtml(plainText);
            editorRef.current.chain().focus().insertContent(convertedHtml).run();
            return true;
          }
          return false;
        },
        handleDrop: (_view: unknown, event: DragEvent) => {
          const files = Array.from(event.dataTransfer?.files ?? []);
          if (files.length === 0) {
            return false;
          }
          event.preventDefault();
          void uploadAndInsertAssets(files);
          return true;
        },
        handleKeyDown: (
          view: {
            state: {
              selection: {
                empty: boolean;
                from: number;
                $from?: { depth: number; parent: { type: { name: string } } };
              };
            };
            composing?: boolean;
          },
          event: KeyboardEvent
        ) => {
          if (!modeRef.current || modeRef.current !== "edit") return false;
          if (
            event.isComposing ||
            view.composing ||
            event.shiftKey ||
            event.metaKey ||
            event.ctrlKey ||
            event.altKey
          ) {
            return false;
          }
          const { selection } = view.state;
          if (!selection.empty || selection.from !== 1) {
            return false;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            onFocusTitleFromStartRef.current?.();
            return true;
          }
          if (
            event.key === "Backspace" &&
            selection.$from?.depth === 1 &&
            (selection.$from.parent.type.name === "paragraph" ||
              selection.$from.parent.type.name === "heading")
          ) {
            event.preventDefault();
            onFocusTitleFromStartRef.current?.();
            return true;
          }
          return false;
        }
      },
      onUpdate: ({ editor: activeEditor, transaction }: { editor: Editor; transaction: { docChanged?: boolean; getMeta: (key: string) => unknown } }) => {
        if (!transaction?.docChanged) {
          return;
        }
        const isCollabSync = Boolean(
          transaction?.getMeta("y-sync$") || transaction?.getMeta("y-sync")
        );
        if (!collabBundleRef.current && collabEnabledRef.current && !isCollabSync && activeEditor.isEditable) {
          preSyncDirtyRef.current = true;
        }
        if (collabEnabledRef.current && collabBundleRef.current && !collabReadyRef.current && (isCollabSync || !activeEditor.isEditable)) {
          // 协同首次同步完成前忽略非用户主动输入的初始化事件，防止把空白编辑器误存成未同步草稿
          return;
        }
        if (collabEnabledRef.current && collabBundleRef.current && !collabReadyRef.current && navigator.onLine) {
          // 在线建连握手瞬间，若文档为空壳同样忽略
          const docText = activeEditor.state.doc.textContent.trim();
          if (!docText && activeEditor.state.doc.childCount <= 1) {
            return;
          }
        }
        if (updateDebounceRef.current !== null) {
          window.clearTimeout(updateDebounceRef.current);
        }
        updateDebounceRef.current = window.setTimeout(() => {
          updateDebounceRef.current = null;
          if (activeEditor.isDestroyed) {
            return;
          }
          const latestJson = activeEditor.getJSON() as ProseMirrorNode;
          if (!isCollabSync || activeEditor.isEditable) {
            onContentChangeRef.current(latestJson, {
              collabMode: collabEnabledRef.current,
              collabSynced: collabEnabledRef.current ? collabReadyRef.current : true,
              isLocalEdit: !isCollabSync
            });
          }
          const { headings, footnotes: nextFootnotes } = extractDocMetadata(activeEditor);
          onOutlineChangeRef.current(headings);
          setFootnotes(nextFootnotes);
          setRelationsDocContent(latestJson);
        }, 160);
      }
  }), [collabBundle, slashExtension, docLinkSuggestionExtension, uploadAndInsertAssets]);

  const editor = useEditor(editorOptions, [docId, docRevisionKey, collabBundle]);

  useLayoutEffect(() => {
    if (!collabBundle || !editor || editor.isDestroyed) {
      return;
    }
    const hasCollabExt = editor.extensionManager.extensions.some((ext) => ext.name === "collaboration");
    if (!hasCollabExt) {
      return;
    }
    const { provider, ydoc } = collabBundle;
    const seedIfEmpty = (synced: boolean) => {
      if (!synced || editor.isDestroyed) {
        return;
      }
      const fragment = ydoc.getXmlFragment("default");
      const seedDoc = initialContentRef.current;
      const metaMap = ydoc.getMap<string>("meta");
      let preSyncMerged = false;
      if (pendingPreSyncContentRef.current) {
        const preSyncContent = pendingPreSyncContentRef.current;
        pendingPreSyncContentRef.current = null;
        preSyncDirtyRef.current = false;
        preSyncMerged = true;
        editor.commands.setContent(preSyncContent, false);
      } else if (fragment.length === 0 && metaMap.get("seeded") !== "1" && (seedDoc.content?.length ?? 0) > 0) {
        ydoc.transact(() => {
          metaMap.set("seeded", "1");
        }, "local-seed");
        editor.commands.setContent(seedDoc, false);
      }
      const remoteTitle = metaMap.get("title");
      if (typeof remoteTitle === "string" && remoteTitle.trim()) {
        onRemoteTitleChangeRef.current?.(remoteTitle);
      } else if (initialTitleRef.current.trim()) {
        ydoc.transact(() => {
          metaMap.set("title", initialTitleRef.current);
        }, "local-title");
      }
      collabReadyRef.current = true;
      const localClientId = ydoc.clientID;
      const peers: Array<{ clientId: number; name: string; color: string; isSelf: boolean }> = [];
      provider.awareness.getStates().forEach((state, clientId) => {
        const user = (state as { user?: { name?: string; color?: string } })?.user;
        if (user?.name) {
          peers.push({
            clientId,
            name: user.name,
            color: user.color || "#2563eb",
            isSelf: clientId === localClientId
          });
        }
      });
      peers.sort((a, b) => Number(b.isSelf) - Number(a.isSelf));
      onCollabStatusChangeRef.current?.({
        connected: provider.wsconnected,
        synced: provider.wsconnected && provider.synced,
        peers,
        reason: "initial-sync",
        preSyncMerged
      });
      recordFlightEvent("collab:seed", { docId, preSync: preSyncMerged, nodes: editor.state.doc.childCount });
      const { headings, footnotes: nextFootnotes } = extractDocMetadata(editor);
      onOutlineChangeRef.current(headings);
      setFootnotes(nextFootnotes);
      setRelationsDocContent(editor.getJSON() as ProseMirrorNode);

      if (pendingRestoreSelectionRef.current) {
        const { from, to } = pendingRestoreSelectionRef.current;
        pendingRestoreSelectionRef.current = null;
        const maxPos = editor.state.doc.content.size;
        try {
          editor.commands.setTextSelection({
            from: Math.min(Math.max(1, from), maxPos),
            to: Math.min(Math.max(1, to), maxPos)
          });
          editor.view.focus();
        } catch {
          // ignore if document structure shifted concurrently
        }
      }
      if (pendingScrollTopRef.current !== null) {
        const pane = surfaceRef.current?.closest(".editor-pane") as HTMLElement | null;
        if (pane) {
          pane.scrollTop = pendingScrollTopRef.current;
        }
        pendingScrollTopRef.current = null;
      }
    };
    if (provider.synced) {
      seedIfEmpty(true);
    } else {
      provider.on("sync", seedIfEmpty);
    }
    return () => {
      provider.off("sync", seedIfEmpty);
    };
  }, [collabBundle, editor, onOutlineChange]);

  useEffect(() => {
    if (!collabBundle) {
      return;
    }
    collabBundle.provider.awareness.setLocalStateField("user", {
      name: currentUser.name,
      color: currentUser.color
    });
  }, [collabBundle, currentUser.name, currentUser.color]);

  useEffect(() => {
    editorRef.current = editor;
    onEditorReadyRef.current?.(editor);
    if (!editor) {
      return;
    }
    recordFlightEvent("editor:mount", { docId, collab: Boolean(collabBundle), mode: modeRef.current });
    const { headings, footnotes: nextFootnotes } = extractDocMetadata(editor);
    onOutlineChangeRef.current(headings);
    setFootnotes(nextFootnotes);
    setRelationsDocContent(editor.getJSON() as ProseMirrorNode);
    return () => {
      recordFlightEvent("editor:cleanup", { docId });
      if (updateDebounceRef.current !== null) {
        window.clearTimeout(updateDebounceRef.current);
        updateDebounceRef.current = null;
      }
      onEditorReadyRef.current?.(null);
    };
  }, [editor, docId]);

  useEffect(() => {
    if (!editor) {
      return;
    }
    recordFlightEvent("editor:mode", { docId: docIdRef.current, mode });
    editor.setEditable(mode === "edit", false);
    if (mode === "read") {
      clearTableResizeHandle(editor);
    }
    const modeChangedToEdit = prevModeRef.current !== "edit" && mode === "edit";
    const shouldInitialAutoFocus = mode === "edit" && !didInitialAutoFocusRef.current;
    prevModeRef.current = mode;
    setSelectionBubble((prev) => ({ ...prev, open: false }));
    if ((modeChangedToEdit || shouldInitialAutoFocus) && mode === "edit" && !editor.isDestroyed) {
      didInitialAutoFocusRef.current = true;
      const activeTag = document.activeElement?.tagName;
      if (activeTag !== "INPUT" && activeTag !== "TEXTAREA") {
        window.requestAnimationFrame(() => {
          if (!editor.isDestroyed && editor.isEditable) {
            const isEmpty = editor.state.doc.textContent.trim().length === 0;
            editor.commands.focus(isEmpty ? "start" : undefined);
          }
        });
      }
    }
  }, [editor, mode]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) {
      return;
    }
    editor.view.dispatch(editor.state.tr.setMeta(FolioCommentHighlightKey, { updated: true }));
    const resolved = resolveCommentAnchors(editor.state.doc, comments);
    const nextStatuses: Record<string, CommentAnchorStatus> = {};
    for (const [id, info] of resolved.entries()) {
      nextStatuses[id] = info.status;
    }
    onCommentAnchorStatusesChangeRef.current?.(nextStatuses);
  }, [editor, comments, activeCommentId]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    let timer: number | null = null;
    const syncAnchors = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
      }
      timer = window.setTimeout(() => {
        timer = null;
        if (editor.isDestroyed || commentsRef.current.length === 0) return;
        const resolved = resolveCommentAnchors(editor.state.doc, commentsRef.current);
        const nextStatuses: Record<string, CommentAnchorStatus> = {};
        for (const [id, info] of resolved.entries()) {
          nextStatuses[id] = info.status;
        }
        onCommentAnchorStatusesChangeRef.current?.(nextStatuses);
      }, 320);
    };
    editor.on("update", syncAnchors);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      editor.off("update", syncAnchors);
    };
  }, [editor]);

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const handleCopyOrCut = (event: ClipboardEvent, isCut: boolean) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea")) return;
      if (editor && !editor.isDestroyed && event.clipboardData) {
        const sel = editor.state.selection as { node?: { type?: { name?: string }; attrs?: Record<string, unknown> }; from: number; to: number };
        if (sel.node?.type?.name === "videoBlock") {
          const payload = {
            src: String(sel.node.attrs?.src ?? ""),
            name: String(sel.node.attrs?.name ?? "本地视频.mp4"),
            width: typeof sel.node.attrs?.width === "number" ? sel.node.attrs.width : null
          };
          event.preventDefault();
          event.clipboardData.setData("text/plain", `__FOLIO_VIDEO__${JSON.stringify(payload)}`);
          if (isCut && editor.isEditable) {
            editor.view.dispatch(editor.state.tr.delete(sel.from, sel.to));
          }
          return;
        }
      }
      if (isCut) return;
      const extracted = extractSelectedMarkdownWithLatex(editor);
      if (!extracted || !extracted.hasMath || !event.clipboardData) {
        return;
      }
      event.preventDefault();
      event.clipboardData.setData("text/plain", extracted.plainText);
    };
    const handleCopy = (event: ClipboardEvent) => handleCopyOrCut(event, false);
    const handleCut = (event: ClipboardEvent) => handleCopyOrCut(event, true);
    surface.addEventListener("copy", handleCopy);
    surface.addEventListener("cut", handleCut);
    return () => {
      surface.removeEventListener("copy", handleCopy);
      surface.removeEventListener("cut", handleCut);
    };
  }, [editor]);

  useEffect(() => {
    if (mode === "edit") {
      setSelectionBubble((prev) => (prev.open ? { ...prev, open: false } : prev));
    }

    const handleReadContextMenu = (event: MouseEvent) => {
      if (mode !== "read" || !editor) return;
      const surface = surfaceRef.current;
      if (!surface || !surface.contains(event.target as Node)) return;
      const domSelection = window.getSelection();
      if (!domSelection || domSelection.isCollapsed || domSelection.rangeCount === 0) {
        setSelectionBubble((prev) => (prev.open ? { ...prev, open: false } : prev));
        return;
      }
      const range = domSelection.getRangeAt(0);
      const insideEditor = surface.contains(range.commonAncestorContainer);
      const extracted = extractSelectedMarkdownWithLatex(editor);
      const selectedText = (extracted?.plainText || domSelection.toString()).trim();
      if (!selectedText || !insideEditor) {
        setSelectionBubble((prev) => (prev.open ? { ...prev, open: false } : prev));
        return;
      }
      event.preventDefault();
      const rawDomQuote = domSelection.toString().trim();
      let pmFrom = editor.state.selection.from;
      let pmTo = editor.state.selection.to;
      if (pmTo <= pmFrom) {
        try {
          const startPos = editor.view.posAtDOM(range.startContainer, range.startOffset);
          const endPos = editor.view.posAtDOM(range.endContainer, range.endOffset);
          pmFrom = Math.min(startPos, endPos);
          pmTo = Math.max(startPos, endPos);
        } catch {
          // keep fallback selection
        }
      }
      const cleanQuote =
        pmTo > pmFrom
          ? editor.state.doc.textBetween(pmFrom, pmTo, " ").trim() || rawDomQuote || selectedText
          : rawDomQuote || selectedText;
      setSelectionBubble({
        open: true,
        text: extracted?.hasMath ? selectedText : cleanQuote,
        from: pmFrom,
        to: pmTo,
        top: event.clientY + 42,
        left: event.clientX
      });
    };

    const handleGlobalDismiss = (event: MouseEvent) => {
      if (mode !== "read") return;
      const target = event.target as HTMLElement | null;
      if (target?.closest(".selection-bubble")) return;
      setSelectionBubble((prev) => (prev.open ? { ...prev, open: false } : prev));
    };
    const handleKeyDismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSelectionBubble((prev) => (prev.open ? { ...prev, open: false } : prev));
      }
    };

    document.addEventListener("contextmenu", handleReadContextMenu);
    document.addEventListener("mousedown", handleGlobalDismiss);
    document.addEventListener("keydown", handleKeyDismiss);
    return () => {
      document.removeEventListener("contextmenu", handleReadContextMenu);
      document.removeEventListener("mousedown", handleGlobalDismiss);
      document.removeEventListener("keydown", handleKeyDismiss);
    };
  }, [editor, mode, canComment]);

  const handleQuickFootnoteAt = (insertPos: number, rawQuote: string) => {
    if (!editor) {
      return;
    }
    const id = `fn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const snippet = rawQuote.slice(0, 48);
    const initialContent = `${snippet}：`;
    editor
      .chain()
      .focus()
      .setTextSelection(insertPos)
      .insertContent({
        type: "footnote",
        attrs: { id, content: initialContent }
      })
      .run();
    setActiveFootnoteId(id);
    setSelectionBubble((prev) => ({ ...prev, open: false }));
    window.setTimeout(() => {
      window.requestAnimationFrame(() => {
        window.dispatchEvent(
          new CustomEvent(FOLIO_EDIT_FOOTNOTE_EVENT, {
            detail: { id, initialContent }
          })
        );
      });
    }, 0);
  };

  const handleCopySelection = () => {
    const extracted = extractSelectedMarkdownWithLatex(editor);
    const textToCopy = (extracted?.plainText || selectionBubble.text || "").trim();
    if (!textToCopy) return;
    void copyTextWithFallback(textToCopy).then((ok) => {
      if (ok) {
        onNoticeRef.current?.("已复制");
      } else {
        onErrorRef.current?.("复制失败，请检查浏览器剪贴板权限");
      }
    });
    setSelectionBubble((prev) => ({ ...prev, open: false }));
  };

  const handleQuickComment = () => {
    if (!selectionBubble.open) {
      return;
    }
    let prefix: string | undefined;
    let suffix: string | undefined;
    if (editor && !editor.isDestroyed) {
      const docSize = editor.state.doc.content.size;
      const pStart = Math.max(1, selectionBubble.from - 32);
      const pEnd = Math.min(docSize, selectionBubble.from);
      const sStart = Math.min(docSize, selectionBubble.to);
      const sEnd = Math.min(docSize, selectionBubble.to + 32);
      if (pEnd > pStart) {
        prefix = editor.state.doc.textBetween(pStart, pEnd, "\n").slice(-28);
      }
      if (sEnd > sStart) {
        suffix = editor.state.doc.textBetween(sStart, sEnd, "\n").slice(0, 28);
      }
    }
    onRequestCommentRef.current({
      quote: selectionBubble.text,
      from: selectionBubble.from,
      to: selectionBubble.to,
      prefix,
      suffix,
      kind: "comment"
    });
    setSelectionBubble((prev) => ({ ...prev, open: false }));
    window.getSelection()?.removeAllRanges();
  };

  useImperativeHandle(
    ref,
    () => ({
      scrollToPos: (pos: number) => {
        if (!editor) {
          return;
        }
        const clampedPos = Math.min(Math.max(pos + 1, 1), editor.state.doc.content.size);
        const dom = editor.view.domAtPos(clampedPos).node;
        const el = dom instanceof HTMLElement ? dom : dom.parentElement;
        const headingEl = el?.closest("h1, h2, h3, h4") ?? el;
        headingEl?.scrollIntoView({ behavior: "smooth", block: "start" });
        if (editor.isEditable) {
          try {
            editor.commands.setTextSelection(clampedPos);
          } catch {
            // ignore if selection position changed
          }
        }
      },
      scrollToHeadingSlug: (rawSlug: string) => {
        if (!editor || editor.isDestroyed) return false;
        const targetSlug = decodeURIComponent(rawSlug.replace(/^#/, "")).trim().toLowerCase();
        if (!targetSlug) return false;
        const headings = Array.from(editor.view.dom.querySelectorAll<HTMLElement>("h1, h2, h3, h4"));
        const counts = new Map<string, number>();
        for (const h of headings) {
          const text = (h.textContent || "").trim();
          const base = slugifyHeading(text) || "section";
          const idx = counts.get(base) ?? 0;
          counts.set(base, idx + 1);
          const slug = idx === 0 ? base : `${base}-${idx + 1}`;
          if (slug === targetSlug || text.toLowerCase() === targetSlug) {
            h.scrollIntoView({ behavior: "smooth", block: "start" });
            h.classList.remove("heading-jump-pulse");
            void h.offsetWidth;
            h.classList.add("heading-jump-pulse");
            window.setTimeout(() => h.classList.remove("heading-jump-pulse"), 2200);
            return true;
          }
        }
        return false;
      },
      jumpToSearchText: (query: string) => {
        if (!editor || editor.isDestroyed) return false;
        return highlightSearchMatchOnce(editor, query);
      },
      scrollToCommentThread: (threadId: string) => {
        const surface = surfaceRef.current;
        if (!surface) {
          return;
        }
        const anchorEl = surface.querySelector<HTMLElement>(
          `[data-comment-thread-id="${CSS.escape(threadId)}"]`
        );
        if (anchorEl) {
          anchorEl.scrollIntoView({ behavior: "smooth", block: "center" });
          anchorEl.classList.remove("comment-anchor-pulse");
          void anchorEl.offsetWidth;
          anchorEl.classList.add("comment-anchor-pulse");
          return;
        }
      },
      scrollToCollabPeer: (clientId: number) => {
        if (!collabBundle || !editor || editor.isDestroyed) return;
        const state = collabBundle.provider.awareness.getStates().get(clientId) as
          | { user?: { name?: string }; cursor?: { head?: unknown } }
          | undefined;
        const peerName = state?.user?.name || "协作者";
        const labels = Array.from(
          editor.view.dom.querySelectorAll<HTMLElement>(".collaboration-cursor__label")
        );
        const matchLabel = labels.find((el) => el.textContent?.trim() === peerName);
        if (matchLabel) {
          matchLabel.scrollIntoView({ behavior: "smooth", block: "center" });
          return;
        }
        onNoticeRef.current?.(`${peerName} 当前未在正文中定位光标`);
      },
      pickImage: () => fileInputRef.current?.click(),
      pickVideo: () => videoInputRef.current?.click(),
      pickFile: () => attachmentInputRef.current?.click(),
      insertFootnote: () => {
        if (editor) {
          insertFootnote(editor);
        }
      },
      insertDrawio: () => {
        if (editor) {
          insertDrawio(editor);
        }
      },
      openInDocSearch: () => {
        setInDocSearchOpen(true);
      },
      getLatestJSON: () => {
        if (!editor || editor.isDestroyed) {
          return null;
        }
        return editor.getJSON() as ProseMirrorNode;
      },
      setCollabTitle: (title: string) => {
        if (!collabBundle) return;
        const metaMap = collabBundle.ydoc.getMap<string>("meta");
        if (metaMap.get("title") === title) return;
        collabBundle.ydoc.transact(() => {
          metaMap.set("title", title);
        }, "local-title");
      },
      focusStart: () => {
        if (!editor || editor.isDestroyed) return;
        editor.chain().focus("start").run();
      }
    }),
    [editor, collabBundle, insertFootnote, insertDrawio]
  );

  useEffect(() => {
    if (!editor || editor.isDestroyed || mode !== "read") {
      setHoverHeadingAnchor(null);
      return;
    }
    const domRoot = editor.view.dom;
    const clearTimer = () => {
      if (hideHeadingAnchorTimerRef.current !== null) {
        window.clearTimeout(hideHeadingAnchorTimerRef.current);
        hideHeadingAnchorTimerRef.current = null;
      }
    };
    const computeSlug = (targetHeading: HTMLElement): string => {
      const headings = Array.from(domRoot.querySelectorAll<HTMLElement>("h1, h2, h3, h4"));
      const counts = new Map<string, number>();
      for (const h of headings) {
        const text = (h.textContent || "").trim();
        const base = slugifyHeading(text) || "section";
        const idx = counts.get(base) ?? 0;
        counts.set(base, idx + 1);
        const slug = idx === 0 ? base : `${base}-${idx + 1}`;
        if (h === targetHeading) return slug;
      }
      return slugifyHeading((targetHeading.textContent || "").trim()) || "section";
    };
    const onMouseOver = (event: MouseEvent) => {
      const heading = (event.target as HTMLElement | null)?.closest<HTMLElement>("h1, h2, h3, h4");
      if (!heading || !domRoot.contains(heading)) return;
      clearTimer();
      const rect = heading.getBoundingClientRect();
      setHoverHeadingAnchor({
        top: rect.top + rect.height / 2,
        left: Math.max(12, rect.left - 24),
        slug: computeSlug(heading),
        title: (heading.textContent || "").trim()
      });
    };
    const onMouseOut = (event: MouseEvent) => {
      const related = event.relatedTarget as HTMLElement | null;
      if (related?.closest("h1, h2, h3, h4") || related?.closest(".heading-anchor-copy")) {
        return;
      }
      clearTimer();
      hideHeadingAnchorTimerRef.current = window.setTimeout(() => setHoverHeadingAnchor(null), 160);
    };
    domRoot.addEventListener("mouseover", onMouseOver);
    domRoot.addEventListener("mouseout", onMouseOut);
    return () => {
      clearTimer();
      domRoot.removeEventListener("mouseover", onMouseOver);
      domRoot.removeEventListener("mouseout", onMouseOut);
    };
  }, [editor, mode]);

  const findFootnotePosById = (id: string): { pos: number; node: ReturnType<Editor["state"]["doc"]["nodeAt"]> } | null => {
    if (!editor || editor.isDestroyed) return null;
    let found: { pos: number; node: ReturnType<Editor["state"]["doc"]["nodeAt"]> } | null = null;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "footnote" && String(node.attrs.id ?? "") === id) {
        found = { pos, node };
        return false;
      }
      return true;
    });
    return found;
  };

  const handleUpdateFootnote = (id: string, nextContent: string) => {
    if (!editor || editor.isDestroyed) {
      return;
    }
    const hit = findFootnotePosById(id);
    if (!hit?.node) {
      return;
    }
    const transaction = editor.state.tr.setNodeMarkup(hit.pos, undefined, {
      ...hit.node.attrs,
      content: nextContent
    });
    editor.view.dispatch(transaction);
  };

  const handleDeleteFootnote = (id: string) => {
    if (!editor || editor.isDestroyed) {
      return;
    }
    const hit = findFootnotePosById(id);
    if (!hit?.node) {
      return;
    }
    const transaction = editor.state.tr.delete(hit.pos, hit.pos + hit.node.nodeSize);
    editor.view.dispatch(transaction);
  };

  const menuTop = slashMenu.coords
    ? Math.min(slashMenu.coords.top, window.innerHeight - 320)
    : 120;
  const menuLeft = slashMenu.coords
    ? Math.min(slashMenu.coords.left, window.innerWidth - 300)
    : 120;
  const docLinkTop = docLinkMenu.coords
    ? Math.min(docLinkMenu.coords.top, window.innerHeight - 280)
    : 120;
  const docLinkLeft = docLinkMenu.coords
    ? Math.min(docLinkMenu.coords.left, window.innerWidth - 280)
    : 120;

  return (
    <div
      className={`editor-surface mode-${mode}`}
      ref={surfaceRef}
      onMouseDown={(event) => {
        if (mode !== "edit" || !editor || editor.isDestroyed) return;
        const target = event.target as HTMLElement | null;
        if (!target) return;
        // 点击正文下方的空白区域时，自动把光标放到正文（空文档放第一行，有内容放末尾）
        if (target === event.currentTarget || target.classList.contains("folio-prosemirror")) {
          event.preventDefault();
          const isEmpty = editor.state.doc.textContent.trim().length === 0;
          editor.commands.focus(isEmpty ? "start" : "end");
        }
      }}
    >
      <InDocSearchPanel
        editor={editor}
        open={inDocSearchOpen}
        onClose={() => setInDocSearchOpen(false)}
      />

      {hoverHeadingAnchor && mode === "read" && docNumber > 0 && (
        <button
          type="button"
          className="heading-anchor-copy"
          style={{ top: `${hoverHeadingAnchor.top}px`, left: `${hoverHeadingAnchor.left}px` }}
          title={`复制章节链接：${hoverHeadingAnchor.title}`}
          aria-label="复制章节链接"
          onMouseEnter={() => {
            if (hideHeadingAnchorTimerRef.current !== null) {
              window.clearTimeout(hideHeadingAnchorTimerRef.current);
              hideHeadingAnchorTimerRef.current = null;
            }
          }}
          onMouseLeave={() => {
            hideHeadingAnchorTimerRef.current = window.setTimeout(() => setHoverHeadingAnchor(null), 160);
          }}
          onClick={() => {
            const url = `${window.location.origin}/page/${docNumber}#${encodeURIComponent(hoverHeadingAnchor.slug)}`;
            void copyTextWithFallback(url).then((ok) => {
              if (ok) {
                onNoticeRef.current?.(`已复制章节链接 #${hoverHeadingAnchor.slug}`);
              }
            });
          }}
        >
          #
        </button>
      )}

      <TableFloatingBar
        editor={editor}
        mode={mode}
        onNotice={onNotice}
        onError={onError}
      />
      <LinkHoverPopover editor={editor} mode={mode} />
      <EditorContextMenu
        editor={editor}
        mode={mode}
        surfaceRef={surfaceRef}
        onPreviewImage={(src, alt) => onPreviewImageRef.current(src, alt)}
        onQuickFootnoteAt={handleQuickFootnoteAt}
        onNotice={onNotice}
        onError={onError}
      />

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        style={{ display: "none" }}
        onChange={(event) => {
          const selectedFiles = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (selectedFiles.length > 0) {
            void uploadAndInsertAssets(selectedFiles);
          }
        }}
      />

      <input
        ref={videoInputRef}
        type="file"
        accept="video/*"
        style={{ display: "none" }}
        onChange={(event) => {
          const selectedFiles = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (selectedFiles.length > 0) {
            void uploadAndInsertAssets(selectedFiles);
          }
        }}
      />

      <input
        ref={attachmentInputRef}
        type="file"
        multiple
        style={{ display: "none" }}
        onChange={(event) => {
          const selectedFiles = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (selectedFiles.length > 0) {
            void uploadAndInsertAssets(selectedFiles);
          }
        }}
      />

      <EditorContent editor={editor} className="folio-prosemirror" />

      <FootnoteSection
        footnotes={footnotes}
        activeFootnoteId={activeFootnoteId}
        readOnly={mode === "read"}
        onUpdateFootnote={handleUpdateFootnote}
        onJumpToFootnote={(pos) => {
          if (!editor) {
            return;
          }
          const clampedPos = Math.min(Math.max(pos + 1, 1), editor.state.doc.content.size);
          if (editor.isEditable) {
            editor.chain().focus().setTextSelection(clampedPos).scrollIntoView().run();
          } else {
            const dom = editor.view.domAtPos(clampedPos).node;
            const el = dom instanceof HTMLElement ? dom : dom.parentElement;
            el?.scrollIntoView({ behavior: "smooth", block: "center" });
          }
        }}
        onDeleteFootnote={handleDeleteFootnote}
      />

      <DocumentRelations
        currentDocId={docId}
        currentDocContent={relationsDocContent}
        treeItems={treeItems}
        allDocs={allDocs}
        onNavigateDoc={onNavigateDoc}
      />

      <SelectionBubble
        mode={mode}
        selection={selectionBubble}
        canComment={canComment}
        onCopySelection={handleCopySelection}
        onQuickComment={handleQuickComment}
      />

      {docLinkMenu.open && mode === "edit" && (
        <div
          className="slash-menu"
          style={{ top: `${Math.max(docLinkTop, 16)}px`, left: `${Math.max(docLinkLeft, 16)}px` }}
        >
          <div className="slash-menu-header">
            双链引用文档{docLinkMenu.query ? ` · “${docLinkMenu.query}”` : ""}
          </div>
          {docLinkMenu.items.length === 0 ? (
            <div className="slash-menu-empty">无匹配文档</div>
          ) : (
            docLinkMenu.items.map((item, index) => (
              <button
                key={item.id}
                type="button"
                className={`slash-menu-item ${index === docLinkMenu.selectedIndex ? "selected" : ""}`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  docLinkMenu.selectItem(item);
                }}
              >
                <span className="slash-badge">[[</span>
                <span className="slash-copy">
                  <span className="slash-title">{item.title}</span>
                  <span className="slash-sub">{item.id}</span>
                </span>
              </button>
            ))
          )}
        </div>
      )}

      {slashMenu.open && (
        <div
          className="slash-menu"
          style={{ top: `${Math.max(menuTop, 16)}px`, left: `${Math.max(menuLeft, 16)}px` }}
        >
          <div className="slash-menu-header">
            插入块级元素{slashMenu.query ? ` · “${slashMenu.query}”` : ""}
          </div>
          {slashMenu.items.length === 0 ? (
            <div className="slash-menu-empty">无匹配命令</div>
          ) : (
            slashMenu.items.map((item, index) => (
              <button
                key={item.id}
                type="button"
                className={`slash-menu-item ${index === slashMenu.selectedIndex ? "selected" : ""}`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  slashMenu.selectItem(item);
                }}
              >
                <span className="slash-badge">{item.badge}</span>
                <span className="slash-copy">
                  <span className="slash-title">{item.title}</span>
                  <span className="slash-sub">{item.subtitle}</span>
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
});
