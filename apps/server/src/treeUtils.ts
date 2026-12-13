import type { TreeNode } from "@folio/shared";

export function findTreeNode(nodes: TreeNode[], targetId: string): TreeNode | null {
  for (const node of nodes) {
    if (node.id === targetId) {
      return node;
    }
    const found = findTreeNode(node.children, targetId);
    if (found) {
      return found;
    }
  }
  return null;
}

export function collectSubtreeIds(node: TreeNode): string[] {
  return [node.id, ...node.children.flatMap((child) => collectSubtreeIds(child))];
}

export function removeTreeNode(nodes: TreeNode[], targetId: string): TreeNode | null {
  for (let index = 0; index < nodes.length; index += 1) {
    const current = nodes[index];
    if (current.id === targetId) {
      nodes.splice(index, 1);
      return current;
    }
    const removed = removeTreeNode(current.children, targetId);
    if (removed) {
      return removed;
    }
  }
  return null;
}

export function containsDescendant(node: TreeNode, targetId: string): boolean {
  if (node.id === targetId) {
    return true;
  }
  return node.children.some((child) => containsDescendant(child, targetId));
}

export function insertTreeNode(
  roots: TreeNode[],
  node: TreeNode,
  parentId: string | null,
  index?: number
): boolean {
  const targetList = parentId ? findTreeNode(roots, parentId)?.children : roots;
  if (!targetList) {
    return false;
  }
  if (index === undefined || index < 0 || index >= targetList.length) {
    targetList.push(node);
  } else {
    targetList.splice(index, 0, node);
  }
  return true;
}
