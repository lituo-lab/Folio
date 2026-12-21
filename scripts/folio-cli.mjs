#!/usr/bin/env node
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const BASE_URL = process.env.FOLIO_URL || "http://127.0.0.1:4310";
const FOLIO_USER = process.env.FOLIO_USER || "admin";
const FOLIO_PASSWORD = process.env.FOLIO_PASSWORD || "1";
let cachedToken = process.env.FOLIO_TOKEN || "";

async function ensureAuthHeaders(extraHeaders = {}) {
  if (!cachedToken) {
    const loginRes = await fetch(`${BASE_URL}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: FOLIO_USER, password: FOLIO_PASSWORD })
    });
    if (loginRes.ok) {
      const data = await loginRes.json();
      cachedToken = data.token || "";
    }
  }
  return cachedToken
    ? { Authorization: `Bearer ${cachedToken}`, ...extraHeaders }
    : extraHeaders;
}

async function request(endpoint, options = {}) {
  const headers = await ensureAuthHeaders(options.headers || {});
  const res = await fetch(`${BASE_URL}${endpoint}`, { ...options, headers });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${text}`);
  }
  return text ? JSON.parse(text) : null;
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      if (eqIdx > 2) {
        flags[arg.slice(2, eqIdx)] = arg.slice(eqIdx + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next && (!next.startsWith("--") || next === "-")) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

async function readTextInput(fileOrDash) {
  if (fileOrDash === "-") {
    const chunks = [];
    for await (const chunk of process.stdin) {
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString("utf8");
  }
  return readFile(String(fileOrDash), "utf8");
}

function guessMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".pdf": "application/pdf",
    ".drawio": "application/xml"
  };
  return map[ext] || "application/octet-stream";
}

function isRemoteOrApiUrl(target) {
  return /^(https?:\/\/|\/api\/|data:)/i.test(target.trim());
}

async function uploadLocalAsset(docId, filePath) {
  const buffer = await readFile(filePath);
  const form = new FormData();
  form.append(
    "file",
    new Blob([buffer], { type: guessMimeType(filePath) }),
    path.basename(filePath)
  );
  return request(`/api/docs/${encodeURIComponent(docId)}/assets`, {
    method: "POST",
    body: form
  });
}

async function saveDrawioToDoc(docId, xml, svg) {
  return request(`/api/docs/${encodeURIComponent(docId)}/drawio`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ xml, svg })
  });
}

function pushTextNode(out, text, marks) {
  if (!text) return;
  const node = { type: "text", text };
  if (marks && marks.length > 0) {
    node.marks = marks;
  }
  out.push(node);
}

