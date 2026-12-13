import { useEffect, useState } from "react";
import { mergeAttributes, Node } from "@tiptap/core";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps
} from "@tiptap/react";
import { AlertTriangle, CheckCircle2, Info, Sparkles, Tag } from "lucide-react";

const CALLOUT_VARIANTS = [
  { id: "info", label: "信息", Icon: Info },
  { id: "tip", label: "结论", Icon: CheckCircle2 },
  { id: "warning", label: "注意", Icon: AlertTriangle },
  { id: "note", label: "备忘", Icon: Sparkles }
] as const;

function CalloutView(props: NodeViewProps) {
  const { node, updateAttributes, editor } = props;
  const variant = String(node.attrs.variant ?? "info");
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
  const current =
    CALLOUT_VARIANTS.find((item) => item.id === variant) ?? CALLOUT_VARIANTS[0];
  const Icon = current.Icon;

  const cycleVariant = () => {
    if (!isEditable) {
      return;
    }
    const idx = CALLOUT_VARIANTS.findIndex((item) => item.id === variant);
    const next = CALLOUT_VARIANTS[(idx + 1) % CALLOUT_VARIANTS.length];
    updateAttributes({ variant: next.id });
  };

  return (
    <NodeViewWrapper className={`folio-callout callout-${current.id}`}>
      <button
        type="button"
        className="callout-icon-btn"
        contentEditable={false}
        title={isEditable ? `当前：${current.label}（点击切换高亮卡片样式）` : current.label}
        onClick={cycleVariant}
      >
        <Icon size={16} />
      </button>
      <NodeViewContent className="callout-body" />
    </NodeViewWrapper>
  );
}

export const CalloutBlock = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,

  addAttributes() {
    return {
      variant: {
        default: "info",
        parseHTML: (element) => element.getAttribute("variant") || element.getAttribute("data-variant") || "info"
      }
    };
  },

  parseHTML() {
    return [{ tag: "div[data-folio-callout]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-folio-callout": "true" }), 0];
  },

  addNodeView() {
    return ReactNodeViewRenderer(CalloutView);
  }
});

const TAG_COLORS = ["blue", "green", "amber", "red", "purple", "gray"] as const;

function InlineTagView(props: NodeViewProps) {
  const { node, updateAttributes, editor } = props;
  const label = String(node.attrs.label ?? "标签");
  const color = String(node.attrs.color ?? "blue");
  const [editing, setEditing] = useState(!label);
  const [draft, setDraft] = useState(label);

  const commit = () => {
    updateAttributes({ label: draft.trim() || "标签" });
    setEditing(false);
  };

  return (
    <NodeViewWrapper
      as="span"
      className={`folio-inline-tag tag-${color}`}
      contentEditable={false}
    >
      {editing && editor.isEditable ? (
        <span className="inline-tag-editor">
          <input
            className="inline-tag-input"
            value={draft}
            autoFocus
            placeholder="状态 / 标签"
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commit();
              } else if (event.key === "Escape") {
                setDraft(label);
                setEditing(false);
              }
            }}
          />
          <span className="inline-tag-swatches">
            {TAG_COLORS.map((swatch) => (
              <button
                key={swatch}
                type="button"
                className={`swatch swatch-${swatch} ${swatch === color ? "active" : ""}`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  updateAttributes({ color: swatch });
                }}
              />
            ))}
          </span>
        </span>
      ) : (
        <span
          className="inline-tag-pill"
          title={editor.isEditable ? "点击修改标签文字或颜色" : label}
          onClick={() => {
            if (!editor.isEditable) {
              return;
            }
            setDraft(label);
            setEditing(true);
          }}
        >
          <Tag size={11} />
          <span>{label}</span>
        </span>
      )}
    </NodeViewWrapper>
  );
}

export const InlineTag = Node.create({
  name: "inlineTag",
  inline: true,
  group: "inline",
  atom: true,

  addAttributes() {
    return {
      label: { default: "结论" },
      color: { default: "blue" }
    };
  },

  parseHTML() {
    return [{ tag: "span[data-folio-tag]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, { "data-folio-tag": "true" }),
      String(HTMLAttributes.label ?? "")
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(InlineTagView, {
      stopEvent: ({ event }) => {
        const target = event.target as HTMLElement | null;
        return Boolean(target?.closest(".inline-tag-editor"));
      },
      ignoreMutation: () => true
    });
  }
});
