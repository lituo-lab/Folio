import { useEffect, useRef, useState } from "react";
import { mergeAttributes, Node } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { GripHorizontal } from "lucide-react";

const VIDEO_DRAG_MIME = "application/x-folio-video-pos";
const videoDragDropKey = new PluginKey("folioVideoDragDrop");
let activeDraggingVideoPos: number | null = null;

function VideoBlockView(props: NodeViewProps) {
  const { node, selected, updateAttributes, editor, getPos } = props;
  const src = String(node.attrs.src ?? "");
  const name = String(node.attrs.name ?? "本地视频");
  const width = typeof node.attrs.width === "number" ? node.attrs.width : null;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [resizingWidth, setResizingWidth] = useState<number | null>(null);
  const [isEditable, setIsEditable] = useState(editor.isEditable);

  useEffect(() => {
    const syncEditable = () =>
      setIsEditable((prev) => (prev === editor.isEditable ? prev : editor.isEditable));
    syncEditable();
    const observer = new MutationObserver(syncEditable);
    observer.observe(editor.view.dom, { attributes: true, attributeFilter: ["contenteditable"] });
    return () => observer.disconnect();
  }, [editor]);

  const handleResizeStart = (event: React.MouseEvent<HTMLSpanElement>) => {
    if (!editor.isEditable) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const initialWidth = width ?? videoRef.current?.getBoundingClientRect().width ?? 640;

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const deltaX = moveEvent.clientX - startX;
      setResizingWidth(Math.max(240, Math.min(1120, Math.round(initialWidth + deltaX))));
    };

    const handleMouseUp = (upEvent: MouseEvent) => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
      const deltaX = upEvent.clientX - startX;
      const finalWidth = Math.max(240, Math.min(1120, Math.round(initialWidth + deltaX)));
      setResizingWidth(null);
      updateAttributes({ width: finalWidth });
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
  };

  const selectThisVideo = () => {
    if (!editor.isEditable || typeof getPos !== "function") return;
    const pos = getPos();
    if (typeof pos === "number") {
      editor.chain().focus().setNodeSelection(pos).run();
    }
  };

  const displayWidth = resizingWidth ?? width;

  return (
    <NodeViewWrapper
      className={`folio-video-block ${selected ? "selected" : ""} ${resizingWidth ? "resizing" : ""}`}
      contentEditable={false}
      draggable={false}
    >
      <div
        className="video-frame"
        style={displayWidth ? { width: `${displayWidth}px` } : undefined}
      >
        {isEditable && (
          <span
            className="video-drag-handle"
            draggable
            title="按住拖动以调整视频位置"
            aria-label="拖动视频位置"
            onMouseDown={(event) => event.stopPropagation()}
            onDragStart={(event) => {
              const pos = typeof getPos === "function" ? getPos() : null;
              if (typeof pos !== "number") {
                event.preventDefault();
                return;
              }
              activeDraggingVideoPos = pos;
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData(VIDEO_DRAG_MIME, String(pos));
              event.dataTransfer.setData("text/plain", name);
              const frameEl = event.currentTarget.parentElement;
              if (frameEl && event.dataTransfer.setDragImage) {
                event.dataTransfer.setDragImage(frameEl, Math.round(frameEl.clientWidth / 2), 18);
              }
            }}
            onDragEnd={() => {
              activeDraggingVideoPos = null;
            }}
          >
            <GripHorizontal size={13} />
          </span>
        )}
        <video
          ref={videoRef}
          className="video-block-player"
          src={src}
          title={name}
          controls
          preload="metadata"
          draggable={false}
          onDragStart={(event) => event.preventDefault()}
          onMouseDown={(event) => {
            event.stopPropagation();
            selectThisVideo();
          }}
        />
        {isEditable && (
          <span
            className="video-resize-handle"
            title="拖动右侧滑条缩放视频（选中后可 ⌘X/⌘C/⌘V 移动，Backspace 删除）"
            onMouseDown={handleResizeStart}
          />
        )}
        {(resizingWidth !== null || (selected && width !== null)) && (
          <span className="image-size-badge">{displayWidth}px</span>
        )}
      </div>
    </NodeViewWrapper>
  );
}

