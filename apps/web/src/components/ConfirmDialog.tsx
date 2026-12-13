import { useEffect, useState } from "react";
import { AlertTriangle, RotateCcw, Trash2, X } from "lucide-react";

export interface ConfirmDialogOptions {
  title: string;
  description: string;
  detail?: string;
  confirmText: string;
  cancelText?: string;
  tone?: "danger" | "warning" | "neutral";
  icon?: "trash" | "warning" | "restore";
  onConfirm: () => Promise<void> | void;
}

interface ConfirmDialogProps {
  dialog: ConfirmDialogOptions | null;
  onClose: () => void;
}

export function ConfirmDialog(props: ConfirmDialogProps) {
  const { dialog, onClose } = props;
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!dialog) {
      setSubmitting(false);
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting) {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [dialog, submitting, onClose]);

  if (!dialog) {
    return null;
  }

  const tone = dialog.tone ?? "neutral";
  const iconKind = dialog.icon ?? (tone === "danger" ? "trash" : "warning");

  const handleConfirm = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await dialog.onConfirm();
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="modal-backdrop confirm-backdrop"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        className="confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="folio-confirm-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="confirm-dialog-head">
          <div className="confirm-dialog-title-row">
            <span className={`confirm-dialog-icon tone-${tone}`}>
              {iconKind === "trash" ? (
                <Trash2 size={15} />
              ) : iconKind === "restore" ? (
                <RotateCcw size={15} />
              ) : (
                <AlertTriangle size={15} />
              )}
            </span>
            <h3 id="folio-confirm-title" className="confirm-dialog-title">
              {dialog.title}
            </h3>
          </div>
          <button
            type="button"
            className="folio-icon-btn"
            aria-label="关闭确认框"
            disabled={submitting}
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>

        <div className="confirm-dialog-body">
          <p className="confirm-dialog-desc">{dialog.description}</p>
          {dialog.detail && <div className="confirm-dialog-detail">{dialog.detail}</div>}
        </div>

        <div className="confirm-dialog-footer">
          <button
            type="button"
            className="popover-btn ghost"
            disabled={submitting}
            onClick={onClose}
          >
            {dialog.cancelText ?? "取消"}
          </button>
          <button
            type="button"
            className={`popover-btn ${tone === "danger" ? "danger-solid" : "primary"}`}
            autoFocus
            disabled={submitting}
            onClick={() => void handleConfirm()}
          >
            {submitting ? "处理中..." : dialog.confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}
