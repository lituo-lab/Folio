import { useLayoutEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  Download,
  ExternalLink,
  FileText,
  FileUp,
  FolderInput,
  Link2,
  Pencil,
  Plus,
  Search,
  Shield,
  Star,
  Trash2
} from "lucide-react";
import type { TreeItemSummary } from "@folio/shared";
import type { FavoriteDocEntry } from "./SearchModal";
import { copyTextWithFallback } from "../utils/clipboard";
import { computeMenuPosition } from "../utils/menuPosition";

export type SidebarContextMenuTarget =
  | {
      kind: "tree-doc";
      x: number;
      y: number;
      doc: TreeItemSummary;
      depth: number;
    }
  | {
      kind: "favorite-doc";
      x: number;
      y: number;
      doc: FavoriteDocEntry;
    }
  | {
      kind: "tree-blank";
      x: number;
      y: number;
    }
  | {
      kind: "create-popover";
      x: number;
      y: number;
      parentId: string | null;
      parentTitle: string | null;
    };

interface SidebarContextMenuProps {
  contextMenu: SidebarContextMenuTarget;
  favoriteIds: Set<string>;
  canCreateInCurrentSpace: boolean;
  hasBranches: boolean;
  allExpanded: boolean;
  onClose: () => void;
  onCreate: (parentId: string | null) => void;
  onDuplicateDoc: (docId: string) => Promise<void>;
  onTriggerImportMarkdown: (parentId: string | null) => void;
  onStartRename: (docId: string) => void;
  onToggleFavorite: (doc: FavoriteDocEntry) => void;
  onStartMoveDoc: (doc: { id: string; title: string }) => void;
  onMoveToRoot: (docId: string) => void;
  onOpenShareForDoc: (docId: string) => Promise<void>;
  onExportDocMd: (docId: string, title: string, docNumber: number) => Promise<void>;
  onExportDocMarkdown: (docId: string, title: string, docNumber: number) => Promise<void>;
  onDeleteDoc: (docId: string, title: string) => void;
  onOpenFavoriteDoc: (docId: string) => void;
  onToggleExpandAll: () => void;
  onOpenFilter: () => void;
  onOpenTrash: () => void;
}

