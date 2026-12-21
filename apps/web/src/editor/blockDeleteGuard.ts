import { Extension } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey, Selection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { EditorView } from "@tiptap/pm/view";

const GUARDED_INLINE_NODES = new Set([
  "fileAttachment",
  "inlineImage",
  "mathInline",
  "docLink",
  "footnote"
]);

const GUARDED_BLOCK_NODES = new Set([
  "table",
  "codeBlock",
  "videoBlock",
  "drawioBlock",
  "mathBlock",
  "callout",
  "toggleBlock",
  "horizontalRule"
]);

const RIGHT_CARET_BLOCK_TYPES = new Set(["table", "codeBlock", "mathBlock"]);

export function measureMathInkRect(blockEl: HTMLElement): DOMRect | null {
  const katexHtml = blockEl.querySelector<HTMLElement>(".katex-html");
  if (katexHtml) {
    const range = document.createRange();
    range.selectNodeContents(katexHtml);
    const rect = range.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return rect;
    }
  }
  const fallback = blockEl.querySelector<HTMLElement>(".math-placeholder, .math-error");
  if (fallback) {
    const rect = fallback.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return rect;
    }
  }
  return null;
}

type GuardState =
  | null
  | {
      kind: "trailing-caret";
      from: number;
      to: number;
      nodeType: string;
    }
  | {
      kind: "armed";
      from: number;
      to: number;
      nodeType: string;
    };

const deleteGuardKey = new PluginKey<GuardState>("folioBlockDeleteGuard");
const OVERLAY_CARET_ID = "folio-trailing-caret-overlay";
const OVERLAY_ARMED_ID = "folio-delete-armed-overlay";

function removeOverlayCaret(): void {
  const existing = document.getElementById(OVERLAY_CARET_ID);
  if (existing) {
    existing.remove();
  }
}

function removeArmedOverlay(): void {
  const existing = document.getElementById(OVERLAY_ARMED_ID);
  if (existing) {
    existing.remove();
  }
}

function resolveTargetDom(view: EditorView, pos: number, nodeType: string): HTMLElement | null {
  const nodeDom = view.nodeDOM(pos);
  if (!(nodeDom instanceof HTMLElement)) {
    return null;
  }
  if (nodeType === "table") {
    return nodeDom.tagName === "TABLE" ? nodeDom : (nodeDom.querySelector<HTMLElement>("table") ?? nodeDom);
  }
  if (nodeType === "mathBlock") {
    return nodeDom.classList.contains("folio-math-block")
      ? nodeDom
      : (nodeDom.querySelector<HTMLElement>(".folio-math-block") ?? nodeDom);
  }
  if (nodeType === "mathInline") {
    return nodeDom.classList.contains("folio-math-inline")
      ? nodeDom
      : (nodeDom.querySelector<HTMLElement>(".folio-math-inline") ?? nodeDom);
  }
  if (nodeType === "codeBlock") {
    return nodeDom.classList.contains("folio-code-block")
      ? nodeDom
      : (nodeDom.querySelector<HTMLElement>(".folio-code-block") ?? nodeDom);
  }
  return nodeDom;
}

function measureExactNodeRect(targetEl: HTMLElement, nodeType: string): DOMRect {
  if (nodeType === "mathBlock" || nodeType === "mathInline") {
    const ink = measureMathInkRect(targetEl);
    if (ink) return ink;
  }
  return targetEl.getBoundingClientRect();
}

