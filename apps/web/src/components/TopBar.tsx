import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  CloudOff,
  Download,
  Eye,
  History,
  Keyboard,
  ListTree,
  Maximize2,
  MessageSquare,
  Minimize2,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Printer,
  Search,
  Share2,
  Star,
  Trash2
} from "lucide-react";
import type { DocumentRecord } from "@folio/shared";
import type { FavoriteDocEntry } from "./SearchModal";

export type SaveStatusKind =
  | "idle"
  | "saving"
  | "saved"
  | "local-draft"
  | "offline-draft"
  | "error"
  | "conflict";

interface TopBarProps {
  activeDoc: DocumentRecord | null;
  titleDraft: string;
  spaceDisplayName: string;
  breadcrumbItems: Array<{ id: string; title: string }>;
  leftSidebarOpen: boolean;
  rightRailOpen: boolean;
  railTab: "comments" | "history";
  tocPinned: boolean;
  widePage: boolean;
  mode: "edit" | "read";
  canEditActiveDoc: boolean;
  canCommentActiveDoc: boolean;
  canManageActiveDoc: boolean;
  visiblePeers: Array<{ clientId: number; name: string; color: string; isSelf: boolean }>;
  saveState: SaveStatusKind;
  saveFlash: boolean;
  lastSavedAt: string | null;
  openCommentCount: number;
  moreMenuOpen: boolean;
  isFavorite: boolean;
  onToggleLeftSidebar: () => void;
  onSelectDoc: (docId: string) => void;
  onCopyDocLink: (docNumber: number) => void;
  onChangeMode: (mode: "edit" | "read") => void;
  onFlushSave: () => void;
  onOpenSearch: () => void;
  onOpenShare: () => void;
  onOpenRailTab: (tab: "outline" | "comments" | "history") => void;
  onToggleRightRail: () => void;
  onToggleMoreMenu: () => void;
  onCloseMoreMenu: () => void;
  onToggleFavorite: (doc: FavoriteDocEntry) => void;
  onToggleWidePage: () => void;
  onExportMarkdown: () => void;
  onPrint: () => void;
  onOpenShortcuts: () => void;
  onDeleteDoc: (docId: string, title: string) => void;
}

