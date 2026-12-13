import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { normalizeKatexRichHtml } from "./editorHelpers";

const richPasteKey = new PluginKey("folioRichPaste");

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function cleanTableHtml(rawHtml: string): string | null {
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, "text/html");
  const table = doc.querySelector("table");
  if (!table) {
    return null;
  }
  const rows = Array.from(table.querySelectorAll("tr"));
  if (rows.length === 0) {
    return null;
  }
  const outRows = rows.map((tr, rowIndex) => {
    const cells = Array.from(tr.children).filter(
      (el) => el.tagName === "TD" || el.tagName === "TH"
    );
    const outCells = cells.map((cell) => {
      const htmlCell = cell as HTMLElement;
      const isHeader = cell.tagName === "TH" || (rowIndex === 0 && !table.querySelector("th"));
      const tag = isHeader ? "th" : "td";
      const colspan = cell.getAttribute("colspan");
      const rowspan = cell.getAttribute("rowspan");
      const bg = htmlCell.style?.backgroundColor || "";
      const attrs: string[] = [];
      if (colspan && Number(colspan) > 1) attrs.push(`colspan="${Number(colspan)}"`);
      if (rowspan && Number(rowspan) > 1) attrs.push(`rowspan="${Number(rowspan)}"`);
      if (bg && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)" && bg !== "rgb(255, 255, 255)") {
        attrs.push(`data-bg="${bg}"`);
      }
      const text = (cell.textContent ?? "").trim();
      return `<${tag}${attrs.length ? ` ${attrs.join(" ")}` : ""}><p>${escapeHtml(text)}</p></${tag}>`;
    });
    return `<tr>${outCells.join("")}</tr>`;
  });
  return `<table><tbody>${outRows.join("")}</tbody></table>`;
}

function tsvToTableHtml(plainText: string): string | null {
  const lines = plainText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => line.length > 0);
  if (lines.length < 2) {
    return null;
  }
  const tabCounts = lines.map((line) => (line.match(/\t/g) ?? []).length);
  if (tabCounts.some((count) => count === 0)) {
    return null;
  }
  const maxCols = Math.max(...tabCounts) + 1;
  const rowsHtml = lines.map((line, rowIndex) => {
    const cols = line.split("\t");
    const tag = rowIndex === 0 ? "th" : "td";
    const cells = Array.from({ length: maxCols }, (_, idx) => {
      const val = (cols[idx] ?? "").trim();
      return `<${tag}><p>${escapeHtml(val)}</p></${tag}>`;
    });
    return `<tr>${cells.join("")}</tr>`;
  });
  return `<table><tbody>${rowsHtml.join("")}</tbody></table>`;
}

export const FolioRichPaste = Extension.create({
  name: "folioRichPaste",

  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        key: richPasteKey,
        props: {
          handlePaste: (_view, event) => {
            const clipboard = event.clipboardData;
            if (!clipboard) return false;

            const html = clipboard.getData("text/html");
            const plainText = clipboard.getData("text/plain");

            if (html) {
              const normalizedKatex = normalizeKatexRichHtml(html);
              if (normalizedKatex) {
                event.preventDefault();
                editor.chain().focus().insertContent(normalizedKatex).run();
                return true;
              }
              const parser = new DOMParser();
              const doc = parser.parseFromString(html, "text/html");
              const table = doc.querySelector("table");
              const isSpreadsheetHtml =
                Boolean(table) &&
                (html.includes("urn:schemas-microsoft-com:office:excel") ||
                  html.includes("google-sheets-html-origin") ||
                  html.includes("data-sheets-") ||
                  html.includes("apple-numbers") ||
                  doc.body.children.length === 1);
              if (isSpreadsheetHtml) {
                const cleaned = cleanTableHtml(html);
                if (cleaned) {
                  event.preventDefault();
                  editor.chain().focus().insertContent(cleaned).run();
                  return true;
                }
              }
              return false;
            }

            if (plainText && plainText.includes("\t")) {
              const tableHtml = tsvToTableHtml(plainText);
              if (tableHtml) {
                event.preventDefault();
                editor.chain().focus().insertContent(tableHtml).run();
                return true;
              }
            }

            return false;
          }
        }
      })
    ];
  }
});
