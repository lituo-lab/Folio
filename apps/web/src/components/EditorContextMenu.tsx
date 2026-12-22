import { useEffect, useState } from "react";
import type { Editor } from "@tiptap/react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDownToLine,
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowUpToLine,
  Bold,
  Code,
  Columns3,
  Copy,
  Crop,
  Download,
  Eraser,
  ExternalLink,
  Highlighter,
  Italic,
  Link2,
  Maximize2,
  Merge,
  MessageSquareText,
  Pencil,
  Rows3,
  Scissors,
  Split,
  StickyNote,
  Trash2,
  Unlink,
  WrapText
} from "lucide-react";
import {
  copyImageToClipboard,
  copyTableByFormat,
  type TableCopyFormat
} from "../editor/blockCopyUtils";
import { copyTextWithFallback } from "../utils/clipboard";
import { extractSelectedMarkdownWithLatex } from "../editor/mathCopy";
import { FOLIO_OPEN_LINK_EDITOR_EVENT } from "./LinkHoverPopover";

interface EditorContextMenuProps {
  editor: Editor | null;
  mode: "edit" | "read";
  surfaceRef: React.RefObject<HTMLDivElement | null>;
  onPreviewImage: (src: string, alt: string) => void;
  onQuickFootnoteAt: (pos: number, quote: string) => void;
  onNotice?: (message: string) => void;
  onError?: (message: string) => void;
}

type MenuState =
  | {
      kind: "table";
      x: number;
      y: number;
      tableEl: HTMLTableElement;
    }
  | {
      kind: "math";
      x: number;
      y: number;
      isBlock: boolean;
      latex: string;
      nodePos: number;
      mathEl: HTMLElement;
    }
  | {
      kind: "image";
      x: number;
      y: number;
      src: string;
      alt: string;
      nodePos: number;
      imgEl: HTMLImageElement | null;
    }
  | {
      kind: "link";
      x: number;
      y: number;
      href: string;
      from: number;
      to: number;
    }
  | {
      kind: "code";
      x: number;
      y: number;
      codeText: string;
      codeEl: HTMLElement;
      nodePos: number;
    }
  | {
      kind: "selection";
      x: number;
      y: number;
      from: number;
      to: number;
      text: string;
    };

const TABLE_SWATCHES = [
  { label: "无底色", color: null, hex: "#ffffff" },
  { label: "浅灰", color: "#f3f4f6", hex: "#e5e7eb" },
  { label: "浅蓝", color: "#eff6ff", hex: "#bfdbfe" },
  { label: "浅绿", color: "#ecfdf5", hex: "#a7f3d0" },
  { label: "浅黄", color: "#fefce8", hex: "#fde68a" },
  { label: "浅红", color: "#fef2f2", hex: "#fecaca" }
];

function clampPosition(rawX: number, rawY: number, approxHeight: number): { x: number; y: number } {
  const width = 224;
  const x = Math.min(Math.max(8, rawX), Math.max(8, window.innerWidth - width - 8));
  const y = Math.min(Math.max(8, rawY), Math.max(8, window.innerHeight - approxHeight - 8));
  return { x, y };
}

function findNodePosByType(
  editor: Editor,
  domEl: HTMLElement,
  targetTypes: string[]
): number | null {
  try {
    const rawPos = editor.view.posAtDOM(domEl, 0);
    const candidates = [rawPos, rawPos - 1, rawPos + 1];
    for (const pos of candidates) {
      if (pos < 0 || pos >= editor.state.doc.content.size) continue;
      const node = editor.state.doc.nodeAt(pos);
      if (node && targetTypes.includes(node.type.name)) {
        return pos;
      }
    }
    const $pos = editor.state.doc.resolve(Math.min(Math.max(rawPos, 0), editor.state.doc.content.size));
    for (let depth = $pos.depth; depth >= 0; depth -= 1) {
      if (targetTypes.includes($pos.node(depth).type.name)) {
        return $pos.before(depth);
      }
    }
  } catch {
    // ignore lookup error
  }
  return null;
}