function syncTrailingCaretOverlay(view: EditorView): void {
  const guard = deleteGuardKey.getState(view.state);
  if (!guard || guard.kind !== "trailing-caret" || !view.editable) {
    removeOverlayCaret();
    view.dom.classList.remove("folio-hide-native-caret");
    return;
  }
  const targetEl = resolveTargetDom(view, guard.from, guard.nodeType);
  if (!targetEl) {
    removeOverlayCaret();
    view.dom.classList.remove("folio-hide-native-caret");
    return;
  }

  const rect = measureExactNodeRect(targetEl, guard.nodeType);
  const gap = guard.nodeType === "table" ? 4 : 5;
  const padY = guard.nodeType === "mathBlock" ? 1 : 0;
  const left = Math.round(rect.right + gap);
  const rawTop = Math.round(rect.top - padY);
  const rawBottom = Math.round(rect.bottom + padY);

  // 按编辑区可视窗口裁剪，防止滚动时竖线冲过顶栏或残留在视口外
  const paneRect = view.dom.closest(".editor-pane")?.getBoundingClientRect();
  const clipTop = paneRect ? Math.max(rawTop, Math.round(paneRect.top + 2)) : rawTop;
  const clipBottom = paneRect ? Math.min(rawBottom, Math.round(paneRect.bottom - 2)) : rawBottom;
  const visibleHeight = clipBottom - clipTop;
  if (visibleHeight < 8) {
    removeOverlayCaret();
    return;
  }

  let overlay = document.getElementById(OVERLAY_CARET_ID);
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = OVERLAY_CARET_ID;
    overlay.className = "folio-trailing-caret-overlay";
    overlay.setAttribute("aria-hidden", "true");
    document.body.appendChild(overlay);
  }
  overlay.style.left = `${left}px`;
  overlay.style.top = `${clipTop}px`;
  overlay.style.height = `${visibleHeight}px`;
  view.dom.classList.add("folio-hide-native-caret");
}

function syncArmedOverlay(view: EditorView): void {
  const guard = deleteGuardKey.getState(view.state);
  if (!guard || guard.kind !== "armed" || !view.editable) {
    removeArmedOverlay();
    return;
  }
  // 针对 mathBlock / mathInline 使用精确字形边界矩形框（其他元素走标准 .folio-delete-armed）
  if (guard.nodeType !== "mathBlock" && guard.nodeType !== "mathInline") {
    removeArmedOverlay();
    return;
  }
  const targetEl = resolveTargetDom(view, guard.from, guard.nodeType);
  if (!targetEl) {
    removeArmedOverlay();
    return;
  }
  const rect = measureExactNodeRect(targetEl, guard.nodeType);
  const padX = guard.nodeType === "mathBlock" ? 8 : 4;
  const padY = guard.nodeType === "mathBlock" ? 4 : 3;
  const left = Math.round(rect.left - padX);
  const top = Math.round(rect.top - padY);
  const width = Math.round(rect.width + padX * 2);
  const height = Math.round(rect.height + padY * 2);

  const paneRect = view.dom.closest(".editor-pane")?.getBoundingClientRect();
  if (paneRect && (top + height < paneRect.top || top > paneRect.bottom)) {
    removeArmedOverlay();
    return;
  }

  let box = document.getElementById(OVERLAY_ARMED_ID);
  if (!box) {
    box = document.createElement("div");
    box.id = OVERLAY_ARMED_ID;
    box.className = "folio-delete-armed-overlay";
    box.setAttribute("aria-hidden", "true");
    document.body.appendChild(box);
  }
  box.style.left = `${left}px`;
  box.style.top = `${top}px`;
  box.style.width = `${width}px`;
  box.style.height = `${height}px`;
}

function clearOverlayAndNativeCaret(view?: EditorView): void {
  removeOverlayCaret();
  removeArmedOverlay();
  if (view) {
    view.dom.classList.remove("folio-hide-native-caret");
  }
}

function setSafeTrailingSelection(
  view: EditorView,
  tr: import("@tiptap/pm/state").Transaction,
  blockFrom: number,
  blockTo: number,
  blockType: string
): void {
  // 对 table 不使用 NodeSelection（prosemirror-tables 的 TableView + CellSelection 会和 NodeSelection 冲突导致死循环/整表选中）；
  // 统一把选区安全落在表格后面的位置，同时由我们自己的 1px 闪烁竖线光标承担视觉定位，所有键盘事件（Enter / 打字 / Backspace）全由 guard 接管
  if (blockType === "table") {
    const afterPos = Math.min(blockTo, view.state.doc.content.size);
    tr.setSelection(Selection.near(view.state.doc.resolve(afterPos), 1));
    return;
  }
  try {
    tr.setSelection(NodeSelection.create(view.state.doc, blockFrom));
  } catch {
    const afterPos = Math.min(blockTo, view.state.doc.content.size);
    tr.setSelection(Selection.near(view.state.doc.resolve(afterPos), 1));
  }
}


