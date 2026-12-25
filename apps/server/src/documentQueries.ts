import type { UserProfile } from "@folio/shared";
import { AuthDatabase } from "./authDb.js";
import type { ServerHttpContext } from "./httpContext.js";

async function resolveRequestedSpace(
  store: ServerHttpContext["store"],
  owner?: string
): Promise<{ isSharedScope: boolean; targetOwnerId: string | undefined; users: UserProfile[] } | null> {
  const requestedOwner = owner?.trim();
  const users = await store.listUsers();
  if (!requestedOwner) {
    return { isSharedScope: false, targetOwnerId: undefined, users };
  }
  if (requestedOwner === "__shared__") {
    return { isSharedScope: true, targetOwnerId: undefined, users };
  }
  const lowered = requestedOwner.toLowerCase();
  const matched = users.find((u) => u.id === requestedOwner || u.username.toLowerCase() === lowered);
  if (!matched) {
    return null;
  }
  return { isSharedScope: false, targetOwnerId: matched.id, users };
}

export async function listVisibleDocs(
  { store }: Pick<ServerHttpContext, "store">,
  user: UserProfile,
  owner?: string
) {
  const resolved = await resolveRequestedSpace(store, owner);
  if (!resolved) {
    return [];
  }
  return resolved.isSharedScope
    ? store.getSharedWithMeTreeSummary(user)
    : store.getTreeSummary(resolved.targetOwnerId || user.id, user);
}

export async function searchVisibleDocs(
  { store, authDb }: Pick<ServerHttpContext, "store" | "authDb">,
  user: UserProfile,
  query: string,
  owner?: string
) {
  const rawQuery = query.trim();
  const resolved = await resolveRequestedSpace(store, owner);
  if (!resolved) {
    return [];
  }
  const { isSharedScope, targetOwnerId, users } = resolved;
  const publicIds = isSharedScope
    ? new Set(users.filter((u) => u.spaceType === "public").map((u) => u.id))
    : null;
  const candidates = authDb.querySearchDocs(
    rawQuery,
    isSharedScope ? undefined : targetOwnerId,
    80
  );
  const needle = rawQuery.toLowerCase();
  const items: Array<{
    id: string;
    docNumber: number;
    spaceOwnerId: string;
    title: string;
    updatedAt: string;
    snippet: string;
  }> = [];
  for (const row of candidates) {
    const rawMeta = await store.readRawMeta(row.doc_id);
    if (!rawMeta) continue;
    if (AuthDatabase.resolveEffectiveRole(user, rawMeta) === "none") continue;
    if (isSharedScope) {
      const spaceId = rawMeta.spaceOwnerId || rawMeta.ownerId;
      if (spaceId === user.id || publicIds?.has(spaceId)) continue;
      const hasExplicitAcl = (rawMeta.acl ?? []).some((e) => e.principalId === user.id);
      const isTeamVisible =
        rawMeta.visibility === "workspace" ||
        rawMeta.visibility === "workspace-read" ||
        rawMeta.visibility === "public";
      if (!hasExplicitAcl && !isTeamVisible) continue;
    }
    let snippet = row.body_text.slice(0, 120).replace(/\s+/g, " ").trim();
    if (needle) {
      const idx = row.body_text.toLowerCase().indexOf(needle);
      if (idx >= 0) {
        const start = Math.max(0, idx - 32);
        const end = Math.min(row.body_text.length, idx + needle.length + 80);
        snippet = `${start > 0 ? "…" : ""}${row.body_text.slice(start, end).replace(/\s+/g, " ")}${end < row.body_text.length ? "…" : ""}`;
      }
    }
    items.push({
      id: row.doc_id,
      docNumber: Number(row.doc_number),
      spaceOwnerId: row.space_owner_id,
      title: row.title,
      updatedAt: row.updated_at,
      snippet
    });
    if (items.length >= 40) break;
  }
  return items;
}
