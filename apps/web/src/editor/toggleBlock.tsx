import { useEffect, useRef, useState } from "react";
import { mergeAttributes, Node } from "@tiptap/core";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps
} from "@tiptap/react";
import { ChevronDown, ChevronRight } from "lucide-react";

function ToggleBlockView(props: NodeViewProps) {
  const { node, updateAttributes, editor } = props;
  const summary = String(node.attrs.summary ?? "折叠标题（点击展开详情）");
  const open = node.attrs.open !== false;
  const [editingSummary, setEditingSummary] = useState(false);
  const [summaryDraft, setSummaryDraft] = useState(summary);
  const summaryInputRef = useRef<HTMLInputElement | null>(null);
  const [isEditable, setIsEditable] = useState(editor.isEditable);

  useEffect(() => {
    const syncEditable = () =>
      setIsEditable((prev) => (prev === editor.isEditable ? prev : editor.isEditable));
    syncEditable();
    const observer = new MutationObserver(syncEditable);
    observer.observe(editor.view.dom, { attributes: true, attributeFilter: ["contenteditable"] });
    return () => {
      observer.disconnect();
    };
  }, [editor]);

  useEffect(() => {
    if (!editingSummary) return;
    const raf = window.requestAnimationFrame(() => {
      summaryInputRef.current?.focus();
      summaryInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [editingSummary]);

  const commitSummary = () => {
    const cleaned = summaryDraft.trim() || "折叠标题";
    updateAttributes({ summary: cleaned });
    setEditingSummary(false);
  };

  return (
    <NodeViewWrapper className={`folio-toggle-block ${open ? "is-open" : ""}`}>
      <div className="toggle-header" contentEditable={false}>
        <button
          type="button"
          className="toggle-chevron-btn"
          title={open ? "收起内容" : "展开内容"}
          onClick={() => updateAttributes({ open: !open })}
        >
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>

        {editingSummary && isEditable ? (
          <input
            ref={summaryInputRef}
            className="toggle-summary-input"
            value={summaryDraft}
            placeholder="输入折叠标题..."
            onChange={(event) => setSummaryDraft(event.target.value)}
            onBlur={commitSummary}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Enter") {
                event.preventDefault();
                commitSummary();
              } else if (event.key === "Escape") {
                setSummaryDraft(summary);
                setEditingSummary(false);
              }
            }}
          />
        ) : (
          <span
            className="toggle-summary-text"
            title={isEditable ? "单击展开/收起，双击修改标题" : "点击展开/收起"}
            onClick={() => updateAttributes({ open: !open })}
            onDoubleClick={(event) => {
              if (!isEditable) return;
              event.stopPropagation();
              setSummaryDraft(summary);
              setEditingSummary(true);
            }}
          >
            {summary}
          </span>
        )}
      </div>

      <div className="toggle-content" style={open ? undefined : { display: "none" }}>
        <NodeViewContent className="toggle-body" />
      </div>
    </NodeViewWrapper>
  );
}

export const ToggleBlock = Node.create({
  name: "toggleBlock",
  group: "block",
  content: "block+",
  defining: true,

  addAttributes() {
    return {
      summary: { default: "折叠块（双击改标题，内部可放文字/表格/代码）" },
      open: { default: true }
    };
  },

  parseHTML() {
    return [
      {
        tag: "details",
        getAttrs: (element) => {
          if (!(element instanceof HTMLElement)) return false;
          const summaryEl = element.querySelector("summary");
          return {
            summary: summaryEl?.textContent?.trim() || "折叠标题",
            open: element.hasAttribute("open")
          };
        }
      }
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const attrs = mergeAttributes(HTMLAttributes, { "data-folio-toggle": "true" });
    return ["details", attrs, ["summary", String(HTMLAttributes.summary ?? "折叠标题")], ["div", 0]];
  },

  addNodeView() {
    return ReactNodeViewRenderer(ToggleBlockView, {
      stopEvent: ({ event }) => {
        const target = event.target as HTMLElement | null;
        return Boolean(target?.closest(".toggle-summary-input, .toggle-chevron-btn"));
      },
      ignoreMutation: ({ mutation }) => {
        if (mutation.type === "selection") {
          return false;
        }
        const target =
          mutation.target instanceof HTMLElement
            ? mutation.target
            : mutation.target.parentElement;
        if (target && target.closest(".toggle-body")) {
          return false;
        }
        return true;
      }
    });
  }
});