function parseInlineMarkdown(text, activeMarks = []) {
  const out = [];
  let i = 0;
  let buf = "";
  const flush = () => {
    if (buf) {
      pushTextNode(out, buf, activeMarks);
      buf = "";
    }
  };

  while (i < text.length) {
    // Escaped char
    if (text[i] === "\\" && i + 1 < text.length) {
      buf += text[i + 1];
      i += 2;
      continue;
    }
    // Inline code `...`
    if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1) {
        flush();
        pushTextNode(out, text.slice(i + 1, end), [...activeMarks, { type: "code" }]);
        i = end + 1;
        continue;
      }
    }
    // Inline math $...$ (avoid currency like $100)
    if (text[i] === "$" && text[i + 1] !== "$") {
      const end = text.indexOf("$", i + 1);
      if (end > i + 1) {
        const latex = text.slice(i + 1, end);
        if (!/^\d[\d,.\s]*$/.test(latex.trim()) && !latex.includes("\n")) {
          flush();
          out.push({ type: "mathInline", attrs: { latex: latex.trim(), display: false } });
          i = end + 1;
          continue;
        }
      }
    }
    // Image ![alt](src)
    if (text[i] === "!" && text[i + 1] === "[") {
      const closeBracket = text.indexOf("]", i + 2);
      if (closeBracket > i + 1 && text[closeBracket + 1] === "(") {
        const closeParen = text.indexOf(")", closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          flush();
          const alt = text.slice(i + 2, closeBracket).trim();
          const src = text.slice(closeBracket + 2, closeParen).trim();
          out.push({
            type: "inlineImage",
            attrs: { src, alt, align: "inline", caption: "", bordered: false, width: null }
          });
          i = closeParen + 1;
          continue;
        }
      }
    }
    // Link [label](href)
    if (text[i] === "[") {
      const closeBracket = text.indexOf("]", i + 1);
      if (closeBracket > i + 1 && text[closeBracket + 1] === "(") {
        const closeParen = text.indexOf(")", closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          flush();
          const label = text.slice(i + 1, closeBracket);
          const href = text.slice(closeBracket + 2, closeParen).trim();
          out.push(
            ...parseInlineMarkdown(label, [...activeMarks, { type: "link", attrs: { href } }])
          );
          i = closeParen + 1;
          continue;
        }
      }
    }
    // Bold **...**
    if (text.startsWith("**", i)) {
      const end = text.indexOf("**", i + 2);
      if (end > i + 2) {
        flush();
        out.push(...parseInlineMarkdown(text.slice(i + 2, end), [...activeMarks, { type: "bold" }]));
        i = end + 2;
        continue;
      }
    }
    // Strike ~~...~~
    if (text.startsWith("~~", i)) {
      const end = text.indexOf("~~", i + 2);
      if (end > i + 2) {
        flush();
        out.push(...parseInlineMarkdown(text.slice(i + 2, end), [...activeMarks, { type: "strike" }]));
        i = end + 2;
        continue;
      }
    }
    // Italic *...*
    if (text[i] === "*" && text[i + 1] !== "*") {
      const end = text.indexOf("*", i + 1);
      if (end > i + 1) {
        flush();
        out.push(...parseInlineMarkdown(text.slice(i + 1, end), [...activeMarks, { type: "italic" }]));
        i = end + 1;
        continue;
      }
    }
    buf += text[i];
    i += 1;
  }
  flush();
  return out;
}

function makeParagraph(text) {
  const content = parseInlineMarkdown(text);
  return content.length > 0 ? { type: "paragraph", content } : { type: "paragraph" };
}

function splitTableRow(line) {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, "|").trim());
}

