import { useEffect, useMemo, useRef, useState } from "react";
import { mergeAttributes, Node } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";

export const FOLIO_EDIT_FOOTNOTE_EVENT = "folio:edit-footnote";

export interface FootnoteSummary {
  id: string;
  index: number;
  pos: number;
  content: string;
}

export interface FootnoteOptions {
  onFocusFootnote?: (id: string) => void;
}

function FootnoteView(props: NodeViewProps) {
  const { node, editor, updateAttributes, extension, selected, getPos } = props;
  const footnoteId = String(node.attrs.id ?? "");
  const content = String(node.attrs.content ?? "");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(content);
  const [hovered, setHovered] = useState(false);
  const [alignRight, setAlignRight] = useState(false);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const popoverRef = useRef<HTMLSpanElement | null>(null);

  const displayNumber = useMemo(() => {
    let count = 0;
    let found = 1;
    editor.state.doc.descendants((candidate) => {
      if (candidate.type.name === "footnote") {
        count += 1;
        if (String(candidate.attrs.id ?? "") === footnoteId) {
          found = count;
        }
      }
    });
    return found;
  }, [editor.state.doc, footnoteId]);

  const openEditorPopover = (initialDraft: string) => {
    const rect = btnRef.current?.getBoundingClientRect();
    setAlignRight(Boolean(rect && rect.left + 340 > window.innerWidth - 16));
    setDraft(initialDraft);
    setEditing(true);
    setHovered(false);
  };

  useEffect(() => {
    if (!editing) return;
    const raf = window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [editing]);

  useEffect(() => {
    if (!editing) return;
    const onOutsideClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (popoverRef.current?.contains(target) || btnRef.current?.contains(target)) return;
      setEditing(false);
    };
    document.addEventListener("mousedown", onOutsideClick);
    return () => document.removeEventListener("mousedown", onOutsideClick);
  }, [editing]);

  useEffect(() => {
    const handleEditEvent = (rawEvent: Event) => {
      const detail = (rawEvent as CustomEvent<{ id?: string; initialContent?: string }>).detail;
      if (!detail || detail.id !== footnoteId || !editor.isEditable) return;
      openEditorPopover(
        typeof detail.initialContent === "string" ? detail.initialContent : content
      );
    };
    window.addEventListener(FOLIO_EDIT_FOOTNOTE_EVENT, handleEditEvent);
    return () => window.removeEventListener(FOLIO_EDIT_FOOTNOTE_EVENT, handleEditEvent);
  }, [footnoteId, editor, content]);

  const focusAfterNode = () => {
    if (typeof getPos !== "function" || editor.isDestroyed) return;
    try {
      const pos = getPos();
      if (typeof pos === "number") {
        const afterPos = Math.min(pos + node.nodeSize, editor.state.doc.content.size);
        editor.chain().focus().setTextSelection(afterPos).run();
      }
    } catch {
      // ignore stale node pos
    }
  };

  const commitEdit = () => {
    updateAttributes({ content: draft.trim() });
    setEditing(false);
    focusAfterNode();
  };

  const cancelEdit = () => {
    setEditing(false);
    focusAfterNode();
  };

  const onFocusFootnote = (extension.options as FootnoteOptions).onFocusFootnote;

  return (
    <NodeViewWrapper
      as="span"
      className={`folio-footnote-ref ${selected ? "selected" : ""}`}
      contentEditable={false}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        ref={btnRef}
        type="button"
        className="footnote-sup-btn"
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          event.stopPropagation();
          if (!editor.isEditable) {
            onFocusFootnote?.(footnoteId);
            return;
          }
          if (editing) {
            cancelEdit();
          } else {
            openEditorPopover(content);
            onFocusFootnote?.(footnoteId);
          }
        }}
        title={content || "点击编辑脚注"}
      >
        [{displayNumber}]
      </button>

      {hovered && !editing && (
        <span className="footnote-tooltip">
          <span className="footnote-tooltip-head">脚注 [{displayNumber}]</span>
          <span className="footnote-tooltip-body">
            {content || "（空脚注，点击角标填写说明）"}
          </span>
        </span>
      )}

      {editing && (
        <span
          ref={popoverRef}
          className={`footnote-popover ${alignRight ? "align-right" : ""}`}
          onClick={(event) => event.stopPropagation()}
        >
          <span className="footnote-popover-title">编辑脚注 [{displayNumber}]</span>
          <textarea
            ref={textareaRef}
            className="footnote-popover-textarea"
            rows={3}
            value={draft}
            placeholder="输入详细推导、实验备注、链接或参考出处..."
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                cancelEdit();
              } else if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                commitEdit();
              }
            }}
          />
          <span className="footnote-popover-actions">
            <button type="button" className="popover-btn ghost" onClick={cancelEdit}>
              取消
            </button>
            <button type="button" className="popover-btn primary" onClick={commitEdit}>
              保存 (⌘↵)
            </button>
          </span>
        </span>
      )}
    </NodeViewWrapper>
  );
}

export const Footnote = Node.create<FootnoteOptions>({
  name: "footnote",
  inline: true,
  group: "inline",
  atom: true,

  addOptions() {
    return {
      onFocusFootnote: undefined
    };
  },

  addAttributes() {
    return {
      id: { default: "" },
      content: { default: "" }
    };
  },

  parseHTML() {
    return [
      {
        tag: "sup[data-folio-footnote]",
        getAttrs: (element) => {
          if (!(element instanceof HTMLElement)) {
            return false;
          }
          return {
            id: element.getAttribute("data-id") ?? "",
            content: element.getAttribute("data-content") ?? ""
          };
        }
      }
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "sup",
      mergeAttributes(HTMLAttributes, {
        "data-folio-footnote": "true",
        "data-id": HTMLAttributes.id ?? "",
        "data-content": HTMLAttributes.content ?? ""
      }),
      `[^${HTMLAttributes.id ?? ""}]`
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(FootnoteView, {
      stopEvent: ({ event }) => {
        const target = event.target as HTMLElement | null;
        return Boolean(target?.closest(".footnote-popover"));
      },
      ignoreMutation: () => true
    });
  }
});
