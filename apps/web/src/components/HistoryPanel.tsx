import { useEffect, useRef, useState } from "react";
import { BookmarkPlus, Clock, Eye, Pencil, RotateCcw, Tag } from "lucide-react";
import type { DocumentRevisionDetail, DocumentRevisionSummary } from "@folio/shared";
import { fetchDocHistory, fetchDocRevision, renameDocRevisionLabel } from "../api";
import { ConfirmDialog, type ConfirmDialogOptions } from "./ConfirmDialog";

interface HistoryPanelProps {
  docId: string;
  historyRefreshKey: number;
  canEdit?: boolean;
  onCreateManualSnapshot: () => Promise<void>;
  onOpenSnapshotModal: (detail: DocumentRevisionDetail) => void;
  onRestoreRevision: (hash: string) => Promise<void>;
}

async function handleSaveLabel(docId: string, hash: string, label: string) {
  await renameDocRevisionLabel(docId, hash, label);
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return iso;
  }
}

export function HistoryPanel(props: HistoryPanelProps) {
  const {
    docId,
    historyRefreshKey,
    canEdit = true,
    onCreateManualSnapshot,
    onOpenSnapshotModal,
    onRestoreRevision
  } = props;
  const [revisions, setRevisions] = useState<DocumentRevisionSummary[]>([]);
  const [selectedHash, setSelectedHash] = useState<string | null>(null);
  const [detail, setDetail] = useState<DocumentRevisionDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [creatingSnapshot, setCreatingSnapshot] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [editingLabelHash, setEditingLabelHash] = useState<string | null>(null);
  const [labelDraft, setLabelDraft] = useState("");
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogOptions | null>(null);
  const prevDocIdRef = useRef(docId);

  useEffect(() => {
    let cancelled = false;
    const docChanged = prevDocIdRef.current !== docId;
    prevDocIdRef.current = docId;
    setLoading(true);
    if (docChanged) {
      setSelectedHash(null);
      setDetail(null);
    }
    fetchDocHistory(docId)
      .then((items) => {
        if (!cancelled) {
          setRevisions(items);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [docId, historyRefreshKey]);

  const handleInspect = async (hash: string) => {
    setSelectedHash(hash);
    const rev = await fetchDocRevision(docId, hash);
    const matched = revisions.find((item) => item.hash === hash);
    const merged: DocumentRevisionDetail = { ...rev, label: matched?.label };
    setDetail(merged);
    return merged;
  };

  const handleOpenFullPreview = async (hash: string) => {
    const merged = await handleInspect(hash);
    onOpenSnapshotModal(merged);
  };

  const handleRestore = (hash: string, versionLabel: string) => {
    setConfirmDialog({
      title: "恢复历史版本",
      description: `确认将文档恢复到「${versionLabel}」吗？`,
      detail: "当前内容会自动保留在历史记录中，之后仍可随时切换回来。",
      confirmText: "恢复此版本",
      tone: "warning",
      icon: "restore",
      onConfirm: async () => {
        setRestoring(true);
        try {
          await onRestoreRevision(hash);
        } finally {
          setRestoring(false);
        }
      }
    });
  };

  return (
    <div className="history-panel">
      <div className="history-panel-head">
        <div className="rail-subtitle">共 {revisions.length} 个版本</div>
        {canEdit && (
        <button
          type="button"
          className="history-create-btn"
          disabled={creatingSnapshot}
          title="保存一个命名版本（也可连按两次 ⌘S）"
          onClick={async () => {
            setCreatingSnapshot(true);
            try {
              await onCreateManualSnapshot();
            } finally {
              setCreatingSnapshot(false);
            }
          }}
        >
          <BookmarkPlus size={12} />
          <span>{creatingSnapshot ? "保存中..." : "保存版本"}</span>
        </button>
        )}
      </div>
      {loading && revisions.length === 0 ? (
        <div className="rail-empty">加载历史记录...</div>
      ) : revisions.length === 0 ? (
        <div className="rail-empty">编辑并保存后将自动记录历史版本</div>
      ) : (
        <div className="history-list">
          {revisions.map((item, index) => (
            <div key={item.hash}>
              <div
                className={`history-item ${selectedHash === item.hash ? "selected" : ""}`}
                onClick={() => void handleInspect(item.hash)}
                onDoubleClick={() => void handleOpenFullPreview(item.hash)}
              >
                <div className="history-item-head">
                  <span className="history-hash">
                    <Clock size={11} /> {formatTime(item.date)}
                  </span>
                  {index === 0 && <span className="history-latest-pill">最新</span>}
                  <button
                    type="button"
                    className="history-rename-btn"
                    title="打开完整排版预览"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleOpenFullPreview(item.hash);
                    }}
                  >
                    <Eye size={12} />
                  </button>
                  {canEdit && (
                  <button
                    type="button"
                    className="history-rename-btn"
                    title="命名此版本"
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditingLabelHash(item.hash);
                      setLabelDraft(item.label ?? "");
                    }}
                  >
                    <Pencil size={11} />
                  </button>
                  )}
                </div>
                {item.label && (
                  <div className="history-label">
                    <Tag size={11} />
                    <span>{item.label}</span>
                  </div>
                )}
                <div className="history-msg">{item.message}</div>
                <div className="history-author">作者：{item.author}</div>
              </div>

              {editingLabelHash === item.hash && (
                <div className="history-label-editor">
                  <input
                    className="history-label-input"
                    value={labelDraft}
                    autoFocus
                    placeholder="输入版本名称，如「v2.1 评审定稿」"
                    onChange={(e) => setLabelDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        void handleSaveLabel(docId, item.hash, labelDraft).then(() => {
                          setEditingLabelHash(null);
                          setRevisions(prev => prev.map(rev => rev.hash === item.hash ? { ...rev, label: labelDraft } : rev));
                        });
                      } else if (e.key === "Escape") {
                        setEditingLabelHash(null);
                      }
                    }}
                  />
                  <div className="history-label-actions">
                    <button type="button" className="popover-btn ghost" onClick={() => setEditingLabelHash(null)}>
                      取消
                    </button>
                    <button
                      type="button"
                      className="popover-btn primary"
                      onClick={() => void handleSaveLabel(docId, item.hash, labelDraft).then(() => {
                        setEditingLabelHash(null);
                        setRevisions(prev => prev.map(rev => rev.hash === item.hash ? { ...rev, label: labelDraft } : rev));
                      })}
                    >
                      保存
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {detail && (
        <div className="history-preview-box">
          <div className="history-preview-head">
            <span>{detail.label || formatTime(detail.date)}</span>
            <div className="history-preview-btns">
              <button
                type="button"
                className="popover-btn ghost"
                onClick={() => onOpenSnapshotModal(detail)}
              >
                <Eye size={11} />
                <span>查看详情</span>
              </button>
              {canEdit && (
              <button
                type="button"
                className="popover-btn primary"
                disabled={restoring}
                onClick={() => handleRestore(detail.hash, detail.label || formatTime(detail.date))}
              >
                <RotateCcw size={11} />
                <span>{restoring ? "恢复中..." : "恢复此版本"}</span>
              </button>
              )}
            </div>
          </div>
          <pre className="markdown-preview history-md-preview">{detail.markdown}</pre>
        </div>
      )}
      <ConfirmDialog dialog={confirmDialog} onClose={() => setConfirmDialog(null)} />
    </div>
  );
}