export function TopBar(props: TopBarProps) {
  const {
    activeDoc,
    titleDraft,
    spaceDisplayName,
    breadcrumbItems,
    leftSidebarOpen,
    rightRailOpen,
    railTab,
    widePage,
    mode,
    canEditActiveDoc,
    canCommentActiveDoc,
    canManageActiveDoc,
    visiblePeers,
    saveState,
    saveFlash,
    lastSavedAt,
    openCommentCount,
    moreMenuOpen,
    isFavorite,
    onToggleLeftSidebar,
    onSelectDoc,
    onCopyDocLink,
    onChangeMode,
    onFlushSave,
    onOpenSearch,
    onOpenShare,
    onOpenRailTab,
    onToggleMoreMenu,
    onCloseMoreMenu,
    onToggleFavorite,
    onToggleWidePage,
    onExportMarkdown,
    onPrint,
    onOpenShortcuts,
    onDeleteDoc
  } = props;

  const showSavePill =
    Boolean(activeDoc) &&
    canEditActiveDoc &&
    (saveFlash || (saveState !== "saved" && saveState !== "idle" && saveState !== "saving"));

  return (
    <header className={`top-bar ${mode === "edit" ? "is-edit-mode" : ""}`}>
      <div className="top-bar-left">
        <button
          type="button"
          className="folio-icon-btn topbar-sidebar-toggle-mobile"
          data-tip={leftSidebarOpen ? "收起目录" : "展开目录"}
          aria-label="切换左侧目录"
          onClick={onToggleLeftSidebar}
        >
          {leftSidebarOpen ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
        </button>
        {activeDoc ? (
          <>
            <button
              type="button"
              className="doc-num-pill"
              data-tip="复制链接"
              onClick={() => onCopyDocLink(activeDoc.meta.docNumber)}
            >
              #{activeDoc.meta.docNumber}
            </button>
            <nav className="breadcrumb-trail" aria-label="文档路径">
              <span className="breadcrumb-space">{spaceDisplayName}</span>
              {breadcrumbItems.length > 0 ? (
                breadcrumbItems.map((crumb, idx) => {
                  const isLast = idx === breadcrumbItems.length - 1;
                  return (
                    <span key={crumb.id} className="breadcrumb-segment">
                      <ChevronRight size={12} className="breadcrumb-sep" />
                      {isLast ? (
                        <span className="breadcrumb-current">{titleDraft || crumb.title}</span>
                      ) : (
                        <button
                          type="button"
                          className="breadcrumb-link"
                          onClick={() => onSelectDoc(crumb.id)}
                        >
                          {crumb.title}
                        </button>
                      )}
                    </span>
                  );
                })
              ) : (
                <span className="breadcrumb-segment">
                  <ChevronRight size={12} className="breadcrumb-sep" />
                  <span className="breadcrumb-current">{titleDraft || activeDoc.meta.title}</span>
                </span>
              )}
            </nav>
          </>
        ) : (
          <span className="doc-id-pill">未选择文档</span>
        )}
      </div>
      <div className="top-bar-actions">
        {activeDoc && canEditActiveDoc && visiblePeers.some((peer) => !peer.isSelf) && (
          <div className="collab-cluster">
            <div className="collab-peers" aria-label="当前在线协作者">
              {visiblePeers.slice(0, 5).map((peer) => (
                <span
                  key={`${peer.clientId}-${peer.name}`}
                  className={`collab-peer-chip ${peer.isSelf ? "is-self" : ""}`}
                  data-tip={`${peer.name}${peer.isSelf ? "（当前窗口）" : " · 在线协同中"}`}
                >
                  <span
                    className="collab-peer-avatar"
                    style={{ backgroundColor: peer.color }}
                  >
                    {peer.name.slice(0, 1)}
                  </span>
                  <span className="collab-peer-name">{peer.name}</span>
                </span>
              ))}
              {visiblePeers.length > 5 && (
                <span className="collab-peer-more">+{visiblePeers.length - 5}</span>
              )}
            </div>
          </div>
        )}

        {activeDoc && (
          <div className="mode-switch" role="group" aria-label="浏览与编辑模式切换">
            <button
              type="button"
              className={`mode-switch-btn ${mode === "read" ? "active" : ""}`}
              data-tip="浏览模式"
              onClick={() => onChangeMode("read")}
            >
              <Eye size={13} />
              <span>浏览</span>
            </button>
            {canEditActiveDoc ? (
              <button
                type="button"
                className={`mode-switch-btn ${mode === "edit" ? "active" : ""}`}
                data-tip="编辑模式 (⌘E)"
                onClick={() => onChangeMode("edit")}
              >
                <Pencil size={13} />
                <span>编辑</span>
              </button>
            ) : (
              <span
                className="readonly-badge"
                data-tip={
                  canCommentActiveDoc
                    ? "当前文档仅支持浏览与评论，如需编辑请联系文档所有者"
                    : "当前文档仅支持只读浏览，如需编辑请联系文档所有者"
                }
              >
                {canCommentActiveDoc ? "可评论" : "仅查看"}
              </span>
            )}
          </div>
        )}

        {showSavePill && (
          <button
            type="button"
            className={`save-status-pill ${saveFlash && saveState === "saved" ? "save-flash" : saveState}`}
            data-tip={
              saveFlash && saveState === "saved"
                ? "已保存（800ms 内连按两次 ⌘S 可创建独立 Git 快照）"
                : saveState === "conflict"
                  ? "文档版本冲突 · 请先查看上方冲突提示"
                  : saveState === "offline-draft"
                    ? "离线状态：已暂存到本机 IndexedDB 草稿，联网后自动同步"
                    : saveState === "local-draft"
                      ? "协同未就绪：已暂存到本机草稿 · 点击尝试同步"
                      : `同步失败（上次成功 ${lastSavedAt ?? "未知"}）· 点击重试保存 (⌘S)`
            }
            aria-label="保存与同步状态"
            onClick={onFlushSave}
          >
            {saveFlash && saveState === "saved" ? (
              <CheckCircle2 size={13} />
            ) : saveState === "offline-draft" || saveState === "local-draft" ? (
              <CloudOff size={13} />
            ) : (
              <AlertTriangle size={13} />
            )}
            <span className="save-status-text">
              {saveFlash && saveState === "saved"
                ? "已保存"
                : saveState === "conflict"
                  ? "版本冲突"
                  : saveState === "offline-draft"
                    ? "离线草稿"
                    : saveState === "local-draft"
                      ? "已存本机"
                      : "同步失败·重试"}
            </span>
          </button>
        )}

        <button
          type="button"
          className="folio-icon-btn"
          data-tip="全局搜索 (⌘K)"
          aria-label="全局搜索"
          onClick={onOpenSearch}
        >
          <Search size={14} />
        </button>
        {activeDoc && (
          <button
            type="button"
            className={`folio-icon-btn ${activeDoc.meta.share?.enabled ? "active" : ""}`}
            data-tip="分享与权限"
            aria-label="权限与外部分享"
            onClick={onOpenShare}
          >
            <Share2 size={14} />
          </button>
        )}
        <button
          type="button"
          className={`folio-icon-btn ${rightRailOpen && railTab === "comments" ? "active" : ""}`}
          data-tip="评论"
          aria-label="评论与问答"
          onClick={() => onOpenRailTab("comments")}
        >
          <MessageSquare size={14} />
          {openCommentCount > 0 && <span className="icon-badge">{openCommentCount}</span>}
        </button>
        <div className="topbar-more-anchor">
          <button
            type="button"
            className={`folio-icon-btn ${moreMenuOpen ? "active" : ""}`}
            data-tip="更多"
            aria-label="更多操作"
            onClick={onToggleMoreMenu}
          >
            <MoreHorizontal size={15} />
          </button>
          {moreMenuOpen && (
            <div className="topbar-more-menu" role="menu">
              {activeDoc && (
                <button
                  type="button"
                  onClick={() => {
                    onCloseMoreMenu();
                    onToggleFavorite({
                      id: activeDoc.meta.id,
                      docNumber: activeDoc.meta.docNumber,
                      title: titleDraft || activeDoc.meta.title,
                      spaceOwnerId: activeDoc.meta.spaceOwnerId
                    });
                  }}
                >
                  <Star size={13} />
                  <span>{isFavorite ? "取消星标收藏" : "加入星标收藏"}</span>
                </button>
              )}
              {activeDoc && (
                <button
                  type="button"
                  onClick={() => {
                    onCloseMoreMenu();
                    onToggleWidePage();
                  }}
                >
                  {widePage ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                  <span>{widePage ? "切回标准页宽 (960px)" : "宽屏页宽 (1440px)"}</span>
                </button>
              )}
              {activeDoc && (
                <button
                  type="button"
                  onClick={() => {
                    onCloseMoreMenu();
                    onOpenRailTab("outline");
                  }}
                >
                  <ListTree size={13} />
                  <span>固定 / 收起文档大纲</span>
                </button>
              )}
              {activeDoc && (
                <button
                  type="button"
                  onClick={() => {
                    onCloseMoreMenu();
                    onOpenRailTab("history");
                  }}
                >
                  <History size={13} />
                  <span>历史版本与回滚 (Git)</span>
                </button>
              )}
              <div className="tree-menu-divider" />
              {activeDoc && (
                <button
                  type="button"
                  onClick={() => {
                    onCloseMoreMenu();
                    onExportMarkdown();
                  }}
                >
                  <Download size={13} />
                  <span>导出文档与附件 (.zip)</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  onCloseMoreMenu();
                  onPrint();
                }}
              >
                <Printer size={13} />
                <span>打印 / 导出 PDF</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onCloseMoreMenu();
                  onOpenShortcuts();
                }}
              >
                <Keyboard size={13} />
                <span>快捷键与手势速查 (⌘/)</span>
              </button>
              {activeDoc && canManageActiveDoc && (
                <>
                  <div className="tree-menu-divider" />
                  <button
                    type="button"
                    className="danger"
                    onClick={() => {
                      onCloseMoreMenu();
                      onDeleteDoc(activeDoc.meta.id, activeDoc.meta.title);
                    }}
                  >
                    <Trash2 size={13} />
                    <span>移入回收站</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
