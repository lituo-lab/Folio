import { useEffect, useState } from "react";
import { RotateCcw, Trash2, X } from "lucide-react";
import type { TrashDocSummary } from "@folio/shared";
import { fetchTrash, purgeTrashItem, restoreTrashItem } from "../api";
import { ConfirmDialog, type ConfirmDialogOptions } from "./ConfirmDialog";

interface TrashModalProps {
  open: boolean;
  spaceOwnerId: string;
  spaceOwnerName: string;
  onClose: () => void;
  onRestored: (docId: string) => Promise<void>;
}

export function TrashModal(props: TrashModalProps) {
  const { open, spaceOwnerId, spaceOwnerName, onClose, onRestored } = props;
  const [items, setItems] = useState<TrashDocSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogOptions | null>(null);

  const loadTrash = () => {
    setLoading(true);
    fetchTrash(spaceOwnerId)
      .then(setItems)
      .catch(() => setItems([]))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (open) {
      loadTrash();
    }
  }, [open, spaceOwnerId]);

  if (!open) {
    return null;
  }

  const handleRestore = async (trashKey: string) => {
    const restored = await restoreTrashItem(trashKey);
    loadTrash();
    await onRestored(restored.meta.id);
  };

  const handlePurge = (item: TrashDocSummary) => {
    setConfirmDialog({
      title: "彻底永久删除文档",
      description: `确认永久删除「#${item.docNumber} ${item.title}」吗？`,
      detail: "此操作会直接从磁盘移除文档及附件，删除后不可恢复。",
      confirmText: "永久删除",
      tone: "danger",
      icon: "trash",
      onConfirm: async () => {
        await purgeTrashItem(item.trashKey);
        loadTrash();
      }
    });
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="search-modal" onClick={(event) => event.stopPropagation()}>
        <div className="search-input-row">
          <Trash2 size={16} className="search-icon" />
          <span className="modal-title-text">{spaceOwnerName} 的回收站</span>
          <button type="button" className="search-close-btn" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="search-results">
          {loading ? (
            <div className="search-empty">读取回收站...</div>
          ) : items.length === 0 ? (
            <div className="search-empty">当前目录空间回收站为空</div>
          ) : (
            items.map((item) => (
              <div key={item.trashKey} className="trash-row">
                <div className="trash-meta">
                  <span className="doc-num-badge">#{item.docNumber}</span>
                  <span className="trash-title">{item.title}</span>
                  <span className="trash-time">
                    {new Date(item.deletedAt).toLocaleString("zh-CN")}
                  </span>
                </div>
                <div className="trash-actions">
                  <button
                    type="button"
                    className="popover-btn ghost"
                    onClick={() => void handleRestore(item.trashKey)}
                  >
                    <RotateCcw size={12} /> 恢复
                  </button>
                  <button
                    type="button"
                    className="popover-btn danger"
                    onClick={() => handlePurge(item)}
                  >
                    彻底删除
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
      <ConfirmDialog dialog={confirmDialog} onClose={() => setConfirmDialog(null)} />
    </div>
  );
}
