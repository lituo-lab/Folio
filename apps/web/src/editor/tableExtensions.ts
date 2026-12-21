import { Extension } from "@tiptap/core";
import type { Editor } from "@tiptap/react";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { columnResizing, columnResizingPluginKey, tableEditing } from "@tiptap/pm/tables";
import Table, { TableView } from "@tiptap/extension-table";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";

export type CellVerticalAlign = "top" | "middle" | "bottom";

class FolioTableView extends TableView {
  override update(node: ProseMirrorNode) {
    const ok = super.update(node);
    if (!ok) return false;
    const row = node.firstChild;
    if (row) {
      let colIdx = 0;
      const cols = this.colgroup.children;
      for (let i = 0; i < row.childCount; i += 1) {
        const { colspan, colwidth } = row.child(i).attrs as {
          colspan: number;
          colwidth?: Array<number | null> | null;
        };
        for (let j = 0; j < colspan; j += 1, colIdx += 1) {
          const hasWidth = colwidth && colwidth[j];
          const colEl = cols[colIdx] as HTMLElement | undefined;
          if (colEl && !hasWidth && colEl.style.width) {
            colEl.style.width = "";
          }
        }
      }
    }
    return true;
  }
}

/**
 * 无论编辑器挂载时是否处于只读态，只要 resizable=true 就始终挂载 columnResizing 与 TableView：
 * 1. 从浏览态切进编辑态（editor.setEditable(true)）时表格列宽拖拽立即生效；
 * 2. 协同场景下即使某一方处于只读浏览态，远端变更 colwidth 时 TableView.update 也能实时刷新列宽。
 */
export const FolioTable = Table.extend({
  addProseMirrorPlugins() {
    const isResizable = this.options.resizable;
    const ViewClass =
      this.options.View === TableView ? FolioTableView : this.options.View;
    return [
      ...(isResizable
        ? [
            columnResizing({
              handleWidth: this.options.handleWidth,
              cellMinWidth: this.options.cellMinWidth,
              defaultCellMinWidth: this.options.cellMinWidth,
              View: ViewClass,
              lastColumnResizable: this.options.lastColumnResizable
            })
          ]
        : []),
      tableEditing({
        allowTableNodeSelection: this.options.allowTableNodeSelection
      })
    ];
  }
});

export function clearTableResizeHandle(editor: Editor | null): void {
  if (!editor || editor.isDestroyed) return;
  const pluginState = columnResizingPluginKey.getState(editor.state) as
    | { activeHandle?: number; dragging?: unknown }
    | undefined;
  if (!pluginState) return;
  if ((pluginState.activeHandle ?? -1) > -1 || pluginState.dragging) {
    editor.view.dispatch(
      editor.state.tr.setMeta(columnResizingPluginKey, {
        setHandle: -1,
        setDragging: null
      })
    );
  }
}

const cellExtraAttributes = {
  backgroundColor: {
    default: null,
    parseHTML: (element: HTMLElement) => {
      const raw = element.getAttribute("data-bg") || element.style.backgroundColor || "";
      return raw || null;
    },
    renderHTML: (attributes: Record<string, unknown>) => {
      const bg = attributes.backgroundColor;
      if (!bg || typeof bg !== "string") {
        return {};
      }
      return {
        "data-bg": bg,
        style: `background-color: ${bg};`
      };
    }
  },
  verticalAlign: {
    default: "top",
    parseHTML: (element: HTMLElement) => {
      const raw = element.getAttribute("data-valign") || element.style.verticalAlign || "";
      return raw === "middle" || raw === "bottom" || raw === "top" ? raw : "top";
    },
    renderHTML: (attributes: Record<string, unknown>) => {
      const valign = attributes.verticalAlign;
      if (valign !== "middle" && valign !== "bottom") {
        return {};
      }
      return {
        "data-valign": valign,
        style: `vertical-align: ${valign};`
      };
    }
  }
};

export const FolioTableCell = TableCell.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      ...cellExtraAttributes
    };
  }
});

export const FolioTableHeader = TableHeader.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      ...cellExtraAttributes
    };
  }
});

