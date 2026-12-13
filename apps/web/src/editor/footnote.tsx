import { useMemo, useState } from "react";
import { mergeAttributes, Node } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";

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
  const { node, editor, updateAttributes, extension, selected } = props;
  const footnoteId = String(node.attrs.id ?? "");
  const content = String(node.attrs.content ?? "");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(content);
  const [hovered, setHovered] = useState(false);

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

  const commitEdit = () => {
    updateAttributes({ content: draft.trim() });
    setEditing(false);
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
        type="button"
        className="footnote-sup-btn"
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          event.stopPropagation();
          if (!editor.isEditable) {
            onFocusFootnote?.(footnoteId);
            return;
          }
          setDraft(content);
          setEditing((prev) => !prev);
          onFocusFootnote?.(footnoteId);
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
          className="footnote-popover"
          onClick={(event) => event.stopPropagation()}
        >
          <span className="footnote-popover-title">编辑脚注 [{displayNumber}]</span>
          <textarea
            className="footnote-popover-textarea"
            rows={3}
            value={draft}
            autoFocus
            placeholder="输入详细推导、实验备注、链接或反汇编证据..."
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setEditing(false);
              } else if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                commitEdit();
              }
            }}
          />
          <span className="footnote-popover-actions">
            <button
              type="button"
              className="popover-btn ghost"
              onClick={() => setEditing(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="popover-btn primary"
              onClick={commitEdit}
            >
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
