import { Copy, MessageSquarePlus } from "lucide-react";

export interface SelectionState {
  open: boolean;
  text: string;
  from: number;
  to: number;
  top: number;
  left: number;
}

interface SelectionBubbleProps {
  mode: "edit" | "read";
  selection: SelectionState;
  canComment?: boolean;
  onCopySelection: () => void;
  onQuickComment: () => void;
}

export function SelectionBubble(props: SelectionBubbleProps) {
  const { mode, selection, canComment = true, onCopySelection, onQuickComment } = props;

  if (!selection.open || mode !== "read") {
    return null;
  }

  const top = Math.max(12, selection.top - 46);
  const left = Math.min(Math.max(16, selection.left), window.innerWidth - 220);

  return (
    <div className="selection-bubble" style={{ top: `${top}px`, left: `${left}px` }}>
      <button
        type="button"
        className="bubble-action"
        onMouseDown={(event) => event.preventDefault()}
        onClick={onCopySelection}
      >
        <Copy size={13} />
        <span>复制</span>
      </button>
      {canComment && (
        <button
          type="button"
          className="bubble-action primary"
          onMouseDown={(event) => event.preventDefault()}
          onClick={onQuickComment}
        >
          <MessageSquarePlus size={13} />
          <span>评论</span>
        </button>
      )}
    </div>
  );
}
