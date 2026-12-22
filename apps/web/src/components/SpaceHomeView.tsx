import { useEffect, useMemo, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import Placeholder from "@tiptap/extension-placeholder";
import {
  Bell,
  Check,
  Clock,
  Copy,
  FileText,
  FolderTree,
  Pencil,
  Pin,
  Plus,
  Save,
  Sparkles,
  X
} from "lucide-react";
import type {
  DocumentVisibility,
  PermissionRequestItem,
  PermissionRequestRole,
  ProseMirrorNode,
  SpaceHomeDocSummary,
  SpaceHomePayload,
  TreeItemSummary
} from "@folio/shared";
import { createReadonlyExtensions } from "../editor/createBaseExtensions";
import { FolioRichPaste } from "../editor/richPaste";
import { copyTextWithFallback } from "../utils/clipboard";

interface SpaceHomeViewProps {
  home: SpaceHomePayload;
  canCreateInSpace: boolean;
  pendingApprovals?: PermissionRequestItem[];
  onResolveApproval?: (
    requestId: string,
    action: "approve" | "reject",
    role?: PermissionRequestRole
  ) => Promise<void>;
  onSelectDoc: (docId: string) => void;
  onCreateDoc: () => void;
  onSaveHome: (patch: {
    subtitle?: string;
    pinnedDocIds?: string[];
    content?: ProseMirrorNode;
  }) => Promise<void>;
  onNotice?: (message: string) => void;
}

const VISIBILITY_LABEL: Record<DocumentVisibility, string> = {
  private: "私密",
  "workspace-read": "团队只读",
  workspace: "团队可编辑",
  public: "公开可读"
};

function formatShortDate(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return new Date(ts).toLocaleDateString("zh-CN");
}

function flattenVisibleTree(nodes: TreeItemSummary[]): SpaceHomeDocSummary[] {
  const out: SpaceHomeDocSummary[] = [];
  const walk = (list: TreeItemSummary[], parentTitle?: string) => {
    for (const item of list) {
      out.push({
        id: item.id,
        docNumber: item.docNumber,
        spaceOwnerId: item.spaceOwnerId,
        title: item.title,
        visibility: item.visibility ?? "private",
        updatedAt: item.updatedAt,
        parentTitle
      });
      if (item.children.length > 0) {
        walk(item.children, item.title);
      }
    }
  };
  walk(nodes);
  return out;
}

function countDescendants(node: TreeItemSummary): number {
  let count = 0;
  for (const child of node.children) {
    count += 1 + countDescendants(child);
  }
  return count;
}

function HomeDirectoryPreview(props: {
  nodes: TreeItemSummary[];
  expanded: boolean;
  onSelectDoc: (docId: string) => void;
}) {
  const { nodes, expanded, onSelectDoc } = props;
  const shown = expanded ? nodes : nodes.slice(0, 10);
  return (
    <ul className="space-home-tree-list" style={{ paddingLeft: "0" }}>
      {shown.map((node) => {
        const subCount = countDescendants(node);
        return (
          <li key={node.id} className="space-home-tree-item">
            <button
              type="button"
              className="space-home-tree-row"
              onClick={() => onSelectDoc(node.id)}
            >
              <FileText size={13} className="space-home-doc-icon" />
              <span className="space-home-tree-title">{node.title}</span>
              {subCount > 0 && (
                <span className="space-home-subcount">含 {subCount} 篇</span>
              )}
              <span className="space-home-doc-num">#{node.docNumber}</span>
              <span className={`space-home-vis-tag vis-${node.visibility ?? "private"}`}>
                {VISIBILITY_LABEL[node.visibility ?? "private"]}
              </span>
              <span className="space-home-doc-time">{formatShortDate(node.updatedAt)}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function SpaceHomeView(props: SpaceHomeViewProps) {
  const {
    home,
    canCreateInSpace,
    pendingApprovals = [],
    onResolveApproval,
    onSelectDoc,
    onCreateDoc,
    onSaveHome,
    onNotice
  } = props;
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [subtitleDraft, setSubtitleDraft] = useState(home.meta.subtitle ?? "");
  const [pinPickerOpen, setPinPickerOpen] = useState(false);
  const [pinnedDraft, setPinnedDraft] = useState<string[]>(home.meta.pinnedDocIds ?? []);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [dirExpanded, setDirExpanded] = useState(false);

  useEffect(() => {
    setEditing(false);
    setPinPickerOpen(false);
    setDirExpanded(false);
    setSubtitleDraft(home.meta.subtitle ?? "");
    setPinnedDraft(home.meta.pinnedDocIds ?? []);
  }, [home.owner.id, home.meta.subtitle, home.meta.pinnedDocIds]);

  const allFlatDocs = useMemo(() => flattenVisibleTree(home.visibleTree), [home.visibleTree]);

  const extensions = useMemo(
    () => [
      ...createReadonlyExtensions({
        getDocId: () => `space_${home.owner.id}`
      }),
      Placeholder.configure({
        placeholder: "写一段空间介绍、个人简介、常用项目导航或团队公告..."
      }),
      FolioRichPaste
    ],
    [home.owner.id]
  );

  const editor = useEditor(
    {
      extensions,
      content: home.content,
      editable: editing
    },
    [home.owner.id, home.meta.updatedAt]
  );

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.setEditable(editing);
    if (editing) {
      window.requestAnimationFrame(() => {
        if (!editor.isDestroyed && editor.isEditable) {
          editor.commands.focus("end");
        }
      });
    }
  }, [editor, editing]);

  const handleSave = async () => {
    if (!editor || editor.isDestroyed) return;
    setSaving(true);
    try {
      await onSaveHome({
        subtitle: subtitleDraft,
        content: editor.getJSON() as ProseMirrorNode
      });
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePinDoc = async (docId: string) => {
    const exists = pinnedDraft.includes(docId);
    const next = exists
      ? pinnedDraft.filter((id) => id !== docId)
      : [...pinnedDraft, docId].slice(0, 12);
    setPinnedDraft(next);
    await onSaveHome({ pinnedDocIds: next });
  };

  const spaceUrl = `${window.location.origin}/${encodeURIComponent(home.owner.username)}`;
  const spaceTitle =
    home.owner.spaceType === "public"
      ? home.owner.displayName
      : `${home.owner.displayName} 的空间`;

  return (
    <div className="space-home-stage">
      <section className="space-home-hero">
        <div className="space-home-hero-main">
          <div
            className="space-home-avatar"
            style={{ backgroundColor: home.owner.color || "#2563eb" }}
          >
            {home.owner.displayName.slice(0, 1)}
          </div>
          <div className="space-home-hero-copy">
            <div className="space-home-title-row">
              <h1 className="space-home-title">{spaceTitle}</h1>
              <button
                type="button"
                className="space-home-url-pill"
                title="点击复制空间主页链接"
                onClick={() => {
                  void copyTextWithFallback(spaceUrl).then((ok) => {
                    if (ok) {
                      setCopiedUrl(true);
                      onNotice?.(`已复制空间主页 /${home.owner.username}`);
                      window.setTimeout(() => setCopiedUrl(false), 1500);
                    }
                  });
                }}
              >
                {copiedUrl ? <Check size={11} /> : <Copy size={11} />}
                <span>/{home.owner.username}</span>
              </button>
            </div>
            {editing ? (
              <input
                className="space-home-subtitle-input"
                value={subtitleDraft}
                placeholder="输入空间简介或个性签名..."
                onChange={(e) => setSubtitleDraft(e.target.value)}
              />
            ) : (
              <p className="space-home-subtitle">
                {home.meta.subtitle || `@${home.owner.username} · 共 ${home.visibleDocCount} 篇可见文档`}
              </p>
            )}
          </div>
        </div>
        <div className="space-home-hero-actions">
          <span className="space-home-stat-pill">
            {home.visibleDocCount} 篇可见 Wiki
          </span>
          {home.canEditHome && !editing && (
            <button
              type="button"
              className="popover-btn ghost"
              onClick={() => setEditing(true)}
            >
              <Pencil size={13} />
              <span>编辑主页</span>
            </button>
          )}
          {editing && (
            <>
              <button
                type="button"
                className="popover-btn ghost"
                disabled={saving}
                onClick={() => {
                  setSubtitleDraft(home.meta.subtitle ?? "");
                  if (editor && !editor.isDestroyed) {
                    editor.commands.setContent(home.content, false);
                  }
                  setEditing(false);
                }}
              >
                <X size={13} />
                <span>取消</span>
              </button>
              <button
                type="button"
                className="popover-btn primary"
                disabled={saving}
                onClick={() => void handleSave()}
              >
                <Save size={13} />
                <span>{saving ? "保存中..." : "保存主页"}</span>
              </button>
            </>
          )}
          {canCreateInSpace && (
            <button
              type="button"
              className="popover-btn primary"
              onClick={onCreateDoc}
            >
              <Plus size={13} />
              <span>新建文档</span>
            </button>
          )}
        </div>
      </section>

      <section className={`space-home-card space-home-intro ${editing ? "is-editing" : ""}`}>
        <div className="space-home-card-header">
          <span className="space-home-card-title">
            <Sparkles size={14} />
            <span>空间导读</span>
          </span>
          {editing && (
            <span className="space-home-edit-hint">支持富文本、表格、公式与 [[双链引用]]</span>
          )}
        </div>
        <div className="space-home-intro-body folio-prosemirror">
          <EditorContent editor={editor} />
        </div>
      </section>

      {home.canEditHome && pendingApprovals.length > 0 && onResolveApproval && (
        <section className="space-home-card space-home-approvals-card">
          <div className="space-home-card-header">
            <span className="space-home-card-title">
              <Bell size={14} />
              <span>待审批的访问申请 ({pendingApprovals.length})</span>
            </span>
          </div>
          <div className="space-home-approvals-list">
            {pendingApprovals.map((req) => (
              <div key={req.id} className="approval-item home-variant">
                <div className="approval-item-top">
                  <span
                    className="approval-avatar"
                    style={{ backgroundColor: req.requesterColor || "#467cf3" }}
                  >
                    {req.requesterName.slice(0, 1)}
                  </span>
                  <div className="approval-meta">
                    <div className="approval-title-line">
                      <strong>{req.requesterName}</strong> 申请访问{" "}
                      <button
                        type="button"
                        className="approval-doc-link"
                        onClick={() => onSelectDoc(req.docId)}
                      >
                        #{req.docNumber} {req.docTitle || "文档"}
                      </button>
                    </div>
                    {req.reason && <div className="approval-reason">「{req.reason}」</div>}
                  </div>
                </div>
                <div className="approval-actions">
                  <button
                    type="button"
                    className="popover-btn ghost"
                    onClick={() => void onResolveApproval(req.id, "reject")}
                  >
                    拒绝
                  </button>
                  <button
                    type="button"
                    className="popover-btn primary"
                    onClick={() => void onResolveApproval(req.id, "approve", req.requestedRole)}
                  >
                    <Check size={12} />
                    <span>
                      同意（{req.requestedRole === "editor" ? "可编辑" : req.requestedRole === "commenter" ? "可评论" : "仅阅读"}）
                    </span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {(home.pinnedDocs.length > 0 || home.canEditHome) && (
        <section className="space-home-card">
          <div className="space-home-card-header">
            <span className="space-home-card-title">
              <Pin size={14} />
              <span>置顶精选</span>
            </span>
            {home.canEditHome && allFlatDocs.length > 0 && (
              <button
                type="button"
                className="space-home-inline-btn"
                onClick={() => setPinPickerOpen((prev) => !prev)}
              >
                {pinPickerOpen ? "收起选择" : "管理置顶"}
              </button>
            )}
          </div>
          {pinPickerOpen && (
            <div className="space-home-pin-picker">
              {allFlatDocs.map((doc) => {
                const pinned = pinnedDraft.includes(doc.id);
                return (
                  <button
                    key={doc.id}
                    type="button"
                    className={`space-home-pin-chip ${pinned ? "active" : ""}`}
                    onClick={() => void handleTogglePinDoc(doc.id)}
                  >
                    <Pin size={11} />
                    <span>{doc.title}</span>
                  </button>
                );
              })}
            </div>
          )}
          {home.pinnedDocs.length === 0 ? (
            <div className="space-home-empty-hint">
              暂无置顶文档，点击「管理置顶」可将重要文档固定在这里。
            </div>
          ) : (
            <div className="space-home-pin-grid">
              {home.pinnedDocs.map((doc) => (
                <button
                  key={doc.id}
                  type="button"
                  className="space-home-pin-card"
                  onClick={() => onSelectDoc(doc.id)}
                >
                  <div className="space-home-pin-card-top">
                    <FileText size={14} className="space-home-doc-icon" />
                    <span className="space-home-doc-num">#{doc.docNumber}</span>
                    <span className={`space-home-vis-tag vis-${doc.visibility}`}>
                      {VISIBILITY_LABEL[doc.visibility]}
                    </span>
                  </div>
                  <div className="space-home-pin-card-title">{doc.title}</div>
                  <div className="space-home-pin-card-meta">
                    {doc.parentTitle ? `${doc.parentTitle} · ` : ""}
                    {formatShortDate(doc.updatedAt)}更新
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      <div className="space-home-split">
        <section className="space-home-card">
          <div className="space-home-card-header">
            <span className="space-home-card-title">
              <Clock size={14} />
              <span>最近更新</span>
            </span>
          </div>
          {home.recentDocs.length === 0 ? (
            <div className="space-home-empty-hint">该空间暂无可见文档</div>
          ) : (
            <div className="space-home-recent-list">
              {home.recentDocs.map((doc) => (
                <button
                  key={doc.id}
                  type="button"
                  className="space-home-recent-row"
                  onClick={() => onSelectDoc(doc.id)}
                >
                  <FileText size={13} className="space-home-doc-icon" />
                  <span className="space-home-recent-title">{doc.title}</span>
                  {doc.parentTitle && (
                    <span className="space-home-recent-parent">{doc.parentTitle}</span>
                  )}
                  <span className="space-home-doc-time">{formatShortDate(doc.updatedAt)}</span>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="space-home-card">
          <div className="space-home-card-header">
            <span className="space-home-card-title">
              <FolderTree size={14} />
              <span>根目录概览（共 {home.visibleDocCount} 篇可见）</span>
            </span>
            {home.visibleTree.length > 10 && (
              <button
                type="button"
                className="space-home-inline-btn"
                onClick={() => setDirExpanded((prev) => !prev)}
              >
                {dirExpanded ? "收起" : `展开全部 (${home.visibleTree.length})`}
              </button>
            )}
          </div>
          {home.visibleTree.length === 0 ? (
            <div className="space-home-empty-hint">
              {canCreateInSpace ? "点击右上角「新建文档」开始沉淀知识。" : "对方暂无向你开放的文档。"}
            </div>
          ) : (
            <HomeDirectoryPreview
              nodes={home.visibleTree}
              expanded={dirExpanded}
              onSelectDoc={onSelectDoc}
            />
          )}
        </section>
      </div>
    </div>
  );
}
