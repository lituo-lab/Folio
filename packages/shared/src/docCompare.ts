import type { ProseMirrorMark, ProseMirrorNode } from "./types.js";

const DEFAULT_ATTR_VALUES: Record<string, Set<unknown>> = {
  textAlign: new Set([null, undefined, "", "left"]),
  indent: new Set([null, undefined, 0]),
  dir: new Set([null, undefined, ""]),
  colwidth: new Set([null, undefined]),
  colspan: new Set([null, undefined, 1]),
  rowspan: new Set([null, undefined, 1]),
  backgroundColor: new Set([null, undefined, ""]),
  verticalAlign: new Set([null, undefined, "", "top"])
};

function isDefaultAttr(nodeType: string, key: string, value: unknown): boolean {
  if (key === "ychange") return true;
  if (value === null || value === undefined) return true;
  if (DEFAULT_ATTR_VALUES[key]?.has(value)) return true;
  if (nodeType === "orderedList" && key === "start" && value === 1) return true;
  if (nodeType === "codeBlock" && key === "language" && value === "") return true;
  if (nodeType === "link" && (key === "class" || key === "target" || key === "rel")) {
    if (key === "class" && value === "") return true;
    if (key === "target" && value === "_blank") return true;
    if (key === "rel" && value === "noopener noreferrer") return true;
  }
  return false;
}

function normalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeValue(item));
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      const next = obj[key];
      if (next !== null && next !== undefined) {
        sorted[key] = normalizeValue(next);
      }
    }
    return sorted;
  }
  return value;
}

function normalizeAttrs(
  ownerType: string,
  attrs?: Record<string, unknown>
): Record<string, unknown> | undefined {
  if (!attrs || typeof attrs !== "object") {
    return undefined;
  }
  const normalized: Record<string, unknown> = {};
  for (const key of Object.keys(attrs).sort()) {
    const value = attrs[key];
    if (isDefaultAttr(ownerType, key, value)) {
      continue;
    }
    normalized[key] = normalizeValue(value);
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

function normalizeMarks(marks?: ProseMirrorMark[]): ProseMirrorMark[] | undefined {
  if (!Array.isArray(marks) || marks.length === 0) {
    return undefined;
  }
  const out: ProseMirrorMark[] = [];
  for (const mark of marks) {
    if (!mark?.type || mark.type === "ychange") continue;
    const normalized: ProseMirrorMark = { type: mark.type };
    const attrs = normalizeAttrs(mark.type, mark.attrs);
    if (attrs) {
      normalized.attrs = attrs;
    }
    out.push(normalized);
  }
  if (out.length === 0) {
    return undefined;
  }
  out.sort((a, b) => {
    if (a.type !== b.type) return a.type.localeCompare(b.type);
    return JSON.stringify(a.attrs ?? {}).localeCompare(JSON.stringify(b.attrs ?? {}));
  });
  return out;
}

export function normalizeProseMirrorNode(
  node: ProseMirrorNode | null | undefined
): ProseMirrorNode | null {
  if (!node || typeof node !== "object" || typeof node.type !== "string") {
    return null;
  }
  if (node.type === "text" && (!node.text || node.text.length === 0)) {
    return null;
  }
  const normalized: ProseMirrorNode = { type: node.type };
  const attrs = normalizeAttrs(node.type, node.attrs);
  if (attrs) {
    normalized.attrs = attrs;
  }
  if (typeof node.text === "string") {
    normalized.text = node.text;
  }
  const marks = normalizeMarks(node.marks);
  if (marks) {
    normalized.marks = marks;
  }
  if (Array.isArray(node.content) && node.content.length > 0) {
    const children: ProseMirrorNode[] = [];
    for (const child of node.content) {
      const normChild = normalizeProseMirrorNode(child);
      if (normChild) {
        children.push(normChild);
      }
    }
    if (children.length > 0) {
      normalized.content = children;
    }
  }
  return normalized;
}

export function isEffectivelyEmptyDoc(node: ProseMirrorNode | null | undefined): boolean {
  if (!node || !Array.isArray(node.content) || node.content.length === 0) {
    return true;
  }
  for (const child of node.content) {
    if (child.type !== "paragraph") {
      return false;
    }
    if (Array.isArray(child.content) && child.content.length > 0) {
      const hasTextOrInline = child.content.some(
        (inline) =>
          inline.type !== "text" ||
          (typeof inline.text === "string" && inline.text.trim().length > 0)
      );
      if (hasTextOrInline) {
        return false;
      }
    }
  }
  return true;
}

export function isSameDocContent(
  a: ProseMirrorNode | null | undefined,
  b: ProseMirrorNode | null | undefined
): boolean {
  if (isEffectivelyEmptyDoc(a) && isEffectivelyEmptyDoc(b)) {
    return true;
  }
  const normA = normalizeProseMirrorNode(a);
  const normB = normalizeProseMirrorNode(b);
  if (!normA || !normB) {
    return normA === normB;
  }
  return JSON.stringify(normA) === JSON.stringify(normB);
}

export function extractDocPreviewSnippet(
  node: ProseMirrorNode | null | undefined,
  maxChars = 24
): string {
  if (!node) return "";
  const parts: string[] = [];
  let total = 0;
  const walk = (current: ProseMirrorNode) => {
    if (total >= maxChars + 4) return;
    if (current.type === "text" && typeof current.text === "string") {
      const cleaned = current.text.replace(/\s+/g, " ");
      if (cleaned) {
        parts.push(cleaned);
        total += cleaned.length;
      }
      return;
    }
    if (Array.isArray(current.content)) {
      for (const child of current.content) {
        walk(child);
        if (total >= maxChars + 4) return;
      }
      if (current.type === "paragraph" || current.type === "heading") {
        parts.push(" ");
      }
    }
  };
  walk(node);
  const text = parts.join("").replace(/\s+/g, " ").trim();
  if (!text) return "";
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

export function shouldDiscardLocalDraft(
  draft: { title: string; content: ProseMirrorNode },
  server: { title: string; content: ProseMirrorNode }
): boolean {
  const draftEmpty = isEffectivelyEmptyDoc(draft.content);
  const serverEmpty = isEffectivelyEmptyDoc(server.content);
  // 空白草稿绝不能覆盖服务器已有正文
  if (draftEmpty && !serverEmpty) {
    return true;
  }
  const draftTitle = (draft.title ?? "").trim();
  const serverTitle = (server.title ?? "").trim();
  // 默认“未命名文档”（或空标题）且无实质正文的空草稿无需弹窗打扰
  if (draftEmpty && (draftTitle === "" || draftTitle === "未命名文档")) {
    return true;
  }
  // 标题与归一化后的正文一致，说明已经同步
  if (draftTitle === serverTitle && isSameDocContent(draft.content, server.content)) {
    return true;
  }
  return false;
}