export const VideoBlock = Node.create({
  name: "videoBlock",
  group: "block",
  atom: true,
  draggable: false,

  addAttributes() {
    return {
      src: { default: "" },
      name: { default: "本地视频" },
      width: {
        default: null,
        parseHTML: (element) => {
          const raw = element.getAttribute("data-width");
          const parsed = raw ? Number(raw) : NaN;
          return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
        },
        renderHTML: (attrs) => (attrs.width ? { "data-width": String(attrs.width) } : {})
      }
    };
  },

  parseHTML() {
    return [
      {
        tag: "div[data-folio-video]",
        getAttrs: (element) => {
          if (!(element instanceof HTMLElement)) return false;
          const src = element.getAttribute("src") || element.getAttribute("data-src") || "";
          if (!src) return false;
          const name = element.getAttribute("name") || element.getAttribute("data-name") || "本地视频";
          const rawW = element.getAttribute("data-width");
          const parsedW = rawW ? Number(rawW) : NaN;
          return {
            src,
            name,
            width: Number.isFinite(parsedW) && parsedW > 0 ? parsedW : null
          };
        }
      }
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-folio-video": "true",
        "data-src": HTMLAttributes.src ?? "",
        "data-name": HTMLAttributes.name ?? "本地视频"
      })
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(VideoBlockView, {
      stopEvent: ({ event }) => {
        const target = event.target as HTMLElement | null;
        return Boolean(target?.closest(".video-block-player, .video-resize-handle, .video-drag-handle"));
      },
      ignoreMutation: () => true
    });
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: videoDragDropKey,
        props: {
          handleDOMEvents: {
            dragover: (view, event) => {
              if (!view.editable) return false;
              const hasVideo =
                activeDraggingVideoPos !== null ||
                Array.from(event.dataTransfer?.types ?? []).includes(VIDEO_DRAG_MIME);
              if (!hasVideo) return false;
              event.preventDefault();
              if (event.dataTransfer) {
                event.dataTransfer.dropEffect = "move";
              }
              return true;
            },
            drop: (view, event) => {
              if (!view.editable) return false;
              const raw = event.dataTransfer?.getData(VIDEO_DRAG_MIME);
              const fromPos = raw ? Number(raw) : activeDraggingVideoPos;
              activeDraggingVideoPos = null;
              if (typeof fromPos !== "number" || !Number.isFinite(fromPos)) {
                return false;
              }
              const sourceNode = view.state.doc.nodeAt(fromPos);
              if (!sourceNode || sourceNode.type.name !== "videoBlock") {
                return false;
              }
              event.preventDefault();
              event.stopPropagation();
              const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
              if (!coords) return true;

              const doc = view.state.doc;
              const $drop = doc.resolve(Math.min(Math.max(coords.pos, 0), doc.content.size));
              let targetPos: number;
              if ($drop.depth >= 1) {
                const blockStart = $drop.before(1);
                const blockEnd = $drop.after(1);
                const domNode = view.nodeDOM(blockStart);
                if (domNode instanceof HTMLElement) {
                  const rect = domNode.getBoundingClientRect();
                  targetPos = event.clientY < rect.top + rect.height / 2 ? blockStart : blockEnd;
                } else {
                  targetPos = blockEnd;
                }
              } else {
                targetPos = $drop.pos;
              }

              const sourceEnd = fromPos + sourceNode.nodeSize;
              if (targetPos >= fromPos && targetPos <= sourceEnd) {
                return true;
              }

              const tr = view.state.tr;
              if (targetPos < fromPos) {
                tr.delete(fromPos, sourceEnd);
                tr.insert(targetPos, sourceNode);
              } else {
                tr.insert(targetPos, sourceNode);
                tr.delete(fromPos, sourceEnd);
              }
              view.dispatch(tr.scrollIntoView());
              view.focus();
              return true;
            }
          }
        }
      })
    ];
  }
});
