import { useEffect, useRef, useState } from "react";
import { mergeAttributes, Node } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { Check, Copy, Crop, Maximize2, MessageSquareText, MoveHorizontal } from "lucide-react";
import { ImageCropModal } from "../components/ImageCropModal";
import { uploadDocAsset } from "../api";
import { copyTextWithFallback } from "../utils/clipboard";

export interface InlineImageOptions {
  getDocId?: () => string;
  onPreviewImage?: (src: string, alt: string) => void;
  onError?: (message: string) => void;
}

function InlineImageView(props: NodeViewProps) {
  const { node, selected, updateAttributes, extension, editor } = props;
  const src = String(node.attrs.src ?? "");
  const alt = String(node.attrs.alt ?? "");
  const width = typeof node.attrs.width === "number" ? node.attrs.width : null;
  const align = String(node.attrs.align ?? "inline") as "inline" | "left" | "center" | "right";
  const caption = String(node.attrs.caption ?? "");
  const bordered = Boolean(node.attrs.bordered ?? false);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const [resizingWidth, setResizingWidth] = useState<number | null>(null);
  const [renderedSize, setRenderedSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [widthInput, setWidthInput] = useState<string>("");
  const [editingCaption, setEditingCaption] = useState(false);
  const [captionDraft, setCaptionDraft] = useState(caption);
  const [cropOpen, setCropOpen] = useState(false);
  const [copiedImg, setCopiedImg] = useState(false);
  const [isEditable, setIsEditable] = useState(editor.isEditable);
  const nodePosRef = useRef<number | undefined>(undefined);
  nodePosRef.current = typeof props.getPos === "function" ? props.getPos() : undefined;

  const syncRenderedSize = () => {
    const img = imgRef.current;
    if (!img) return;
    const rect = img.getBoundingClientRect();
    const w = Math.round(rect.width || img.naturalWidth || 0);
    const h = Math.round(rect.height || img.naturalHeight || 0);
    if (w > 0 && h > 0) {
      setRenderedSize({ w, h });
      setWidthInput(String(w));
    }
  };

  useEffect(() => {
    if (selected) {
      syncRenderedSize();
    }
  }, [selected, width, resizingWidth]);

  useEffect(() => {
    const onImageAction = (rawEvent: Event) => {
      const detail = (rawEvent as CustomEvent<{ pos?: number; action?: "crop" | "caption" }>).detail;
      if (!detail || detail.pos !== nodePosRef.current) return;
      if (detail.action === "crop") {
        setCropOpen(true);
      } else if (detail.action === "caption") {
        setCaptionDraft(String(node.attrs.caption ?? ""));
        setEditingCaption(true);
      }
    };
    window.addEventListener("folio:image-action", onImageAction);
    return () => window.removeEventListener("folio:image-action", onImageAction);
  }, [node.attrs.caption]);

  useEffect(() => {
    const syncEditable = () => {
      const next = editor.isEditable;
      setIsEditable((prev) => (prev === next ? prev : next));
      if (!next) {
        setEditingCaption(false);
        setCropOpen(false);
      }
    };
    syncEditable();
    const observer = new MutationObserver(syncEditable);
    observer.observe(editor.view.dom, { attributes: true, attributeFilter: ["contenteditable"] });
    return () => {
      observer.disconnect();
    };
  }, [editor]);

  const handleResizeStart = (event: React.MouseEvent<HTMLSpanElement>, side: "left" | "right") => {
    if (!editor.isEditable) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const initialWidth =
      width ?? imgRef.current?.getBoundingClientRect().width ?? 360;

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const deltaX = side === "left" ? startX - moveEvent.clientX : moveEvent.clientX - startX;
      const nextWidth = Math.max(80, Math.min(1180, Math.round(initialWidth + deltaX)));
      setResizingWidth(nextWidth);
      setWidthInput(String(nextWidth));
    };

    const handleMouseUp = (upEvent: MouseEvent) => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
      const deltaX = side === "left" ? startX - upEvent.clientX : upEvent.clientX - startX;
      const finalWidth = Math.max(80, Math.min(1180, Math.round(initialWidth + deltaX)));
      setResizingWidth(null);
      updateAttributes({ width: finalWidth });
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
  };

  const displayWidth = resizingWidth ?? width;
  const options = extension.options as InlineImageOptions;
  const onPreview = options.onPreviewImage;
  const isBlockAlign = align === "left" || align === "center" || align === "right";

  const commitWidthInput = () => {
    const parsed = Number(widthInput.trim());
    if (!Number.isFinite(parsed) || parsed <= 0) {
      syncRenderedSize();
      return;
    }
    const clamped = Math.max(80, Math.min(1180, Math.round(parsed)));
    updateAttributes({ width: clamped });
    setWidthInput(String(clamped));
  };

  const toggleFitOrNaturalWidth = () => {
    const naturalW = imgRef.current?.naturalWidth || 760;
    if (width !== null) {
      updateAttributes({ width: null });
    } else {
      updateAttributes({ width: Math.max(120, Math.min(1180, naturalW)) });
    }
  };

  const commitCaption = () => {
    updateAttributes({ caption: captionDraft.trim() });
    setEditingCaption(false);
  };

  const handleCopyImage = async () => {
    try {
      const res = await fetch(src, { credentials: "include" });
      const blob = await res.blob();
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        const pngBlob =
          blob.type === "image/png"
            ? blob
            : await new Promise<Blob>((resolve, reject) => {
                const objUrl = URL.createObjectURL(blob);
                const img = new Image();
                img.crossOrigin = "anonymous";
                img.onload = () => {
                  URL.revokeObjectURL(objUrl);
                  const canvas = document.createElement("canvas");
                  canvas.width = img.naturalWidth || img.width;
                  canvas.height = img.naturalHeight || img.height;
                  const ctx = canvas.getContext("2d");
                  if (!ctx) return reject(new Error("canvas unavailable"));
                  ctx.drawImage(img, 0, 0);
                  canvas.toBlob((out) => (out ? resolve(out) : reject(new Error("toBlob failed"))), "image/png");
                };
                img.onerror = (err) => {
                  URL.revokeObjectURL(objUrl);
                  reject(err);
                };
                img.src = objUrl;
              });
        await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
      } else {
        await copyTextWithFallback(new URL(src, window.location.origin).href);
      }
      setCopiedImg(true);
      window.setTimeout(() => setCopiedImg(false), 1500);
    } catch {
      await copyTextWithFallback(new URL(src, window.location.origin).href);
      setCopiedImg(true);
      window.setTimeout(() => setCopiedImg(false), 1500);
    }
  };

  return (
    <NodeViewWrapper
      as="span"
      className={`folio-inline-image align-${align} ${isBlockAlign ? "is-block-align" : ""} ${bordered ? "is-bordered" : ""} ${selected ? "selected" : ""} ${resizingWidth ? "resizing" : ""}`}
      contentEditable={false}
    >
      <span className="folio-image-frame">
        {isEditable && selected && (
          <span
            className="folio-image-floating-bar"
            onMouseDown={(event) => {
              if ((event.target as HTMLElement)?.tagName !== "INPUT") {
                event.preventDefault();
              }
            }}
          >
            <button
              type="button"
              className="folio-img-bar-btn"
              title="裁剪图片"
              aria-label="裁剪图片"
              onClick={() => setCropOpen(true)}
            >
              <Crop size={14} strokeWidth={1.65} />
            </button>

            <span className="folio-img-bar-sep" />

            <label className="folio-img-border-toggle" title="为图片添加浅灰细边框">
              <input
                type="checkbox"
                checked={bordered}
                onChange={(event) => updateAttributes({ bordered: event.target.checked })}
              />
              <span>边框</span>
            </label>

            <span className="folio-img-width-field">
              <span>宽</span>
              <input
                type="text"
                inputMode="numeric"
                value={widthInput}
                aria-label="图片宽度（像素）"
                onChange={(event) => setWidthInput(event.target.value.replace(/[^\d]/g, ""))}
                onBlur={commitWidthInput}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    commitWidthInput();
                  }
                }}
              />
            </span>

            <button
              type="button"
              className="folio-img-bar-btn"
              title={width !== null ? "恢复自适应宽度" : "按原图宽度显示"}
              aria-label="切换适应宽度"
              onClick={toggleFitOrNaturalWidth}
            >
              <MoveHorizontal size={14} strokeWidth={1.65} />
            </button>

            <span className="folio-img-bar-sep" />

            <button
              type="button"
              className="folio-img-bar-btn"
              title="放大预览（也可双击图片）"
              aria-label="放大预览"
              onClick={() => onPreview?.(src, caption || alt)}
            >
              <Maximize2 size={14} strokeWidth={1.65} />
            </button>
            <button
              type="button"
              className={`folio-img-bar-btn ${copiedImg ? "active" : ""}`}
              title={copiedImg ? "已复制图片" : "复制图片"}
              aria-label="复制图片"
              onClick={() => void handleCopyImage()}
            >
              {copiedImg ? <Check size={14} strokeWidth={1.65} /> : <Copy size={14} strokeWidth={1.65} />}
            </button>
            <button
              type="button"
              className={`folio-img-bar-btn ${caption || editingCaption ? "active" : ""}`}
              title="添加 / 编辑图注"
              aria-label="添加或编辑图注"
              onClick={() => {
                setCaptionDraft(caption);
                setEditingCaption(true);
              }}
            >
              <MessageSquareText size={14} strokeWidth={1.65} />
            </button>
          </span>
        )}

        <img
          ref={imgRef}
          src={src}
          alt={alt}
          draggable={false}
          style={displayWidth ? { width: `${displayWidth}px` } : undefined}
          onLoad={syncRenderedSize}
          onDoubleClick={() => onPreview?.(src, caption || alt)}
        />
        {isEditable && selected && (
          <>
            <span
              className="image-corner-dot corner-tl"
              title="拖拽缩放"
              onMouseDown={(event) => handleResizeStart(event, "left")}
            />
            <span
              className="image-corner-dot corner-tr"
              title="拖拽缩放"
              onMouseDown={(event) => handleResizeStart(event, "right")}
            />
            <span
              className="image-corner-dot corner-bl"
              title="拖拽缩放"
              onMouseDown={(event) => handleResizeStart(event, "left")}
            />
            <span
              className="image-corner-dot corner-br"
              title="拖拽缩放"
              onMouseDown={(event) => handleResizeStart(event, "right")}
            />
          </>
        )}
        {isEditable && (resizingWidth !== null || selected) && renderedSize.w > 0 && (
          <span className="image-size-badge">
            {resizingWidth ?? renderedSize.w} ×{" "}
            {resizingWidth && renderedSize.w > 0
              ? Math.round((renderedSize.h * resizingWidth) / renderedSize.w)
              : renderedSize.h}
          </span>
        )}

        {editingCaption && isEditable ? (
          <input
            className="image-caption-input"
            value={captionDraft}
            autoFocus
            placeholder="输入图注说明，回车确认..."
            onChange={(event) => setCaptionDraft(event.target.value)}
            onBlur={commitCaption}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitCaption();
              } else if (event.key === "Escape") {
                setCaptionDraft(caption);
                setEditingCaption(false);
              }
            }}
          />
        ) : caption ? (
          <span
            className="image-caption-text"
            title={editor.isEditable ? "点击编辑图注" : undefined}
            onClick={() => {
              if (!editor.isEditable) return;
              setCaptionDraft(caption);
              setEditingCaption(true);
            }}
          >
            {caption}
          </span>
        ) : null}
      </span>

      <ImageCropModal
        open={cropOpen}
        src={src}
        alt={alt}
        onClose={() => setCropOpen(false)}
        onConfirmCrop={async (croppedFile) => {
          const docId = options.getDocId?.();
          if (!docId) {
            options.onError?.("当前文档未就绪，无法保存裁剪图片");
            return;
          }
          const uploaded = await uploadDocAsset(docId, croppedFile);
          updateAttributes({ src: uploaded.url });
        }}
      />
    </NodeViewWrapper>
  );
}

