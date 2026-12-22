import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { mergeAttributes, Node } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { common, createLowlight } from "lowlight";
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileArchive,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Paperclip,
  WrapText,
  X
} from "lucide-react";
import { copyTextWithFallback } from "../utils/clipboard";

const fileLowlight = createLowlight(common);

const EXT_TO_LANG: Record<string, string> = {
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hxx: "cpp",
  py: "python",
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  sh: "bash",
  bash: "bash",
  sql: "sql",
  rs: "rust",
  go: "go",
  xml: "xml",
  html: "xml",
  css: "css",
  md: "markdown",
  m: "matlab"
};

interface HastNodeLike {
  type: string;
  value?: string;
  tagName?: string;
  properties?: { className?: string[] };
  children?: HastNodeLike[];
}

function renderHastNode(node: HastNodeLike, key: string): ReactNode {
  if (node.type === "text") {
    return node.value ?? "";
  }
  if (node.type === "element" && node.tagName) {
    const className = Array.isArray(node.properties?.className)
      ? node.properties.className.join(" ")
      : undefined;
    const Tag = node.tagName as keyof React.JSX.IntrinsicElements;
    return (
      <Tag key={key} className={className}>
        {(node.children ?? []).map((child, idx) => renderHastNode(child, `${key}-${idx}`))}
      </Tag>
    );
  }
  if (Array.isArray(node.children)) {
    return node.children.map((child, idx) => renderHastNode(child, `${key}-${idx}`));
  }
  return null;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "";
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function pickFileIcon(name: string, mimeType: string): { icon: React.ReactNode; tone: string } {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (["zip", "tar", "gz", "7z", "rar"].includes(ext)) {
    return { icon: <FileArchive size={16} strokeWidth={1.7} />, tone: "archive" };
  }
  if (["csv", "xlsx", "xls", "mat"].includes(ext)) {
    return { icon: <FileSpreadsheet size={16} strokeWidth={1.7} />, tone: "sheet" };
  }
  if (["json", "yaml", "yml", "py", "cpp", "c", "h", "ts", "js", "m", "sh"].includes(ext)) {
    return { icon: <FileCode2 size={16} strokeWidth={1.7} />, tone: "code" };
  }
  if (mimeType === "application/pdf" || ["pdf", "doc", "docx", "txt", "md"].includes(ext)) {
    return { icon: <FileText size={16} strokeWidth={1.7} />, tone: "doc" };
  }
  return { icon: <Paperclip size={16} strokeWidth={1.7} />, tone: "generic" };
}

function canBrowserPreview(name: string, mimeType: string): boolean {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return (
    mimeType === "application/pdf" ||
    mimeType.startsWith("text/") ||
    ["pdf", "txt", "md", "json", "csv", "yaml", "yml", "log"].includes(ext)
  );
}

const INLINE_TEXT_EXTS = new Set([
  "c",
  "h",
  "cc",
  "cpp",
  "cxx",
  "hpp",
  "hh",
  "py",
  "m",
  "mm",
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "sh",
  "bash",
  "zsh",
  "json",
  "yaml",
  "yml",
  "toml",
  "ini",
  "cfg",
  "conf",
  "xml",
  "sql",
  "rs",
  "go",
  "java",
  "kt",
  "cmake",
  "txt",
  "md",
  "csv",
  "log"
]);

function isTextCodeFile(name: string, mimeType: string): boolean {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (INLINE_TEXT_EXTS.has(ext)) return true;
  if (mimeType.startsWith("text/") && ext !== "html" && ext !== "htm") return true;
  if (mimeType === "application/json" || mimeType === "application/xml") return true;
  return false;
}

function FileAttachmentView(props: NodeViewProps) {
  const { node, selected } = props;
  const src = String(node.attrs.src ?? "");
  const name = String(node.attrs.name ?? "附件");
  const size = Number(node.attrs.size ?? 0);
  const sizeLabel = String(node.attrs.sizeLabel ?? formatFileSize(size));
  const mimeType = String(node.attrs.mimeType ?? "application/octet-stream");
  const extLabel = (name.split(".").pop() || "FILE").toUpperCase().slice(0, 8);
  const [textModalOpen, setTextModalOpen] = useState(false);
  const [textContent, setTextContent] = useState<string>("");
  const [textLoading, setTextLoading] = useState(false);
  const [textError, setTextError] = useState<string | null>(null);
  const [copiedText, setCopiedText] = useState(false);
  const [wrapText, setWrapText] = useState(false);

  const fileExt = name.split(".").pop()?.toLowerCase() ?? "";
  const highlightedNodes = useMemo(() => {
    if (!textModalOpen || !textContent || textContent.length > 250_000) return null;
    const lang = EXT_TO_LANG[fileExt];
    if (!lang || !fileLowlight.registered(lang)) return null;
    try {
      const tree = fileLowlight.highlight(lang, textContent) as HastNodeLike;
      return renderHastNode(tree, "hl");
    } catch {
      return null;
    }
  }, [textModalOpen, textContent, fileExt]);
  const lineCount = useMemo(
    () => (textContent ? textContent.split("\n").length : 0),
    [textContent]
  );

  useEffect(() => {
    if (!textModalOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setTextModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [textModalOpen]);

  const encodedName = encodeURIComponent(name);
  const downloadUrl = src.includes("?")
    ? `${src}&download=1&name=${encodedName}`
    : `${src}?download=1&name=${encodedName}`;
  const previewable = canBrowserPreview(name, mimeType);
  const textInspectable = isTextCodeFile(name, mimeType);
  const { icon: fileIcon, tone: fileTone } = pickFileIcon(name, mimeType);

  const openTextPreview = async () => {
    setTextModalOpen(true);
    setTextLoading(true);
    setTextError(null);
    try {
      const res = await fetch(src, { credentials: "include" });
      if (!res.ok) {
        throw new Error(`读取文件失败 (${res.status})`);
      }
      const raw = await res.text();
      setTextContent(raw);
    } catch (err) {
      setTextError(err instanceof Error ? err.message : "读取文本内容失败");
    } finally {
      setTextLoading(false);
    }
  };

  return (
    <NodeViewWrapper
      as="span"
      className={`folio-file-card ${textInspectable ? "is-text-clickable" : ""} ${selected ? "selected" : ""}`}
      contentEditable={false}
      onClick={(event: React.MouseEvent) => {
        const target = event.target as HTMLElement | null;
        if (target?.closest(".file-card-actions, .file-text-backdrop")) return;
        if (textInspectable) {
          void openTextPreview();
        }
      }}
    >
      <span className={`file-card-icon tone-${fileTone}`}>{fileIcon}</span>
      <span className="file-card-meta">
        <span className="file-card-name" title={name}>
          {name}
        </span>
        {sizeLabel && <span className="file-card-size">{sizeLabel}</span>}
      </span>
      <span className="file-card-actions">
        {!textInspectable && previewable && (
          <a
            href={src}
            target="_blank"
            rel="noreferrer"
            className="file-card-icon-btn"
            title="在新标签页预览"
            aria-label="预览附件"
          >
            <ExternalLink size={14} />
          </a>
        )}
        <a
          href={downloadUrl}
          download={name}
          className="file-card-icon-btn"
          title="下载附件到本地"
          aria-label="下载附件"
        >
          <Download size={14} />
        </a>
      </span>

      {textModalOpen &&
        createPortal(
          <div
            className="modal-backdrop file-text-backdrop"
            draggable={false}
            onDragStart={(event) => event.preventDefault()}
            onClick={() => setTextModalOpen(false)}
          >
            <div
              className="perm-modal file-text-modal"
              draggable={false}
              onClick={(event) => event.stopPropagation()}
            >
            <div className="perm-header">
              <div className="modal-title-stack">
                <span className="perm-title">{name}</span>
                <span className="modal-subtitle">
                  {extLabel}
                  {sizeLabel ? ` · ${sizeLabel}` : ""} · 选中或点右侧一键复制全文
                </span>
              </div>
              <div className="file-text-head-actions">
                <button
                  type="button"
                  className={`popover-btn ghost ${wrapText ? "active" : ""}`}
                  disabled={textLoading || Boolean(textError)}
                  onClick={() => setWrapText((prev) => !prev)}
                  title="切换自动换行"
                >
                  <WrapText size={13} />
                  <span>{wrapText ? "取消换行" : "自动换行"}</span>
                </button>
                <button
                  type="button"
                  className="popover-btn primary"
                  disabled={textLoading || Boolean(textError)}
                  onClick={() => {
                    void copyTextWithFallback(textContent).then((ok) => {
                      if (ok) {
                        setCopiedText(true);
                        window.setTimeout(() => setCopiedText(false), 1500);
                      }
                    });
                  }}
                >
                  {copiedText ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copiedText ? "已复制全文" : "复制全文"}</span>
                </button>
                <a href={downloadUrl} download={name} className="popover-btn ghost">
                  <Download size={13} />
                  <span>下载</span>
                </a>
                <button
                  type="button"
                  className="folio-icon-btn"
                  aria-label="关闭"
                  onClick={() => setTextModalOpen(false)}
                >
                  <X size={15} />
                </button>
              </div>
            </div>
            <div className="file-text-body">
              {textLoading ? (
                <div className="rail-empty">正在读取文件内容...</div>
              ) : textError ? (
                <div className="login-error">{textError}</div>
              ) : (
                <div className={`file-text-code-shell ${wrapText ? "is-wrapped" : ""}`}>
                  {!wrapText && lineCount > 0 && (
                    <div className="code-line-numbers file-text-lines" aria-hidden="true">
                      {Array.from({ length: lineCount }, (_, idx) => (
                        <span key={idx + 1}>{idx + 1}</span>
                      ))}
                    </div>
                  )}
                  <pre className="file-text-pre">
                    <code>{highlightedNodes ?? textContent}</code>
                  </pre>
                </div>
              )}
            </div>
          </div>
        </div>,
          document.body
        )}
    </NodeViewWrapper>
  );
}

export const FileAttachmentBlock = Node.create({
  name: "fileAttachment",
  inline: true,
  group: "inline",
  atom: true,
  draggable: true,

  addAttributes() {
    return {
      src: { default: "" },
      name: { default: "附件" },
      size: { default: 0 },
      sizeLabel: { default: "" },
      mimeType: { default: "application/octet-stream" }
    };
  },

  parseHTML() {
    return [
      { tag: "span[data-folio-file]" },
      { tag: "div[data-folio-file]" }
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes, { "data-folio-file": "true" })];
  },

  addNodeView() {
    return ReactNodeViewRenderer(FileAttachmentView, {
      stopEvent: ({ event }) => {
        const target = event.target as HTMLElement | null;
        return Boolean(target?.closest(".file-card-actions, .file-text-backdrop"));
      },
      ignoreMutation: () => true
    });
  }
});