/** 外部（如单击行间公式时）可直接激活该块紧贴右侧的细竖线光标 */
export function focusRightOfBlockPos(
  view: EditorView,
  blockFrom: number,
  _blockEl?: HTMLElement
): boolean {
  if (!view.editable) return false;
  const node = view.state.doc.nodeAt(blockFrom);
  if (!node || !RIGHT_CARET_BLOCK_TYPES.has(node.type.name)) return false;
  const blockTo = blockFrom + node.nodeSize;
  const tr = view.state.tr;
  setSafeTrailingSelection(view, tr, blockFrom, blockTo, node.type.name);
  tr.setMeta(deleteGuardKey, {
    state: {
      kind: "trailing-caret",
      from: blockFrom,
      to: blockTo,
      nodeType: node.type.name
    } satisfies GuardState
  });
  view.dispatch(tr);
  view.focus();
  return true;
}

function findBlockBeforeCursor(
  doc: import("@tiptap/pm/model").Node,
  sel: Selection
): { from: number; to: number; nodeType: string } | null {
  if (!sel.empty) return null;
  const $pos = sel.$from;

  // 1. 行内原子节点紧贴在光标左侧（如文件附件、图片、行内公式）
  if ($pos.nodeBefore && GUARDED_INLINE_NODES.has($pos.nodeBefore.type.name)) {
    const from = $pos.pos - $pos.nodeBefore.nodeSize;
    return { from, to: $pos.pos, nodeType: $pos.nodeBefore.type.name };
  }

  // 2. 光标在某段开头（parentOffset === 0），紧邻上一个顶层受保护块
  if ($pos.parentOffset === 0 && $pos.depth >= 1) {
    const topIndex = $pos.index(0);
    if (topIndex > 0 && $pos.before(1) === $pos.pos - 1) {
      const prevBlock = doc.child(topIndex - 1);
      if (GUARDED_BLOCK_NODES.has(prevBlock.type.name)) {
        const to = $pos.before(1);
        const from = to - prevBlock.nodeSize;
        return { from, to, nodeType: prevBlock.type.name };
      }
    }
  }

  return null;
}

/**
 * 供外部（如 .editor-pane 右侧空白区点击）和插件内部共用：
 * 判断鼠标点中了哪个表格/代码框同一行的右侧，并在该块右侧挂出真实可见的竖线光标。
 */
