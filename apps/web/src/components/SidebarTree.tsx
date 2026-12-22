import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Clock,
  FileText,
  Home,
  MoreHorizontal,
  Plus,
  Search,
  Star,
  Trash2,
  X
} from "lucide-react";
import type { TreeItemSummary, UserProfile } from "@folio/shared";
import { MoveDocModal } from "./MoveDocModal";
import type { FavoriteDocEntry } from "./SearchModal";
import {
  SidebarContextMenu,
  type SidebarContextMenuTarget
} from "./SidebarContextMenu";
import { cancelScheduledPrefetch, schedulePrefetchDoc } from "../utils/docCache";
import { findAncestorIds } from "../utils/tree";

interface SidebarTreeProps {
  items: TreeItemSummary[];
  activeDocId: string | null;
  activeView: "home" | "doc" | "denied";
  workspaceDir: string;
  users: UserProfile[];
  loggedInUser: UserProfile;
  activeUserId: string;
  favoriteDocs: FavoriteDocEntry[];
  recentDocs: FavoriteDocEntry[];
  onToggleFavorite: (doc: FavoriteDocEntry) => void;
  onClearRecents: () => void;
  onOpenSpaceHome: (spaceId: string) => void;
  onOpenQuickDoc: (docId: string) => void;
  onExportDocMd: (docId: string, title: string, docNumber: number) => Promise<void>;
  onExportDocMarkdown: (docId: string, title: string, docNumber: number) => Promise<void>;
  onDuplicateDoc: (docId: string) => Promise<void>;
  onImportMarkdown: (file: File, parentId: string | null) => Promise<void>;
  onOpenShareForDoc: (docId: string) => Promise<void>;
  onSwitchUser: (userId: string) => void;
  onOpenTrash: () => void;
  onSelect: (docId: string) => void;
  onCreate: (parentId: string | null) => void;
  onRename: (docId: string, nextTitle: string) => void;
  onMoveToRoot: (docId: string) => void;
  onMoveDoc: (docId: string, targetParentId: string | null, targetIndex?: number) => Promise<void>;
  onDelete: (docId: string, title: string) => void;
}

type DropZone = "before" | "inside" | "after";

interface TreeNodeRowProps {
  item: TreeItemSummary;
  parentId: string | null;
  indexInParent: number;
  depth: number;
  activeDocId: string | null;
  renamingDocId: string | null;
  contextTargetDocId: string | null;
  draggingDocId: string | null;
  dropTarget: { docId: string; zone: DropZone } | null;
  expandedMap: Record<string, boolean>;
  onToggleExpand: (docId: string) => void;
  onOpenDocMenu: (x: number, y: number, item: TreeItemSummary, depth: number) => void;
  onOpenCreateMenu: (x: number, y: number, parentId: string | null, parentTitle: string | null) => void;
  onStartRename: (docId: string) => void;
  onFinishRename: () => void;
  onSelect: (docId: string) => void;
  onRename: (docId: string, nextTitle: string) => void;
  onDragStartDoc: (docId: string) => void;
  onDragOverRow: (docId: string, zone: DropZone) => void;
  onDropRow: (targetDocId: string, targetParentId: string | null, targetIndex: number, zone: DropZone) => void;
  onDragEndDoc: () => void;
}

