import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { Check, ChevronDown, Copy, Maximize2, X } from "lucide-react";
import { copyTextWithFallback } from "../utils/clipboard";

interface TableFloatingBarProps {
  editor: Editor | null;
  mode: "edit" | "read";
  onNotice?: (message: string) => void;
  onError?: (message: string) => void;
}

type TableCopyFormat = "rich" | "tsv" | "markdown";

export function TableFloatingBar(props: TableFloatingBarProps) {
  const { editor, mode, onNotice, onError } = props;
  const [hoverTablePos, setHoverTablePos] = useState<{ top: number; left: number; tableEl: HTMLTableElement } | null>(null);
  const [fullscreenHtml, setFullscreenHtml] = useState<string | null>(null);
  const [copiedTable, setCopiedTable] = useState(false);
  const [copyMenuScope, setCopyMenuScope] = useState<null | "edit" | "read" | "fullscreen">(null);
  const hideHoverTimerRef = useRef<number | null>(null);

  const hasMergedCells = (tableEl: HTMLTableElement): boolean => {
    const cells = Array.from(tableEl.querySelectorAll("td, th"));
    return cells.some((cell) => {
      const cs = Number(cell.getAttribute("colspan") || "1");
      const rs = Number(cell.getAttribute("rowspan") || "1");
      return cs > 1 || rs > 1;
    });
  };

  const tableToMatrix = (tableEl: HTMLTableElement): string[][] => {
    const rows = Array.from(tableEl.querySelectorAll("tr"));
    const grid: string[][] = [];
    rows.forEach((tr, rowIdx) => {
      if (!grid[rowIdx]) grid[rowIdx] = [];
      let colIdx = 0;
      for (const cell of Array.from(tr.children)) {
        while (grid[rowIdx][colIdx] !== undefined) colIdx += 1;
        const text = (cell.textContent || "").replace(/\s+/g, " ").trim();
        const cs = Math.max(1, Number(cell.getAttribute("colspan") || "1"));
        const rs = Math.max(1, Number(cell.getAttribute("rowspan") || "1"));
        for (let r = 0; r < rs; r += 1) {
          if (!grid[rowIdx + r]) grid[rowIdx + r] = [];
          for (let c = 0; c < cs; c += 1) {
            grid[rowIdx + r][colIdx + c] = r === 0 && c === 0 ? text : "";
          }
        }
        colIdx += cs;
      }
    });
    const maxCols = Math.max(...grid.map((r) => r.length), 1);
    return grid.map((r) => Array.from({ length: maxCols }, (_, i) => r[i] ?? ""));
  };

  const tableToMarkdown = (tableEl: HTMLTableElement): string => {
    const matrix = tableToMatrix(tableEl);
    if (matrix.length === 0) return "";
    const esc = (v: string) => v.replace(/\|/g, "\\|");
    const header = matrix[0].map(esc);
    const sep = header.map(() => "---");
    const body = matrix.slice(1).map((r) => `| ${r.map(esc).join(" | ")} |`);
    return [`| ${header.join(" | ")} |`, `| ${sep.join(" | ")} |`, ...body].join("\n");
  };

  const tableToTsv = (tableEl: HTMLTableElement): string => {
    const matrix = tableToMatrix(tableEl);
    return matrix.map((r) => r.map((v) => v.replace(/\t|\r|\n/g, " ")).join("\t")).join("\n");
  };

  const copyTableContent = async (
    tableEl: HTMLTableElement | null,
    format: TableCopyFormat = "rich"
  ) => {
    setCopyMenuScope(null);
    if (!tableEl) return;
    const merged = hasMergedCells(tableEl);
    const md = tableToMarkdown(tableEl);
    const tsv = tableToTsv(tableEl);
    const html = tableEl.outerHTML;
    try {
      if (format === "rich") {
        if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
          await navigator.clipboard.write([
            new ClipboardItem({
              "text/html": new Blob([html], { type: "text/html" }),
              "text/plain": new Blob([tsv], { type: "text/plain" })
            })
          ]);
        } else {
          const ok = await copyTextWithFallback(tsv);
          if (!ok) throw new Error("浏览器禁止了剪贴板写入");
        }
        onNotice?.("已复制富文本表格");
      } else if (format === "tsv") {
        const ok = await copyTextWithFallback(tsv);
        if (!ok) throw new Error("浏览器禁止了剪贴板写入");
        onNotice?.("已复制表格纯数据（TSV，可直接粘贴到 Excel / 表格）");
      } else {
        const ok = await copyTextWithFallback(md);
        if (!ok) throw new Error("浏览器禁止了剪贴板写入");
        onNotice?.(
          merged
            ? "已复制为 Markdown（注意：检测到合并单元格，Markdown 格式会展开并丢失合并结构）"
            : "已复制为 Markdown 表格"
        );
      }
      setCopiedTable(true);
      window.setTimeout(() => setCopiedTable(false), 1500);
    } catch (err) {
      const reason = err instanceof Error ? err.message : "浏览器禁止了剪贴板写入";
      onError?.(`表格复制失败：${reason}`);
    }
  };

  useEffect(() => {
    if (!copyMenuScope) return;
    const onDocDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest(".tbl-copy-anchor")) {
        setCopyMenuScope(null);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, [copyMenuScope]);

  useEffect(() => {
    if (!fullscreenHtml) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setFullscreenHtml(null);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [fullscreenHtml]);

  useEffect(() => {
    if (!editor || editor.isDestroyed || mode !== "read") {
      setHoverTablePos(null);
      setCopyMenuScope(null);
      return;
    }
    const root = editor.view.dom;
    const clearTimer = () => {
      if (hideHoverTimerRef.current !== null) {
        window.clearTimeout(hideHoverTimerRef.current);
        hideHoverTimerRef.current = null;
      }
    };
    const onMouseOver = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const tableEl = target?.closest("table") as HTMLTableElement | null;
      if (!tableEl) return;
      clearTimer();
      const rect = tableEl.getBoundingClientRect();
      setHoverTablePos({
        top: Math.max(54, rect.top + 6),
        left: Math.min(window.innerWidth - 110, Math.max(16, rect.right - 96)),
        tableEl
      });
    };
    const onMouseOut = (event: MouseEvent) => {
      const related = event.relatedTarget as HTMLElement | null;
      if (related?.closest("table") || related?.closest(".table-read-actions")) return;
      clearTimer();
      hideHoverTimerRef.current = window.setTimeout(() => setHoverTablePos(null), 200);
    };
    root.addEventListener("mouseover", onMouseOver);
    root.addEventListener("mouseout", onMouseOut);
    return () => {
      clearTimer();
      root.removeEventListener("mouseover", onMouseOver);
      root.removeEventListener("mouseout", onMouseOut);
    };
  }, [editor, mode]);

  return (
    <>
    {hoverTablePos && (
      <div
        className="table-read-actions"
        style={{ top: `${hoverTablePos.top}px`, left: `${hoverTablePos.left}px` }}
        onMouseEnter={() => {
          if (hideHoverTimerRef.current !== null) {
            window.clearTimeout(hideHoverTimerRef.current);
            hideHoverTimerRef.current = null;
          }
        }}
        onMouseLeave={() => {
          if (copyMenuScope === "read") return;
          hideHoverTimerRef.current = window.setTimeout(() => setHoverTablePos(null), 180);
        }}
      >
        <div className="tbl-copy-anchor">
          <button
            type="button"
            className="tbl-bar-btn"
            title={copiedTable ? "已复制表格" : "复制富文本表格"}
            onClick={() => void copyTableContent(hoverTablePos.tableEl, "rich")}
          >
            {copiedTable ? <Check size={13} /> : <Copy size={13} />}
          </button>
          <button
            type="button"
            className={`tbl-bar-btn tbl-copy-caret ${copyMenuScope === "read" ? "active" : ""}`}
            title="选择复制格式（富文本 / TSV / Markdown）"
            aria-label="表格复制格式"
            onClick={() => setCopyMenuScope((prev) => (prev === "read" ? null : "read"))}
          >
            <ChevronDown size={11} />
          </button>
          {copyMenuScope === "read" && (
            <div className="tbl-copy-menu" role="menu">
              <button type="button" onClick={() => void copyTableContent(hoverTablePos.tableEl, "rich")}>
                复制富文本表格（默认）
              </button>
              <button type="button" onClick={() => void copyTableContent(hoverTablePos.tableEl, "tsv")}>
                复制为纯数据（TSV / Excel）
              </button>
              <button type="button" onClick={() => void copyTableContent(hoverTablePos.tableEl, "markdown")}>
                复制为 Markdown
              </button>
            </div>
          )}
        </div>
        <button
          type="button"
          className="tbl-bar-btn"
          title="全屏查看表格"
          onClick={() => setFullscreenHtml(hoverTablePos.tableEl.outerHTML)}
        >
          <Maximize2 size={13} />
        </button>
      </div>
    )}

    {fullscreenHtml && (
      <div className="modal-backdrop table-fullscreen-backdrop" onClick={() => setFullscreenHtml(null)}>
        <div className="table-fullscreen-modal" onClick={(e) => e.stopPropagation()}>
          <div className="perm-header">
            <span className="perm-title">表格全屏查看</span>
            <div className="table-fullscreen-actions">
              <div className="tbl-copy-anchor">
                <button
                  type="button"
                  className="popover-btn ghost"
                  onClick={() => {
                    const holder = document.createElement("div");
                    holder.innerHTML = fullscreenHtml;
                    void copyTableContent(holder.querySelector("table"), "rich");
                  }}
                >
                  {copiedTable ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copiedTable ? "已复制" : "复制表格"}</span>
                </button>
                <button
                  type="button"
                  className="popover-btn ghost"
                  onClick={() => {
                    const holder = document.createElement("div");
                    holder.innerHTML = fullscreenHtml;
                    void copyTableContent(holder.querySelector("table"), "tsv");
                  }}
                >
                  复制 TSV
                </button>
                <button
                  type="button"
                  className="popover-btn ghost"
                  onClick={() => {
                    const holder = document.createElement("div");
                    holder.innerHTML = fullscreenHtml;
                    void copyTableContent(holder.querySelector("table"), "markdown");
                  }}
                >
                  复制 MD
                </button>
              </div>
              <button
                type="button"
                className="folio-icon-btn"
                aria-label="关闭表格全屏"
                onClick={() => setFullscreenHtml(null)}
              >
                <X size={15} />
              </button>
            </div>
          </div>
          <div
            className="table-fullscreen-body folio-prosemirror"
            dangerouslySetInnerHTML={{ __html: fullscreenHtml }}
          />
        </div>
      </div>
    )}
    </>
  );
}
