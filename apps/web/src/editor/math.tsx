import { useEffect, useMemo, useRef, useState } from "react";
import katex from "katex";
import { InputRule, mergeAttributes, Node } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { focusRightOfBlockPos, measureMathInkRect } from "./blockDeleteGuard";

function renderKatexHtml(latex: string, displayMode: boolean, largeInline = false): string {
  const source = latex.trim();
  if (!source) {
    return `<span class="math-placeholder">${displayMode ? "点击输入块级公式 (LaTeX)" : "公式"}</span>`;
  }
  const renderSource = !displayMode && largeInline && !source.startsWith("\\displaystyle")
    ? `\\displaystyle ${source}`
    : source;
  try {
    return katex.renderToString(renderSource, {
      displayMode,
      throwOnError: false,
      strict: "ignore"
    });
  } catch {
    return `<span class="math-error">${source}</span>`;
  }
}

function MathInlineView(props: NodeViewProps) {
  const { node, selected, updateAttributes, editor, getPos } = props;
  const latex = String(node.attrs.latex ?? "");
  const large = Boolean(node.attrs.large ?? false);
  const [editing, setEditing] = useState(() => !latex && editor.isEditable);
  const [draft, setDraft] = useState(latex);
  const [isEditable, setIsEditable] = useState(editor.isEditable);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  useEffect(() => {
    const syncEditable = () => {
      const next = editor.isEditable;
      setIsEditable((prev) => (prev === next ? prev : next));
      if (!next) {
        setEditing(false);
      }
    };
    syncEditable();
    const observer = new MutationObserver(syncEditable);
    observer.observe(editor.view.dom, { attributes: true, attributeFilter: ["contenteditable"] });
    return () => observer.disconnect();
  }, [editor]);

  useEffect(() => {
    if (!editing || !isEditable) {
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [editing, isEditable]);

  const html = useMemo(() => renderKatexHtml(latex, false, large), [latex, large]);

  const commit = () => {
    updateAttributes({ latex: draftRef.current.trim() });
    setEditing(false);
  };

  useEffect(() => {
    if (!editing || !isEditable) return;
    const onOutsidePointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (wrapRef.current && target instanceof globalThis.Node && wrapRef.current.contains(target)) {
        return;
      }
      updateAttributes({ latex: draftRef.current.trim() });
      setEditing(false);
    };
    document.addEventListener("mousedown", onOutsidePointerDown, true);
    return () => document.removeEventListener("mousedown", onOutsidePointerDown, true);
  }, [editing, isEditable, updateAttributes]);

  const placeCaretAfterInline = (event: React.MouseEvent) => {
    if (!isEditable) return;
    event.stopPropagation();
    if (typeof getPos === "function") {
      const pos = getPos();
      if (typeof pos === "number") {
        const afterPos = Math.min(pos + node.nodeSize, editor.state.doc.content.size);
        editor.chain().focus().setTextSelection(afterPos).run();
      }
    }
  };

  const openEditor = (event: React.MouseEvent) => {
    if (!isEditable) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    setDraft(latex);
    setEditing(true);
  };

  return (
    <NodeViewWrapper
      as="span"
      className={`folio-math-inline ${large ? "is-large" : ""} ${selected ? "selected" : ""}`}
      data-folio-math-inline="true"
      data-latex={latex}
      data-large={large ? "true" : undefined}
      contentEditable={false}
    >
      <span ref={wrapRef} className="math-inline-shell">
        {editing && isEditable ? (
          <span
            className="math-inline-editor"
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
          >
          <span className="math-delim">$</span>
          <input
            ref={inputRef}
            className="math-inline-input"
            value={draft}
            size={Math.max(24, Math.min(68, draft.length + 6))}
            placeholder="P_{out} = P_{in} + \tau_{ff} V_{in}"
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Enter") {
                event.preventDefault();
                commit();
              } else if (event.key === "Escape") {
                setDraft(latex);
                setEditing(false);
              }
            }}
          />
          <span className="math-delim">$</span>
          <button
            type="button"
            className={`math-inline-size-btn ${large ? "active" : ""}`}
            title={large ? "当前：大号显示（点击切回行内紧凑）" : "切换大号显示"}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              updateAttributes({ large: !large });
            }}
          >
            {large ? "大" : "小"}
          </button>
        </span>
      ) : (
        <span
          className="math-inline-rendered"
          title={isEditable ? "双击编辑行内公式" : undefined}
          onMouseDown={(event) => {
            if (isEditable) {
              event.stopPropagation();
            }
          }}
          onClick={placeCaretAfterInline}
          onDoubleClick={openEditor}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      )}
      </span>
    </NodeViewWrapper>
  );
}