export function focusRightOfBlockAtPoint(view: EditorView, clientX: number, clientY: number): boolean {
  if (!view.editable) return false;
  const candidates = Array.from(
    view.dom.querySelectorAll<HTMLElement>(".tableWrapper, table, .folio-code-block, .folio-math-block")
  );
  for (const blockEl of candidates) {
    if (blockEl.tagName === "TABLE" && blockEl.parentElement?.classList.contains("tableWrapper")) {
      continue;
    }
    const visualEl = blockEl.classList.contains("tableWrapper")
      ? ((blockEl.querySelector("table") as HTMLElement | null) ?? blockEl)
      : blockEl;
    const rect = visualEl.getBoundingClientRect();
    const wrapRect = blockEl.getBoundingClientRect();
    const isTableBlock =
      blockEl.classList.contains("tableWrapper") || blockEl.tagName === "TABLE";
    const withinY = isTableBlock
      ? clientY >= rect.top - 6 && clientY <= rect.bottom + 6
      : clientY >= Math.min(rect.top, wrapRect.top) - 6 &&
        clientY <= Math.max(rect.bottom, wrapRect.bottom) + 6;
    const isMathBlock = blockEl.classList.contains("folio-math-block");
    const isCodeBlock = blockEl.classList.contains("folio-code-block");
    const mathInk = isMathBlock ? measureMathInkRect(blockEl) : null;
    const rightEdge = isMathBlock
      ? (mathInk ? Math.min(mathInk.right + 4, wrapRect.right - 14) : wrapRect.right - 24)
      : isCodeBlock
        ? rect.right - 14
        : rect.right - 2;
    if (!withinY || clientX < rightEdge) continue;
    try {
      // 对 table 而言，posAtDOM(table, 0) 可能在 TableView 下返回 table 内部第一个单元格位置，
      // 统一从 visualEl 首个子单元格/子节点向上解析出 table 节点边界，100% 稳定
      const anchorDom =
        blockEl.classList.contains("tableWrapper") || blockEl.tagName === "TABLE"
          ? (visualEl.querySelector("td, th") ?? visualEl)
          : visualEl;
      const rawPos = view.posAtDOM(anchorDom, 0);
      const $inside = view.state.doc.resolve(
        Math.min(Math.max(rawPos, 1), view.state.doc.content.size)
      );
      let blockFrom: number | null = null;
      let blockTo: number | null = null;
      let blockType: string | null = null;
      for (let d = $inside.depth; d >= 0; d -= 1) {
        const tName = $inside.node(d).type.name;
        if (RIGHT_CARET_BLOCK_TYPES.has(tName)) {
          blockFrom = $inside.before(d);
          blockTo = $inside.after(d);
          blockType = tName;
          break;
        }
      }
      if (blockFrom === null) {
        const nodeAt = view.state.doc.nodeAt(rawPos);
        if (nodeAt && RIGHT_CARET_BLOCK_TYPES.has(nodeAt.type.name)) {
          blockFrom = rawPos;
          blockTo = rawPos + nodeAt.nodeSize;
          blockType = nodeAt.type.name;
        }
      }
      if (blockFrom === null || blockTo === null || !blockType) continue;
      const tr = view.state.tr;
      setSafeTrailingSelection(view, tr, blockFrom, blockTo, blockType);
      tr.setMeta(deleteGuardKey, {
        state: {
          kind: "trailing-caret",
          from: blockFrom,
          to: blockTo,
          nodeType: blockType
        } satisfies GuardState
      });
      view.dispatch(tr);
      view.focus();
      return true;
    } catch {
      continue;
    }
  }
  return false;
}

