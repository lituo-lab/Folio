import type { Editor } from "@tiptap/react";
import { serializeDocToMarkdown, type ProseMirrorNode } from "@folio/shared";

function extractLatexFromMathEl(el: Element): string | null {
  const direct = el.getAttribute("data-latex");
  if (direct && direct.trim()) return direct.trim();
  const annotation = el.querySelector('annotation[encoding="application/x-tex"]');
  if (annotation?.textContent?.trim()) {
    return annotation.textContent.trim();
  }
  return null;
}

export function serializeDomFragmentWithLatex(fragment: DocumentFragment): string {
  const container = document.createElement("div");
  container.appendChild(fragment.cloneNode(true));

  // Replace KaTeX / Folio math elements with clean Markdown LaTeX syntax
  const mathBlocks = Array.from(
    container.querySelectorAll("[data-folio-math-block], .folio-math-block, .katex-display")
  );
  for (const el of mathBlocks) {
    if (!el.isConnected) continue;
    const latex = extractLatexFromMathEl(el);
    if (latex) {
      const replacement = document.createTextNode(`\n$$\n${latex}\n$$\n`);
      el.parentNode?.replaceChild(replacement, el);
    }
  }

  const mathInlines = Array.from(
    container.querySelectorAll("[data-folio-math-inline], .folio-math-inline, .katex")
  );
  for (const el of mathInlines) {
    if (!el.isConnected) continue;
    const latex = extractLatexFromMathEl(el);
    if (latex) {
      const replacement = document.createTextNode(`$${latex}$`);
      el.parentNode?.replaceChild(replacement, el);
    }
  }

  // Clean up duplicate blank lines while preserving paragraph breaks
  const blockTags = new Set([
    "P",
    "DIV",
    "H1",
    "H2",
    "H3",
    "H4",
    "LI",
    "PRE",
    "BLOCKQUOTE",
    "TR"
  ]);
  const walkText = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      return node.textContent ?? "";
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return "";
    }
    const el = node as HTMLElement;
    if (el.tagName === "BR") {
      return "\n";
    }
    let inner = "";
    for (const child of Array.from(el.childNodes)) {
      inner += walkText(child);
    }
    if (blockTags.has(el.tagName)) {
      return `${inner}\n`;
    }
    return inner;
  };

  return walkText(container)
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

export function extractSelectedMarkdownWithLatex(editor: Editor | null): {
  plainText: string;
  hasMath: boolean;
} | null {
  const domSel = window.getSelection();
  if (editor && !editor.isDestroyed && !editor.state.selection.empty) {
    const { from, to } = editor.state.selection;
    const slice = editor.state.doc.slice(from, to);
    let hasMath = false;
    slice.content.descendants((node) => {
      if (node.type.name === "mathInline" || node.type.name === "mathBlock") {
        hasMath = true;
      }
    });
    if (hasMath) {
      const jsonSlice = slice.content.toJSON() as ProseMirrorNode[] | null;
      if (Array.isArray(jsonSlice) && jsonSlice.length > 0) {
        const wrappedBlocks = jsonSlice.map((node) =>
          node.type === "text" || node.type === "mathInline" || node.type === "inlineImage" || node.type === "footnote" || node.type === "docLink"
            ? { type: "paragraph", content: [node] }
            : node
        );
        const md = serializeDocToMarkdown("", { type: "doc", content: wrappedBlocks })
          .replace(/^#\s*\n+/, "")
          .trim();
        if (md) {
          return { plainText: md, hasMath: true };
        }
      }
      const fallbackText = editor.state.doc.textBetween(from, to, "\n\n", (leafNode) => {
        if (leafNode.type.name === "mathInline") {
          const latex = String(leafNode.attrs.latex ?? "").trim();
          return latex ? `$${latex}$` : "";
        }
        if (leafNode.type.name === "mathBlock") {
          const latex = String(leafNode.attrs.latex ?? "").trim();
          return latex ? `\n$$\n${latex}\n$$\n` : "";
        }
        return "";
      });
      return { plainText: fallbackText.trim(), hasMath: true };
    }
  }

  if (!domSel || domSel.isCollapsed || domSel.rangeCount === 0) {
    return null;
  }
  const range = domSel.getRangeAt(0);
  const ancestor =
    range.commonAncestorContainer instanceof Element
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;

  // Case 1: user selected text inside a single KaTeX formula node
  const singleMathBlock = ancestor?.closest("[data-folio-math-block], .folio-math-block");
  if (singleMathBlock) {
    const latex = extractLatexFromMathEl(singleMathBlock);
    if (latex) return { plainText: `$$\n${latex}\n$$`, hasMath: true };
  }
  const singleMathInline = ancestor?.closest("[data-folio-math-inline], .folio-math-inline");
  if (singleMathInline) {
    const latex = extractLatexFromMathEl(singleMathInline);
    if (latex) return { plainText: `$${latex}$`, hasMath: true };
  }

  // Case 2: selection spans across text and one or more formulas
  const fragment = range.cloneContents();
  const hasMathInDom = Boolean(
    fragment.querySelector(
      "[data-folio-math-inline], [data-folio-math-block], .folio-math-inline, .folio-math-block, .katex"
    )
  );
  const serialized = serializeDomFragmentWithLatex(fragment);
  return {
    plainText: serialized || domSel.toString(),
    hasMath: hasMathInDom
  };
}
