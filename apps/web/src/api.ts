import type {
  AssetUploadResult,
  CommentThread,
  DocAccessDeniedInfo,
  DocumentAclEntry,
  DocumentRecord,
  DocumentRevisionDetail,
  DocumentRevisionSummary,
  DocumentShareConfig,
  DocumentVisibility,
  PermissionRequestItem,
  PermissionRequestRole,
  ProseMirrorNode,
  PublicSharePayload,
  SearchResultItem,
  SharedDocSummary,
  SpaceHomePayload,
  TrashDocSummary,
  TreeItemSummary,
  UserProfile
} from "@folio/shared";

export class DocAccessDeniedError extends Error {
  readonly denied?: DocAccessDeniedInfo;

  constructor(message: string, denied?: DocAccessDeniedInfo) {
    super(message);
    this.name = "DocAccessDeniedError";
    this.denied = denied;
  }
}

export class RevisionConflictApiError extends Error {
  readonly baseRevision: number;
  readonly currentRevision: number;
  readonly latest: DocumentRecord | null;

  constructor(payload: {
    error?: string;
    baseRevision?: number;
    currentRevision?: number;
    latest?: DocumentRecord | null;
  }) {
    super(payload.error || "文档版本冲突，请先刷新最新版本");
    this.name = "RevisionConflictApiError";
    this.baseRevision = payload.baseRevision ?? 0;
    this.currentRevision = payload.currentRevision ?? 0;
    this.latest = payload.latest ?? null;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const hasBody = init?.body !== undefined && init?.body !== null;
  const response = await fetch(url, {
    credentials: "include",
    ...init,
    headers: {
      ...(hasBody ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {})
    }
  });
  if (!response.ok) {
    if (
      response.status === 401 &&
      !url.startsWith("/api/auth/") &&
      !url.startsWith("/api/share/")
    ) {
      window.dispatchEvent(new CustomEvent("folio:unauthorized"));
    }
    const text = await response.text();
    try {
      const parsed = JSON.parse(text) as {
        code?: string;
        error?: string;
        denied?: DocAccessDeniedInfo;
        baseRevision?: number;
        currentRevision?: number;
        latest?: DocumentRecord | null;
      };
      if (response.status === 409 && parsed.code === "REVISION_CONFLICT") {
        throw new RevisionConflictApiError(parsed);
      }
      if (response.status === 403 && parsed.code === "ACCESS_DENIED") {
        throw new DocAccessDeniedError(parsed.error || "没有权限查看该文档", parsed.denied);
      }
      if (parsed.error) {
        throw new Error(parsed.error);
      }
    } catch (parseErr) {
      if (parseErr instanceof Error && !text.startsWith("{")) {
        throw parseErr;
      }
      if (parseErr instanceof Error && parseErr.message && parseErr.name !== "SyntaxError") {
        throw parseErr;
      }
    }
    throw new Error(text || `HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

export async function fetchHealth(): Promise<{ ok: boolean; workspaceDir: string }> {
  return requestJson("/api/health");
}

export async function fetchAuthMe(): Promise<UserProfile | null> {
  const data = await requestJson<{ user: UserProfile | null }>("/api/auth/me");
  return data.user;
}

export async function loginWithPassword(payload: {
  username: string;
  password: string;
}): Promise<{ user: UserProfile; token: string }> {
  return requestJson("/api/auth/login", {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export async function registerWithInvite(payload: {
  username: string;
  displayName: string;
  password: string;
  inviteCode: string;
}): Promise<{ user: UserProfile; token: string }> {
  return requestJson("/api/auth/register", {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export async function fetchInviteCode(): Promise<string> {
  const data = await requestJson<{ inviteCode: string }>("/api/admin/invite-code");
  return data.inviteCode;
}

export async function updateInviteCode(inviteCode: string): Promise<string> {
  const data = await requestJson<{ inviteCode: string }>("/api/admin/invite-code", {
    method: "PUT",
    body: JSON.stringify({ inviteCode })
  });
  return data.inviteCode;
}

export async function logoutSession(): Promise<void> {
  await requestJson("/api/auth/logout", { method: "POST" });
}

export async function changeMyPassword(payload: {
  oldPassword: string;
  newPassword: string;
}): Promise<{ ok: boolean; user: UserProfile }> {
  return requestJson("/api/auth/password", {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export async function fetchUsers(): Promise<UserProfile[]> {
  const data = await requestJson<{ items: UserProfile[] }>("/api/users");
  return data.items;
}

export async function createUser(payload: {
  username: string;
  displayName?: string;
  role?: "admin" | "member";
  password?: string;
}): Promise<UserProfile> {
  return requestJson("/api/users", {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export async function resetUserPassword(userId: string, password?: string): Promise<void> {
  await requestJson(`/api/users/${encodeURIComponent(userId)}/reset-password`, {
    method: "POST",
    body: JSON.stringify({ password })
  });
}

export async function updateUserProfile(
  userId: string,
  patch: { displayName?: string; role?: "admin" | "member"; disabled?: boolean }
): Promise<UserProfile> {
  return requestJson(`/api/users/${encodeURIComponent(userId)}`, {
    method: "PATCH",
    body: JSON.stringify(patch)
  });
}

export async function updateDocPermissions(
  docId: string,
  payload: {
    visibility?: DocumentVisibility;
    acl?: DocumentAclEntry[];
    share?: Partial<DocumentShareConfig> & { password?: string | null };
    applyToChildren?: boolean;
  }
): Promise<{ meta: DocumentRecord["meta"]; updatedChildrenCount?: number }> {
  return requestJson(`/api/docs/${encodeURIComponent(docId)}/permissions`, {
    method: "PATCH",
    body: JSON.stringify(payload)
  });
}

export async function fetchSpaceHome(userId: string): Promise<SpaceHomePayload> {
  return requestJson(`/api/spaces/${encodeURIComponent(userId)}/home`);
}

export async function updateSpaceHome(
  userId: string,
  patch: {
    subtitle?: string;
    pinnedDocIds?: string[];
    content?: ProseMirrorNode;
  }
): Promise<SpaceHomePayload> {
  return requestJson(`/api/spaces/${encodeURIComponent(userId)}/home`, {
    method: "PUT",
    body: JSON.stringify(patch)
  });
}

export async function fetchPublicShare(token: string): Promise<PublicSharePayload> {
  return requestJson(`/api/share/${encodeURIComponent(token)}`);
}

export async function verifyPublicSharePassword(token: string, password: string): Promise<void> {
  await requestJson(`/api/share/${encodeURIComponent(token)}/verify`, {
    method: "POST",
    body: JSON.stringify({ password })
  });
}

export async function postPublicShareComment(
  token: string,
  payload: { quote?: string; body: string; kind?: "comment" | "question"; authorName?: string }
): Promise<CommentThread> {
  return requestJson(`/api/share/${encodeURIComponent(token)}/comments`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export async function fetchTree(ownerId?: string): Promise<TreeItemSummary[]> {
  const suffix = ownerId ? `?owner=${encodeURIComponent(ownerId)}` : "";
  const data = await requestJson<{ items: TreeItemSummary[] }>(`/api/tree${suffix}`);
  return data.items;
}

export async function createDoc(payload: {
  title?: string;
  parentId?: string | null;
  spaceOwnerId?: string;
  ownerId?: string;
  content?: ProseMirrorNode;
}): Promise<DocumentRecord> {
  return requestJson("/api/docs", {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export async function fetchDoc(docId: string): Promise<DocumentRecord> {
  return requestJson(`/api/docs/${encodeURIComponent(docId)}`);
}

export async function duplicateDoc(
  docId: string,
  payload?: { title?: string; spaceOwnerId?: string }
): Promise<DocumentRecord> {
  return requestJson(`/api/docs/${encodeURIComponent(docId)}/duplicate`, {
    method: "POST",
    body: JSON.stringify(payload ?? {})
  });
}

export async function saveDoc(
  docId: string,
  payload: {
    title?: string;
    tags?: string[];
    content?: ProseMirrorNode;
    authorName?: string;
    snapshotMessage?: string;
    baseRevision?: number;
    force?: boolean;
  }
): Promise<DocumentRecord> {
  return requestJson(`/api/docs/${encodeURIComponent(docId)}`, {
    method: "PUT",
    body: JSON.stringify(payload)
  });
}

export async function moveDoc(
  docId: string,
  payload: { parentId: string | null; index?: number; spaceOwnerId?: string }
): Promise<TreeItemSummary[]> {
  const data = await requestJson<{ items: TreeItemSummary[] }>(
    `/api/docs/${encodeURIComponent(docId)}/move`,
    {
      method: "PATCH",
      body: JSON.stringify(payload)
    }
  );
  return data.items;
}

export async function deleteDoc(docId: string): Promise<string[]> {
  const data = await requestJson<{ deletedIds: string[] }>(
    `/api/docs/${encodeURIComponent(docId)}`,
    {
      method: "DELETE"
    }
  );
  return data.deletedIds;
}

export async function uploadDocAsset(
  docId: string,
  file: File,
  onProgress?: (percent: number, loaded?: number, total?: number) => void,
  signal?: AbortSignal
): Promise<AssetUploadResult> {
  const formData = new FormData();
  formData.append("file", file, file.name || "pasted-image.png");
  return new Promise<AssetUploadResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const onAbort = () => {
      xhr.abort();
      reject(new Error("UPLOAD_ABORTED"));
    };
    if (signal?.aborted) {
      reject(new Error("UPLOAD_ABORTED"));
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    xhr.open("POST", `/api/docs/${encodeURIComponent(docId)}/assets`);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        onProgress(
          Math.min(100, Math.round((event.loaded / event.total) * 100)),
          event.loaded,
          event.total
        );
      }
    };
    xhr.onload = () => {
      signal?.removeEventListener("abort", onAbort);
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as AssetUploadResult);
        } catch {
          reject(new Error("上传响应解析失败"));
        }
        return;
      }
      if (xhr.status === 401) {
        window.dispatchEvent(new CustomEvent("folio:unauthorized"));
      }
      try {
        const parsed = JSON.parse(xhr.responseText) as { error?: string };
        reject(new Error(parsed.error || `Upload failed (${xhr.status})`));
      } catch {
        reject(new Error(xhr.responseText || `Upload failed (${xhr.status})`));
      }
    };
    xhr.onerror = () => {
      signal?.removeEventListener("abort", onAbort);
      reject(new Error("网络异常，文件上传失败"));
    };
    xhr.onabort = () => {
      signal?.removeEventListener("abort", onAbort);
      reject(new Error("UPLOAD_ABORTED"));
    };
    xhr.send(formData);
  });
}

export async function searchDocs(query: string, ownerId?: string): Promise<SearchResultItem[]> {
  const params = new URLSearchParams();
  params.set("q", query);
  if (ownerId) {
    params.set("owner", ownerId);
  }
  const data = await requestJson<{ items: SearchResultItem[] }>(`/api/search?${params.toString()}`);
  return data.items;
}

export async function saveDrawioDiagram(
  docId: string,
  payload: { diagramId?: string; xml: string; svg?: string }
): Promise<{ diagramId: string; xmlUrl: string; svgUrl?: string }> {
  return requestJson(`/api/docs/${encodeURIComponent(docId)}/drawio`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export async function fetchComments(docId: string): Promise<CommentThread[]> {
  const data = await requestJson<{ items: CommentThread[] }>(
    `/api/docs/${encodeURIComponent(docId)}/comments`
  );
  return data.items;
}

export async function createComment(
  docId: string,
  payload: {
    quote: string;
    body: string;
    kind?: "comment" | "question";
    authorName?: string;
    from?: number;
    to?: number;
    prefix?: string;
    suffix?: string;
  }
): Promise<CommentThread> {
  return requestJson(`/api/docs/${encodeURIComponent(docId)}/comments`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export async function replyComment(
  docId: string,
  threadId: string,
  payload: { body: string; authorName?: string; acceptedAnswer?: boolean }
): Promise<CommentThread> {
  return requestJson(
    `/api/docs/${encodeURIComponent(docId)}/comments/${encodeURIComponent(threadId)}/replies`,
    {
      method: "POST",
      body: JSON.stringify(payload)
    }
  );
}

export async function updateComment(
  docId: string,
  threadId: string,
  payload: { status?: "open" | "resolved"; acceptedMessageId?: string }
): Promise<CommentThread> {
  return requestJson(
    `/api/docs/${encodeURIComponent(docId)}/comments/${encodeURIComponent(threadId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(payload)
    }
  );
}

export async function deleteComment(docId: string, threadId: string): Promise<void> {
  await requestJson(
    `/api/docs/${encodeURIComponent(docId)}/comments/${encodeURIComponent(threadId)}`,
    {
      method: "DELETE"
    }
  );
}

export async function fetchTrash(ownerId?: string): Promise<TrashDocSummary[]> {
  const suffix = ownerId ? `?owner=${encodeURIComponent(ownerId)}` : "";
  const data = await requestJson<{ items: TrashDocSummary[] }>(`/api/trash${suffix}`);
  return data.items;
}

export async function restoreTrashItem(trashKey: string): Promise<DocumentRecord> {
  return requestJson(`/api/trash/${encodeURIComponent(trashKey)}/restore`, {
    method: "POST"
  });
}

export async function purgeTrashItem(trashKey: string): Promise<void> {
  await requestJson(`/api/trash/${encodeURIComponent(trashKey)}`, {
    method: "DELETE"
  });
}

export async function fetchDocHistory(docId: string): Promise<DocumentRevisionSummary[]> {
  const data = await requestJson<{ items: DocumentRevisionSummary[] }>(
    `/api/docs/${encodeURIComponent(docId)}/history`
  );
  return data.items;
}

export async function fetchDocRevision(
  docId: string,
  hash: string
): Promise<DocumentRevisionDetail> {
  return requestJson(
    `/api/docs/${encodeURIComponent(docId)}/history/${encodeURIComponent(hash)}`
  );
}

export async function restoreDocRevision(
  docId: string,
  hash: string,
  authorName?: string
): Promise<DocumentRecord> {
  return requestJson(
    `/api/docs/${encodeURIComponent(docId)}/history/${encodeURIComponent(hash)}/restore`,
    {
      method: "POST",
      body: JSON.stringify({ authorName })
    }
  );
}

export async function renameDocRevisionLabel(
  docId: string,
  hash: string,
  label: string
): Promise<void> {
  await requestJson(
    `/api/docs/${encodeURIComponent(docId)}/history/${encodeURIComponent(hash)}/label`,
    {
      method: "PATCH",
      body: JSON.stringify({ label })
    }
  );
}

export interface UserDocListItem {
  id: string;
  title: string;
  docNumber: number;
  spaceOwnerId: string;
  updatedAt?: string;
}

export async function fetchMyDocLists(): Promise<{
  favorites: UserDocListItem[];
  recents: UserDocListItem[];
}> {
  return requestJson("/api/me/lists");
}

export async function addMyFavorite(docId: string): Promise<UserDocListItem[]> {
  const data = await requestJson<{ ok: boolean; favorites: UserDocListItem[] }>(
    `/api/me/favorites/${encodeURIComponent(docId)}`,
    { method: "POST" }
  );
  return data.favorites;
}

export async function removeMyFavorite(docId: string): Promise<UserDocListItem[]> {
  const data = await requestJson<{ ok: boolean; favorites: UserDocListItem[] }>(
    `/api/me/favorites/${encodeURIComponent(docId)}`,
    { method: "DELETE" }
  );
  return data.favorites;
}

export async function recordMyRecent(docId: string): Promise<UserDocListItem[]> {
  const data = await requestJson<{ ok: boolean; recents: UserDocListItem[] }>(
    `/api/me/recent/${encodeURIComponent(docId)}`,
    { method: "POST" }
  );
  return data.recents;
}

export async function clearMyRecents(): Promise<UserDocListItem[]> {
  const data = await requestJson<{ ok: boolean; recents: UserDocListItem[] }>(
    "/api/me/recent",
    { method: "DELETE" }
  );
  return data.recents;
}

export async function submitPermissionRequest(
  docId: string,
  payload: { requestedRole: PermissionRequestRole; reason?: string }
): Promise<{ request?: PermissionRequestItem; alreadyGranted?: boolean }> {
  return requestJson(`/api/docs/${encodeURIComponent(docId)}/permission-requests`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export async function fetchMyApprovals(): Promise<PermissionRequestItem[]> {
  const data = await requestJson<{ items: PermissionRequestItem[] }>("/api/permission-requests");
  return data.items;
}

export async function fetchDocPermissionRequests(docId: string): Promise<PermissionRequestItem[]> {
  const data = await requestJson<{ items: PermissionRequestItem[] }>(
    `/api/docs/${encodeURIComponent(docId)}/permission-requests`
  );
  return data.items;
}

export async function resolvePermissionRequest(
  requestId: string,
  payload: { action: "approve" | "reject"; role?: PermissionRequestRole }
): Promise<{ ok: boolean; request?: PermissionRequestItem; meta?: DocumentRecord["meta"] }> {
  return requestJson(`/api/permission-requests/${encodeURIComponent(requestId)}/resolve`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export async function fetchManagedShares(scope: "mine" | "all" = "mine"): Promise<SharedDocSummary[]> {
  const data = await requestJson<{ items: SharedDocSummary[] }>(
    `/api/shares?scope=${encodeURIComponent(scope)}`
  );
  return data.items;
}
