import type { SpaceHomeDocSummary, TreeItemSummary } from "@folio/shared";

export interface DocTitleEntry {
  id: string;
  title: string;
  docNumber: number;
}

export function findFirstDocId(items: TreeItemSummary[]): string | null {
  return items.length > 0 ? items[0].id : null;
}

export function flattenTreeDocs(items: TreeItemSummary[]): DocTitleEntry[] {
  const result: DocTitleEntry[] = [];
  const walk = (nodes: TreeItemSummary[]) => {
    for (const node of nodes) {
      result.push({ id: node.id, title: node.title, docNumber: node.docNumber });
      if (node.children.length > 0) walk(node.children);
    }
  };
  walk(items);
  return result;
}

export function flattenTreeWithParent(nodes: TreeItemSummary[]): SpaceHomeDocSummary[] {
  const out: SpaceHomeDocSummary[] = [];
  const walk = (list: TreeItemSummary[], parentTitle?: string) => {
    for (const item of list) {
      out.push({
        id: item.id,
        docNumber: item.docNumber,
        spaceOwnerId: item.spaceOwnerId,
        title: item.title,
        visibility: item.visibility ?? "private",
        updatedAt: item.updatedAt,
        parentTitle
      });
      if (item.children.length > 0) {
        walk(item.children, item.title);
      }
    }
  };
  walk(nodes);
  return out;
}

export function countNodeDescendants(node: TreeItemSummary): number {
  let count = 0;
  for (const child of node.children) {
    count += 1 + countNodeDescendants(child);
  }
  return count;
}

export function countDescendantDocsById(items: TreeItemSummary[], targetId: string): number {
  const findTarget = (nodes: TreeItemSummary[]): number | null => {
    for (const node of nodes) {
      if (node.id === targetId) return countNodeDescendants(node);
      if (node.children.length > 0) {
        const found = findTarget(node.children);
        if (found !== null) return found;
      }
    }
    return null;
  };
  return findTarget(items) ?? 0;
}

export function findAncestorIds(items: TreeItemSummary[], targetId: string): string[] {
  const path: string[] = [];
  const walk = (nodes: TreeItemSummary[]): boolean => {
    for (const node of nodes) {
      if (node.id === targetId) return true;
      path.push(node.id);
      if (node.children.length > 0 && walk(node.children)) return true;
      path.pop();
    }
    return false;
  };
  walk(items);
  return path;
}

export function findBreadcrumbPath(
  items: TreeItemSummary[],
  targetId: string
): Array<{ id: string; title: string }> {
  const path: Array<{ id: string; title: string }> = [];
  const walk = (nodes: TreeItemSummary[]): boolean => {
    for (const node of nodes) {
      path.push({ id: node.id, title: node.title });
      if (node.id === targetId) return true;
      if (node.children.length > 0 && walk(node.children)) return true;
      path.pop();
    }
    return false;
  };
  walk(items);
  return path;
}
