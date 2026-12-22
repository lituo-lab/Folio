export interface ProseMirrorMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface ProseMirrorNode {
  type: string;
  attrs?: Record<string, unknown>;
  text?: string;
  marks?: ProseMirrorMark[];
  content?: ProseMirrorNode[];
}

export interface DocumentAclEntry {
  principalId: string;
  role: "admin" | "editor" | "commenter" | "viewer";
}

export interface DocumentShareConfig {
  enabled: boolean;
  token?: string;
  allowComment: boolean;
  passwordHash?: string;
  hasPassword?: boolean;
  expiresAt?: string;
}

export type EffectiveDocRole = "admin" | "editor" | "commenter" | "viewer" | "none";

export type DocumentVisibility = "private" | "workspace-read" | "workspace" | "public";

export interface DocumentMeta {
  id: string;
  docNumber: number;
  spaceOwnerId: string;
  title: string;
  tags?: string[];
  revision?: number;
  createdAt: string;
  updatedAt: string;
  ownerId: string;
  updatedBy?: string;
  visibility: DocumentVisibility;
  acl: DocumentAclEntry[];
  share: DocumentShareConfig;
}

export interface CommentMessage {
  id: string;
  authorId: string;
  authorName: string;
  body: string;
  createdAt: string;
  acceptedAnswer?: boolean;
}

export interface CommentThread {
  id: string;
  kind: "comment" | "question";
  status: "open" | "resolved";
  anchor: {
    nodeId?: string;
    quote: string;
    prefix?: string;
    suffix?: string;
    from?: number;
    to?: number;
  };
  messages: CommentMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface TreeNode {
  id: string;
  children: TreeNode[];
}

export interface WorkspaceTree {
  version: 1;
  roots: TreeNode[];
}

export interface TreeItemSummary {
  id: string;
  docNumber: number;
  spaceOwnerId: string;
  title: string;
  tags?: string[];
  visibility?: DocumentVisibility;
  shareEnabled?: boolean;
  canEdit?: boolean;
  canManage?: boolean;
  updatedAt: string;
  children: TreeItemSummary[];
}

export interface DocumentRecord {
  meta: DocumentMeta;
  content: ProseMirrorNode;
  markdown: string;
  comments?: CommentThread[];
  effectiveRole?: EffectiveDocRole;
}

export interface SearchResultItem {
  id: string;
  docNumber: number;
  spaceOwnerId: string;
  title: string;
  updatedAt: string;
  snippet: string;
}

export interface AssetUploadResult {
  fileName: string;
  originalName: string;
  url: string;
  mimeType: string;
  size: number;
}

export interface UserProfile {
  id: string;
  username: string;
  displayName: string;
  role: "admin" | "member";
  spaceType?: "personal" | "public";
  disabled?: boolean;
  color: string;
  createdAt: string;
  mustChangePassword?: boolean;
  visibleDocCount?: number;
}

export interface SpaceHomeMeta {
  userId: string;
  subtitle?: string;
  pinnedDocIds: string[];
  updatedAt: string;
}

export interface SpaceHomeDocSummary {
  id: string;
  docNumber: number;
  spaceOwnerId: string;
  title: string;
  visibility: DocumentVisibility;
  updatedAt: string;
  parentTitle?: string;
}

export interface SpaceHomePayload {
  owner: UserProfile;
  canEditHome: boolean;
  meta: SpaceHomeMeta;
  content: ProseMirrorNode;
  markdown: string;
  pinnedDocs: SpaceHomeDocSummary[];
  recentDocs: SpaceHomeDocSummary[];
  visibleTree: TreeItemSummary[];
  visibleDocCount: number;
}

export type PermissionRequestRole = "viewer" | "commenter" | "editor";

export interface PermissionRequestItem {
  id: string;
  docId: string;
  docNumber: number;
  docTitle?: string;
  spaceOwnerId: string;
  ownerId: string;
  requesterId: string;
  requesterName: string;
  requesterColor?: string;
  requestedRole: PermissionRequestRole;
  reason: string;
  status: "pending" | "approved" | "rejected";
  resolvedBy?: string;
  resolvedAt?: string;
  createdAt: string;
}

export interface DocAccessDeniedInfo {
  docId: string;
  docNumber: number;
  spaceOwnerId: string;
  ownerDisplayName: string;
  myRequest?: PermissionRequestItem | null;
}

export interface PublicSharePayload {
  share: {
    token: string;
    docId: string;
    docNumber: number;
    title: string;
    allowComment: boolean;
    expiresAt?: string;
    requiresPassword: boolean;
    unlocked: boolean;
  };
  document?: {
    meta: Pick<DocumentMeta, "id" | "docNumber" | "title" | "updatedAt" | "spaceOwnerId">;
    content: ProseMirrorNode;
    markdown: string;
    comments: CommentThread[];
  };
}

export interface DocumentRevisionSummary {
  hash: string;
  shortHash: string;
  date: string;
  author: string;
  message: string;
  label?: string;
}

export interface DocumentRevisionDetail extends DocumentRevisionSummary {
  markdown: string;
  title?: string;
  content?: ProseMirrorNode;
}

export interface TrashDocSummary {
  trashKey: string;
  id: string;
  docNumber: number;
  spaceOwnerId: string;
  title: string;
  deletedAt: string;
}

export interface SharedDocSummary {
  docId: string;
  docNumber: number;
  title: string;
  spaceOwnerId: string;
  spaceDisplayName: string;
  ownerId: string;
  ownerDisplayName: string;
  token: string;
  hasPassword: boolean;
  allowComment: boolean;
  expiresAt?: string;
  isExpired: boolean;
  updatedAt: string;
}
