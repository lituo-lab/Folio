import { useMemo, useState } from "react";
import { FileText, FolderInput, FolderRoot, X } from "lucide-react";
import type { TreeItemSummary } from "@folio/shared";

interface MoveDocModalProps {
  open: boolean;
  docId: string;
  docTitle: string;
  items: TreeItemSummary[];
  onClose: () => void;
  onConfirmMove: (targetParentId: string | null) => Promise<void>;
}

interface FlatTargetOption {
  id: string;
  title: string;
  docNumber: number;
  depth: number;
}

function collectSubtreeIds(items: TreeItemSummary[], targetId: string): Set<string> {
  const blocked = new Set<string>();
  const markAll = (node: TreeItemSummary) => {
    blocked.add(node.id);
    for (const child of node.children) {
      markAll(child);
    }
  };
  const find = (nodes: TreeItemSummary[]) => {
    for (const node of nodes) {
      if (node.id === targetId) {
        markAll(node);
        return true;
      }
      if (find(node.children)) return true;
    }
    return false;
  };
  find(items);
  blocked.add(targetId);
  return blocked;
}

export function MoveDocModal(props: MoveDocModalProps) {
  const { open, docId, docTitle, items, onClose, onConfirmMove } = props;
  const [selectedParentId, setSelectedParentId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const options = useMemo(() => {
    const blocked = collectSubtreeIds(items, docId);
    const out: FlatTargetOption[] = [];
    const walk = (nodes: TreeItemSummary[], depth: number) => {
      for (const node of nodes) {
        if (blocked.has(node.id)) continue;
        out.push({
          id: node.id,
          title: node.title,
          docNumber: node.docNumber,
          depth
        });
        walk(node.children, depth + 1);
      }
    };
    walk(items, 0);
    return out;
  }, [items, docId]);

  if (!open) return null;

  const handleConfirm = async () => {
    setSubmitting(true);
    try {
      await onConfirmMove(selectedParentId);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="perm-modal move-doc-modal" onClick={(e) => e.stopPropagation()}>
        <div className="perm-header">
          <span className="perm-title">
            <FolderInput size={15} />
            移动文档 · {docTitle}
          </span>
          <button type="button" className="folio-icon-btn" onClick={onClose} aria-label="关闭">
            <X size={15} />
          </button>
        </div>

        <div className="perm-body">
          <div className="move-doc-hint">选择要移入的目标父文档（或放到当前空间顶层目录）：</div>
          <div className="move-target-list" role="listbox" aria-label="目标目录位置">
            <button
              type="button"
              className={`move-target-item ${selectedParentId === null ? "active" : ""}`}
              onClick={() => setSelectedParentId(null)}
            >
              <FolderRoot size={13} />
              <span>当前空间顶层目录</span>
            </button>
            {options.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`move-target-item ${selectedParentId === opt.id ? "active" : ""}`}
                style={{ paddingLeft: `${12 + opt.depth * 18}px` }}
                onClick={() => setSelectedParentId(opt.id)}
              >
                <FileText size={13} />
                <span className="move-target-title">{opt.title}</span>
                <span className="move-target-num">#{opt.docNumber}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="perm-footer">
          <button type="button" className="popover-btn ghost" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="popover-btn primary"
            disabled={submitting}
            onClick={() => void handleConfirm()}
          >
            {submitting ? "移动中..." : "移动到此处"}
          </button>
        </div>
      </div>
    </div>
  );
}