const tableColLockKey = new PluginKey("folioTableColLock");

/**
 * 当鼠标移动到表格列边热区（尚未按下左键）时，静默将整张表尚未固定 colwidth 的列锁定为当下实际渲染像素宽。
 * 严禁在 mousedown 阶段 dispatch(tr)，否则 prosemirror-tables 会因 tr.docChanged 重置 activeHandle=-1 导致拖不动！
 */
export const FolioTableColumnLock = Extension.create({
  name: "folioTableColumnLock",

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: tableColLockKey,
        props: {
          handleDOMEvents: {
            mousemove: (view, event) => {
              if (!view.editable || event.buttons !== 0) return false;
              const target = event.target as HTMLElement | null;
              const cellTarget = target?.closest<HTMLElement>("td, th");
              if (!cellTarget) return false;
              const cellRect = cellTarget.getBoundingClientRect();
              const nearEdge =
                Math.abs(event.clientX - cellRect.left) <= 12 ||
                Math.abs(cellRect.right - event.clientX) <= 12;
              if (!nearEdge) return false;
              const tableEl = cellTarget.closest("table");
              if (!tableEl) return false;
              // 已经全列定宽（table.style.width 有值）的表格直接跳过，零开销
              if (tableEl.style.width) return false;
              const firstRow = tableEl.querySelector(":scope > tbody > tr, :scope > tr");
              if (!firstRow) return false;
              const domCells = Array.from(firstRow.children).filter(
                (el): el is HTMLElement => el.tagName === "TD" || el.tagName === "TH"
              );
              if (domCells.length === 0) return false;

              const colPixelWidths: number[] = [];
              for (const cellEl of domCells) {
                const colspan = Math.max(1, Number(cellEl.getAttribute("colspan") || "1"));
                const rectW = Math.max(48, Math.round(cellEl.getBoundingClientRect().width));
                const perCol = Math.max(48, Math.round(rectW / colspan));
                for (let k = 0; k < colspan; k += 1) {
                  colPixelWidths.push(perCol);
                }
              }

              let tablePos: number | null = null;
              try {
                const rawPos = view.posAtDOM(cellTarget, 0);
                const $pos = view.state.doc.resolve(
                  Math.min(Math.max(rawPos, 1), view.state.doc.content.size)
                );
                for (let d = $pos.depth; d >= 0; d -= 1) {
                  if ($pos.node(d).type.name === "table") {
                    tablePos = $pos.before(d);
                    break;
                  }
                }
              } catch {
                return false;
              }
              if (tablePos === null) return false;
              const tableNode = view.state.doc.nodeAt(tablePos);
              if (!tableNode || tableNode.type.name !== "table") return false;

              const tr = view.state.tr;
              let changed = false;
              tableNode.forEach((rowNode, rowOffset) => {
                let colIdx = 0;
                rowNode.forEach((cellNode, cellOffset) => {
                  const colspan = Math.max(1, Number(cellNode.attrs.colspan ?? 1));
                  const existing = Array.isArray(cellNode.attrs.colwidth)
                    ? (cellNode.attrs.colwidth as Array<number | null>)
                    : null;
                  const needsLock =
                    !existing ||
                    existing.length < colspan ||
                    existing.some((w) => !w || w <= 0);
                  if (needsLock) {
                    const nextWidths = Array.from({ length: colspan }, (_, i) => {
                      const cur = existing?.[i];
                      if (cur && cur > 0) return cur;
                      return colPixelWidths[colIdx + i] ?? 140;
                    });
                    const cellPos = tablePos! + 1 + rowOffset + 1 + cellOffset;
                    tr.setNodeMarkup(cellPos, undefined, {
                      ...cellNode.attrs,
                      colwidth: nextWidths
                    });
                    changed = true;
                  }
                  colIdx += colspan;
                });
              });

              if (changed) {
                // addToHistory=false 避免锁列宽污染一次撤销记录
                tr.setMeta("addToHistory", false);
                view.dispatch(tr);
              }
              return false;
            }
          }
        }
      })
    ];
  }
});
