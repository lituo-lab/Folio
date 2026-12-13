import { useEffect, useMemo, useState } from "react";
import { ExternalLink, FileText, Link2 } from "lucide-react";
import type { ProseMirrorNode, TreeItemSummary } from "@folio/shared";
import type { DocTitleEntry } from "../editor/docLink";

interface DocumentRelationsProps {
  currentDocId: string;
  currentDocContent: ProseMirrorNode;
  treeItems: TreeItemSummary[];
  allDocs?: DocTitleEntry[];
  onNavigateDoc: (docId: string) => void;
}

interface RelatedDocItem {
  id: string;
  title: string;
  type: "child" | "internal" | "external";
  url?: string;
}

function findDocInTree(nodes: TreeItemSummary[], targetId: string): TreeItemSummary | null {
  for (const node of nodes) {
    if (node.id === targetId) return node;
    const found = findDocInTree(node.children, targetId);
    if (found) return found;
  }
  return null;
}

function extractDocLinks(node: ProseMirrorNode, output: Map<string, string>): void {
  if (node.type === "docLink") {
    const docId = String(node.attrs?.docId ?? "");
    const attrTitle = String(node.attrs?.title ?? "").trim();
    if (docId && !output.has(docId)) {
      output.set(docId, attrTitle);
    }
  }
  for (const child of node.content ?? []) {
    extractDocLinks(child, output);
  }
}

function extractExternalLinks(node: ProseMirrorNode, output: Map<string, string>): void {
  const scanText = (text: string) => {
    const urlRegex = /https?:\/\/[^\s<>"'）)】\]]+/g;
    const matches = text.match(urlRegex);
    if (matches) {
      for (const url of matches) {
        if (!output.has(url)) {
          output.set(url, url);
        }
      }
    }
  };

  const labelText = node.type === "text" && node.text ? node.text.trim() : "";
  let hasExplicitLinkMark = false;
  for (const mark of node.marks ?? []) {
    if (mark.type === "link" && mark.attrs?.href) {
      const href = String(mark.attrs.href);
      if (href.startsWith("http://") || href.startsWith("https://")) {
        hasExplicitLinkMark = true;
        const prev = output.get(href);
        if (!prev || prev === href) {
          output.set(href, labelText || href);
        }
      }
    }
  }
  if (!hasExplicitLinkMark && node.type === "text" && node.text) {
    scanText(node.text);
  }
  if (node.type === "link" && node.attrs?.href) {
    const href = String(node.attrs.href);
    if (href.startsWith("http://") || href.startsWith("https://")) {
      if (!output.has(href)) {
        output.set(href, href);
      }
    }
  }
  for (const child of node.content ?? []) {
    extractExternalLinks(child, output);
  }
}

export function DocumentRelations(props: DocumentRelationsProps) {
  const { currentDocId, currentDocContent, treeItems, allDocs = [], onNavigateDoc } = props;
  const [activeTab, setActiveTab] = useState<"children" | "references">("children");

  const currentDoc = useMemo(() => findDocInTree(treeItems, currentDocId), [treeItems, currentDocId]);
  const globalDocTitleMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of allDocs) {
      map.set(entry.id, entry.title);
    }
    return map;
  }, [allDocs]);

  const childDocs = useMemo<RelatedDocItem[]>(() => {
    if (!currentDoc) return [];
    return currentDoc.children.map((child) => ({
      id: child.id,
      title: child.title,
      type: "child" as const
    }));
  }, [currentDoc]);

  const referenceDocs = useMemo<RelatedDocItem[]>(() => {
    const docLinkMap = new Map<string, string>();
    const externalUrls = new Map<string, string>();
    extractDocLinks(currentDocContent, docLinkMap);
    extractExternalLinks(currentDocContent, externalUrls);

    const items: RelatedDocItem[] = [];

    for (const [docId, fallbackTitle] of docLinkMap.entries()) {
      const linkedDoc = findDocInTree(treeItems, docId);
      const resolvedTitle = linkedDoc?.title || globalDocTitleMap.get(docId) || fallbackTitle || docId;
      items.push({
        id: docId,
        title: resolvedTitle,
        type: "internal"
      });
    }

    for (const [url, label] of externalUrls.entries()) {
      items.push({
        id: url,
        title: label || url,
        type: "external",
        url
      });
    }

    return items;
  }, [currentDocContent, treeItems, globalDocTitleMap]);

  const hasChildren = childDocs.length > 0;
  const hasReferences = referenceDocs.length > 0;

  useEffect(() => {
    if (!hasChildren && hasReferences) {
      setActiveTab("references");
    } else if (hasChildren && !hasReferences) {
      setActiveTab("children");
    }
  }, [currentDocId, hasChildren, hasReferences]);

  if (!hasChildren && !hasReferences) {
    return null;
  }

  const displayItems = activeTab === "children" ? childDocs : referenceDocs;

  return (
    <section className="doc-relations" aria-label="子文档与引用文档">
      <div className="doc-relations-tabs">
        <button
          type="button"
          className={`doc-relations-tab ${activeTab === "children" ? "active" : ""}`}
          onClick={() => setActiveTab("children")}
        >
          子文档{hasChildren ? ` (${childDocs.length})` : ""}
        </button>
        <button
          type="button"
          className={`doc-relations-tab ${activeTab === "references" ? "active" : ""}`}
          onClick={() => setActiveTab("references")}
        >
          引用文档{hasReferences ? ` (${referenceDocs.length})` : ""}
        </button>
      </div>

      {displayItems.length === 0 ? (
        <div className="doc-relations-empty">
          {activeTab === "children" ? "暂无子文档" : "暂无引用文档"}
        </div>
      ) : (
        <ul className="doc-relations-list">
          {displayItems.map((item) => (
            <li key={item.id} className="doc-relations-item">
              {item.type === "external" ? (
                <a
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                  className="doc-relations-link external"
                  title={item.url}
                >
                  <ExternalLink size={12} />
                  <span>{item.title}</span>
                </a>
              ) : (
                <button
                  type="button"
                  className="doc-relations-link"
                  onClick={() => onNavigateDoc(item.id)}
                >
                  {item.type === "child" ? <FileText size={12} /> : <Link2 size={12} />}
                  <span>{item.title}</span>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