export function EditorContextMenu(props: EditorContextMenuProps) {
  const { editor, mode, surfaceRef, onPreviewImage, onQuickFootnoteAt, onNotice, onError } = props;
  const [menu, setMenu] = useState<MenuState | null>(null);

  useEffect(() => {
    setMenu(null);
  }, [mode]);

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface || !editor) return;
    let savedSelection: { from: number; to: number; text: string } | null = null;
    const readCurrentSelection = (): { from: number; to: number; text: string } | null => {
      if (editor.isDestroyed) return null;
      const { from, to, empty } = editor.state.selection;
      if (!empty && to > from) {
        const text = editor.state.doc.textBetween(from, to, " ").trim();
        if (text) return { from, to, text };
      }
      const domSel = window.getSelection();
      if (domSel && !domSel.isCollapsed && domSel.rangeCount > 0) {
        const range = domSel.getRangeAt(0);
        if (surface.contains(range.commonAncestorContainer)) {
          try {
            const startPos = editor.view.posAtDOM(range.startContainer, range.startOffset);
            const endPos = editor.view.posAtDOM(range.endContainer, range.endOffset);
            const pmFrom = Math.min(startPos, endPos);
            const pmTo = Math.max(startPos, endPos);
            const text = domSel.toString().trim();
            if (pmTo > pmFrom && text) {
              return { from: pmFrom, to: pmTo, text };
            }
          } catch {
            // ignore
          }
        }
      }
      return null;
    };

    const onSelectionChange = () => {
      const cur = readCurrentSelection();
      if (cur) {
        savedSelection = cur;
      }
    };

    const onMouseDown = (event: MouseEvent) => {
      if (event.button === 0) {
        savedSelection = null;
        return;
      }
      if (event.button !== 2 || editor.isDestroyed) return;
      const cur = readCurrentSelection();
      if (cur) {
        savedSelection = cur;
      }
    };

    const onContextMenu = (event: MouseEvent) => {
      if (event.shiftKey || !editor || editor.isDestroyed) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (!target || !surface.contains(target)) return;
      if (target.closest("input, textarea, .sidebar-context-menu, .editor-context-menu")) {
        return;
      }

      // Read mode: only intercept right-click on images (download/copy/preview); keep read selection bubble for text
      if (mode !== "edit") {
        const imgWrap = target.closest<HTMLElement>(".folio-inline-image");
        if (imgWrap) {
          const nodePos = findNodePosByType(editor, imgWrap, ["inlineImage"]);
          const imgEl = imgWrap.querySelector<HTMLImageElement>("img");
          if (nodePos !== null && imgEl) {
            event.preventDefault();
            const { x, y } = clampPosition(event.clientX, event.clientY, 160);
            setMenu({
              kind: "image",
              x,
              y,
              src: imgEl.getAttribute("src") || "",
              alt: imgEl.getAttribute("alt") || "",
              nodePos,
              imgEl
            });
            return;
          }
        }
        setMenu(null);
        return;
      }

      // 1. Formula (inline or block)
      const mathEl = target.closest<HTMLElement>("[data-folio-math-block], [data-folio-math-inline]");
      if (mathEl) {
        const isBlock = mathEl.hasAttribute("data-folio-math-block");
        const nodePos = findNodePosByType(editor, mathEl, [isBlock ? "mathBlock" : "mathInline"]);
        if (nodePos !== null) {
          event.preventDefault();
          const latex = mathEl.getAttribute("data-latex") || "";
          const { x, y } = clampPosition(event.clientX, event.clientY, 170);
          setMenu({ kind: "math", x, y, isBlock, latex, nodePos, mathEl });
          return;
        }
      }

      // 2. Inline image
      const imgWrap = target.closest<HTMLElement>(".folio-inline-image");
      if (imgWrap) {
        const nodePos = findNodePosByType(editor, imgWrap, ["inlineImage"]);
        const imgEl = imgWrap.querySelector<HTMLImageElement>("img");
        if (nodePos !== null && imgEl) {
          event.preventDefault();
          const { x, y } = clampPosition(event.clientX, event.clientY, 270);
          setMenu({
            kind: "image",
            x,
            y,
            src: imgEl.getAttribute("src") || "",
            alt: imgEl.getAttribute("alt") || "",
            nodePos,
            imgEl
          });
          return;
        }
      }

      // 3. Code block
      const codeEl = target.closest<HTMLElement>(".folio-code-block");
      if (codeEl) {
        const nodePos = findNodePosByType(editor, codeEl, ["codeBlock"]);
        if (nodePos !== null) {
          event.preventDefault();
          const node = editor.state.doc.nodeAt(nodePos);
          const { x, y } = clampPosition(event.clientX, event.clientY, 210);
          setMenu({
            kind: "code",
            x,
            y,
            codeText: node?.textContent ?? "",
            codeEl,
            nodePos
          });
          return;
        }
      }

      // 4. Hyperlink (when right-clicked without a multi-block selection)
      const anchorEl = target.closest<HTMLAnchorElement>("a[href]");
      if (anchorEl && !anchorEl.closest(".doc-link-chip")) {
        const href = anchorEl.getAttribute("href") || "";
        if (href) {
          try {
            const pos = editor.view.posAtDOM(anchorEl, 0);
            editor.chain().focus().setTextSelection(pos + 1).extendMarkRange("link").run();
            const { from, to } = editor.state.selection;
            event.preventDefault();
            const { x, y } = clampPosition(event.clientX, event.clientY, 200);
            setMenu({ kind: "link", x, y, href, from, to });
            return;
          } catch {
            // fall through
          }
        }
      }

      // 5. Table cell
      const cellEl = target.closest<HTMLElement>("td, th");
      const tableEl = cellEl?.closest<HTMLTableElement>("table");
      if (cellEl && tableEl) {
        const coordsPos = editor.view.posAtCoords({ left: event.clientX, top: event.clientY });
        if (coordsPos && !editor.isActive("table")) {
          editor.chain().focus().setTextSelection(coordsPos.pos).run();
        } else if (coordsPos && editor.state.selection.empty) {
          editor.chain().focus().setTextSelection(coordsPos.pos).run();
        }
        event.preventDefault();
        const { x, y } = clampPosition(event.clientX, event.clientY, 390);
        setMenu({ kind: "table", x, y, tableEl });
        return;
      }

      // 6. Selected text in normal paragraph / list / heading
      let selInfo = readCurrentSelection();
      if (!selInfo && savedSelection) {
        selInfo = savedSelection;
      }
      savedSelection = null;
      if (selInfo) {
        editor.chain().focus().setTextSelection({ from: selInfo.from, to: selInfo.to }).run();
          event.preventDefault();
          const { x, y } = clampPosition(event.clientX, event.clientY, 220);
          setMenu({ kind: "selection", x, y, ...selInfo });
          return;
      }

      // Blank / plain paragraph without selection -> keep native browser context menu
      setMenu(null);
    };

    document.addEventListener("selectionchange", onSelectionChange);
    surface.addEventListener("mousedown", onMouseDown, true);
    surface.addEventListener("contextmenu", onContextMenu);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
      surface.removeEventListener("mousedown", onMouseDown, true);
      surface.removeEventListener("contextmenu", onContextMenu);
    };
  }, [editor, mode, surfaceRef]);

  useEffect(() => {
    if (!menu) return;
    const closeOnDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest(".editor-context-menu")) {
        setMenu(null);
      }
    };
    const closeOnKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setMenu(null);
      }
    };
    const closeOnScroll = () => setMenu(null);
    document.addEventListener("mousedown", closeOnDown);
    document.addEventListener("keydown", closeOnKey, true);
    window.addEventListener("scroll", closeOnScroll, true);
    return () => {
      document.removeEventListener("mousedown", closeOnDown);
      document.removeEventListener("keydown", closeOnKey, true);
      window.removeEventListener("scroll", closeOnScroll, true);
    };
  }, [menu]);

  if (!menu || !editor || mode !== "edit") {
    return null;
  }

  const deleteNodeAt = (pos: number) => {
    const node = editor.state.doc.nodeAt(pos);
    if (!node) return;
    const tr = editor.state.tr.delete(pos, pos + node.nodeSize);
    editor.view.dispatch(tr);
    editor.commands.focus();
  };

  const updateNodeAttrsAt = (pos: number, patch: Record<string, unknown>) => {
    const node = editor.state.doc.nodeAt(pos);
    if (!node) return;
    const tr = editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...patch });
    editor.view.dispatch(tr);
  };

  const handleTableCopy = async (tableEl: HTMLTableElement, format: TableCopyFormat) => {
    setMenu(null);
    try {
      const { merged } = await copyTableByFormat(tableEl, format);
      if (format === "markdown" && merged) {
        onNotice?.("已复制为 Markdown（检测到合并单元格，已展开结构）");
      }
    } catch (err) {
      onError?.(err instanceof Error ? `复制失败：${err.message}` : "复制表格失败");
    }
  };

  const copySelectionWithLatex = async (cut: boolean) => {
    const extracted = extractSelectedMarkdownWithLatex(editor);
    const fallback = menu.kind === "selection" ? menu.text : "";
    const payload = (extracted?.plainText || fallback).trim();
    setMenu(null);
    if (!payload) return;
    try {
      const ok = await copyTextWithFallback(payload);
      if (!ok) throw new Error("剪贴板写入失败");
      if (cut && menu.kind === "selection") {
        editor.chain().focus().deleteRange({ from: menu.from, to: menu.to }).run();
      }
    } catch {
      onError?.("剪贴板写入失败，请使用 ⌘C / ⌘X");
    }
  };

  return (
    <div
      className="sidebar-context-menu editor-context-menu"
      style={{ top: `${menu.y}px`, left: `${menu.x}px` }}
      role="menu"
      onMouseDown={(event) => event.preventDefault()}
      onContextMenu={(event) => event.preventDefault()}
    >
      {menu.kind === "table" && (
        <>
          <div className="ctx-menu-meta">
            <span>表格操作</span>
            <span>Shift+右键原生</span>
          </div>
          <button type="button" onClick={() => { setMenu(null); editor.chain().focus().addRowBefore().run(); }}>
            <ArrowUpToLine size={12} />
            <span>在上方插入行</span>
          </button>
          <button type="button" onClick={() => { setMenu(null); editor.chain().focus().addRowAfter().run(); }}>
            <ArrowDownToLine size={12} />
            <span>在下方插入行</span>
          </button>
          <button type="button" onClick={() => { setMenu(null); editor.chain().focus().addColumnBefore().run(); }}>
            <ArrowLeftToLine size={12} />
            <span>在左侧插入列</span>
          </button>
          <button type="button" onClick={() => { setMenu(null); editor.chain().focus().addColumnAfter().run(); }}>
            <ArrowRightToLine size={12} />
            <span>在右侧插入列</span>
          </button>
          <div className="tree-menu-divider" />
          <button type="button" onClick={() => { setMenu(null); editor.chain().focus().deleteRow().run(); }}>
            <Rows3 size={12} />
            <span>删除当前行</span>
          </button>
          <button type="button" onClick={() => { setMenu(null); editor.chain().focus().deleteColumn().run(); }}>
            <Columns3 size={12} />
            <span>删除当前列</span>
          </button>
          {editor.can().mergeCells() && (
            <button type="button" onClick={() => { setMenu(null); editor.chain().focus().mergeCells().run(); }}>
              <Merge size={12} />
              <span>合并选中单元格</span>
            </button>
          )}
          {editor.can().splitCell() && (
            <button type="button" onClick={() => { setMenu(null); editor.chain().focus().splitCell().run(); }}>
              <Split size={12} />
              <span>拆分单元格</span>
            </button>
          )}
          <div className="ctx-swatch-row" aria-label="单元格底色">
            <span className="ctx-swatch-label">底色</span>
            <div className="tbl-bg-swatches">
              {TABLE_SWATCHES.map((sw) => (
                <button
                  key={sw.label}
                  type="button"
                  className="tbl-bg-dot"
                  title={sw.label}
                  style={{ backgroundColor: sw.hex }}
                  onClick={() => {
                    setMenu(null);
                    editor.chain().focus().setCellAttribute("backgroundColor", sw.color).run();
                  }}
                />
              ))}
            </div>
          </div>
          <div className="tree-menu-divider" />
          <button type="button" onClick={() => void handleTableCopy(menu.tableEl, "rich")}>
            <Copy size={12} />
            <span>复制富文本表格</span>
          </button>
          <button type="button" onClick={() => void handleTableCopy(menu.tableEl, "tsv")}>
            <Copy size={12} />
            <span>复制纯数据 (TSV)</span>
          </button>
          <button type="button" onClick={() => void handleTableCopy(menu.tableEl, "markdown")}>
            <Copy size={12} />
            <span>复制为 Markdown</span>
          </button>
          <div className="tree-menu-divider" />
          <button
            type="button"
            className="danger"
            onClick={() => {
              setMenu(null);
              editor.chain().focus().deleteTable().run();
            }}
          >
            <Trash2 size={12} />
            <span>删除整张表格</span>
          </button>
        </>
      )}

      {menu.kind === "math" && (
        <>
          <div className="ctx-menu-meta">
            <span>{menu.isBlock ? "块级公式" : "行内公式"}</span>
            <span>LaTeX</span>
          </div>
          <button
            type="button"
            onClick={() => {
              const el = menu.mathEl.querySelector<HTMLElement>(
                menu.isBlock ? ".math-block-preview" : ".math-inline-rendered"
              );
              setMenu(null);
              el?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
            }}
          >
            <Pencil size={12} />
            <span>编辑公式</span>
          </button>
          {mode === "edit" && !menu.isBlock && typeof menu.nodePos === "number" && (
            <button
              type="button"
              onClick={() => {
                const pos = menu.nodePos;
                const currentLarge = menu.mathEl.getAttribute("data-large") === "true";
                setMenu(null);
                updateNodeAttrsAt(pos, { large: !currentLarge });
              }}
            >
              <Maximize2 size={12} />
              <span>{menu.mathEl.getAttribute("data-large") === "true" ? "切回行内紧凑大小" : "切换大号显示"}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              const raw = menu.isBlock ? `$$\n${menu.latex}\n$$` : `$${menu.latex}$`;
              setMenu(null);
              void copyTextWithFallback(raw).then((ok) => {
                if (!ok) onError?.("复制失败");
              });
            }}
          >
            <Copy size={12} />
            <span>复制 Markdown 公式</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const raw = menu.latex;
              setMenu(null);
              void copyTextWithFallback(raw).then((ok) => {
                if (!ok) onError?.("复制失败");
              });
            }}
          >
            <Copy size={12} />
            <span>仅复制 LaTeX 源码</span>
          </button>
          <div className="tree-menu-divider" />
          <button
            type="button"
            className="danger"
            onClick={() => {
              const pos = menu.nodePos;
              setMenu(null);
              deleteNodeAt(pos);
            }}
          >
            <Trash2 size={12} />
            <span>删除公式</span>
          </button>
        </>
      )}

      {menu.kind === "image" && (
        <>
          <div className="ctx-menu-meta">
            <span>图片操作</span>
            <span>Shift+右键原生</span>
          </div>
          <button
            type="button"
            onClick={() => {
              const { src, alt } = menu;
              setMenu(null);
              onPreviewImage(src, alt);
            }}
          >
            <Maximize2 size={12} />
            <span>放大预览</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const src = menu.src;
              setMenu(null);
              void copyImageToClipboard(src).catch(() => onError?.("复制图片失败"));
            }}
          >
            <Copy size={12} />
            <span>复制图片</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const { src, alt } = menu;
              setMenu(null);
              const fileName = (alt || "image.png").replace(/[\\/:*?"<>|]+/g, "_");
              const dlUrl = src.includes("?")
                ? `${src}&download=1&name=${encodeURIComponent(fileName)}`
                : `${src}?download=1&name=${encodeURIComponent(fileName)}`;
              const anchor = document.createElement("a");
              anchor.href = dlUrl;
              anchor.download = fileName;
              anchor.click();
              onNotice?.("开始下载图片");
            }}
          >
            <Download size={12} />
            <span>下载图片</span>
          </button>
          {mode === "edit" && (
            <>
              <div className="tree-menu-divider" />
              <button
                type="button"
                onClick={() => {
                  const pos = menu.nodePos;
                  setMenu(null);
                  updateNodeAttrsAt(pos, { align: "left" });
                }}
              >
                <AlignLeft size={12} />
                <span>左对齐</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const pos = menu.nodePos;
                  setMenu(null);
                  updateNodeAttrsAt(pos, { align: "center" });
                }}
              >
                <AlignCenter size={12} />
                <span>居中对齐</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const pos = menu.nodePos;
                  setMenu(null);
                  updateNodeAttrsAt(pos, { align: "right" });
                }}
              >
                <AlignRight size={12} />
                <span>右对齐</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const pos = menu.nodePos;
                  const nat = menu.imgEl?.naturalWidth || 760;
                  setMenu(null);
                  updateNodeAttrsAt(pos, { width: Math.max(120, Math.min(1120, Math.round(nat * 0.5))) });
                }}
              >
                <Maximize2 size={12} />
                <span>缩放为 50% 宽</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const pos = menu.nodePos;
                  setMenu(null);
                  if (typeof pos === "number") {
                    window.dispatchEvent(new CustomEvent("folio:image-action", { detail: { pos, action: "caption" } }));
                  }
                }}
              >
                <MessageSquareText size={12} />
                <span>添加 / 编辑图注</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const pos = menu.nodePos;
                  setMenu(null);
                  if (typeof pos === "number") {
                    window.dispatchEvent(new CustomEvent("folio:image-action", { detail: { pos, action: "crop" } }));
                  }
                }}
              >
                <Crop size={12} />
                <span>裁剪图片</span>
              </button>
              <div className="tree-menu-divider" />
              <button
                type="button"
                className="danger"
                onClick={() => {
                  const pos = menu.nodePos;
                  setMenu(null);
                  deleteNodeAt(pos);
                }}
              >
                <Trash2 size={12} />
                <span>删除图片</span>
              </button>
            </>
          )}
        </>
      )}

      {menu.kind === "link" && (
        <>
          <div className="ctx-menu-meta">
            <span>超链接</span>
            <span>Shift+右键原生</span>
          </div>
          <button
            type="button"
            onClick={() => {
              const { href, from, to } = menu;
              setMenu(null);
              window.dispatchEvent(
                new CustomEvent(FOLIO_OPEN_LINK_EDITOR_EVENT, { detail: { href, from, to } })
              );
            }}
          >
            <Pencil size={12} />
            <span>重命名 / 编辑链接</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const href = menu.href;
              setMenu(null);
              void copyTextWithFallback(href).then((ok) => {
                if (!ok) onError?.("复制失败");
              });
            }}
          >
            <Copy size={12} />
            <span>复制链接地址</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const href = menu.href;
              setMenu(null);
              window.open(href, "_blank", "noopener,noreferrer");
            }}
          >
            <ExternalLink size={12} />
            <span>新标签页打开</span>
          </button>
          <div className="tree-menu-divider" />
          <button
            type="button"
            className="danger"
            onClick={() => {
              const { from, to } = menu;
              setMenu(null);
              editor.chain().focus().setTextSelection({ from, to }).unsetLink().run();
            }}
          >
            <Unlink size={12} />
            <span>取消超链接</span>
          </button>
        </>
      )}

      {menu.kind === "code" && (
        <>
          <div className="ctx-menu-meta">
            <span>代码块</span>
            <span>Shift+右键原生</span>
          </div>
          <button
            type="button"
            onClick={() => {
              const text = menu.codeText;
              setMenu(null);
              void copyTextWithFallback(text).then((ok) => {
                if (!ok) onError?.("复制失败");
              });
            }}
          >
            <Copy size={12} />
            <span>复制全部代码</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const pos = menu.nodePos;
              const currentWrap = Boolean(editor.state.doc.nodeAt(pos)?.attrs.wrap);
              setMenu(null);
              updateNodeAttrsAt(pos, { wrap: !currentWrap });
            }}
          >
            <WrapText size={12} />
            <span>切换自动换行</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const fullBtn = menu.codeEl.querySelector<HTMLButtonElement>(
                'button[title*="全屏"]'
              );
              setMenu(null);
              fullBtn?.click();
            }}
          >
            <Maximize2 size={12} />
            <span>全屏查看代码</span>
          </button>
          <div className="tree-menu-divider" />
          <button
            type="button"
            className="danger"
            onClick={() => {
              const pos = menu.nodePos;
              setMenu(null);
              deleteNodeAt(pos);
            }}
          >
            <Trash2 size={12} />
            <span>删除代码块</span>
          </button>
        </>
      )}

      {menu.kind === "selection" && (
        <>
          <div className="ctx-menu-meta">
            <span>选中内容</span>
            <span>Shift+右键原生</span>
          </div>
          <button type="button" onClick={() => void copySelectionWithLatex(false)}>
            <Copy size={12} />
            <span>复制</span>
          </button>
          <button type="button" onClick={() => void copySelectionWithLatex(true)}>
            <Scissors size={12} />
            <span>剪切</span>
          </button>
          <div className="tree-menu-divider" />
          <button
            type="button"
            onClick={() => {
              const { to, text } = menu;
              setMenu(null);
              onQuickFootnoteAt(to, text);
            }}
          >
            <StickyNote size={12} />
            <span>添加脚注</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const { from, to } = menu;
              setMenu(null);
              const existingHref = String(editor.getAttributes("link").href || "");
              if (existingHref) {
                window.dispatchEvent(
                  new CustomEvent(FOLIO_OPEN_LINK_EDITOR_EVENT, {
                    detail: { href: existingHref, from, to }
                  })
                );
              } else {
                editor.chain().focus().setTextSelection({ from, to }).setLink({ href: "https://" }).run();
                window.dispatchEvent(
                  new CustomEvent(FOLIO_OPEN_LINK_EDITOR_EVENT, {
                    detail: { href: "https://", from, to }
                  })
                );
              }
            }}
          >
            <Link2 size={12} />
            <span>添加 / 编辑超链接</span>
          </button>
          <div className="tree-menu-divider" />
          <button
            type="button"
            onClick={() => {
              const { from, to } = menu;
              setMenu(null);
              editor.chain().focus().setTextSelection({ from, to }).toggleBold().run();
            }}
          >
            <Bold size={12} />
            <span>加粗 (⌘B)</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const { from, to } = menu;
              setMenu(null);
              editor.chain().focus().setTextSelection({ from, to }).toggleItalic().run();
            }}
          >
            <Italic size={12} />
            <span>斜体 (⌘I)</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const { from, to } = menu;
              setMenu(null);
              editor.chain().focus().setTextSelection({ from, to }).toggleCode().run();
            }}
          >
            <Code size={12} />
            <span>行内代码</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const { from, to } = menu;
              setMenu(null);
              editor
                .chain()
                .focus()
                .setTextSelection({ from, to })
                .toggleHighlight({ color: "#fef08a" })
                .run();
            }}
          >
            <Highlighter size={12} />
            <span>高亮标记</span>
          </button>
          <div className="tree-menu-divider" />
          <button
            type="button"
            onClick={() => {
              const { from, to } = menu;
              setMenu(null);
              editor.chain().focus().setTextSelection({ from, to }).unsetAllMarks().run();
            }}
          >
            <Eraser size={12} />
            <span>清除文字格式</span>
          </button>
        </>
      )}
    </div>
  );
}
