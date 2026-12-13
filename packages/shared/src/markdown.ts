import type { ProseMirrorMark, ProseMirrorNode } from "./types.js";

function applyMarks(rawText: string, marks?: ProseMirrorMark[]): string {
  if (!marks || marks.length === 0) {
    return rawText;
  }
  return marks.reduce((current, mark) => {
    switch (mark.type) {
      case "bold":
      case "strong":
        return `**${current}**`;
      case "italic":
      case "em":
        return `*${current}*`;
      case "strike":
        return `~~${current}~~`;
      case "code":
        return `\`${current}\``;
      case "subscript":
        return `<sub>${current}</sub>`;
      case "superscript":
        return `<sup>${current}</sup>`;
      case "link": {
        const href = String(mark.attrs?.href ?? "");
        return href ? `[${current}](${href})` : current;
      }
      default:
        return current;
    }
  }, rawText);
}

function renderInline(nodes?: ProseMirrorNode[]): string {
  if (!nodes || nodes.length === 0) {
    return "";
  }
  return nodes
    .map((node) => {
      if (node.type === "text") {
        return applyMarks(node.text ?? "", node.marks);
      }
      if (node.type === "hardBreak") {
        return "  \n";
      }
      if (node.type === "image" || node.type === "inlineImage") {
        const src = String(node.attrs?.src ?? "");
        const alt = String(node.attrs?.alt ?? "");
        return `![${alt}](${src})`;
      }
      if (node.type === "mathInline") {
        const latex = String(node.attrs?.latex ?? "");
        return latex ? `$${latex}$` : "";
      }
      if (node.type === "docLink") {
        const docId = String(node.attrs?.docId ?? "");
        const label = String(node.attrs?.title ?? docId);
        return `[[${label}]]`;
      }
      if (node.type === "inlineTag") {
        const label = String(node.attrs?.label ?? "");
        return label ? `\`#${label}\`` : "";
      }
      if (node.type === "footnote") {
        const footnoteId = String(node.attrs?.id ?? "");
        return footnoteId ? `[^${footnoteId}]` : "";
      }
      if (node.type === "fileAttachment") {
        const name = String(node.attrs?.name ?? "附件");
        const src = String(node.attrs?.src ?? "");
        const sizeLabel = String(node.attrs?.sizeLabel ?? "");
        return sizeLabel ? `[📎 ${name} (${sizeLabel})](${src})` : `[📎 ${name}](${src})`;
      }
      return renderInline(node.content);
    })
    .join("");
}

function indentLines(text: string, prefix: string): string {
  return text
    .split("\n")
    .map((line) => (line.length > 0 ? `${prefix}${line}` : prefix.trimEnd()))
    .join("\n");
}

function renderListItem(node: ProseMirrorNode, marker: string): string {
  const children = node.content ?? [];
  if (children.length === 0) {
    return marker;
  }
  const renderedBlocks = children
    .map((child) => renderBlock(child))
    .filter((block) => block.length > 0);
  if (renderedBlocks.length === 0) {
    return marker;
  }
  const [firstBlock, ...restBlocks] = renderedBlocks;
  const firstLines = firstBlock.split("\n");
  const head = `${marker}${firstLines[0]}`;
  const firstRemainder = firstLines
    .slice(1)
    .map((line) => `  ${line}`)
    .join("\n");
  const tail = restBlocks.map((block) => indentLines(block, "  ")).join("\n\n");
  return [head, firstRemainder, tail].filter((part) => part.length > 0).join("\n");
}

function renderTable(node: ProseMirrorNode): string {
  const rows = node.content ?? [];
  if (rows.length === 0) {
    return "";
  }
  const matrix = rows.map((row) =>
    (row.content ?? []).map((cell) =>
      (cell.content ?? [])
        .map((child) => renderInline(child.content))
        .join(" ")
        .replace(/\|/g, "\\|")
        .trim()
    )
  );
  const columnCount = Math.max(...matrix.map((row) => row.length), 1);
  const normalized = matrix.map((row) =>
    Array.from({ length: columnCount }, (_, index) => row[index] ?? "")
  );
  const header = `| ${normalized[0].join(" | ")} |`;
  const divider = `| ${Array.from({ length: columnCount }, () => "---").join(" | ")} |`;
  const body = normalized.slice(1).map((row) => `| ${row.join(" | ")} |`);
  return [header, divider, ...body].join("\n");
}

