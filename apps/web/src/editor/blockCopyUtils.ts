import { copyTextWithFallback } from "../utils/clipboard";

export type TableCopyFormat = "rich" | "tsv" | "markdown";

export function hasMergedTableCells(tableEl: HTMLTableElement): boolean {
  const cells = Array.from(tableEl.querySelectorAll("td, th"));
  return cells.some((cell) => {
    const cs = Number(cell.getAttribute("colspan") || "1");
    const rs = Number(cell.getAttribute("rowspan") || "1");
    return cs > 1 || rs > 1;
  });
}

export function tableToMatrix(tableEl: HTMLTableElement): string[][] {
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
}

export function tableToMarkdown(tableEl: HTMLTableElement): string {
  const matrix = tableToMatrix(tableEl);
  if (matrix.length === 0) return "";
  const esc = (v: string) => v.replace(/\|/g, "\\|");
  const header = matrix[0].map(esc);
  const sep = header.map(() => "---");
  const body = matrix.slice(1).map((r) => `| ${r.map(esc).join(" | ")} |`);
  return [`| ${header.join(" | ")} |`, `| ${sep.join(" | ")} |`, ...body].join("\n");
}

export function tableToTsv(tableEl: HTMLTableElement): string {
  const matrix = tableToMatrix(tableEl);
  return matrix.map((r) => r.map((v) => v.replace(/\t|\r|\n/g, " ")).join("\t")).join("\n");
}

export async function copyTableByFormat(
  tableEl: HTMLTableElement,
  format: TableCopyFormat
): Promise<{ merged: boolean }> {
  const merged = hasMergedTableCells(tableEl);
  const md = tableToMarkdown(tableEl);
  const tsv = tableToTsv(tableEl);
  const html = tableEl.outerHTML;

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
      if (!ok) throw new Error("剪贴板写入失败");
    }
    return { merged };
  }
  if (format === "tsv") {
    const ok = await copyTextWithFallback(tsv);
    if (!ok) throw new Error("剪贴板写入失败");
    return { merged };
  }
  const ok = await copyTextWithFallback(md);
  if (!ok) throw new Error("剪贴板写入失败");
  return { merged };
}

export async function copyImageToClipboard(src: string): Promise<void> {
  const res = await fetch(src, { credentials: "include" });
  const blob = await res.blob();
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    const pngBlob =
      blob.type === "image/png"
        ? blob
        : await new Promise<Blob>((resolve, reject) => {
            const img = new Image();
            img.crossOrigin = "anonymous";
            img.onload = () => {
              const canvas = document.createElement("canvas");
              canvas.width = img.naturalWidth || img.width;
              canvas.height = img.naturalHeight || img.height;
              const ctx = canvas.getContext("2d");
              if (!ctx) return reject(new Error("canvas unavailable"));
              ctx.drawImage(img, 0, 0);
              canvas.toBlob(
                (out) => (out ? resolve(out) : reject(new Error("toBlob failed"))),
                "image/png"
              );
            };
            img.onerror = reject;
            img.src = URL.createObjectURL(blob);
          });
    await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
  } else {
    const ok = await copyTextWithFallback(new URL(src, window.location.origin).href);
    if (!ok) throw new Error("剪贴板写入失败");
  }
}