function MathBlockView(props: NodeViewProps) {
  const { node, selected, updateAttributes, editor, getPos } = props;
  const latex = String(node.attrs.latex ?? "");
  const [editing, setEditing] = useState(() => !latex && editor.isEditable);
  const [draft, setDraft] = useState(latex);
  const [isEditable, setIsEditable] = useState(editor.isEditable);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  useEffect(() => {
    const syncEditable = () => {
      const next = editor.isEditable;
      setIsEditable((prev) => (prev === next ? prev : next));
      if (!next) {
        setEditing(false);
      }
    };
    syncEditable();
    const observer = new MutationObserver(syncEditable);
    observer.observe(editor.view.dom, { attributes: true, attributeFilter: ["contenteditable"] });
    return () => observer.disconnect();
  }, [editor]);

  useEffect(() => {
    if (!editing || !isEditable) {
      return;
    }
    const focusInput = () => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    };
    const raf = window.requestAnimationFrame(focusInput);
    const timer = window.setTimeout(focusInput, 40);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [editing, isEditable]);

  const html = useMemo(() => renderKatexHtml(editing ? draft : latex, true), [editing, draft, latex]);

  const commit = () => {
    updateAttributes({ latex: draftRef.current.trim() });
    setEditing(false);
    window.requestAnimationFrame(() => {
      if (!editor.isDestroyed && editor.isEditable) {
        editor.commands.focus();
      }
    });
  };

  useEffect(() => {
    if (!editing || !isEditable) return;
    const onOutsidePointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (containerRef.current && target instanceof globalThis.Node && containerRef.current.contains(target)) {
        return;
      }
      updateAttributes({ latex: draftRef.current.trim() });
      setEditing(false);
    };
    document.addEventListener("mousedown", onOutsidePointerDown, true);
    return () => document.removeEventListener("mousedown", onOutsidePointerDown, true);
  }, [editing, isEditable, updateAttributes]);

  const placeCaretRightOfBlock = (event: React.MouseEvent) => {
    if (!isEditable) return;
    event.stopPropagation();
    if (typeof getPos === "function") {
      const pos = getPos();
      if (typeof pos === "number") {
        const blockEl = containerRef.current?.closest<HTMLElement>(".folio-math-block");
        if (blockEl && focusRightOfBlockPos(editor.view, pos, blockEl)) {
          return;
        }
        const afterPos = Math.min(pos + node.nodeSize, editor.state.doc.content.size);
        editor.chain().focus().setTextSelection(afterPos).run();
      }
    }
  };

  const openEditor = (event: React.MouseEvent) => {
    if (!isEditable) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    setDraft(latex);
    setEditing(true);
  };

  return (
    <NodeViewWrapper
      className={`folio-math-block ${selected ? "selected" : ""} ${editing && isEditable ? "is-editing" : ""}`}
      data-folio-math-block="true"
      data-latex={latex}
      contentEditable={false}
    >
      <div ref={containerRef}>
      <div
        className="math-block-preview"
        title={isEditable ? "双击编辑块级公式" : undefined}
        onMouseDown={(event) => {
          if (isEditable) {
            const previewEl = event.currentTarget;
            const mathInk = measureMathInkRect(previewEl);
            const wrapRect = previewEl.getBoundingClientRect();
            const rightThreshold = mathInk
              ? Math.min(mathInk.right + 4, wrapRect.right - 14)
              : wrapRect.right - 24;
            if (event.clientX >= rightThreshold) {
              // 点击公式右侧空白区时让事件冒泡给 blockDeleteGuard 落出块右侧闪烁光标
              return;
            }
            event.stopPropagation();
          }
        }}
        onClick={placeCaretRightOfBlock}
        onDoubleClick={openEditor}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {editing && isEditable && (
        <div
          className="math-block-editor"
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <textarea
            ref={textareaRef}
            className="math-block-textarea"
            rows={3}
            value={draft}
            placeholder="G_{\text{servo}}(s) = e^{-s \tau_d} \cdot \frac{1}{1 + \tau_p s}"
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              event.stopPropagation();
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                commit();
              } else if (event.key === "Escape") {
                setDraft(latex);
                setEditing(false);
              }
            }}
          />
          <div className="math-block-actions">
            <span className="math-block-tip">LaTeX 块级公式 · 实时预览</span>
            <button type="button" className="popover-btn ghost" onClick={() => setEditing(false)}>
              取消
            </button>
            <button type="button" className="popover-btn primary" onClick={commit}>
              完成 (⌘↵)
            </button>
          </div>
        </div>
      )}
      </div>
    </NodeViewWrapper>
  );
}

