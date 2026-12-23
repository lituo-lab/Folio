import type { UserProfile } from "@folio/shared";
import { AuthDatabase } from "./authDb.js";
import type { ServerHttpContext } from "./httpContext.js";

export async function listVisibleDocs(
  { store }: Pick<ServerHttpContext, "store">,
  user: UserProfile,
  owner?: string
) {
  const requestedOwner = owner?.trim();
  return requestedOwner === "__shared__"
    ? store.getSharedWithMeTreeSummary(user)
    : store.getTreeSummary(requestedOwner || user.id, user);
}

export async function searchVisibleDocs(
  { store, authDb }: Pick<ServerHttpContext, "store" | "authDb">,
  user: UserProfile,
  query: string,
  owner?: string
) {
  const rawQuery = query.trim();
  const requestedOwner = owner?.trim();
  const isSharedScope = requestedOwner === "__shared__";
  const publicIds = isSharedScope
    ? new Set((await store.listUsers()).filter((u) => u.spaceType === "public").map((u) => u.id))
    : null;
  const candidates = authDb.querySearchDocs(
    rawQuery,
    isSharedScope ? undefined : requestedOwner,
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