function TreeNodeRow(props: TreeNodeRowProps) {
  const {
    item,
    parentId,
    indexInParent,
    depth,
    activeDocId,
    renamingDocId,
    contextTargetDocId,
    draggingDocId,
    dropTarget,
    expandedMap,
    onToggleExpand,
    onOpenDocMenu,
    onOpenCreateMenu,
    onStartRename,
    onFinishRename,
    onSelect,
    onRename,
    onDragStartDoc,
    onDragOverRow,
    onDropRow,
    onDragEndDoc
  } = props;
  const [draftTitle, setDraftTitle] = useState(item.title);

  const editing = renamingDocId === item.id;
  const hasChildren = item.children.length > 0;
  const isExpanded = expandedMap[item.id] ?? false;
  const isActive = item.id === activeDocId;
  const isMenuOpen = contextTargetDocId === item.id;
  const isDragging = draggingDocId === item.id;
  const currentDropZone = dropTarget?.docId === item.id ? dropTarget.zone : null;

  useEffect(() => {
    if (editing) {
      setDraftTitle(item.title);
    }
  }, [editing, item.title]);

  const commitRename = () => {
    const cleaned = draftTitle.trim();
    onFinishRename();
    if (cleaned && cleaned !== item.title) {
      onRename(item.id, cleaned);
    } else {
      setDraftTitle(item.title);
    }
  };

  return (
    <div className="tree-branch">
      <div
        data-doc-id={item.id}
        className={`tree-row ${isActive ? "tree-row-active" : ""} ${isMenuOpen ? "tree-row-menu-open" : ""} ${isDragging ? "tree-row-dragging" : ""} ${currentDropZone ? `tree-drop-${currentDropZone}` : ""}`}
        style={{ paddingLeft: `${10 + depth * 16}px` }}
        draggable={!editing}
        onDragStart={(event) => {
          event.dataTransfer.setData("text/folio-tree-doc", item.id);
          event.dataTransfer.effectAllowed = "move";
          onDragStartDoc(item.id);
        }}
        onDragOver={(event) => {
          if (!draggingDocId || draggingDocId === item.id) {
            return;
          }
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          const rect = event.currentTarget.getBoundingClientRect();
          const offsetY = event.clientY - rect.top;
          const ratio = offsetY / Math.max(rect.height, 1);
          const zone: DropZone = ratio < 0.28 ? "before" : ratio > 0.72 ? "after" : "inside";
          onDragOverRow(item.id, zone);
        }}
        onDrop={(event) => {
          if (!draggingDocId || draggingDocId === item.id) {
            return;
          }
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          const ratio = (event.clientY - rect.top) / Math.max(rect.height, 1);
          const zone: DropZone = ratio < 0.28 ? "before" : ratio > 0.72 ? "after" : "inside";
          onDropRow(item.id, parentId, indexInParent, zone);
        }}
        onDragEnd={onDragEndDoc}
        onMouseEnter={() => {
          schedulePrefetchDoc(item.id);
        }}
        onMouseLeave={() => {
          cancelScheduledPrefetch(item.id);
        }}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey) {
            event.preventDefault();
            window.open(`/w/${item.docNumber}`, "_blank", "noopener,noreferrer");
            return;
          }
          onSelect(item.id);
        }}
        onAuxClick={(event) => {
          if (event.button === 1) {
            event.preventDefault();
            window.open(`/w/${item.docNumber}`, "_blank", "noopener,noreferrer");
          }
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onOpenDocMenu(event.clientX, event.clientY, item, depth);
        }}
      >
        <button
          type="button"
          className={`tree-chevron ${hasChildren ? "has-children" : "leaf"}`}
          onClick={(event) => {
            event.stopPropagation();
            if (hasChildren) {
              onToggleExpand(item.id);
            }
          }}
          aria-label="展开或折叠"
        >
          {hasChildren ? (
            isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />
          ) : (
            <span className="tree-leaf-dot" />
          )}
        </button>
        <FileText size={13} className="tree-doc-icon" />

        {editing ? (
          <input
            className="tree-rename-input"
            value={draftTitle}
            autoFocus
            onClick={(event) => event.stopPropagation()}
            onChange={(event) => setDraftTitle(event.target.value)}
            onBlur={commitRename}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                commitRename();
              } else if (event.key === "Escape") {
                setDraftTitle(item.title);
                onFinishRename();
              }
            }}
          />
        ) : (
          <span
            className="tree-title"
            title={`${item.title} (#${item.docNumber})`}
            onDoubleClick={(event) => {
              event.stopPropagation();
              if (item.canEdit === false) return;
              setDraftTitle(item.title);
              onStartRename(item.id);
            }}
          >
            {item.title}
          </span>
        )}

        <div className="tree-actions" onClick={(event) => event.stopPropagation()}>
          {item.canManage === true && (
            <button
              type="button"
              title="新建子文档"
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                onOpenCreateMenu(rect.right + 4, rect.top, item.id, item.title);
              }}
            >
              <Plus size={13} />
            </button>
          )}
          <div className="tree-more-anchor">
            <button
              type="button"
              title="更多操作"
              className={isMenuOpen ? "active" : ""}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                onOpenDocMenu(rect.right + 4, rect.bottom + 4, item, depth);
              }}
            >
              <MoreHorizontal size={13} />
            </button>
          </div>
        </div>
      </div>

      {hasChildren && isExpanded && (
        <div className="tree-children" style={{ ["--guide-left" as string]: `${16 + depth * 16}px` }}>
          {item.children.map((child, childIdx) => (
            <TreeNodeRow
              key={child.id}
              item={child}
              parentId={item.id}
              indexInParent={childIdx}
              depth={depth + 1}
              activeDocId={activeDocId}
              renamingDocId={renamingDocId}
              contextTargetDocId={contextTargetDocId}
              draggingDocId={draggingDocId}
              dropTarget={dropTarget}
              expandedMap={expandedMap}
              onToggleExpand={onToggleExpand}
              onOpenDocMenu={onOpenDocMenu}
              onOpenCreateMenu={onOpenCreateMenu}
              onStartRename={onStartRename}
              onFinishRename={onFinishRename}
              onSelect={onSelect}
              onRename={onRename}
              onDragStartDoc={onDragStartDoc}
              onDragOverRow={onDragOverRow}
              onDropRow={onDropRow}
              onDragEndDoc={onDragEndDoc}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function SidebarTree(props: SidebarTreeProps) {
  const {
    items,
    activeDocId,
    activeView,
    workspaceDir,
    users,
    loggedInUser,
    activeUserId,
    favoriteDocs,
    recentDocs,
    onToggleFavorite,
    onClearRecents,
    onOpenSpaceHome,
    onOpenQuickDoc,
    onExportDocMd,
    onExportDocMarkdown,
    onDuplicateDoc,
    onImportMarkdown,
    onOpenShareForDoc,
    onSwitchUser,
    onOpenTrash,
    onSelect,
    onCreate,
    onRename,
    onMoveToRoot,
    onMoveDoc,
    onDelete
  } = props;
  const [expandedMap, setExpandedMap] = useState<Record<string, boolean>>({});
  const [favOpen, setFavOpen] = useState(true);
  const [recentOpen, setRecentOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<SidebarContextMenuTarget | null>(null);
  const [renamingDocId, setRenamingDocId] = useState<string | null>(null);
  const [movingDoc, setMovingDoc] = useState<{ id: string; title: string } | null>(null);
  const [filterQuery, setFilterQuery] = useState("");
  const [showFilter, setShowFilter] = useState(false);
  const [treeScrolling, setTreeScrolling] = useState(false);
  const treeScrollTimerRef = useRef<number | null>(null);
  const [draggingDocId, setDraggingDocId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ docId: string; zone: DropZone } | null>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const mdImportInputRef = useRef<HTMLInputElement | null>(null);
  const mdImportParentIdRef = useRef<string | null>(null);
  const favoriteIds = useMemo(() => new Set(favoriteDocs.map((d) => d.id)), [favoriteDocs]);

  useEffect(() => {
    if (!activeDocId) return;
    const ancestors = findAncestorIds(items, activeDocId);
    if (ancestors.length > 0) {
      setExpandedMap((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const id of ancestors) {
          if (next[id] !== true) {
            next[id] = true;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
    window.requestAnimationFrame(() => {
      const row = sidebarRef.current?.querySelector<HTMLElement>(
        `.tree-row[data-doc-id="${CSS.escape(activeDocId)}"]`
      );
      row?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
  }, [activeDocId, items]);

  const visibleUsers = useMemo(
    () =>
      users.filter((u) => {
        if (u.spaceType === "public") return true;
        if (u.id === loggedInUser.id) return true;
        if (loggedInUser.role === "admin") return true;
        if (u.disabled) return false;
        return (u.visibleDocCount ?? 0) > 0 || u.id === activeUserId;
      }),
    [users, loggedInUser.id, loggedInUser.role, activeUserId]
  );
  const groupedSpaces = useMemo(() => {
    const publicSpaces = visibleUsers.filter((u) => u.spaceType === "public");
    const mySpace = visibleUsers.filter(
      (u) => u.spaceType !== "public" && u.id === loggedInUser.id
    );
    const teamSpaces = visibleUsers.filter(
      (u) => u.spaceType !== "public" && u.id !== loggedInUser.id
    );
    return { publicSpaces, mySpace, teamSpaces };
  }, [visibleUsers, loggedInUser.id]);

  const allBranchIds = useMemo(() => {
    const ids: string[] = [];
    const walk = (nodes: TreeItemSummary[]) => {
      for (const node of nodes) {
        if (node.children.length > 0) {
          ids.push(node.id);
          walk(node.children);
        }
      }
    };
    walk(items);
    return ids;
  }, [items]);

  useEffect(
    () => () => {
      if (treeScrollTimerRef.current !== null) {
        window.clearTimeout(treeScrollTimerRef.current);
      }
    },
    []
  );

  const handleTreeScroll = () => {
    setTreeScrolling(true);
    if (treeScrollTimerRef.current !== null) {
      window.clearTimeout(treeScrollTimerRef.current);
    }
    treeScrollTimerRef.current = window.setTimeout(() => {
      setTreeScrolling(false);
    }, 650);
  };

  const allExpanded = useMemo(
    () => allBranchIds.length > 0 && allBranchIds.every((id) => expandedMap[id] ?? false),
    [allBranchIds, expandedMap]
  );

  const toggleExpandAll = () => {
    const nextVal = !allExpanded;
    const nextMap: Record<string, boolean> = {};
    for (const id of allBranchIds) {
      nextMap[id] = nextVal;
    }
    setExpandedMap(nextMap);
  };

  const isSharedView = activeUserId === "__shared__";
  const activeUser = isSharedView
    ? { id: "__shared__", displayName: "与我共享", color: "#467cf3", spaceType: "personal" as const }
    : (visibleUsers.find((user) => user.id === activeUserId) ?? users[0]);
  const canCreateInCurrentSpace =
    !isSharedView &&
    (loggedInUser.role === "admin" ||
      activeUserId === loggedInUser.id ||
      activeUser?.spaceType === "public");

  useEffect(() => {
    if (!contextMenu) return;
    const handleClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest(".sidebar-context-menu")) {
        setContextMenu(null);
      }
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setContextMenu(null);
    };
    const handleScroll = () => setContextMenu(null);
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKey);
    window.addEventListener("scroll", handleScroll, true);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKey);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [contextMenu]);

  const clampMenuPos = (rawX: number, rawY: number, menuHeight = 320) => {
    const menuWidth = 204;
    const x = Math.min(Math.max(8, rawX), Math.max(8, window.innerWidth - menuWidth - 8));
    const y = Math.min(Math.max(8, rawY), Math.max(8, window.innerHeight - menuHeight - 8));
    return { x, y };
  };

  const openTreeDocMenu = (rawX: number, rawY: number, doc: TreeItemSummary, depth: number) => {
    const { x, y } = clampMenuPos(rawX, rawY, 340);
    setContextMenu({ kind: "tree-doc", x, y, doc, depth });
  };

  const openFavoriteDocMenu = (rawX: number, rawY: number, doc: FavoriteDocEntry) => {
    const { x, y } = clampMenuPos(rawX, rawY, 240);
    setContextMenu({ kind: "favorite-doc", x, y, doc });
  };

  const openCreateMenu = (
    rawX: number,
    rawY: number,
    parentId: string | null,
    parentTitle: string | null
  ) => {
    const { x, y } = clampMenuPos(rawX, rawY, 120);
    setContextMenu({ kind: "create-popover", x, y, parentId, parentTitle });
  };

  const contextTargetDocId =
    contextMenu?.kind === "tree-doc" ? contextMenu.doc.id : null;

  const filteredItems = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return items;
    const filterBranch = (nodes: TreeItemSummary[]): TreeItemSummary[] => {
      const out: TreeItemSummary[] = [];
      for (const node of nodes) {
        const matchedChildren = filterBranch(node.children);
        const selfMatched =
          node.title.toLowerCase().includes(q) || String(node.docNumber).includes(q.replace(/^#/, ""));
        if (selfMatched || matchedChildren.length > 0) {
          out.push({ ...node, children: matchedChildren });
        }
      }
      return out;
    };
    return filterBranch(items);
  }, [items, filterQuery]);

  const handleToggleExpand = (docId: string) => {
    setExpandedMap((prev) => ({ ...prev, [docId]: !(prev[docId] ?? false) }));
  };

  const handleDropRow = (
    targetDocId: string,
    targetParentId: string | null,
    targetIndex: number,
    zone: DropZone
  ) => {
    const movingId = draggingDocId;
    setDraggingDocId(null);
    setDropTarget(null);
    if (!movingId || movingId === targetDocId) {
      return;
    }
    if (zone === "inside") {
      setExpandedMap((prev) => ({ ...prev, [targetDocId]: true }));
      void onMoveDoc(movingId, targetDocId);
    } else if (zone === "before") {
      void onMoveDoc(movingId, targetParentId, targetIndex);
    } else {
      void onMoveDoc(movingId, targetParentId, targetIndex + 1);
    }
  };

  return (
    <aside className="sidebar" ref={sidebarRef}>
      <div className="sidebar-space-header">
        <div className="space-switcher">
          <span
            className="space-avatar"
            style={{ backgroundColor: activeUser?.color || "#2563eb" }}
          >
            {(activeUser?.displayName || "U").slice(0, 1)}
          </span>
          <select
            className="space-select"
            value={activeUserId}
            onChange={(event) => onSwitchUser(event.target.value)}
            aria-label="切换用户目录空间"
          >
            {groupedSpaces.publicSpaces.length > 0 && (
              <optgroup label="团队公共空间">
                {groupedSpaces.publicSpaces.map((user) => (
                  <option key={user.id} value={user.id}>
                    {user.displayName}
                  </option>
                ))}
              </optgroup>
            )}
            {groupedSpaces.mySpace.length > 0 && (
              <optgroup label="我的空间">
                {groupedSpaces.mySpace.map((user) => (
                  <option key={user.id} value={user.id}>
                    {user.displayName} 的空间
                  </option>
                ))}
                <option value="__shared__">与我共享</option>
              </optgroup>
            )}
            {groupedSpaces.teamSpaces.length > 0 && (
              <optgroup label="团队成员">
                {groupedSpaces.teamSpaces.map((user) => (
                  <option key={user.id} value={user.id}>
                    {user.displayName} 的空间{user.disabled ? "（已停用）" : ""}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>
        <div className="space-header-actions">
          {!isSharedView && (
            <button
              type="button"
              className={`folio-icon-btn ${activeView === "home" ? "active" : ""}`}
              data-tip="空间主页"
              aria-label="空间主页"
              onClick={() => onOpenSpaceHome(activeUserId)}
            >
              <Home size={14} />
            </button>
          )}
        </div>
      </div>

      <div className="sidebar-section-header">
        <span className="sidebar-section-title">目录</span>
        <div className="sidebar-section-actions">
          {allBranchIds.length > 0 && (
            <button
              type="button"
              className="folio-mini-btn"
              data-tip={allExpanded ? "全部折叠" : "全部展开"}
              onClick={toggleExpandAll}
            >
              {allExpanded ? <ChevronsDownUp size={12} /> : <ChevronsUpDown size={12} />}
            </button>
          )}
          <button
            type="button"
            className={`folio-mini-btn ${showFilter ? "active" : ""}`}
            data-tip="筛选目录文档"
            onClick={() => {
              setShowFilter((prev) => {
                if (prev) setFilterQuery("");
                return !prev;
              });
            }}
          >
            <Search size={12} />
          </button>
          <button
            type="button"
            className="folio-mini-btn"
            disabled={!canCreateInCurrentSpace}
            data-tip={canCreateInCurrentSpace ? "新建文档" : "仅管理员可在他人私人空间新建文档"}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              openCreateMenu(rect.right + 4, rect.bottom + 4, null, null);
            }}
          >
            <Plus size={14} />
          </button>
        </div>
      </div>

      {showFilter && (
        <div className="sidebar-filter-box">
          <Search size={12} className="sidebar-filter-icon" />
          <input
            className="sidebar-filter-input"
            value={filterQuery}
            autoFocus
            placeholder="按标题或编号筛选..."
            onChange={(event) => setFilterQuery(event.target.value)}
          />
          {filterQuery && (
            <button
              type="button"
              className="sidebar-filter-clear"
              onClick={() => setFilterQuery("")}
            >
              <X size={11} />
            </button>
          )}
        </div>
      )}

      <nav
        className={`tree-scroll ${treeScrolling ? "is-scrolling" : ""}`}
        onScroll={handleTreeScroll}
        onContextMenu={(event) => {
          event.preventDefault();
          const { x, y } = clampMenuPos(event.clientX, event.clientY, 160);
          setContextMenu({ kind: "tree-blank", x, y });
        }}
        onDragOver={(event) => {
          if (draggingDocId) {
            event.preventDefault();
          }
        }}
        onDrop={(event) => {
          if (!draggingDocId || event.target !== event.currentTarget) {
            return;
          }
          event.preventDefault();
          const movingId = draggingDocId;
          setDraggingDocId(null);
          setDropTarget(null);
          void onMoveDoc(movingId, null);
        }}
      >
        {filteredItems.length === 0 ? (
          <div className="tree-empty">
            {filterQuery ? "未匹配到相关文档" : "暂无文档，点右上角 + 新建"}
          </div>
        ) : (
          filteredItems.map((item, idx) => (
            <TreeNodeRow
              key={item.id}
              item={item}
              parentId={null}
              indexInParent={idx}
              depth={0}
              activeDocId={activeDocId}
              renamingDocId={renamingDocId}
              contextTargetDocId={contextTargetDocId}
              draggingDocId={draggingDocId}
              dropTarget={dropTarget}
              expandedMap={expandedMap}
              onToggleExpand={handleToggleExpand}
              onOpenDocMenu={openTreeDocMenu}
              onOpenCreateMenu={openCreateMenu}
              onStartRename={setRenamingDocId}
              onFinishRename={() => setRenamingDocId(null)}
              onSelect={onSelect}
              onRename={onRename}
              onDragStartDoc={(docId) => setDraggingDocId(docId)}
              onDragOverRow={(docId, zone) => setDropTarget({ docId, zone })}
              onDropRow={handleDropRow}
              onDragEndDoc={() => {
                setDraggingDocId(null);
                setDropTarget(null);
              }}
            />
          ))
        )}
      </nav>

      {contextMenu && (
        <SidebarContextMenu
          contextMenu={contextMenu}
          favoriteIds={favoriteIds}
          canCreateInCurrentSpace={canCreateInCurrentSpace}
          hasBranches={allBranchIds.length > 0}
          allExpanded={allExpanded}
          onClose={() => setContextMenu(null)}
          onCreate={onCreate}
          onDuplicateDoc={onDuplicateDoc}
          onTriggerImportMarkdown={(parentId) => {
            mdImportParentIdRef.current = parentId;
            mdImportInputRef.current?.click();
          }}
          onStartRename={setRenamingDocId}
          onToggleFavorite={onToggleFavorite}
          onStartMoveDoc={setMovingDoc}
          onMoveToRoot={onMoveToRoot}
          onOpenShareForDoc={onOpenShareForDoc}
          onExportDocMd={onExportDocMd}
          onExportDocMarkdown={onExportDocMarkdown}
          onDeleteDoc={onDelete}
          onOpenFavoriteDoc={onOpenQuickDoc}
          onToggleExpandAll={toggleExpandAll}
          onOpenFilter={() => setShowFilter(true)}
          onOpenTrash={onOpenTrash}
        />
      )}

      {movingDoc && (
        <MoveDocModal
          open={Boolean(movingDoc)}
          docId={movingDoc.id}
          docTitle={movingDoc.title}
          items={items}
          onClose={() => setMovingDoc(null)}
          onConfirmMove={async (targetParentId) => {
            await onMoveDoc(movingDoc.id, targetParentId);
          }}
        />
      )}

      <input
        ref={mdImportInputRef}
        type="file"
        accept=".md,.markdown,.txt,text/markdown,text/plain"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          void onImportMarkdown(file, mdImportParentIdRef.current);
        }}
      />

      {(recentDocs.length > 0 || favoriteDocs.length > 0) && (
        <div className="sidebar-quick-sections">
          {recentDocs.length > 0 && (
            <div className="sidebar-quick-group">
              <div className="sidebar-quick-header-row">
                <button
                  type="button"
                  className="sidebar-quick-header"
                  onClick={() => setRecentOpen((prev) => !prev)}
                >
                  {recentOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                  <Clock size={11} />
                  <span>最近访问 ({recentDocs.length})</span>
                </button>
                {recentOpen && (
                  <button
                    type="button"
                    className="sidebar-quick-clear"
                    title="清空最近访问记录"
                    onClick={onClearRecents}
                  >
                    清空
                  </button>
                )}
              </div>
              {recentOpen && (
                <div className="sidebar-quick-list">
                  {recentDocs.slice(0, 8).map((doc) => (
                    <div
                      key={doc.id}
                      className={`sidebar-quick-row ${doc.id === activeDocId ? "active" : ""}`}
                    >
                      <button
                        type="button"
                        className="sidebar-quick-item"
                        title={`${doc.title} (#${doc.docNumber}) · ⌘+单击新标签页打开`}
                        onClick={(event) => {
                          if (event.metaKey || event.ctrlKey) {
                            event.preventDefault();
                            window.open(`/w/${doc.docNumber}`, "_blank", "noopener,noreferrer");
                            return;
                          }
                          onOpenQuickDoc(doc.id);
                        }}
                        onAuxClick={(event) => {
                          if (event.button === 1) {
                            event.preventDefault();
                            window.open(`/w/${doc.docNumber}`, "_blank", "noopener,noreferrer");
                          }
                        }}
                      >
                        <FileText size={12} />
                        <span className="sidebar-quick-title">{doc.title}</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {favoriteDocs.length > 0 && (
            <div className="sidebar-quick-group">
            <div className="sidebar-quick-header-row">
              <button
                type="button"
                className="sidebar-quick-header"
                onClick={() => setFavOpen((prev) => !prev)}
              >
                {favOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                <Star size={11} />
                <span>星标收藏 ({favoriteDocs.length})</span>
              </button>
            </div>
            {favOpen && (
              <div className="sidebar-quick-list">
                {favoriteDocs.map((doc) => (
                  <div
                    key={doc.id}
                    className={`sidebar-quick-row ${doc.id === activeDocId ? "active" : ""}`}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      openFavoriteDocMenu(event.clientX, event.clientY, doc);
                    }}
                  >
                    <button
                      type="button"
                      className="sidebar-quick-item"
                      title={`${doc.title} (#${doc.docNumber}) · ⌘+单击新标签页打开`}
                      onClick={(event) => {
                        if (event.metaKey || event.ctrlKey) {
                          event.preventDefault();
                          window.open(`/w/${doc.docNumber}`, "_blank", "noopener,noreferrer");
                          return;
                        }
                        onOpenQuickDoc(doc.id);
                      }}
                      onAuxClick={(event) => {
                        if (event.button === 1) {
                          event.preventDefault();
                          window.open(`/w/${doc.docNumber}`, "_blank", "noopener,noreferrer");
                        }
                      }}
                    >
                      <FileText size={12} />
                      <span className="sidebar-quick-title">{doc.title}</span>
                    </button>
                    <button
                      type="button"
                      className="sidebar-quick-remove"
                      title="取消收藏"
                      aria-label={`取消收藏 ${doc.title}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onToggleFavorite(doc);
                      }}
                    >
                      <X size={11} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
          )}
        </div>
      )}

      <div className="sidebar-bottom-bar" title={`工作区：${workspaceDir}`}>
        <button
          type="button"
          className="sidebar-bottom-btn"
          onClick={onOpenTrash}
        >
          <Trash2 size={13} />
          <span>回收站</span>
        </button>
      </div>
    </aside>
  );
}