export const MathInline = Node.create({
  name: "mathInline",
  inline: true,
  group: "inline",
  atom: true,

  addAttributes() {
    return {
      latex: { default: "" },
      large: {
        default: false,
        parseHTML: (element) => element.getAttribute("data-large") === "true",
        renderHTML: (attrs) => (attrs.large ? { "data-large": "true" } : {})
      }
    };
  },

  parseHTML() {
    return [
      {
        tag: "span[data-folio-math-inline]",
        getAttrs: (element) =>
          element instanceof HTMLElement
            ? { latex: element.getAttribute("data-latex") ?? "" }
            : false
      }
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-folio-math-inline": "true",
        "data-latex": HTMLAttributes.latex ?? ""
      }),
      `$${HTMLAttributes.latex ?? ""}$`
    ];
  },

  renderText({ node }) {
    const latex = String(node.attrs.latex ?? "").trim();
    return latex ? `$${latex}$` : "";
  },

  addInputRules() {
    return [
      new InputRule({
        find: /(?:^|\s)\$([^$\n]+)\$$/,
        handler: ({ state, range, match }) => {
          const fullMatch = match[0];
          const latex = match[1]?.trim();
          if (!latex) {
            return;
          }
          const leadingSpace = fullMatch.startsWith(" ") ? 1 : 0;
          const start = range.from + leadingSpace;
          const node = this.type.create({ latex });
          state.tr.replaceWith(start, range.to, node);
        }
      })
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(MathInlineView, {
      stopEvent: ({ event }) => {
        const target = event.target as HTMLElement | null;
        return Boolean(target?.closest(".math-inline-editor"));
      },
      ignoreMutation: () => true
    });
  }
});

export const MathBlock = Node.create({
  name: "mathBlock",
  group: "block",
  atom: true,

  addAttributes() {
    return {
      latex: { default: "" }
    };
  },

  parseHTML() {
    return [
      {
        tag: "div[data-folio-math-block]",
        getAttrs: (element) =>
          element instanceof HTMLElement
            ? { latex: element.getAttribute("data-latex") ?? "" }
            : false
      }
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-folio-math-block": "true",
        "data-latex": HTMLAttributes.latex ?? ""
      }),
      `$$${HTMLAttributes.latex ?? ""}$$`
    ];
  },

  renderText({ node }) {
    const latex = String(node.attrs.latex ?? "").trim();
    return latex ? `\n$$\n${latex}\n$$\n` : "";
  },

  addInputRules() {
    return [
      new InputRule({
        find: /^\$\$\s$/,
        handler: ({ state, range }) => {
          const node = this.type.create({ latex: "" });
          state.tr.replaceWith(range.from, range.to, node);
        }
      })
    ];
  },

  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { state } = this.editor;
        const { $from, empty } = state.selection;
        if (!empty || $from.parent.type.name !== "paragraph") {
          return false;
        }
        const text = $from.parent.textContent.trim();
        if (text === "$$") {
          const from = $from.before();
          const to = $from.after();
          const isAtEnd = to >= state.doc.content.size;
          return this.editor
            .chain()
            .focus()
            .deleteRange({ from, to })
            .insertContentAt(
              from,
              isAtEnd
                ? [{ type: "mathBlock", attrs: { latex: "" } }, { type: "paragraph" }]
                : { type: "mathBlock", attrs: { latex: "" } }
            )
            .run();
        }
        if (text === "---" || text === "***") {
          const from = $from.before();
          const to = $from.after();
          return this.editor
            .chain()
            .focus()
            .deleteRange({ from, to })
            .insertContentAt(from, [{ type: "horizontalRule" }, { type: "paragraph" }])
            .run();
        }
        return false;
      }
    };
  },

  addNodeView() {
    return ReactNodeViewRenderer(MathBlockView, {
      stopEvent: ({ event }) => {
        const target = event.target as HTMLElement | null;
        return Boolean(target?.closest(".math-block-editor"));
      },
      ignoreMutation: () => true
    });
  }
});
