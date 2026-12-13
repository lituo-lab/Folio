import { marked } from "marked";

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function looksLikeMarkdown(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) {
    return false;
  }
  const markdownPatterns = [
    /^#{1,6}\s+.+/m,
    /^(\s*[-*+]\s+.+|\s*\d+\.\s+.+)/m,
    /^```[\s\S]*?```/m,
    /^\|.+\|\s*\n\|[\s:|-]+\|/m,
    /^>\s+.+/m,
    /\$\$[\s\S]+?\$\$/,
    /\\\[[\s\S]+?\\\]/,
    /\\\([^\n]+?\\\)/,
    /^[ \t]*\$[^$\s][^$\n]*\$[ \t]*$/m,
    /\[\^[^\]]+\]:\s+.+/m,
    /\*\*[^*\n]+\*\*/
  ];
  let hits = 0;
  for (const pattern of markdownPatterns) {
    if (pattern.test(trimmed)) {
      hits += 1;
    }
  }
  return hits >= 1 && (trimmed.includes("\n") || hits >= 2 || /^#{1,6}\s+/.test(trimmed));
}

export function convertMarkdownToEditorHtml(rawMarkdown: string): string {
  const footnoteDefs = new Map<string, string>();
  const lines = rawMarkdown.replace(/\r\n/g, "\n").split("\n");
  const bodyLines: string[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const defMatch = line.match(/^\[\^([^\]]+)\]:\s*(.*)$/);
    if (defMatch) {
      const id = defMatch[1].trim();
      const parts = [defMatch[2]];
      while (index + 1 < lines.length && /^( {2,}|\t)\S/.test(lines[index + 1])) {
        index += 1;
        parts.push(lines[index].trim());
      }
      footnoteDefs.set(id, parts.join("\n").trim());
    } else {
      bodyLines.push(line);
    }
  }

  let source = bodyLines.join("\n");

  const protectedBlocks: string[] = [];
  source = source.replace(/```[\s\S]*?```/g, (block) => {
    const token = `@@FOLIO_CODE_BLOCK_${protectedBlocks.length}@@`;
    protectedBlocks.push(block);
    return token;
  });

  const mathBlocks: string[] = [];
  source = source.replace(/\\\[([\s\S]+?)\\\]/g, (_full, latex: string) => {
    const token = `@@FOLIO_MATH_BLOCK_${mathBlocks.length}@@`;
    mathBlocks.push(
      `<div data-folio-math-block="true" data-latex="${escapeHtmlAttr(latex.trim())}"></div>`
    );
    return `\n\n${token}\n\n`;
  });
  source = source.replace(/\$\$([\s\S]+?)\$\$/g, (_full, latex: string) => {
    const token = `@@FOLIO_MATH_BLOCK_${mathBlocks.length}@@`;
    mathBlocks.push(
      `<div data-folio-math-block="true" data-latex="${escapeHtmlAttr(latex.trim())}"></div>`
    );
    return `\n\n${token}\n\n`;
  });
  // 仅将整行独立且非纯金额（如 $100）的单 $ 公式识别为居中块级公式
  source = source.replace(/^[ \t]*\$([^$\s][^$\n]*?)\$[ \t]*$/gm, (full, latex: string) => {
    if (/^\d[\d,.\s]*$/.test(latex.trim())) {
      return full;
    }
    const token = `@@FOLIO_MATH_BLOCK_${mathBlocks.length}@@`;
    mathBlocks.push(
      `<div data-folio-math-block="true" data-latex="${escapeHtmlAttr(latex.trim())}"></div>`
    );
    return `\n\n${token}\n\n`;
  });

  const mathInlines: string[] = [];
  source = source.replace(/\\\(([^\n]+?)\\\)/g, (_full, latex: string) => {
    const token = `@@FOLIO_MATH_INLINE_${mathInlines.length}@@`;
    mathInlines.push(
      `<span data-folio-math-inline="true" data-latex="${escapeHtmlAttr(latex.trim())}"></span>`
    );
    return token;
  });
  source = source.replace(/(?<!\\)\$([^$\s][^$\n]*?)\$/g, (full, latex: string) => {
    // 避免误伤 "$100 到 $200" 等金额文本
    if (/^\d[\d,.\s]*$/.test(latex.trim()) || /\s$/.test(latex)) {
      return full;
    }
    const token = `@@FOLIO_MATH_INLINE_${mathInlines.length}@@`;
    mathInlines.push(
      `<span data-folio-math-inline="true" data-latex="${escapeHtmlAttr(latex.trim())}"></span>`
    );
    return token;
  });

  const footnoteTokens: string[] = [];
  source = source.replace(/\[\^([^\]]+)\]/g, (_full, rawId: string) => {
    const id = rawId.trim();
    const content = footnoteDefs.get(id) ?? "";
    const token = `@@FOLIO_FOOTNOTE_${footnoteTokens.length}@@`;
    footnoteTokens.push(
      `<sup data-folio-footnote="true" data-id="${escapeHtmlAttr(id)}" data-content="${escapeHtmlAttr(content)}">[^${escapeHtmlAttr(id)}]</sup>`
    );
    return token;
  });

  const calloutBlocks: string[] = [];
  source = source.replace(
    /^>\s*\[!(NOTE|TIP|INFO|WARNING|CAUTION|IMPORTANT)\][ \t]*\n((?:>.*\n?)*)/gim,
    (_full, rawKind: string, rawBody: string) => {
      const kind = rawKind.toLowerCase();
      const variant =
        kind === "tip"
          ? "tip"
          : kind === "warning" || kind === "caution"
            ? "warning"
            : kind === "note" || kind === "important"
              ? "note"
              : "info";
      const innerMd = rawBody.replace(/^>[ \t]?/gm, "").trim();
      const innerHtml = marked.parse(innerMd || " ", { gfm: true, breaks: false, async: false }) as string;
      const token = `@@FOLIO_CALLOUT_${calloutBlocks.length}@@`;
      calloutBlocks.push(`<div data-folio-callout="true" variant="${variant}">${innerHtml}</div>`);
      return `\n\n${token}\n\n`;
    }
  );

  protectedBlocks.forEach((block, index) => {
    source = source.replace(`@@FOLIO_CODE_BLOCK_${index}@@`, block);
  });

  let html = marked.parse(source.trimStart(), { gfm: true, breaks: false, async: false }) as string;

  calloutBlocks.forEach((calloutHtml, index) => {
    html = html
      .replace(`<p>@@FOLIO_CALLOUT_${index}@@</p>`, calloutHtml)
      .replace(`@@FOLIO_CALLOUT_${index}@@`, calloutHtml);
  });
  mathBlocks.forEach((blockHtml, index) => {
    html = html
      .replace(`<p>@@FOLIO_MATH_BLOCK_${index}@@</p>`, blockHtml)
      .replace(`@@FOLIO_MATH_BLOCK_${index}@@`, blockHtml);
  });
  mathInlines.forEach((inlineHtml, index) => {
    html = html.replace(`@@FOLIO_MATH_INLINE_${index}@@`, inlineHtml);
  });
  footnoteTokens.forEach((footnoteHtml, index) => {
    html = html.replace(`@@FOLIO_FOOTNOTE_${index}@@`, footnoteHtml);
  });

  return html;
}