export const InlineImage = Node.create<InlineImageOptions>({
  name: "inlineImage",
  inline: true,
  group: "inline",
  atom: true,
  draggable: true,

  addOptions() {
    return {
      getDocId: undefined,
      onPreviewImage: undefined,
      onError: undefined
    };
  },

  addAttributes() {
    return {
      src: { default: "" },
      alt: { default: "" },
      align: { default: "inline" },
      caption: { default: "" },
      bordered: {
        default: false,
        parseHTML: (element) => element.getAttribute("data-bordered") === "true",
        renderHTML: (attrs) => (attrs.bordered ? { "data-bordered": "true" } : {})
      },
      width: {
        default: null,
        parseHTML: (element) => {
          const raw = element.getAttribute("data-width") || element.getAttribute("width");
          const parsed = raw ? Number(raw) : NaN;
          return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
        },
        renderHTML: (attrs) => (attrs.width ? { "data-width": String(attrs.width) } : {})
      }
    };
  },

  parseHTML() {
    return [{ tag: "img[src]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["img", mergeAttributes(HTMLAttributes)];
  },

  addNodeView() {
    return ReactNodeViewRenderer(InlineImageView, {
      stopEvent: ({ event }) => {
        const target = event.target as HTMLElement | null;
        return Boolean(
          target?.closest(".folio-image-floating-bar, .image-caption-input, .image-corner-dot, .image-crop-backdrop")
        );
      },
      ignoreMutation: () => true
    });
  }
});
