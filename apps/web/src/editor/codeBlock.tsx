import { useEffect, useState } from "react";
import CodeBlockLowlight, { type CodeBlockLowlightOptions } from "@tiptap/extension-code-block-lowlight";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps
} from "@tiptap/react";
import { common, createLowlight } from "lowlight";
import { Check, ChevronDown, ChevronUp, Copy, WrapText } from "lucide-react";
import { copyTextWithFallback } from "../utils/clipboard";

const lowlight = createLowlight(common);

export interface FolioCodeBlockOptions extends CodeBlockLowlightOptions {
  onNotice?: (message: string) => void;
  onError?: (message: string) => void;
}

const LANGUAGE_OPTIONS = [
  { value: "", label: "纯文本" },
  { value: "cpp", label: "C / C++" },
  { value: "python", label: "Python" },
  { value: "typescript", label: "TypeScript" },
  { value: "javascript", label: "JavaScript" },
  { value: "bash", label: "Bash / Shell" },
  { value: "json", label: "JSON" },
  { value: "yaml", label: "YAML" },
  { value: "xml", label: "XML / HTML" },
  { value: "sql", label: "SQL" },
  { value: "rust", label: "Rust" },
  { value: "go", label: "Go" },
  { value: "matlab", label: "MATLAB" }
];

function CodeBlockView(props: NodeViewProps) {
  const { node, updateAttributes, editor, extension } = props;
  const options = extension.options as FolioCodeBlockOptions;
  const language = String(node.attrs.language ?? "");
  // 自动换行仅作为当前阅读/编辑视图偏好，不触发 ProseMirror/Yjs 文档事务
  const [wrap, setWrap] = useState<boolean>(() => Boolean(node.attrs.wrap ?? false));
  const [copied, setCopied] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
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

  const lineCount = Math.max(1, node.textContent.split("\n").length);
  const canCollapse = lineCount > 25;
  const langLabel =
    LANGUAGE_OPTIONS.find((opt) => opt.value === language)?.label || language || "纯文本";

  const handleCopy = () => {
    const text = node.textContent;
    void copyTextWithFallback(text).then((ok) => {
      if (ok) {
        setCopied(true);
        options.onNotice?.("已复制代码");
        window.setTimeout(() => setCopied(false), 1500);
      } else {
        options.onError?.("复制代码失败，请手动选中复制");
      }
    });
  };

  const handleToggleWrap = () => {
    setWrap((prev) => !prev);
  };

  return (
    <NodeViewWrapper
      className={`folio-code-block ${isEditable ? "is-editable" : "is-readonly"} ${wrap ? "is-wrapped" : ""} ${collapsed ? "is-collapsed" : ""}`}
    >
      <div className="code-block-header" contentEditable={false}>
        {isEditable ? (
          <select
            className="code-lang-select"
            value={language}
            onChange={(event) => updateAttributes({ language: event.target.value })}
            aria-label="代码语言"
          >
            {LANGUAGE_OPTIONS.map((opt) => (
              <option key={opt.value || "plain"} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        ) : (
          <span className="code-lang-pill">{langLabel}</span>
        )}

        <div className="code-header-actions">
          <div className="code-secondary-actions">
            {canCollapse && (
              <button
                type="button"
                className={`code-icon-btn ${collapsed ? "active" : ""}`}
                title={collapsed ? `展开全部 ${lineCount} 行` : "折叠长代码块"}
                aria-label={collapsed ? `展开全部 ${lineCount} 行` : "折叠长代码块"}
                onClick={() => setCollapsed((prev) => !prev)}
              >
                {collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
              </button>
            )}
            <button
              type="button"
              className={`code-icon-btn code-wrap-btn ${wrap ? "active" : ""}`}
              title={wrap ? "关闭自动换行" : "自动换行"}
              aria-label={wrap ? "关闭自动换行" : "自动换行"}
              onClick={handleToggleWrap}
            >
              <WrapText size={14} />
            </button>
          </div>
          <button
            type="button"
            className={`code-icon-btn code-copy-btn ${copied ? "active" : ""}`}
            title={copied ? "已复制" : "复制代码"}
            aria-label={copied ? "已复制" : "复制代码"}
            onClick={handleCopy}
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
          </button>
        </div>
      </div>
      <div className="code-block-body">
        {!wrap && (
          <div className="code-line-numbers" contentEditable={false} aria-hidden="true">
            {Array.from({ length: lineCount }, (_, index) => (
              <span key={index + 1}>{index + 1}</span>
            ))}
          </div>
        )}
        <pre className="code-block-pre">
          <NodeViewContent as="code" />
        </pre>
      </div>
    </NodeViewWrapper>
  );
}

export const FolioCodeBlock = CodeBlockLowlight.extend<FolioCodeBlockOptions>({
  addOptions() {
    return {
      ...this.parent?.(),
      onNotice: undefined,
      onError: undefined
    };
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      wrap: { default: false },
      lineNumbers: { default: true }
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockView, {
      stopEvent: ({ event }) => {
        const target = event.target as HTMLElement | null;
        return Boolean(target?.closest(".code-block-header"));
      },
      ignoreMutation: ({ mutation }) => {
        if (mutation.type === "selection") {
          return false;
        }
        const target =
          mutation.target instanceof HTMLElement
            ? mutation.target
            : mutation.target.parentElement;
        // 只有落在可编辑 <code> 内容区内的变更才交由 ProseMirror 处理，其余外框/按钮/行号变动一律忽略防重建
        if (target && target.closest("pre.code-block-pre > code")) {
          return false;
        }
        return true;
      }
    });
  }
}).configure({
  lowlight,
  defaultLanguage: "cpp"
});