export const FolioBlockDeleteGuard = Extension.create({
  name: "folioBlockDeleteGuard",

  addProseMirrorPlugins() {
    return [
      new Plugin<GuardState>({
        key: deleteGuardKey,
        view: (editorView) => {
          // 捕获阶段监听全页面任意容器滚动（不依赖单一 .editor-pane，彻底避免滚动后竖线残留）
          const syncAll = () => {
            const state = deleteGuardKey.getState(editorView.state);
            if (state?.kind === "trailing-caret") {
              syncTrailingCaretOverlay(editorView);
              removeArmedOverlay();
            } else if (state?.kind === "armed") {
              removeOverlayCaret();
              editorView.dom.classList.remove("folio-hide-native-caret");
              syncArmedOverlay(editorView);
            } else {
              clearOverlayAndNativeCaret(editorView);
            }
          };
          const onBlur = () => {
            removeOverlayCaret();
          };
          document.addEventListener("scroll", syncAll, { capture: true, passive: true });
          window.addEventListener("resize", syncAll, { passive: true });
          editorView.dom.addEventListener("blur", onBlur);
          return {
            update: (view) => {
              const state = deleteGuardKey.getState(view.state);
              if (state?.kind === "trailing-caret") {
                syncTrailingCaretOverlay(view);
                removeArmedOverlay();
              } else if (state?.kind === "armed") {
                removeOverlayCaret();
                view.dom.classList.remove("folio-hide-native-caret");
                syncArmedOverlay(view);
              } else {
                clearOverlayAndNativeCaret(view);
              }
            },
            destroy: () => {
              document.removeEventListener("scroll", syncAll, true);
              window.removeEventListener("resize", syncAll);
              editorView.dom.removeEventListener("blur", onBlur);
              clearOverlayAndNativeCaret(editorView);
            }
          };
        },
        state: {
          init: () => null,
          apply: (tr, prev) => {
            const meta = tr.getMeta(deleteGuardKey) as { state?: GuardState } | undefined;
            if (meta && "state" in meta) {
              return meta.state ?? null;
            }
            if (tr.docChanged || tr.selectionSet) {
              return null;
            }
            return prev;
          }
        },
        props: {
          decorations: (state) => {
            const guard = deleteGuardKey.getState(state);
            if (!guard || guard.from < 0 || guard.to > state.doc.content.size) {
              return DecorationSet.empty;
            }
            const node = state.doc.nodeAt(guard.from);
            if (!node || node.type.name !== guard.nodeType) {
              return DecorationSet.empty;
            }
            if (guard.kind === "trailing-caret") {
              return DecorationSet.empty;
            }
            if (guard.nodeType === "mathBlock" || guard.nodeType === "mathInline") {
              // 公式节点由 syncArmedOverlay 精确贴合字形墨迹绘制标准矩形，不再给 960px 整行容器加框
              return DecorationSet.empty;
            }
            return DecorationSet.create(state.doc, [
              Decoration.node(guard.from, guard.to, {
                class: "folio-delete-armed"
              })
            ]);
          },
          handleKeyDown: (view, event) => {
            if (!view.editable) return false;
            const { state } = view;
            const { selection } = state;
            const guard = deleteGuardKey.getState(state);

            // Esc 取消右侧光标或预选态
            if (event.key === "Escape" && guard) {
              view.dispatch(state.tr.setMeta(deleteGuardKey, { state: null }));
              return true;
            }

            // 光标停在表格/代码块右侧时按 Enter：在块正下方插入一个新段落并聚焦输入
            if (event.key === "Enter" && guard?.kind === "trailing-caret") {
              event.preventDefault();
              const para = state.schema.nodes.paragraph?.create();
              if (para) {
                const insertPos = Math.min(guard.to, state.doc.content.size);
                const tr = state.tr.insert(insertPos, para);
                tr.setSelection(Selection.near(tr.doc.resolve(insertPos + 1), 1));
                tr.setMeta(deleteGuardKey, { state: null });
                view.dispatch(tr.scrollIntoView());
                return true;
              }
            }

            // 光标停在表格/代码块右侧时按普通字符键：自动在下方新建段落并输入该字符
            if (
              guard?.kind === "trailing-caret" &&
              event.key.length === 1 &&
              !event.metaKey &&
              !event.ctrlKey &&
              !event.altKey
            ) {
              const para = state.schema.nodes.paragraph?.create(null, state.schema.text(event.key));
              if (para) {
                event.preventDefault();
                const insertPos = Math.min(guard.to, state.doc.content.size);
                const tr = state.tr.insert(insertPos, para);
                tr.setSelection(Selection.near(tr.doc.resolve(insertPos + 1 + event.key.length), -1));
                tr.setMeta(deleteGuardKey, { state: null });
                view.dispatch(tr.scrollIntoView());
                return true;
              }
            }

            // 允许在空文档首行按 Delete 删掉顶部空段落（如“写作目的”上方那行空行）
            if (event.key === "Delete" && selection.empty) {
              const $pos = selection.$from;
              if (
                $pos.depth === 1 &&
                $pos.parent.type.name === "paragraph" &&
                $pos.parent.content.size === 0 &&
                state.doc.childCount > 1
              ) {
                const paraStart = $pos.before(1);
                const paraEnd = $pos.after(1);
                event.preventDefault();
                const tr = state.tr.delete(paraStart, paraEnd);
                tr.setSelection(Selection.near(tr.doc.resolve(Math.min(paraStart, tr.doc.content.size)), 1));
                view.dispatch(tr.scrollIntoView());
                return true;
              }
            }

            if (event.key !== "Backspace") {
              return false;
            }

            // 1. 若当前光标在表格/代码块右侧，第一次按 Backspace -> 进入整块预选态（蓝色外框）
            if (guard?.kind === "trailing-caret") {
              event.preventDefault();
              view.dispatch(
                state.tr.setMeta(deleteGuardKey, {
                  state: {
                    kind: "armed",
                    from: guard.from,
                    to: guard.to,
                    nodeType: guard.nodeType
                  } satisfies GuardState
                })
              );
              return true;
            }

            // 2. 第二次按 Backspace：立即删除已预选高亮的块或行内元素
            if (guard?.kind === "armed") {
              const targetNode = state.doc.nodeAt(guard.from);
              if (targetNode && targetNode.type.name === guard.nodeType) {
                event.preventDefault();
                const tr = state.tr.delete(guard.from, guard.to);
                tr.setMeta(deleteGuardKey, { state: null });
                const nextPos = Math.min(guard.from, tr.doc.content.size);
                tr.setSelection(Selection.near(tr.doc.resolve(nextPos), -1));
                view.dispatch(tr.scrollIntoView());
                return true;
              }
            }

            // 若当前已通过 NodeSelection 选中某受保护元素，直接放行删除
            if (selection instanceof NodeSelection) {
              return false;
            }

            // 修复 1：在 blockquote / callout / listItem 开头按 Backspace，如果上方紧邻的是空白段落，直接删掉那个上方空行
            if (selection.empty) {
              const $pos = selection.$from;
              if ($pos.parentOffset === 0 && $pos.depth >= 2) {
                const topIndex = $pos.index(0);
                const insideFirstChild =
                  $pos.index(1) === 0 &&
                  ($pos.node(1).type.name === "blockquote" || $pos.node(1).type.name === "callout");
                if (insideFirstChild && topIndex > 0) {
                  const prevTop = state.doc.child(topIndex - 1);
                  if (prevTop.type.name === "paragraph" && prevTop.content.size === 0) {
                    const blockStart = $pos.before(1);
                    const prevStart = blockStart - prevTop.nodeSize;
                    event.preventDefault();
                    view.dispatch(state.tr.delete(prevStart, blockStart).scrollIntoView());
                    return true;
                  }
                }
              }
            }

            // 首次 Backspace 遇到紧邻的受保护块 / 附件 / 图片 / 公式：先进入「预选高亮」状态而不直接删除
            const candidate = findBlockBeforeCursor(state.doc, selection);
            if (candidate) {
              event.preventDefault();
              const targetNode = state.doc.nodeAt(candidate.from);
              if (targetNode && GUARDED_INLINE_NODES.has(targetNode.type.name)) {
                const tr = state.tr
                  .setSelection(NodeSelection.create(state.doc, candidate.from))
                  .setMeta(deleteGuardKey, { state: { kind: "armed", ...candidate } satisfies GuardState });
                view.dispatch(tr.scrollIntoView());
              } else {
                view.dispatch(
                  state.tr
                    .setMeta(deleteGuardKey, { state: { kind: "armed", ...candidate } satisfies GuardState })
                    .scrollIntoView()
                );
              }
              return true;
            }

            return false;
          },
          handleDOMEvents: {
            mousedown: (view, event) => {
              if (!view.editable || event.button !== 0) return false;
              const target = event.target as HTMLElement | null;
              if (!target) return false;
              if (target.closest("td, th, pre.code-block-pre, .code-block-header, .math-block-editor")) return false;
              if (focusRightOfBlockAtPoint(view, event.clientX, event.clientY)) {
                event.preventDefault();
                return true;
              }
              return false;
            }
          }
        }
      })
    ];
  }
});