function isTableSeparatorLine(line) {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function markdownToProseMirror(rawMarkdown, extractLeadingH1 = false) {
  const normalized = rawMarkdown.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  let extractedTitle = null;
  let startLine = 0;

  if (extractLeadingH1) {
    const firstIdx = lines.findIndex((l) => l.trim().length > 0);
    if (firstIdx >= 0) {
      const h1 = lines[firstIdx].match(/^#\s+(.+?)\s*$/);
      if (h1) {
        extractedTitle = h1[1].trim();
        startLine = firstIdx + 1;
      }
    }
  }

  const blocks = [];
  let i = startLine;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = trimmed.match(/^```([a-zA-Z0-9_-]*)\s*$/);
    if (fenceMatch) {
      const language = fenceMatch[1] || "plaintext";
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const codeText = codeLines.join("\n");
      blocks.push({
        type: "codeBlock",
        attrs: { language },
        content: codeText ? [{ type: "text", text: codeText }] : []
      });
      continue;
    }

    // Block math $$...$$
    if (trimmed === "$$") {
      const mathLines = [];
      i += 1;
      while (i < lines.length && lines[i].trim() !== "$$") {
        mathLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({
        type: "mathBlock",
        attrs: { latex: mathLines.join("\n").trim() }
      });
      continue;
    }
    const singleLineMath = trimmed.match(/^\$\$(.+)\$\$$/);
    if (singleLineMath) {
      blocks.push({ type: "mathBlock", attrs: { latex: singleLineMath[1].trim() } });
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^(---|\*\*\*|___)\s*$/.test(trimmed)) {
      blocks.push({ type: "horizontalRule" });
      i += 1;
      continue;
    }

    // Standalone DrawIO reference: ![Title](path/to/file.drawio) or [drawio:Title](path/to/file.drawio)
    const drawioMdMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)]+\.drawio)\)$/) ||
      trimmed.match(/^\[drawio:([^\]]*)\]\(([^)]+)\)$/);
    if (drawioMdMatch) {
      blocks.push({
        type: "drawioBlock",
        attrs: {
          diagramId: `diag_${Date.now().toString(36)}_${i}`,
          title: drawioMdMatch[1].trim() || "DrawIO 流程图",
          xml: "",
          svgUrl: "",
          version: 1,
          __localDrawioPath: drawioMdMatch[2].trim()
        }
      });
      i += 1;
      continue;
    }

    // Headings
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const inline = parseInlineMarkdown(headingMatch[2].trim());
      blocks.push({
        type: "heading",
        attrs: { level },
        ...(inline.length > 0 ? { content: inline } : {})
      });
      i += 1;
      continue;
    }

    // GFM Table
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparatorLine(lines[i + 1])
    ) {
      const headerCells = splitTableRow(trimmed);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim().includes("|")) {
        bodyRows.push(splitTableRow(lines[i].trim()));
        i += 1;
      }
      const colCount = Math.max(headerCells.length, ...bodyRows.map((r) => r.length), 1);
      const makeRow = (cells, isHeader) => ({
        type: "tableRow",
        content: Array.from({ length: colCount }, (_, colIdx) => ({
          type: isHeader ? "tableHeader" : "tableCell",
          attrs: { colspan: 1, rowspan: 1, colwidth: null },
          content: [makeParagraph(cells[colIdx] ?? "")]
        }))
      });
      blocks.push({
        type: "table",
        content: [
          makeRow(headerCells, true),
          ...bodyRows.map((r) => makeRow(r, false))
        ]
      });
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push({
        type: "blockquote",
        content: [makeParagraph(quoteLines.join(" ").trim())]
      });
      continue;
    }

    // Task list / Bullet list
    if (/^[-*+]\s+/.test(trimmed)) {
      const isTask = /^[-*+]\s+\[[ xX]\]\s+/.test(trimmed);
      const items = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        const cur = lines[i].trim();
        const taskMatch = cur.match(/^[-*+]\s+\[([ xX])\]\s+(.*)$/);
        if (isTask && taskMatch) {
          items.push({
            type: "taskItem",
            attrs: { checked: taskMatch[1].toLowerCase() === "x" },
            content: [makeParagraph(taskMatch[2])]
          });
        } else {
          items.push({
            type: "listItem",
            content: [makeParagraph(cur.replace(/^[-*+]\s+/, ""))]
          });
        }
        i += 1;
      }
      blocks.push({
        type: isTask ? "taskList" : "bulletList",
        content: items
      });
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push({
          type: "listItem",
          content: [makeParagraph(lines[i].trim().replace(/^\d+\.\s+/, ""))]
        });
        i += 1;
      }
      blocks.push({ type: "orderedList", content: items });
      continue;
    }

    // Paragraph (accumulate consecutive plain lines)
    const paraLines = [];
    while (i < lines.length) {
      const t = lines[i].trim();
      if (
        !t ||
        /^#{1,4}\s+/.test(t) ||
        /^```/.test(t) ||
        t === "$$" ||
        t.startsWith(">") ||
        /^[-*+]\s+/.test(t) ||
        /^\d+\.\s+/.test(t) ||
        /^(---|\*\*\*|___)\s*$/.test(t) ||
        (t.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(t);
      i += 1;
    }
    blocks.push(makeParagraph(paraLines.join(" ")));
  }

  return {
    title: extractedTitle,
    content: {
      type: "doc",
      content: blocks.length > 0 ? blocks : [{ type: "paragraph" }]
    }
  };
}

async function resolveAndUploadLocalMedia(docId, node, baseDir) {
  if (!node || typeof node !== "object") return false;
  let changed = false;

  if (node.type === "inlineImage" && node.attrs?.src) {
    const rawSrc = String(node.attrs.src).trim();
    if (rawSrc && !isRemoteOrApiUrl(rawSrc)) {
      const absPath = path.resolve(baseDir, rawSrc);
      if (existsSync(absPath)) {
        const uploaded = await uploadLocalAsset(docId, absPath);
        node.attrs.src = uploaded.url;
        changed = true;
      }
    }
  }

  if (node.type === "drawioBlock" && node.attrs?.__localDrawioPath) {
    const rawPath = String(node.attrs.__localDrawioPath);
    delete node.attrs.__localDrawioPath;
    if (!isRemoteOrApiUrl(rawPath)) {
      const absPath = path.resolve(baseDir, rawPath);
      if (existsSync(absPath)) {
        const xml = await readFile(absPath, "utf8");
        const saved = await saveDrawioToDoc(docId, xml);
        node.attrs.diagramId = saved.diagramId;
        node.attrs.xml = xml;
        node.attrs.svgUrl = saved.svgUrl || "";
        changed = true;
      }
    }
  }

  if (Array.isArray(node.content)) {
    for (const child of node.content) {
      if (await resolveAndUploadLocalMedia(docId, child, baseDir)) {
        changed = true;
      }
    }
  }
  return changed;
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const command = positional[0];

  if (!command || command === "help" || flags.help) {
    console.log(`Folio CLI (connecting to ${BASE_URL})
Usage:
  folio users
  folio list [--owner <userId>]
  folio get <docId|docNumber> [--md] [--out <file>]
  folio create [--title "标题"] [--md <file.md|->] [--json <file.json>] [--owner <userId>] [--parent <docId>]
  folio update <docId|docNumber> [--title "新标题"] [--md <file.md|->] [--append-md <file.md|->] [--json <file.json>]
  folio insert-image <docId|docNumber> <imagePathOrUrl> [--alt "描述"] [--width 480] [--align inline|left|center|right] [--caption "图注"]
  folio insert-drawio <docId|docNumber> <file.drawio> [--title "流程图"] [--svg <file.svg>]
  folio delete <docId|docNumber>
  folio upload <docId|docNumber> <filePath>
  folio drawio <docId|docNumber> <file.drawio> [--title "流程图"] [--svg <file.svg>] [--insert]
  folio comment <docId|docNumber> --quote "引用文本" --body "评论内容" [--kind comment|question]
`);
    return;
  }

  if (command === "users") {
    const data = await request("/api/users");
    console.log(JSON.stringify(data.items, null, 2));
    return;
  }

  if (command === "list") {
    const suffix = flags.owner ? `?owner=${encodeURIComponent(String(flags.owner))}` : "";
    const data = await request(`/api/tree${suffix}`);
    console.log(JSON.stringify(data.items, null, 2));
    return;
  }

  if (command === "get") {
    const docRef = positional[1];
    if (!docRef) throw new Error("Missing <docId|docNumber>");
    const doc = await request(`/api/docs/${encodeURIComponent(docRef)}`);
    const output = flags.md ? doc.markdown : JSON.stringify(doc, null, 2);
    if (flags.out) {
      await writeFile(String(flags.out), output, "utf8");
      console.log(JSON.stringify({ ok: true, id: doc.meta.id, docNumber: doc.meta.docNumber, out: flags.out }, null, 2));
    } else {
      console.log(output);
    }
    return;
  }

  if (command === "create") {
    let title = typeof flags.title === "string" ? flags.title : undefined;
    let content = undefined;
    let baseDir = process.cwd();

    if (flags.json) {
      const rawJson = await readTextInput(flags.json);
      content = JSON.parse(rawJson);
      if (flags.json !== "-") baseDir = path.dirname(path.resolve(String(flags.json)));
    } else if (flags.md) {
      const rawMd = await readTextInput(flags.md);
      if (flags.md !== "-") baseDir = path.dirname(path.resolve(String(flags.md)));
      const parsed = markdownToProseMirror(rawMd, !title);
      if (!title && parsed.title) title = parsed.title;
      content = parsed.content;
    }

    const created = await request("/api/docs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: title || "未命名文档",
        parentId: flags.parent || null,
        spaceOwnerId: flags.owner || undefined,
        ...(content ? { content } : {})
      })
    });

    if (content && (await resolveAndUploadLocalMedia(created.meta.id, content, baseDir))) {
      await request(`/api/docs/${encodeURIComponent(created.meta.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: created.meta.title, content, force: true })
      });
    }

    console.log(
      JSON.stringify(
        { id: created.meta.id, docNumber: created.meta.docNumber, title: created.meta.title },
        null,
        2
      )
    );
    return;
  }

  if (command === "update") {
    const docRef = positional[1];
    if (!docRef) throw new Error("Missing <docId|docNumber>");
    const current = await request(`/api/docs/${encodeURIComponent(docRef)}`);
    let nextTitle = typeof flags.title === "string" ? flags.title : current.meta.title;
    let nextContent = current.content;
    let baseDir = process.cwd();

    if (flags.json) {
      const rawJson = await readTextInput(flags.json);
      nextContent = JSON.parse(rawJson);
      if (flags.json !== "-") baseDir = path.dirname(path.resolve(String(flags.json)));
    } else if (flags.md) {
      const rawMd = await readTextInput(flags.md);
      if (flags.md !== "-") baseDir = path.dirname(path.resolve(String(flags.md)));
      const parsed = markdownToProseMirror(rawMd, typeof flags.title !== "string");
      if (typeof flags.title !== "string" && parsed.title) {
        nextTitle = parsed.title;
      }
      nextContent = parsed.content;
    } else if (flags["append-md"]) {
      const rawMd = await readTextInput(flags["append-md"]);
      if (flags["append-md"] !== "-") {
        baseDir = path.dirname(path.resolve(String(flags["append-md"])));
      }
      const parsed = markdownToProseMirror(rawMd, false);
      const existingBlocks = Array.isArray(current.content?.content) ? current.content.content : [];
      nextContent = {
        type: "doc",
        content: [...existingBlocks, ...(parsed.content.content || [])]
      };
    }

    await resolveAndUploadLocalMedia(current.meta.id, nextContent, baseDir);

    const updated = await request(`/api/docs/${encodeURIComponent(current.meta.id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: nextTitle,
        content: nextContent,
        force: true
      })
    });

    console.log(
      JSON.stringify(
        {
          ok: true,
          id: updated.meta.id,
          docNumber: updated.meta.docNumber,
          title: updated.meta.title,
          revision: updated.meta.revision
        },
        null,
        2
      )
    );
    return;
  }

  if (command === "insert-image") {
    const [docRef, imageSource] = positional.slice(1);
    if (!docRef || !imageSource) {
      throw new Error("Usage: folio insert-image <docId|docNumber> <imagePathOrUrl> [--alt ...] [--width 480]");
    }
    const current = await request(`/api/docs/${encodeURIComponent(docRef)}`);
    let imgSrc = imageSource;
    let defaultAlt = path.basename(imageSource);
    if (!isRemoteOrApiUrl(imageSource)) {
      const uploaded = await uploadLocalAsset(current.meta.id, imageSource);
      imgSrc = uploaded.url;
      defaultAlt = uploaded.originalName || defaultAlt;
    }
    const parsedWidth = flags.width ? Number(flags.width) : null;
    const align =
      flags.align === "left" || flags.align === "center" || flags.align === "right"
        ? flags.align
        : "inline";
    const imageNode = {
      type: "inlineImage",
      attrs: {
        src: imgSrc,
        alt: typeof flags.alt === "string" ? flags.alt : defaultAlt,
        align,
        caption: typeof flags.caption === "string" ? flags.caption : "",
        bordered: Boolean(flags.bordered),
        width: Number.isFinite(parsedWidth) && parsedWidth > 0 ? parsedWidth : null
      }
    };
    const existingBlocks = Array.isArray(current.content?.content) ? current.content.content : [];
    const nextContent = {
      type: "doc",
      content: [
        ...existingBlocks,
        { type: "paragraph", content: [imageNode] }
      ]
    };
    const updated = await request(`/api/docs/${encodeURIComponent(current.meta.id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: nextContent, force: true })
    });
    console.log(
      JSON.stringify(
        {
          ok: true,
          id: updated.meta.id,
          docNumber: updated.meta.docNumber,
          src: imgSrc,
          revision: updated.meta.revision
        },
        null,
        2
      )
    );
    return;
  }

  if (command === "insert-drawio" || command === "drawio") {
    const [docRef, xmlPath] = positional.slice(1);
    if (!docRef || !xmlPath) {
      throw new Error(`Usage: folio ${command} <docId|docNumber> <file.drawio> [--title "流程图"] [--svg <file.svg>]`);
    }
    const current = await request(`/api/docs/${encodeURIComponent(docRef)}`);
    const xml = await readFile(xmlPath, "utf8");
    const svg = flags.svg ? await readFile(String(flags.svg), "utf8") : undefined;
    const saved = await saveDrawioToDoc(current.meta.id, xml, svg);

    const shouldInsert = command === "insert-drawio" || Boolean(flags.insert);
    if (!shouldInsert) {
      console.log(JSON.stringify(saved, null, 2));
      return;
    }

    const title =
      typeof flags.title === "string"
        ? flags.title
        : path.basename(xmlPath, path.extname(xmlPath)) || "架构 / 流程图";
    const drawioNode = {
      type: "drawioBlock",
      attrs: {
        diagramId: saved.diagramId,
        title,
        xml,
        svgUrl: saved.svgUrl || "",
        version: 1
      }
    };
    const existingBlocks = Array.isArray(current.content?.content) ? current.content.content : [];
    const nextContent = {
      type: "doc",
      content: [...existingBlocks, drawioNode, { type: "paragraph" }]
    };
    const updated = await request(`/api/docs/${encodeURIComponent(current.meta.id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: nextContent, force: true })
    });
    console.log(
      JSON.stringify(
        {
          ok: true,
          id: updated.meta.id,
          docNumber: updated.meta.docNumber,
          diagramId: saved.diagramId,
          xmlUrl: saved.xmlUrl,
          svgUrl: saved.svgUrl || "",
          revision: updated.meta.revision
        },
        null,
        2
      )
    );
    return;
  }

  if (command === "delete") {
    const docRef = positional[1];
    if (!docRef) throw new Error("Missing <docId|docNumber>");
    const deleted = await request(`/api/docs/${encodeURIComponent(docRef)}`, {
      method: "DELETE"
    });
    console.log(JSON.stringify(deleted, null, 2));
    return;
  }

  if (command === "upload") {
    const [docRef, filePath] = positional.slice(1);
    if (!docRef || !filePath) throw new Error("Usage: folio upload <docId|docNumber> <filePath>");
    const current = await request(`/api/docs/${encodeURIComponent(docRef)}`);
    const uploaded = await uploadLocalAsset(current.meta.id, filePath);
    console.log(JSON.stringify(uploaded, null, 2));
    return;
  }

  if (command === "comment") {
    const docRef = positional[1];
    if (!docRef || !flags.body) throw new Error("Usage: folio comment <docId|docNumber> --quote ... --body ...");
    const thread = await request(`/api/docs/${encodeURIComponent(docRef)}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        quote: String(flags.quote || ""),
        body: String(flags.body),
        kind: flags.kind === "question" ? "question" : "comment"
      })
    });
    console.log(JSON.stringify(thread, null, 2));
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