function renderBlock(node: ProseMirrorNode): string {
  switch (node.type) {
    case "heading": {
      const level = Math.min(Math.max(Number(node.attrs?.level ?? 1), 1), 6);
      return `${"#".repeat(level)} ${renderInline(node.content)}`;
    }
    case "paragraph":
      return renderInline(node.content);
    case "bulletList":
      return (node.content ?? [])
        .map((item) => renderListItem(item, "- "))
        .join("\n");
    case "orderedList": {
      const start = Number(node.attrs?.start ?? 1);
      return (node.content ?? [])
        .map((item, index) => renderListItem(item, `${start + index}. `))
        .join("\n");
    }
    case "taskList":
      return (node.content ?? [])
        .map((item) => {
          const checked = Boolean(item.attrs?.checked);
          return renderListItem(item, checked ? "- [x] " : "- [ ] ");
        })
        .join("\n");
    case "blockquote": {
      const inner = (node.content ?? []).map((child) => renderBlock(child)).join("\n\n");
      return indentLines(inner, "> ");
    }
    case "codeBlock": {
      const language = String(node.attrs?.language ?? "");
      const code = renderInline(node.content);
      return `\`\`\`${language}\n${code}\n\`\`\``;
    }
    case "horizontalRule":
      return "---";
    case "table":
      return renderTable(node);
    case "mathBlock": {
      const latex = String(node.attrs?.latex ?? "").trim();
      return latex ? `$$\n${latex}\n$$` : "";
    }
    case "drawioBlock": {
      const title = String(node.attrs?.title ?? "DrawIO 架构图");
      const svgUrl = String(node.attrs?.svgUrl ?? "");
      return svgUrl ? `![${title}](${svgUrl})` : `> [DrawIO] ${title}`;
    }
    case "videoBlock": {
      const name = String(node.attrs?.name ?? "本地视频");
      const src = String(node.attrs?.src ?? "");
      return `[${name}](${src})`;
    }
    case "fileAttachment": {
      const name = String(node.attrs?.name ?? "附件");
      const src = String(node.attrs?.src ?? "");
      const sizeLabel = String(node.attrs?.sizeLabel ?? "");
      return sizeLabel ? `[📎 ${name} (${sizeLabel})](${src})` : `[📎 ${name}](${src})`;
    }
    case "callout": {
      const variant = String(node.attrs?.variant ?? "info").toUpperCase();
      const inner = (node.content ?? []).map((child) => renderBlock(child)).join("\n\n");
      return indentLines(`**${variant}**: ${inner}`, "> ");
    }
    case "toggleBlock": {
      const summary = String(node.attrs?.summary ?? "折叠详情");
      const inner = (node.content ?? []).map((child) => renderBlock(child)).join("\n\n");
      return `<details>\n<summary>${summary}</summary>\n\n${inner}\n\n</details>`;
    }
    default:
      return (node.content ?? []).map((child) => renderBlock(child)).join("\n\n");
  }
}

interface CollectedFootnote {
  id: string;
  content: string;
}

function collectFootnotes(node: ProseMirrorNode, output: CollectedFootnote[]): void {
  if (node.type === "footnote") {
    const id = String(node.attrs?.id ?? "").trim();
    const content = String(node.attrs?.content ?? "").trim();
    if (id && !output.some((item) => item.id === id)) {
      output.push({ id, content });
    }
  }
  for (const child of node.content ?? []) {
    collectFootnotes(child, output);
  }
}

export function serializeDocToMarkdown(title: string, doc: ProseMirrorNode): string {
  const blocks = (doc.content ?? [])
    .map((node) => renderBlock(node))
    .filter((block) => block.trim().length > 0);
  const footnotes: CollectedFootnote[] = [];
  collectFootnotes(doc, footnotes);
  if (footnotes.length > 0) {
    const footnoteLines = footnotes.map(
      (item) => `[^${item.id}]: ${item.content.replace(/\n+/g, "\n    ")}`
    );
    blocks.push(footnoteLines.join("\n"));
  }
  const titleHeader = `# ${title.trim() || "未命名文档"}`;
  return blocks.length > 0 ? `${titleHeader}\n\n${blocks.join("\n\n")}\n` : `${titleHeader}\n`;
}

export function createEmptyDocument(): ProseMirrorNode {
  return {
    type: "doc",
    content: [{ type: "paragraph" }]
  };
}