export function SidebarContextMenu(props: SidebarContextMenuProps) {
  const {
    contextMenu,
    favoriteIds,
    canCreateInCurrentSpace,
    hasBranches,
    allExpanded,
    onClose,
    onCreate,
    onDuplicateDoc,
    onTriggerImportMarkdown,
    onStartRename,
    onToggleFavorite,
    onStartMoveDoc,
    onMoveToRoot,
    onOpenShareForDoc,
    onExportDocMd,
    onExportDocMarkdown,
    onDeleteDoc,
    onOpenFavoriteDoc,
    onToggleExpandAll,
    onOpenFilter,
    onOpenTrash
  } = props;
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ x: contextMenu.x, y: contextMenu.y });

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setPos(computeMenuPosition(contextMenu.x, contextMenu.y, rect.width, rect.height));
  }, [contextMenu]);

  return (
    <div
      ref={menuRef}
      className="sidebar-context-menu"
      style={{ top: `${pos.y}px`, left: `${pos.x}px` }}
      role="menu"
      onContextMenu={(event) => event.preventDefault()}
    >
      {contextMenu.kind === "tree-doc" && (
        <>
          <div className="ctx-menu-meta">
            <span>#{contextMenu.doc.docNumber}</span>
            <span>
              {contextMenu.doc.visibility === "private"
                ? "仅自己可见"
                : contextMenu.doc.visibility === "workspace-read"
                  ? "团队只读"
                  : contextMenu.doc.visibility === "public"
                    ? "公开可读"
                    : "团队可编辑"}
            </span>
          </div>
          {contextMenu.doc.canManage === true && (
            <button
              type="button"
              onClick={() => {
                const target = contextMenu.doc;
                onClose();
                onCreate(target.id);
              }}
            >
              <Plus size={12} />
              <span>新建子文档</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              const target = contextMenu.doc;
              onClose();
              void onDuplicateDoc(target.id);
            }}
          >
            <Copy size={12} />
            <span>复制文档副本</span>
          </button>
          {contextMenu.doc.canManage === true && (
            <button
              type="button"
              onClick={() => {
                const target = contextMenu.doc;
                onClose();
                onTriggerImportMarkdown(target.id);
              }}
            >
              <FileUp size={12} />
              <span>导入 .md 为子文档</span>
            </button>
          )}
          {contextMenu.doc.canEdit !== false && (
            <button
              type="button"
              onClick={() => {
                const target = contextMenu.doc;
                onClose();
                onStartRename(target.id);
              }}
            >
              <Pencil size={12} />
              <span>重命名</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              const target = contextMenu.doc;
              onClose();
              onToggleFavorite({
                id: target.id,
                docNumber: target.docNumber,
                title: target.title,
                spaceOwnerId: target.spaceOwnerId
              });
            }}
          >
            <Star size={12} />
            <span>
              {favoriteIds.has(contextMenu.doc.id) ? "取消星标收藏" : "加入星标收藏"}
            </span>
          </button>
          {contextMenu.doc.canEdit !== false && (
            <>
              <div className="tree-menu-divider" />
              <button
                type="button"
                onClick={() => {
                  const target = contextMenu.doc;
                  onClose();
                  onStartMoveDoc({ id: target.id, title: target.title });
                }}
              >
                <FolderInput size={12} />
                <span>移动到...</span>
              </button>
              {contextMenu.depth > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const target = contextMenu.doc;
                    onClose();
                    onMoveToRoot(target.id);
                  }}
                >
                  <ArrowUpRight size={12} />
                  <span>移到顶层目录</span>
                </button>
              )}
            </>
          )}
          {contextMenu.doc.canManage === true && (
            <button
              type="button"
              onClick={() => {
                const target = contextMenu.doc;
                onClose();
                void onOpenShareForDoc(target.id);
              }}
            >
              <Shield size={12} />
              <span>权限与分享</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              const target = contextMenu.doc;
              onClose();
              const url = `${window.location.origin}/page/${target.docNumber}`;
              void copyTextWithFallback(url);
            }}
          >
            <Link2 size={12} />
            <span>复制直达链接</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const target = contextMenu.doc;
              onClose();
              window.open(`/page/${target.docNumber}`, "_blank", "noopener,noreferrer");
            }}
          >
            <ExternalLink size={12} />
            <span>新标签页打开</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const target = contextMenu.doc;
              onClose();
              void onExportDocMd(target.id, target.title, target.docNumber);
            }}
          >
            <Download size={12} />
            <span>导出 Markdown (.md)</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const target = contextMenu.doc;
              onClose();
              void onExportDocMarkdown(target.id, target.title, target.docNumber);
            }}
          >
            <Download size={12} />
            <span>导出压缩包 (.zip)</span>
          </button>
          {contextMenu.doc.canManage === true && (
            <>
              <div className="tree-menu-divider" />
              <button
                type="button"
                className="danger"
                onClick={() => {
                  const target = contextMenu.doc;
                  onClose();
                  onDeleteDoc(target.id, target.title);
                }}
              >
                <Trash2 size={12} />
                <span>删除（移入回收站）</span>
              </button>
            </>
          )}
        </>
      )}

      {contextMenu.kind === "favorite-doc" && (
        <>
          <div className="ctx-menu-meta">
            <span>#{contextMenu.doc.docNumber}</span>
            <span>星标收藏</span>
          </div>
          <button
            type="button"
            onClick={() => {
              const target = contextMenu.doc;
              onClose();
              onOpenFavoriteDoc(target.id);
            }}
          >
            <FileText size={12} />
            <span>当前页打开</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const target = contextMenu.doc;
              onClose();
              window.open(`/page/${target.docNumber}`, "_blank", "noopener,noreferrer");
            }}
          >
            <ExternalLink size={12} />
            <span>新标签页打开</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const target = contextMenu.doc;
              onClose();
              const url = `${window.location.origin}/page/${target.docNumber}`;
              void copyTextWithFallback(url);
            }}
          >
            <Link2 size={12} />
            <span>复制直达链接</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const target = contextMenu.doc;
              onClose();
              void onExportDocMarkdown(target.id, target.title, target.docNumber);
            }}
          >
            <Download size={12} />
            <span>导出压缩包 (.zip)</span>
          </button>
          <div className="tree-menu-divider" />
          <button
            type="button"
            onClick={() => {
              const target = contextMenu.doc;
              onClose();
              onToggleFavorite(target);
            }}
          >
            <Star size={12} />
            <span>取消星标收藏</span>
          </button>
        </>
      )}

      {contextMenu.kind === "tree-blank" && (
        <>
          {canCreateInCurrentSpace && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onCreate(null);
              }}
            >
              <Plus size={12} />
              <span>新建顶层文档</span>
            </button>
          )}
          {canCreateInCurrentSpace && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onTriggerImportMarkdown(null);
              }}
            >
              <FileUp size={12} />
              <span>导入本地 .md 文件</span>
            </button>
          )}
          {hasBranches && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onToggleExpandAll();
              }}
            >
              {allExpanded ? <ChevronsDownUp size={12} /> : <ChevronsUpDown size={12} />}
              <span>{allExpanded ? "全部折叠目录" : "全部展开目录"}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenFilter();
            }}
          >
            <Search size={12} />
            <span>筛选目录文档</span>
          </button>
          <div className="tree-menu-divider" />
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenTrash();
            }}
          >
            <Trash2 size={12} />
            <span>打开回收站</span>
          </button>
        </>
      )}

      {contextMenu.kind === "create-popover" && (
        <>
          <div className="ctx-menu-meta">
            <span>
              {contextMenu.parentTitle
                ? `在「${contextMenu.parentTitle.slice(0, 12)}」下`
                : "新建内容"}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              const parentId = contextMenu.parentId;
              onClose();
              onCreate(parentId);
            }}
          >
            <FileText size={12} />
            <span>{contextMenu.parentId ? "新建子文档" : "新建文档"}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const parentId = contextMenu.parentId;
              onClose();
              onTriggerImportMarkdown(parentId);
            }}
          >
            <FileUp size={12} />
            <span>从 .md 文档导入</span>
          </button>
        </>
      )}
    </div>
  );
}
