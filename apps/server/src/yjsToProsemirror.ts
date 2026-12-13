import * as Y from "yjs";
import type { ProseMirrorMark, ProseMirrorNode } from "@folio/shared";

const HASHED_MARK_NAME_RE = /^(.+)--[0-9a-zA-Z]+$/;

function normalizeMarkName(rawName: string): string {
  const match = HASHED_MARK_NAME_RE.exec(rawName);
  return match ? match[1] : rawName;
}

function serializeXmlText(item: Y.XmlText): ProseMirrorNode[] {
  const delta = item.toDelta() as Array<{
    insert: unknown;
    attributes?: Record<string, unknown>;
  }>;
  const nodes: ProseMirrorNode[] = [];
  for (const op of delta) {
    if (typeof op.insert === "string") {
      if (op.insert.length === 0) continue;
      const node: ProseMirrorNode = { type: "text", text: op.insert };
      if (op.attributes && typeof op.attributes === "object") {
        const marks: ProseMirrorMark[] = [];
        for (const [rawKey, rawAttrs] of Object.entries(op.attributes)) {
          if (rawKey === "ychange") continue;
          const markType = normalizeMarkName(rawKey);
          const mark: ProseMirrorMark = { type: markType };
          if (rawAttrs && typeof rawAttrs === "object" && Object.keys(rawAttrs as Record<string, unknown>).length > 0) {
            mark.attrs = rawAttrs as Record<string, unknown>;
          }
          marks.push(mark);
        }
        if (marks.length > 0) {
          node.marks = marks;
        }
      }
      nodes.push(node);
    } else if (op.insert && typeof op.insert === "object") {
      const embedded = op.insert as Record<string, unknown>;
      for (const [nodeName, attrs] of Object.entries(embedded)) {
        const inlineNode: ProseMirrorNode = { type: nodeName };
        if (attrs && typeof attrs === "object" && Object.keys(attrs as Record<string, unknown>).length > 0) {
          inlineNode.attrs = attrs as Record<string, unknown>;
        }
        nodes.push(inlineNode);
      }
    }
  }
  return nodes;
}

function serializeXmlNode(item: Y.XmlElement | Y.XmlText): ProseMirrorNode[] {
  if (item instanceof Y.XmlText) {
    return serializeXmlText(item);
  }
  const node: ProseMirrorNode = {
    type: item.nodeName
  };
  const attrs = item.getAttributes();
  if (attrs && Object.keys(attrs).length > 0) {
    node.attrs = attrs;
  }
  const children = item.toArray();
  if (children.length > 0) {
    const serializedChildren: ProseMirrorNode[] = [];
    for (const child of children) {
      if (child instanceof Y.XmlElement || child instanceof Y.XmlText) {
        serializedChildren.push(...serializeXmlNode(child));
      }
    }
    if (serializedChildren.length > 0) {
      node.content = serializedChildren;
    }
  }
  return [node];
}

export function yDocToProseMirrorJson(ydoc: Y.Doc, fragmentName = "default"): ProseMirrorNode | null {
  const fragment = ydoc.getXmlFragment(fragmentName);
  if (fragment.length === 0) {
    return null;
  }
  const content: ProseMirrorNode[] = [];
  for (const child of fragment.toArray()) {
    if (child instanceof Y.XmlElement || child instanceof Y.XmlText) {
      content.push(...serializeXmlNode(child));
    }
  }
  if (content.length === 0) {
    return null;
  }
  return {
    type: "doc",
    content
  };
}

function marksToYAttributes(marks?: ProseMirrorMark[]): Record<string, Record<string, unknown>> {
  const attrs: Record<string, Record<string, unknown>> = {};
  if (!Array.isArray(marks)) {
    return attrs;
  }
  for (const mark of marks) {
    if (!mark?.type || mark.type === "ychange") continue;
    attrs[mark.type] =
      mark.attrs && typeof mark.attrs === "object" ? { ...mark.attrs } : {};
  }
  return attrs;
}

function createYTextFromTextNodes(nodes: ProseMirrorNode[]): Y.XmlText | null {
  const delta: Array<{ insert: string; attributes?: Record<string, unknown> }> = [];
  for (const node of nodes) {
    if (typeof node.text !== "string" || node.text.length === 0) continue;
    const attributes = marksToYAttributes(node.marks);
    delta.push(
      Object.keys(attributes).length > 0
        ? { insert: node.text, attributes }
        : { insert: node.text }
    );
  }
  if (delta.length === 0) {
    return null;
  }
  const xmlText = new Y.XmlText();
  xmlText.applyDelta(delta);
  return xmlText;
}

function buildYChildren(children: ProseMirrorNode[]): Array<Y.XmlElement | Y.XmlText> {
  const out: Array<Y.XmlElement | Y.XmlText> = [];
  let i = 0;
  while (i < children.length) {
    const current = children[i];
    if (current.type === "text") {
      const textRun: ProseMirrorNode[] = [];
      while (i < children.length && children[i].type === "text") {
        textRun.push(children[i]);
        i += 1;
      }
      const yText = createYTextFromTextNodes(textRun);
      if (yText) {
        out.push(yText);
      }
      continue;
    }
    out.push(createYElementFromNode(current));
    i += 1;
  }
  return out;
}

function createYElementFromNode(node: ProseMirrorNode): Y.XmlElement {
  const el = new Y.XmlElement(node.type);
  if (node.attrs && typeof node.attrs === "object") {
    for (const [key, val] of Object.entries(node.attrs)) {
      if (val !== null && val !== undefined && key !== "ychange") {
        el.setAttribute(key, val as string);
      }
    }
  }
  if (Array.isArray(node.content) && node.content.length > 0) {
    const yChildren = buildYChildren(node.content);
    if (yChildren.length > 0) {
      el.insert(0, yChildren);
    }
  }
  return el;
}

export function populateYXmlFragmentFromProseMirror(
  ydoc: Y.Doc,
  doc: ProseMirrorNode,
  fragmentName = "default"
): boolean {
  if (!doc || doc.type !== "doc" || !Array.isArray(doc.content) || doc.content.length === 0) {
    return false;
  }
  const fragment = ydoc.getXmlFragment(fragmentName);
  if (fragment.length > 0) {
    return false;
  }
  const children = buildYChildren(doc.content);
  if (children.length === 0) {
    return false;
  }
  ydoc.transact(() => {
    fragment.insert(0, children);
  }, "server-seed");
  return true;
}
