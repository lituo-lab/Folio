import type { Editor } from "@tiptap/react";
import type { FootnoteSummary } from "./footnote";

export function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{N}_-]+/gu, "");
}

export interface OutlineHeading {
  level: number;
  text: string;
  pos: number;
}

export function extractDocMetadata(activeEditor: Editor): {
  headings: OutlineHeading[];
  footnotes: FootnoteSummary[];
} {
  const headings: OutlineHeading[] = [];
  const footnotes: FootnoteSummary[] = [];
  activeEditor.state.doc.descendants((node, pos) => {
    if (node.type.name === "heading") {
      const text = node.textContent.trim();
      if (text) {
        headings.push({
          level: Number(node.attrs.level ?? 1),
          text,
          pos
        });
      }
    } else if (node.type.name === "footnote") {
      footnotes.push({
        id: String(node.attrs.id ?? ""),
        index: footnotes.length + 1,
        pos,
        content: String(node.attrs.content ?? "")
      });
    }
  });
  return { headings, footnotes };
}

export function isPlainSingleUrlPaste(plainText: string, html: string): boolean {
  const trimmed = plainText.trim();
  if (!/^https?:\/\/[^\s]+$/i.test(trimmed)) {
    return false;
  }
  if (!html) {
    return true;
  }
  // 从浏览器地址栏、飞书、聊天软件复制 URL 时常带单层 <span>/<a> 包装
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");
  const text = (doc.body.textContent ?? "").trim();
  if (text !== trimmed) {
    return false;
  }
  const hasComplexBlocks = Boolean(doc.body.querySelector("table, img, pre, ul, ol, h1, h2, h3, h4"));
  return !hasComplexBlocks;
}

function extractTexFromKatexElement(el: Element): string | null {
  const direct = el.getAttribute("data-latex");
  if (direct && direct.trim()) {
    return direct.trim();
  }
  const ann = el.querySelector('annotation[encoding="application/x-tex"]');
  if (ann?.textContent?.trim()) {
    return ann.textContent.trim();
  }
  return null;
}

/**
 * 将网页/ChatGPT/飞书复制来的 KaTeX 渲染富文本 HTML 还原为 Folio 原生公式节点 HTML，
 * 避免粘贴后公式变成重复纯文本或乱码。
 */
export function normalizeKatexRichHtml(rawHtml: string): string | null {
  if (!rawHtml || (!rawHtml.includes("katex") && !rawHtml.includes("application/x-tex"))) {
    return null;
  }
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, "text/html");
  let replaced = false;

  const displayNodes = Array.from(doc.querySelectorAll(".katex-display"));
  for (const el of displayNodes) {
    if (!el.isConnected) continue;
    const latex = extractTexFromKatexElement(el);
    if (!latex) continue;
    const block = doc.createElement("div");
    block.setAttribute("data-folio-math-block", "true");
    block.setAttribute("data-latex", latex);
    el.parentNode?.replaceChild(block, el);
    replaced = true;
  }

  const inlineNodes = Array.from(doc.querySelectorAll(".katex"));
  for (const el of inlineNodes) {
    if (!el.isConnected) continue;
    const latex = extractTexFromKatexElement(el);
    if (!latex) continue;
    // 如果父元素是一个只有这一个公式的段落/块，按居中块级公式处理
    const parent = el.parentElement;
    const parentOnlyFormula =
      parent &&
      (parent.tagName === "P" || parent.tagName === "DIV") &&
      parent.childNodes.length === 1 &&
      parent.parentElement;
    if (parentOnlyFormula && parent.tagName === "DIV") {
      const block = doc.createElement("div");
      block.setAttribute("data-folio-math-block", "true");
      block.setAttribute("data-latex", latex);
      parent.parentElement.replaceChild(block, parent);
    } else {
      const span = doc.createElement("span");
      span.setAttribute("data-folio-math-inline", "true");
      span.setAttribute("data-latex", latex);
      el.parentNode?.replaceChild(span, el);
    }
    replaced = true;
  }

  if (!replaced) {
    return null;
  }
  // 移除开头多余空段落，防止首行下沉
  while (
    doc.body.firstElementChild &&
    doc.body.firstElementChild.tagName === "P" &&
    !(doc.body.firstElementChild.textContent ?? "").trim() &&
    !doc.body.firstElementChild.querySelector("img, [data-folio-math-inline], [data-folio-math-block]")
  ) {
    doc.body.firstElementChild.remove();
  }
  return doc.body.innerHTML;
}
