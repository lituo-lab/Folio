import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createWriteStream, existsSync } from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import { nanoid } from "nanoid";
import { KeyedAsyncLock, writeJsonAtomic, writeTextAtomic } from "./storagePrimitives.js";
import { CommentStore } from "./commentStore.js";
import {
  createEmptyDocument,
  serializeDocToMarkdown,
  type AssetUploadResult,
  type CommentThread,
  type DocumentAclEntry,
  type DocumentMeta,
  type DocumentRecord,
  type DocumentShareConfig,
  type DocumentVisibility,
  type ProseMirrorNode,
  type SearchResultItem,
  type SpaceHomeDocSummary,
  type SpaceHomeMeta,
  type SpaceHomePayload,
  type TrashDocSummary,
  type TreeItemSummary,
  type TreeNode,
  type UserProfile,
  type WorkspaceTree
} from "@folio/shared";
import { AuthDatabase } from "./authDb.js";
import {
  collectSubtreeIds,
  containsDescendant,
  findTreeNode,
  insertTreeNode,
  removeTreeNode
} from "./treeUtils.js";

const VALID_DOC_ID = /^[a-zA-Z0-9_-]{3,64}$/;
const RESERVED_USERNAMES = new Set([
  "w",
  "share",
  "shares",
  "space",
  "spaces",
  "page",
  "pages",
  "mcp",
  "oauth",
  "admin",
  "auth",
  "users",
  "public",
  "shared",
  "system",
  "well-known",
  "api",
  "collab",
  "assets",
  "trash",
  "login",
  "register",
  "settings",
  "search",
  "docs",
  "home",
  "account"
]);

export class RevisionConflictError extends Error {
  readonly currentRevision: number;
  readonly baseRevision: number;
  readonly currentMeta: DocumentMeta;

  constructor(baseRevision: number, currentMeta: DocumentMeta) {
    super(
      `文档版本冲突（你的版本 v${baseRevision} 已落后于服务器最新版本 v${currentMeta.revision ?? 1}）`
    );
    this.name = "RevisionConflictError";
    this.baseRevision = baseRevision;
    this.currentRevision = currentMeta.revision ?? 1;
    this.currentMeta = currentMeta;
  }
}

function createWelcomeContent(): ProseMirrorNode {
  return {
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 2 },
        content: [{ type: "text", text: "一、为什么建 Folio" }]
      },
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "Folio 是一个本地优先的工程 Wiki：数据落盘在你自己的文件夹里，每篇文档同时保存无损的 "
          },
          { type: "text", marks: [{ type: "code" }], text: "doc.json" },
          { type: "text", text: " 和可读的 " },
          { type: "text", marks: [{ type: "code" }], text: "doc.md" },
          { type: "text", text: "，支持多人局域网实时协同、划词评论问答与细粒度权限分享。" }
        ]
      },
      {
        type: "heading",
        attrs: { level: 2 },
        content: [{ type: "text", text: "二、快速上手" }]
      },
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "在任意行输入 " },
                  { type: "text", marks: [{ type: "code" }], text: "/" },
                  { type: "text", text: " 呼出斜杠命令菜单，或点击顶部「魔法盒子」插入表格、代码块、公式、DrawIO 与附件。" }
                ]
              }
            ]
          },
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "在左侧目录树新建根文档、子文档、拖拽排序或删除（个人文档默认私密，「公共知识库」全员共享）。" }]
              }
            ]
          },
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "右上角可切换浏览/编辑模式、查看 Git 历史快照，或生成带密码的只读外部分享链接。" }]
              }
            ]
          }
        ]
      }
    ]
  };
}

export class WorkspaceStore {
  readonly rootDir: string;
  readonly docsDir: string;
  private readonly trashDir: string;
  private readonly legacyTreePath: string;
  private readonly usersDir: string;
  private readonly usersPath: string;
  private readonly registryPath: string;
  private readonly lockPool = new KeyedAsyncLock();
  private readonly commentStore: CommentStore;
  private usersCache: UserProfile[] | null = null;
  private readonly metaCache = new Map<string, DocumentMeta>();

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
    this.docsDir = path.join(this.rootDir, "docs");
    this.trashDir = path.join(this.rootDir, ".trash");
    this.legacyTreePath = path.join(this.rootDir, "tree.json");
    this.usersDir = path.join(this.rootDir, "users");
    this.usersPath = path.join(this.rootDir, "users.json");
    this.registryPath = path.join(this.rootDir, "registry.json");
    this.commentStore = new CommentStore({
      getDocDir: (docId) => this.getDocDir(docId),
      hasDocument: async (docId) => Boolean(await this.getDocument(docId)),
      lock: this.lockPool
    });
  }

  async init(): Promise<void> {
    await mkdir(this.docsDir, { recursive: true });
    await mkdir(this.trashDir, { recursive: true });
    await mkdir(this.usersDir, { recursive: true });

    if (!existsSync(this.registryPath)) {
      const initialRegistry: RegistryState = { nextDocNumber: 1001, byNumber: {} };
      await this.writeJsonAtomic(this.registryPath, initialRegistry);
    }

    if (!existsSync(this.usersPath)) {
      const adminId = (process.env.FOLIO_ADMIN_USER || "admin")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, "") || "admin";
      const defaultUser: UserProfile = {
        id: adminId,
        username: adminId,
        displayName: process.env.FOLIO_ADMIN_NAME?.trim() || "管理员",
        role: "admin",
        spaceType: "personal",
        color: USER_COLOR_PALETTE[0],
        createdAt: new Date().toISOString()
      };
      const publicUser: UserProfile = {
        id: "public",
        username: "public",
        displayName: "公共知识库",
        role: "member",
        spaceType: "public",
        color: USER_COLOR_PALETTE[1],
        createdAt: new Date().toISOString()
      };
      await this.writeJsonAtomic(this.usersPath, [defaultUser, publicUser]);
      await mkdir(path.dirname(this.getUserTreePath(publicUser.id)), { recursive: true });
      await this.writeJsonAtomic(this.getUserTreePath(publicUser.id), {
        version: 1,
        roots: []
      } satisfies WorkspaceTree);
      await this.createDocument({
        title: "公共知识库",
        parentId: null,
        spaceOwnerId: publicUser.id,
        ownerId: publicUser.id,
        visibility: "workspace"
      });
    }
    await this.migratePublicSpace();

    const users = await this.listUsers();
    const defaultOwnerId = users[0]?.id || "admin";
    const defaultTreePath = this.getUserTreePath(defaultOwnerId);

    if (!existsSync(defaultTreePath)) {
      await mkdir(path.dirname(defaultTreePath), { recursive: true });
      if (existsSync(this.legacyTreePath)) {
        const legacyRaw = await readFile(this.legacyTreePath, "utf8");
        await this.writeTextAtomic(defaultTreePath, legacyRaw);
      } else {
        await this.writeJsonAtomic(defaultTreePath, { version: 1, roots: [] } satisfies WorkspaceTree);
      }
    }

    await this.backfillNumbersAndOwners(defaultOwnerId);

    const defaultTree = await this.readUserTree(defaultOwnerId);
    if (defaultTree.roots.length === 0) {
      await this.createDocument({
        title: "欢迎使用 Folio",
        parentId: null,
        spaceOwnerId: defaultOwnerId,
        ownerId: defaultOwnerId,
        content: createWelcomeContent()
      });
    }
  }

  private assertUserId(userId: string): void {
    if (!VALID_USER_ID.test(userId)) {
      throw new Error(`Invalid user id: ${userId}`);
    }
  }

  private getUserTreePath(userId: string): string {
    this.assertUserId(userId);
    return path.join(this.usersDir, userId, "tree.json");
  }

  private async readRegistry(): Promise<RegistryState> {
    const raw = await readFile(this.registryPath, "utf8");
    return JSON.parse(raw) as RegistryState;
  }

  private async writeRegistry(registry: RegistryState): Promise<void> {
    await this.writeJsonAtomic(this.registryPath, registry);
  }

  private withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    return this.lockPool.run(key, fn);
  }

  private async allocateDocNumber(docId: string): Promise<number> {
    return this.withLock("registry", async () => {
      const registry = await this.readRegistry();
      const docNumber = registry.nextDocNumber;
      registry.nextDocNumber += 1;
      registry.byNumber[String(docNumber)] = docId;
      await this.writeRegistry(registry);
      return docNumber;
    });
  }

  private async backfillNumbersAndOwners(defaultOwnerId: string): Promise<void> {
    const registry = await this.readRegistry();
    let registryChanged = false;
    const entries = await readdir(this.docsDir, { withFileTypes: true }).catch(() => []);
    const docIds = entries
      .filter((entry) => entry.isDirectory() && VALID_DOC_ID.test(entry.name))
      .map((entry) => entry.name)
      .sort();

    for (const docId of docIds) {
      const metaPath = path.join(this.docsDir, docId, "meta.json");
      if (!existsSync(metaPath)) {
        continue;
      }
      const meta = JSON.parse(await readFile(metaPath, "utf8")) as Partial<DocumentMeta>;
      let metaChanged = false;
      if (typeof meta.docNumber !== "number" || !Number.isFinite(meta.docNumber)) {
        meta.docNumber = registry.nextDocNumber;
        registry.nextDocNumber += 1;
        registryChanged = true;
        metaChanged = true;
      }
      if (registry.byNumber[String(meta.docNumber)] !== docId) {
        registry.byNumber[String(meta.docNumber)] = docId;
        registryChanged = true;
      }
      if (!meta.spaceOwnerId) {
        meta.spaceOwnerId = defaultOwnerId;
        metaChanged = true;
      }
      if (!meta.ownerId || meta.ownerId === "local") {
        meta.ownerId = defaultOwnerId;
        metaChanged = true;
      }
      if (!Array.isArray(meta.tags)) {
        meta.tags = [];
        metaChanged = true;
      }
      if (metaChanged) {
        await this.writeJsonAtomic(metaPath, meta);
      }
    }
    if (registryChanged) {
      await this.writeRegistry(registry);
    }
  }
  private assertDocId(docId: string): void {
    if (!VALID_DOC_ID.test(docId)) {
      throw new Error(`Invalid document id: ${docId}`);
    }
  }

  private getDocDir(docId: string): string {
    this.assertDocId(docId);
    return path.join(this.docsDir, docId);
  }

  private async writeJsonAtomic(filePath: string, payload: unknown): Promise<void> {
    await writeJsonAtomic(filePath, payload);
  }

  private async writeTextAtomic(filePath: string, content: string): Promise<void> {
    await writeTextAtomic(filePath, content);
  }

  async listUsers(): Promise<UserProfile[]> {
    if (this.usersCache) {
      return this.usersCache;
    }
    if (!existsSync(this.usersPath)) {
      this.usersCache = [];
      return [];
    }
    const raw = await readFile(this.usersPath, "utf8");
    const parsed = JSON.parse(raw) as UserProfile[];
    this.usersCache = parsed;
    return parsed;
  }

  private async writeUsersCacheAndDisk(users: UserProfile[]): Promise<void> {
    await this.writeJsonAtomic(this.usersPath, users);
    this.usersCache = users;
  }

  private async migratePublicSpace(): Promise<void> {
    const users = await this.listUsers();
    let usersChanged = false;
    const target = users.find(
      (u) => u.id === "demo_peer" || u.id === "public" || u.spaceType === "public"
    );
    if (target) {
      if (target.id === "demo_peer" && target.displayName === "测试同事") {
        target.displayName = "公共知识库";
        usersChanged = true;
      }
      if (target.spaceType !== "public") {
        target.spaceType = "public";
        usersChanged = true;
      }
      const tree = await this.readUserTree(target.id);
      const walk = async (nodes: TreeNode[]) => {
        for (const node of nodes) {
          const meta = await this.readRawMeta(node.id);
          if (meta) {
            let changed = false;
            if (meta.id === "doc_oIH5ibL2Ef" && meta.title === "测试同事 的工作台") {
              meta.title = "公共知识库";
              changed = true;
            }
            if (meta.visibility !== "workspace") {
              meta.visibility = "workspace";
              changed = true;
            }
            if (changed) {
              const nextMd = serializeDocToMarkdown(
                meta.title,
                JSON.parse(await readFile(path.join(this.getDocDir(meta.id), "doc.json"), "utf8")) as ProseMirrorNode
              );
              await this.writeJsonAtomic(path.join(this.getDocDir(meta.id), "meta.json"), meta);
              this.metaCache.set(meta.id, meta);
              await this.writeTextAtomic(path.join(this.getDocDir(meta.id), "doc.md"), nextMd);
            }
          }
          await walk(node.children);
        }
      };
      await walk(tree.roots);
    }
    if (usersChanged) {
      await this.writeUsersCacheAndDisk(users);
    }
  }

  async isPublicSpace(spaceOwnerId: string): Promise<boolean> {
    const users = await this.listUsers();
    return users.some((u) => u.id === spaceOwnerId && u.spaceType === "public");
  }

  async updateUser(
    userId: string,
    patch: { displayName?: string; role?: "admin" | "member"; disabled?: boolean }
  ): Promise<UserProfile | null> {
    return this.withLock("users", async () => {
      const users = await this.listUsers();
      const target = users.find((u) => u.id === userId);
      if (!target) {
        return null;
      }
      if (patch.displayName !== undefined) {
        const cleaned = patch.displayName.trim().slice(0, 48);
        if (cleaned) {
          if (
            target.spaceType !== "public" &&
            users.some(
              (item) =>
                item.id !== target.id &&
                item.spaceType !== "public" &&
                item.displayName.trim().toLowerCase() === cleaned.toLowerCase()
            )
          ) {
            const suggestion = this.findFirstFreeSuffix(cleaned, (candidate) =>
              users.some(
                (item) =>
                  item.id !== target.id &&
                  item.spaceType !== "public" &&
                  item.displayName.trim().toLowerCase() === candidate.toLowerCase()
              )
            );
            throw new Error(
              `显示姓名「${cleaned}」已被使用，不能使用同名，请加上后缀（例如 ${suggestion}）`
            );
          }
          target.displayName = cleaned;
        }
      }
      if (patch.role !== undefined && target.spaceType !== "public") {
        if (target.role === "admin" && patch.role === "member") {
          const otherActiveAdmins = users.filter(
            (u) => u.id !== target.id && u.role === "admin" && !u.disabled
          );
          if (otherActiveAdmins.length === 0) {
            throw new Error("系统至少需要保留一名可用管理员");
          }
        }
        target.role = patch.role;
      }
      if (patch.disabled !== undefined && target.spaceType !== "public") {
        if (patch.disabled && target.role === "admin") {
          const otherActiveAdmins = users.filter(
            (u) => u.id !== target.id && u.role === "admin" && !u.disabled
          );
          if (otherActiveAdmins.length === 0) {
            throw new Error("不能禁用最后一名管理员账号");
          }
        }
        target.disabled = Boolean(patch.disabled);
      }
      await this.writeUsersCacheAndDisk(users);
      return target;
    });
  }

  async listAllSearchIndexEntries(): Promise<
    Array<{
      docId: string;
      docNumber: number;
      spaceOwnerId: string;
      title: string;
      tags: string[];
      bodyText: string;
      updatedAt: string;
    }>
  > {
    const entries = await readdir(this.docsDir, { withFileTypes: true }).catch(() => []);
    const out: Array<{
      docId: string;
      docNumber: number;
      spaceOwnerId: string;
      title: string;
      tags: string[];
      bodyText: string;
      updatedAt: string;
    }> = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !VALID_DOC_ID.test(entry.name)) {
        continue;
      }
      const record = await this.getDocument(entry.name).catch(() => null);
      if (!record) continue;
      out.push({
        docId: record.meta.id,
        docNumber: record.meta.docNumber,
        spaceOwnerId: record.meta.spaceOwnerId,
        title: record.meta.title,
        tags: record.meta.tags ?? [],
        bodyText: record.markdown,
        updatedAt: record.meta.updatedAt
      });
    }
    return out;
  }

  async createUser(input: {
    username: string;
    displayName?: string;
    role?: "admin" | "member";
    spaceType?: "personal" | "public";
  }): Promise<UserProfile> {
    const created = await this.withLock("users", async () => {
      const username = input.username.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
      if (!VALID_USER_ID.test(username)) {
        throw new Error("用户名需由 2-48 位字母、数字、下划线或连字符组成");
      }
      if (RESERVED_USERNAMES.has(username)) {
        throw new Error(`用户名 ${username} 为系统保留路径，请换一个`);
      }
      const users = await this.listUsers();
      if (users.some((item) => item.id === username || item.username === username)) {
        const suggestion = this.findFirstFreeSuffix(username, (candidate) =>
          users.some((item) => item.id === candidate || item.username === candidate)
        );
        throw new Error(
          `账号 ID「${username}」已被注册，不能使用同名账号，请加上后缀（例如 ${suggestion}）`
        );
      }
      const displayName = (input.displayName?.trim() || username).slice(0, 48);
      if (
        input.spaceType !== "public" &&
        users.some(
          (item) =>
            item.spaceType !== "public" &&
            item.displayName.trim().toLowerCase() === displayName.toLowerCase()
        )
      ) {
        const suggestion = this.findFirstFreeSuffix(displayName, (candidate) =>
          users.some(
            (item) =>
              item.spaceType !== "public" &&
              item.displayName.trim().toLowerCase() === candidate.toLowerCase()
          )
        );
        throw new Error(
          `显示姓名「${displayName}」已被使用，不能使用同名，请加上后缀（例如 ${suggestion}）`
        );
      }
      const profile: UserProfile = {
        id: username,
        username,
        displayName,
        role: input.role === "admin" ? "admin" : "member",
        spaceType: input.spaceType === "public" ? "public" : "personal",
        color: USER_COLOR_PALETTE[users.length % USER_COLOR_PALETTE.length],
        createdAt: new Date().toISOString()
      };
      users.push(profile);
      await this.writeUsersCacheAndDisk(users);
      const userTreePath = this.getUserTreePath(profile.id);
      await mkdir(path.dirname(userTreePath), { recursive: true });
      await this.writeJsonAtomic(userTreePath, { version: 1, roots: [] } satisfies WorkspaceTree);
      return profile;
    });
    await this.createDocument({
      title: created.spaceType === "public" ? "公共知识库" : `${created.displayName} 的工作台`,
      parentId: null,
      spaceOwnerId: created.id,
      ownerId: created.id
    });
    return created;
  }

  private findFirstFreeSuffix(base: string, exists: (candidate: string) => boolean): string {
    let seq = 1;
    let suggestion = `${base}${String(seq).padStart(2, "0")}`;
    while (exists(suggestion)) {
      seq += 1;
      suggestion = `${base}${String(seq).padStart(2, "0")}`;
    }
    return suggestion;
  }

  async resolveDefaultOwnerId(requestedOwnerId?: string): Promise<string> {
    const users = await this.listUsers();
    if (requestedOwnerId && users.some((item) => item.id === requestedOwnerId)) {
      return requestedOwnerId;
    }
    return users[0]?.id || "admin";
  }

  private async readUserTree(userId: string): Promise<WorkspaceTree> {
    const treePath = this.getUserTreePath(userId);
    if (!existsSync(treePath)) {
      await mkdir(path.dirname(treePath), { recursive: true });
      const emptyTree: WorkspaceTree = { version: 1, roots: [] };
      await this.writeJsonAtomic(treePath, emptyTree);
      return emptyTree;
    }
    const raw = await readFile(treePath, "utf8");
    return JSON.parse(raw) as WorkspaceTree;
  }

  private async writeUserTree(userId: string, tree: WorkspaceTree): Promise<void> {
    const treePath = this.getUserTreePath(userId);
    await mkdir(path.dirname(treePath), { recursive: true });
    await this.writeJsonAtomic(treePath, tree);
  }

  async resolveDocRef(ref: string): Promise<string | null> {
    const cleaned = ref.trim().replace(/^#/, "");
    if (/^\d+$/.test(cleaned)) {
      const registry = await this.readRegistry();
      return registry.byNumber[cleaned] ?? null;
    }
    if (VALID_DOC_ID.test(cleaned) && existsSync(path.join(this.docsDir, cleaned, "meta.json"))) {
      return cleaned;
    }
    return null;
  }

  private async readMeta(docId: string): Promise<DocumentMeta> {
    const cached = this.metaCache.get(docId);
    if (cached) {
      return cached;
    }
    const metaPath = path.join(this.getDocDir(docId), "meta.json");
    const raw = await readFile(metaPath, "utf8");
    const parsed = JSON.parse(raw) as DocumentMeta;
    this.metaCache.set(docId, parsed);
    return parsed;
  }

  sanitizeMeta(meta: DocumentMeta): DocumentMeta {
    const { passwordHash, ...restShare } = meta.share ?? { enabled: false, allowComment: false };
    return {
      ...meta,
      revision: typeof meta.revision === "number" && meta.revision >= 1 ? meta.revision : 1,
      tags: meta.tags ?? [],
      acl: meta.acl ?? [],
      share: {
        ...restShare,
        hasPassword: Boolean(passwordHash)
      }
    };
  }

  async readRawMeta(docId: string): Promise<DocumentMeta | null> {
    const cached = this.metaCache.get(docId);
    if (cached) {
      return cached;
    }
    const metaPath = path.join(this.getDocDir(docId), "meta.json");
    if (!existsSync(metaPath)) {
      return null;
    }
    const raw = await readFile(metaPath, "utf8");
    const parsed = JSON.parse(raw) as DocumentMeta;
    this.metaCache.set(docId, parsed);
    return parsed;
  }

  async listAllSharePairs(): Promise<Array<{ docId: string; token: string }>> {
    const entries = await readdir(this.docsDir, { withFileTypes: true }).catch(() => []);
    const pairs: Array<{ docId: string; token: string }> = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !VALID_DOC_ID.test(entry.name)) {
        continue;
      }
      const meta = await this.readRawMeta(entry.name).catch(() => null);
      if (meta?.share?.enabled && meta.share.token) {
        pairs.push({ docId: meta.id, token: meta.share.token });
      }
    }
    return pairs;
  }

  async getVisibleDocCountsBySpace(viewerUser: UserProfile): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    const entries = await readdir(this.docsDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || !VALID_DOC_ID.test(entry.name)) continue;
      const meta = await this.readRawMeta(entry.name).catch(() => null);
      if (!meta) continue;
      if (AuthDatabase.resolveEffectiveRole(viewerUser, meta) === "none") continue;
      const spaceId = meta.spaceOwnerId || meta.ownerId;
      counts.set(spaceId, (counts.get(spaceId) ?? 0) + 1);
    }
    return counts;
  }

  async getTreeSummary(spaceOwnerId?: string, viewerUser?: UserProfile | null): Promise<TreeItemSummary[]> {
    const ownerId = await this.resolveDefaultOwnerId(spaceOwnerId);
    const tree = await this.readUserTree(ownerId);
    const hydrate = async (nodes: TreeNode[]): Promise<TreeItemSummary[]> => {
      const summaries: TreeItemSummary[] = [];
      for (const node of nodes) {
        try {
          const meta = await this.readMeta(node.id);
          const hydratedChildren = await hydrate(node.children);
          let canEdit = true;
          let canManage = true;
          if (viewerUser !== undefined) {
            const role = AuthDatabase.resolveEffectiveRole(viewerUser, meta);
            if (role === "none") {
              // 父文档无权访问时，直接把有权限的子文档提升到上层展示，避免泄露父标题或产生 403 死节点
              summaries.push(...hydratedChildren);
              continue;
            }
            canEdit = AuthDatabase.hasRole(role, "editor");
            canManage = AuthDatabase.hasRole(role, "admin");
          }
          summaries.push({
            id: meta.id,
            docNumber: meta.docNumber,
            spaceOwnerId: meta.spaceOwnerId || ownerId,
            title: meta.title,
            tags: meta.tags ?? [],
            visibility: meta.visibility,
            shareEnabled: Boolean(meta.share?.enabled),
            canEdit,
            canManage,
            updatedAt: meta.updatedAt,
            children: hydratedChildren
          });
        } catch {
          continue;
        }
      }
      return summaries;
    };
    return hydrate(tree.roots);
  }

  async getSharedWithMeTreeSummary(viewerUser: UserProfile): Promise<TreeItemSummary[]> {
    const users = await this.listUsers();
    const publicIds = new Set(users.filter((u) => u.spaceType === "public").map((u) => u.id));
    const entries = await readdir(this.docsDir, { withFileTypes: true }).catch(() => []);
    const shared: TreeItemSummary[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !VALID_DOC_ID.test(entry.name)) continue;
      try {
        const meta = await this.readMeta(entry.name);
        const spaceId = meta.spaceOwnerId || meta.ownerId;
        if (spaceId === viewerUser.id || publicIds.has(spaceId)) {
          continue;
        }
        const hasExplicitAcl = (meta.acl ?? []).some((e) => e.principalId === viewerUser.id);
        const isTeamVisible =
          meta.visibility === "workspace" ||
          meta.visibility === "workspace-read" ||
          meta.visibility === "public";
        if (!hasExplicitAcl && !isTeamVisible) {
          continue;
        }
        const role = AuthDatabase.resolveEffectiveRole(viewerUser, meta);
        if (role === "none") continue;
        shared.push({
          id: meta.id,
          docNumber: meta.docNumber,
          spaceOwnerId: spaceId,
          title: meta.title,
          tags: meta.tags ?? [],
          visibility: meta.visibility,
          shareEnabled: Boolean(meta.share?.enabled),
          canEdit: AuthDatabase.hasRole(role, "editor"),
          canManage: AuthDatabase.hasRole(role, "admin"),
          updatedAt: meta.updatedAt,
          children: []
        });
      } catch {
        continue;
      }
    }
    return shared.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  private getSpaceHomePaths(userId: string) {
    this.assertUserId(userId);
    const dir = path.join(this.usersDir, userId);
    return {
      dir,
      metaPath: path.join(dir, "home-meta.json"),
      docPath: path.join(dir, "home.json"),
      mdPath: path.join(dir, "home.md")
    };
  }

  private createDefaultSpaceHomeContent(owner: UserProfile): ProseMirrorNode {
    const isPublic = owner.spaceType === "public";
    return {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: isPublic
                ? "这里是团队公共知识库主页。放置团队规范、架构沉淀、常用文档导航与重要公告。"
                : `欢迎来到 ${owner.displayName} 的知识空间主页。点击右上角「编辑主页」可自由编写空间导读、项目索引、表格或架构图。`
            }
          ]
        }
      ]
    };
  }

  private flattenTreeForHome(
    nodes: TreeItemSummary[],
    parentTitle?: string
  ): SpaceHomeDocSummary[] {
    const out: SpaceHomeDocSummary[] = [];
    for (const node of nodes) {
      out.push({
        id: node.id,
        docNumber: node.docNumber,
        spaceOwnerId: node.spaceOwnerId,
        title: node.title,
        visibility: node.visibility ?? "private",
        updatedAt: node.updatedAt,
        ...(parentTitle ? { parentTitle } : {})
      });
      if (node.children.length > 0) {
        out.push(...this.flattenTreeForHome(node.children, node.title));
      }
    }
    return out;
  }

  async getSpaceHome(
    spaceOwnerId: string,
    viewerUser: UserProfile
  ): Promise<{ payload: SpaceHomePayload | null; forbidden?: boolean }> {
    const users = await this.listUsers();
    const owner = users.find((u) => u.id === spaceOwnerId || u.username === spaceOwnerId);
    if (!owner) {
      return { payload: null };
    }
    const visibleTree = await this.getTreeSummary(owner.id, viewerUser);
    const flatVisible = this.flattenTreeForHome(visibleTree);
    const isSelfOrAdmin = viewerUser.role === "admin" || viewerUser.id === owner.id;
    const isPublic = owner.spaceType === "public";
    if (!isSelfOrAdmin && !isPublic && flatVisible.length === 0) {
      return { payload: null, forbidden: true };
    }

    const { metaPath, docPath, mdPath } = this.getSpaceHomePaths(owner.id);
    const defaultMeta: SpaceHomeMeta = {
      userId: owner.id,
      subtitle: isPublic ? "团队共享沉淀 · 全员共建" : `@${owner.username} 的个人知识空间`,
      pinnedDocIds: [],
      updatedAt: owner.createdAt
    };
    let homeMeta = defaultMeta;
    if (existsSync(metaPath)) {
      try {
        homeMeta = { ...defaultMeta, ...(JSON.parse(await readFile(metaPath, "utf8")) as SpaceHomeMeta) };
      } catch {
        homeMeta = defaultMeta;
      }
    }
    let homeContent = this.createDefaultSpaceHomeContent(owner);
    if (existsSync(docPath)) {
      try {
        homeContent = JSON.parse(await readFile(docPath, "utf8")) as ProseMirrorNode;
      } catch {
        homeContent = this.createDefaultSpaceHomeContent(owner);
      }
    }
    const homeMarkdown = existsSync(mdPath)
      ? await readFile(mdPath, "utf8").catch(() => serializeDocToMarkdown(`${owner.displayName} 的空间`, homeContent))
      : serializeDocToMarkdown(`${owner.displayName} 的空间`, homeContent);

    const byId = new Map(flatVisible.map((item) => [item.id, item]));
    const pinnedDocs = (homeMeta.pinnedDocIds ?? [])
      .map((id) => byId.get(id))
      .filter((item): item is SpaceHomeDocSummary => Boolean(item));
    const recentDocs = [...flatVisible]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 8);

    return {
      payload: {
        owner,
        canEditHome: isSelfOrAdmin || isPublic,
        meta: homeMeta,
        content: homeContent,
        markdown: homeMarkdown,
        pinnedDocs,
        recentDocs,
        visibleTree,
        visibleDocCount: flatVisible.length
      }
    };
  }

  async updateSpaceHome(
    spaceOwnerId: string,
    viewerUser: UserProfile,
    patch: {
      subtitle?: string;
      pinnedDocIds?: string[];
      content?: ProseMirrorNode;
    }
  ): Promise<SpaceHomePayload | null> {
    const users = await this.listUsers();
    const owner = users.find((u) => u.id === spaceOwnerId || u.username === spaceOwnerId);
    if (!owner) return null;

    await this.withLock(`home:${owner.id}`, async () => {
      const { dir, metaPath, docPath, mdPath } = this.getSpaceHomePaths(owner.id);
      await mkdir(dir, { recursive: true });
      const existingMeta: SpaceHomeMeta = existsSync(metaPath)
        ? (JSON.parse(await readFile(metaPath, "utf8")) as SpaceHomeMeta)
        : {
            userId: owner.id,
            subtitle:
              owner.spaceType === "public"
                ? "团队共享沉淀 · 全员共建"
                : `@${owner.username} 的个人知识空间`,
            pinnedDocIds: [],
            updatedAt: new Date().toISOString()
          };
      const existingContent: ProseMirrorNode = existsSync(docPath)
        ? (JSON.parse(await readFile(docPath, "utf8")) as ProseMirrorNode)
        : this.createDefaultSpaceHomeContent(owner);

      const nextMeta: SpaceHomeMeta = {
        userId: owner.id,
        subtitle:
          patch.subtitle !== undefined
            ? patch.subtitle.trim().slice(0, 120)
            : existingMeta.subtitle,
        pinnedDocIds:
          patch.pinnedDocIds !== undefined
            ? Array.from(new Set(patch.pinnedDocIds.filter((id) => VALID_DOC_ID.test(id)))).slice(0, 12)
            : existingMeta.pinnedDocIds ?? [],
        updatedAt: new Date().toISOString()
      };
      const nextContent = patch.content ?? existingContent;
      const nextMarkdown = serializeDocToMarkdown(`${owner.displayName} 的空间`, nextContent);

      await this.writeJsonAtomic(metaPath, nextMeta);
      await this.writeJsonAtomic(docPath, nextContent);
      await this.writeTextAtomic(mdPath, nextMarkdown);
    });

    const refreshed = await this.getSpaceHome(owner.id, viewerUser);
    return refreshed.payload;
  }

  async createDocument(input: {
    title?: string;
    parentId?: string | null;
    spaceOwnerId?: string;
    ownerId?: string;
    tags?: string[];
    visibility?: DocumentVisibility;
    acl?: DocumentAclEntry[];
    content?: ProseMirrorNode;
  }): Promise<DocumentRecord> {
    const spaceOwnerId = await this.resolveDefaultOwnerId(input.spaceOwnerId);
    const ownerId = input.ownerId || spaceOwnerId;
    const spaceProfile = (await this.listUsers()).find((u) => u.id === spaceOwnerId);
    const defaultVisibility: DocumentVisibility =
      spaceProfile?.spaceType === "public" ? "workspace" : "private";
    const parentId = input.parentId ?? null;

    const id = `doc_${nanoid(10)}`;
    const docNumber = await this.allocateDocNumber(id);
    const now = new Date().toISOString();
    const title = input.title?.trim() || "未命名文档";
    const content = input.content ?? createEmptyDocument();
    const markdown = serializeDocToMarkdown(title, content);
    const meta: DocumentMeta = {
      id,
      docNumber,
      spaceOwnerId,
      title,
      tags: Array.isArray(input.tags)
        ? Array.from(new Set(input.tags.map((item) => item.trim()).filter(Boolean)))
        : [],
      revision: 1,
      createdAt: now,
      updatedAt: now,
      ownerId,
      updatedBy: ownerId,
      visibility: input.visibility ?? defaultVisibility,
      acl: input.acl ? [...input.acl] : [],
      share: { enabled: false, allowComment: false }
    };

    await this.withLock(`tree:${spaceOwnerId}`, async () => {
      const tree = await this.readUserTree(spaceOwnerId);
      if (parentId && !findTreeNode(tree.roots, parentId)) {
        throw new Error(`Parent document not found: ${parentId}`);
      }
      const docDir = this.getDocDir(id);
      await mkdir(path.join(docDir, "assets"), { recursive: true });
      await this.writeJsonAtomic(path.join(docDir, "meta.json"), meta);
      this.metaCache.set(id, meta);
      await this.writeJsonAtomic(path.join(docDir, "doc.json"), content);
      await this.writeTextAtomic(path.join(docDir, "doc.md"), markdown);

      insertTreeNode(tree.roots, { id, children: [] }, parentId);
      await this.writeUserTree(spaceOwnerId, tree);
    });

    return { meta, content, markdown, comments: [] };
  }

  private rewriteAssetUrls(node: ProseMirrorNode, oldDocId: string, newDocId: string): ProseMirrorNode {
    const oldPrefix = `/api/docs/${encodeURIComponent(oldDocId)}/assets/`;
    const rawOldPrefix = `/api/docs/${oldDocId}/assets/`;
    const newPrefix = `/api/docs/${encodeURIComponent(newDocId)}/assets/`;
    const clone: ProseMirrorNode = { ...node };
    if (clone.attrs) {
      const nextAttrs: Record<string, unknown> = { ...clone.attrs };
      for (const key of ["src", "svgUrl", "xmlUrl"]) {
        const val = nextAttrs[key];
        if (typeof val === "string") {
          if (val.startsWith(oldPrefix)) {
            nextAttrs[key] = `${newPrefix}${val.slice(oldPrefix.length)}`;
          } else if (val.startsWith(rawOldPrefix)) {
            nextAttrs[key] = `${newPrefix}${val.slice(rawOldPrefix.length)}`;
          }
        }
      }
      clone.attrs = nextAttrs;
    }
    if (Array.isArray(clone.content)) {
      clone.content = clone.content.map((child) => this.rewriteAssetUrls(child, oldDocId, newDocId));
    }
    return clone;
  }

  private findParentIdInTree(nodes: TreeNode[], targetId: string, parentId: string | null = null): string | null {
    for (const node of nodes) {
      if (node.id === targetId) {
        return parentId;
      }
      const hit = this.findParentIdInTree(node.children, targetId, node.id);
      if (hit !== null) {
        return hit;
      }
    }
    return null;
  }

  async duplicateDocument(
    sourceDocId: string,
    options: { ownerId: string; spaceOwnerId?: string; title?: string }
  ): Promise<DocumentRecord | null> {
    const source = await this.getDocument(sourceDocId);
    if (!source) {
      return null;
    }
    const targetSpace = options.spaceOwnerId || source.meta.spaceOwnerId;
    const tree = await this.readUserTree(targetSpace);
    const siblingParentId =
      targetSpace === source.meta.spaceOwnerId
        ? this.findParentIdInTree(tree.roots, sourceDocId)
        : null;
    const nextTitle = options.title?.trim() || `${source.meta.title}（副本）`;
    const created = await this.createDocument({
      title: nextTitle,
      parentId: siblingParentId,
      spaceOwnerId: targetSpace,
      ownerId: options.ownerId,
      content: source.content
    });
    const srcAssetsDir = path.join(this.getDocDir(sourceDocId), "assets");
    const dstAssetsDir = path.join(this.getDocDir(created.meta.id), "assets");
    if (existsSync(srcAssetsDir)) {
      await cp(srcAssetsDir, dstAssetsDir, { recursive: true });
    }
    const rewrittenContent = this.rewriteAssetUrls(source.content, sourceDocId, created.meta.id);
    const updated = await this.updateDocument(created.meta.id, {
      title: nextTitle,
      tags: source.meta.tags ?? [],
      content: rewrittenContent,
      force: true
    });
    return updated ?? created;
  }
  async getDocument(docId: string): Promise<DocumentRecord | null> {
    const docDir = this.getDocDir(docId);
    if (!existsSync(path.join(docDir, "meta.json"))) {
      return null;
    }
    const [metaRaw, contentRaw, markdown] = await Promise.all([
      readFile(path.join(docDir, "meta.json"), "utf8"),
      readFile(path.join(docDir, "doc.json"), "utf8"),
      readFile(path.join(docDir, "doc.md"), "utf8")
    ]);
    const comments = await this.getComments(docId);
    const meta = JSON.parse(metaRaw) as DocumentMeta;
    return {
      meta: this.sanitizeMeta(meta),
        content: this.normalizeInlineFileAttachments(JSON.parse(contentRaw) as ProseMirrorNode),
      markdown,
      comments
    };
  }

  // 兼容旧版将 fileAttachment 存为顶层块节点的文档：自动包裹进 paragraph，确保 inline schema 正常渲染且可在其右侧继续打字
  private normalizeInlineFileAttachments(doc: ProseMirrorNode): ProseMirrorNode {
    if (!doc || doc.type !== "doc" || !Array.isArray(doc.content)) {
      return doc;
    }
    let changed = false;
    const nextContent = doc.content.map((child) => {
      if (child.type === "fileAttachment") {
        changed = true;
        return {
          type: "paragraph",
          content: [child, { type: "text", text: " " }]
        };
      }
      return child;
    });
    return changed ? { ...doc, content: nextContent } : doc;
  }

  async updatePermissions(
    docId: string,
    patch: {
      visibility?: DocumentVisibility;
      acl?: DocumentAclEntry[];
      share?: Partial<DocumentShareConfig> & { password?: string | null };
    }
  ): Promise<{ sanitized: DocumentMeta; shareToken?: string } | null> {
    return this.withLock(`doc:${docId}`, async () => {
      const rawMeta = await this.readRawMeta(docId);
      if (!rawMeta) {
        return null;
      }
      const currentShare: DocumentShareConfig = rawMeta.share ?? {
        enabled: false,
        allowComment: false
      };
      let nextShare: DocumentShareConfig = { ...currentShare };
      if (patch.share) {
        const enabled =
          patch.share.enabled !== undefined ? Boolean(patch.share.enabled) : currentShare.enabled;
        const allowComment =
          patch.share.allowComment !== undefined
            ? Boolean(patch.share.allowComment)
            : currentShare.allowComment;
        const token =
          enabled && !currentShare.token && !patch.share.token
            ? `sh_${nanoid(16)}`
            : patch.share.token ?? currentShare.token;
        nextShare = {
          enabled,
          token,
          allowComment,
          expiresAt:
            patch.share.expiresAt !== undefined
              ? patch.share.expiresAt || undefined
              : currentShare.expiresAt,
          passwordHash: currentShare.passwordHash
        };
        if (patch.share.password === null || patch.share.password === "") {
          delete nextShare.passwordHash;
        } else if (typeof patch.share.password === "string" && patch.share.password.trim()) {
          const { hashSecret } = await import("./authDb.js");
          nextShare.passwordHash = hashSecret(patch.share.password.trim());
        }
      }

      const nextMeta: DocumentMeta = {
        ...rawMeta,
        visibility: patch.visibility ?? rawMeta.visibility ?? "workspace",
        acl: patch.acl !== undefined ? patch.acl : rawMeta.acl ?? [],
        share: nextShare,
        updatedAt: new Date().toISOString()
      };
      await this.writeJsonAtomic(path.join(this.getDocDir(docId), "meta.json"), nextMeta);
      this.metaCache.set(docId, nextMeta);
      return {
        sanitized: this.sanitizeMeta(nextMeta),
        shareToken: nextMeta.share.enabled ? nextMeta.share.token : undefined
      };
    });
  }

  async updateDocument(
    docId: string,
    patch: {
      title?: string;
      tags?: string[];
      content?: ProseMirrorNode;
      updatedBy?: string;
      baseRevision?: number;
      force?: boolean;
    }
  ): Promise<DocumentRecord | null> {
    return this.withLock(`doc:${docId}`, async () => {
      const rawMeta = await this.readRawMeta(docId);
      if (!rawMeta) {
        return null;
      }
      const existing = await this.getDocument(docId);
      if (!existing) {
        return null;
      }
      const currentRevision =
        typeof rawMeta.revision === "number" && rawMeta.revision >= 1 ? rawMeta.revision : 1;
      if (
        !patch.force &&
        typeof patch.baseRevision === "number" &&
        patch.baseRevision !== currentRevision
      ) {
        throw new RevisionConflictError(patch.baseRevision, this.sanitizeMeta(rawMeta));
      }
      const nextTitle =
        patch.title !== undefined ? patch.title.trim() || "未命名文档" : rawMeta.title;
      const nextTags =
        patch.tags !== undefined
          ? Array.from(new Set(patch.tags.map((item) => item.trim()).filter(Boolean)))
          : rawMeta.tags ?? [];
      const nextContent = patch.content ?? existing.content;
      const titleUnchanged = nextTitle === rawMeta.title;
      const tagsUnchanged = JSON.stringify(nextTags) === JSON.stringify(rawMeta.tags ?? []);
      const contentUnchanged =
        patch.content === undefined ||
        JSON.stringify(nextContent) === JSON.stringify(existing.content);
      if (titleUnchanged && tagsUnchanged && contentUnchanged) {
        return {
          meta: this.sanitizeMeta(rawMeta),
          content: existing.content,
          markdown: existing.markdown,
          comments: existing.comments ?? []
        };
      }
      const nextMeta: DocumentMeta = {
        ...rawMeta,
        title: nextTitle,
        tags: nextTags,
        revision: currentRevision + 1,
        updatedAt: new Date().toISOString(),
        updatedBy: patch.updatedBy ?? rawMeta.updatedBy ?? rawMeta.ownerId
      };
      const nextMarkdown = serializeDocToMarkdown(nextTitle, nextContent);

      const docDir = this.getDocDir(docId);
      await this.writeJsonAtomic(path.join(docDir, "meta.json"), nextMeta);
      this.metaCache.set(docId, nextMeta);
      await this.writeJsonAtomic(path.join(docDir, "doc.json"), nextContent);
      await this.writeTextAtomic(path.join(docDir, "doc.md"), nextMarkdown);

      return {
        meta: this.sanitizeMeta(nextMeta),
        content: nextContent,
        markdown: nextMarkdown,
        comments: existing.comments ?? []
      };
    });
  }

  async moveDocument(
    docId: string,
    targetParentId: string | null,
    targetIndex?: number,
    spaceOwnerId?: string,
    viewerUser?: UserProfile | null
  ): Promise<TreeItemSummary[]> {
    const meta = await this.readMeta(docId);
    const ownerId = await this.resolveDefaultOwnerId(meta.spaceOwnerId || spaceOwnerId);
    await this.withLock(`tree:${ownerId}`, async () => {
      const tree = await this.readUserTree(ownerId);
      const existingNode = findTreeNode(tree.roots, docId);
      if (!existingNode) {
        throw new Error(`Document not found in tree: ${docId}`);
      }
      if (targetParentId && containsDescendant(existingNode, targetParentId)) {
        throw new Error("Cannot move a document inside itself or its descendants");
      }
      const removed = removeTreeNode(tree.roots, docId);
      if (!removed) {
        throw new Error(`Failed to detach document: ${docId}`);
      }
      const inserted = insertTreeNode(tree.roots, removed, targetParentId, targetIndex);
      if (!inserted) {
        throw new Error(`Target parent not found: ${targetParentId}`);
      }
      await this.writeUserTree(ownerId, tree);
    });
    return this.getTreeSummary(ownerId, viewerUser);
  }

  async listSubtreeIdsForDoc(docId: string): Promise<string[]> {
    const meta = await this.readRawMeta(docId);
    if (!meta) return [];
    const ownerId = await this.resolveDefaultOwnerId(meta.spaceOwnerId);
    const tree = await this.readUserTree(ownerId);
    const node = findTreeNode(tree.roots, docId);
    return node ? collectSubtreeIds(node) : [docId];
  }

  async deleteDocument(docId: string): Promise<string[]> {
    return this.withLock("delete-or-restore", async () => {
      const users = await this.listUsers();
      let ownerId: string | null = null;
      let removed: TreeNode | null = null;
      for (const user of users) {
        const found = await this.withLock(`tree:${user.id}`, async () => {
          const tree = await this.readUserTree(user.id);
          const candidate = removeTreeNode(tree.roots, docId);
          if (candidate) {
            await this.writeUserTree(user.id, tree);
            return candidate;
          }
          return null;
        });
        if (found) {
          ownerId = user.id;
          removed = found;
          break;
        }
      }
      if (!removed) {
        const srcDir = this.getDocDir(docId);
        if (!existsSync(srcDir)) {
          return [];
        }
        removed = { id: docId, children: [] };
      }
      const deletedIds = collectSubtreeIds(removed);
      await this.withLock("registry", async () => {
        const registry = await this.readRegistry();
        let registryChanged = false;
        const stamp = Date.now();
        const deletedAt = new Date(stamp).toISOString();

        for (const id of deletedIds) {
          const srcDir = this.getDocDir(id);
          if (existsSync(srcDir)) {
            try {
              const meta = await this.readMeta(id);
              if (registry.byNumber[String(meta.docNumber)] === id) {
                delete registry.byNumber[String(meta.docNumber)];
                registryChanged = true;
              }
              await this.writeJsonAtomic(path.join(srcDir, "trash.json"), {
                deletedAt,
                previousSpaceOwnerId: ownerId || meta.spaceOwnerId || "admin"
              });
            } catch {
              // ignore missing meta
            }
            const destDir = path.join(this.trashDir, `${id}_${stamp}`);
            await rename(srcDir, destDir);
            this.metaCache.delete(id);
          }
        }
        if (registryChanged) {
          await this.writeRegistry(registry);
        }
      });
      return deletedIds;
    });
  }

  async listTrash(spaceOwnerId?: string, viewerUser?: UserProfile | null): Promise<TrashDocSummary[]> {
    const entries = await readdir(this.trashDir, { withFileTypes: true }).catch(() => []);
    const items: TrashDocSummary[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !VALID_TRASH_KEY.test(entry.name)) {
        continue;
      }
      const itemDir = path.join(this.trashDir, entry.name);
      const metaPath = path.join(itemDir, "meta.json");
      if (!existsSync(metaPath)) {
        continue;
      }
      try {
        const meta = JSON.parse(await readFile(metaPath, "utf8")) as DocumentMeta;
        let deletedAt = meta.updatedAt;
        const trashInfoPath = path.join(itemDir, "trash.json");
        if (existsSync(trashInfoPath)) {
          const trashInfo = JSON.parse(await readFile(trashInfoPath, "utf8")) as {
            deletedAt?: string;
          };
          if (trashInfo.deletedAt) {
            deletedAt = trashInfo.deletedAt;
          }
        }
        const owner = meta.spaceOwnerId || meta.ownerId || "admin";
        if (spaceOwnerId && owner !== spaceOwnerId) {
          continue;
        }
        if (
          viewerUser &&
          viewerUser.role !== "admin" &&
          meta.ownerId !== viewerUser.id &&
          owner !== viewerUser.id
        ) {
          continue;
        }
        items.push({
          trashKey: entry.name,
          id: meta.id,
          docNumber: meta.docNumber,
          spaceOwnerId: owner,
          title: meta.title,
          deletedAt
        });
      } catch {
        continue;
      }
    }
    return items.sort((left, right) => right.deletedAt.localeCompare(left.deletedAt));
  }

  async readTrashMeta(trashKey: string): Promise<DocumentMeta | null> {
    if (!VALID_TRASH_KEY.test(trashKey)) {
      throw new Error(`Invalid trash key: ${trashKey}`);
    }
    const metaPath = path.join(this.trashDir, trashKey, "meta.json");
    if (!existsSync(metaPath)) {
      return null;
    }
    return JSON.parse(await readFile(metaPath, "utf8")) as DocumentMeta;
  }

  async restoreFromTrash(trashKey: string): Promise<DocumentRecord | null> {
    return this.withLock("delete-or-restore", async () => {
      if (!VALID_TRASH_KEY.test(trashKey)) {
        throw new Error(`Invalid trash key: ${trashKey}`);
      }
      const srcDir = path.join(this.trashDir, trashKey);
      const metaPath = path.join(srcDir, "meta.json");
      if (!existsSync(metaPath)) {
        return null;
      }
      const meta = JSON.parse(await readFile(metaPath, "utf8")) as DocumentMeta;
      const targetDir = this.getDocDir(meta.id);
      if (existsSync(targetDir)) {
        throw new Error(`Document already exists: ${meta.id}`);
      }
      await rename(srcDir, targetDir);
      this.metaCache.set(meta.id, meta);
      const trashMarker = path.join(targetDir, "trash.json");
      if (existsSync(trashMarker)) {
        await rm(trashMarker, { force: true });
      }
      const ownerId = await this.resolveDefaultOwnerId(meta.spaceOwnerId);
      await this.withLock(`tree:${ownerId}`, async () => {
        const tree = await this.readUserTree(ownerId);
        if (!findTreeNode(tree.roots, meta.id)) {
          insertTreeNode(tree.roots, { id: meta.id, children: [] }, null);
          await this.writeUserTree(ownerId, tree);
        }
      });
      await this.withLock("registry", async () => {
        const registry = await this.readRegistry();
        if (typeof meta.docNumber === "number") {
          registry.byNumber[String(meta.docNumber)] = meta.id;
          if (meta.docNumber >= registry.nextDocNumber) {
            registry.nextDocNumber = meta.docNumber + 1;
          }
          await this.writeRegistry(registry);
        }
      });
      return this.getDocument(meta.id);
    });
  }

  async purgeTrashItem(trashKey: string): Promise<boolean> {
    if (!VALID_TRASH_KEY.test(trashKey)) {
      throw new Error(`Invalid trash key: ${trashKey}`);
    }
    const targetDir = path.join(this.trashDir, trashKey);
    if (!existsSync(targetDir)) {
      return false;
    }
    await rm(targetDir, { recursive: true, force: true });
    return true;
  }

  async saveAssetStream(
    docId: string,
    stream: Readable,
    originalName: string,
    mimeType: string
  ): Promise<AssetUploadResult> {
    const docDir = this.getDocDir(docId);
    if (!existsSync(path.join(docDir, "meta.json"))) {
      throw new Error(`Document not found: ${docId}`);
    }
    const parsedExt = path.extname(originalName).toLowerCase();
    const cleanExt = /^[a-z0-9.]{2,16}$/.test(parsedExt) ? parsedExt : "";
    const safeExt =
      cleanExt ||
      EXTENSION_BY_MIME[mimeType] ||
      ".bin";
    const baseName = path
      .basename(originalName, parsedExt)
      .replace(/[^a-zA-Z0-9_-]+/g, "_")
      .slice(0, 32) || "asset";
    const fileName = `${baseName}_${nanoid(8)}${safeExt}`;
    const assetsDir = path.join(docDir, "assets");
    await mkdir(assetsDir, { recursive: true });
    const destPath = path.join(assetsDir, fileName);
    await pipeline(stream, createWriteStream(destPath));
    const fileStat = await stat(destPath);
    const maxGbRaw = Number(process.env.FOLIO_MAX_WORKSPACE_GB || 0);
    if (Number.isFinite(maxGbRaw) && maxGbRaw > 0) {
      const usedBytes = await this.computeDirectorySize(this.docsDir);
      const maxBytes = maxGbRaw * 1024 * 1024 * 1024;
      if (usedBytes > maxBytes) {
        await rm(destPath, { force: true }).catch(() => {});
        throw new Error(`工作区已超过磁盘配额上限 (${maxGbRaw} GB)，上传已取消`);
      }
    }

    return {
      fileName,
      originalName: path.basename(originalName) || fileName,
      url: `/api/docs/${encodeURIComponent(docId)}/assets/${encodeURIComponent(fileName)}`,
      mimeType: MIME_BY_EXTENSION[safeExt] || mimeType || "application/octet-stream",
      size: fileStat.size
    };
  }

  async computeDirectorySize(dirPath: string): Promise<number> {
    if (!existsSync(dirPath)) return 0;
    let total = 0;
    const entries = await readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        total += await this.computeDirectorySize(full);
      } else if (entry.isFile()) {
        const st = await stat(full).catch(() => null);
        if (st) total += st.size;
      }
    }
    return total;
  }

  async getAssetInfo(
    docId: string,
    fileName: string
  ): Promise<{ filePath: string; mimeType: string; size: number } | null> {
    if (!VALID_ASSET_NAME.test(fileName)) {
      throw new Error(`Invalid asset name: ${fileName}`);
    }
    const filePath = path.join(this.getDocDir(docId), "assets", fileName);
    if (!existsSync(filePath)) {
      return null;
    }
    const fileStat = await stat(filePath);
    const ext = path.extname(fileName).toLowerCase();
    return {
      filePath,
      mimeType: MIME_BY_EXTENSION[ext] || "application/octet-stream",
      size: fileStat.size
    };
  }

  async saveDrawioFiles(
    docId: string,
    input: { diagramId?: string; xml: string; svg?: string }
  ): Promise<{ diagramId: string; xmlUrl: string; svgUrl?: string }> {
    const docDir = this.getDocDir(docId);
    if (!existsSync(path.join(docDir, "meta.json"))) {
      throw new Error(`Document not found: ${docId}`);
    }
    const rawId = input.diagramId?.replace(/[^a-zA-Z0-9_-]/g, "") || `diag_${nanoid(8)}`;
    const assetsDir = path.join(docDir, "assets");
    await mkdir(assetsDir, { recursive: true });
    const xmlName = `${rawId}.drawio`;
    await this.writeTextAtomic(path.join(assetsDir, xmlName), input.xml);
    const xmlUrl = `/api/docs/${encodeURIComponent(docId)}/assets/${encodeURIComponent(xmlName)}`;

    let svgUrl: string | undefined;
    if (input.svg && input.svg.trim()) {
      const svgName = `${rawId}.svg`;
      await this.writeTextAtomic(path.join(assetsDir, svgName), input.svg);
      svgUrl = `/api/docs/${encodeURIComponent(docId)}/assets/${encodeURIComponent(svgName)}`;
    }
    return { diagramId: rawId, xmlUrl, svgUrl };
  }

  async getComments(docId: string): Promise<CommentThread[]> {
    return this.commentStore.getComments(docId);
  }

  async createCommentThread(
    docId: string,
    input: {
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
    return this.commentStore.createThread(docId, input);
  }

  async replyCommentThread(
    docId: string,
    threadId: string,
    input: { body: string; authorName?: string; acceptedAnswer?: boolean }
  ): Promise<CommentThread | null> {
    return this.commentStore.replyThread(docId, threadId, input);
  }

  async updateCommentThread(
    docId: string,
    threadId: string,
    patch: { status?: "open" | "resolved"; acceptedMessageId?: string }
  ): Promise<CommentThread | null> {
    return this.commentStore.updateThread(docId, threadId, patch);
  }

  async deleteCommentThread(docId: string, threadId: string): Promise<boolean> {
    return this.commentStore.deleteThread(docId, threadId);
  }

  async searchDocuments(
    rawQuery: string,
    spaceOwnerId?: string,
    viewerUser?: UserProfile | null
  ): Promise<SearchResultItem[]> {
    const query = rawQuery.trim().toLowerCase();
    const strippedNumberQuery = query.replace(/^#/, "");
    const allIds: string[] = [];
    const walk = (nodes: TreeNode[]) => {
      for (const node of nodes) {
        allIds.push(node.id);
        walk(node.children);
      }
    };
    if (spaceOwnerId) {
      const ownerId = await this.resolveDefaultOwnerId(spaceOwnerId);
      const tree = await this.readUserTree(ownerId);
      walk(tree.roots);
    } else {
      const users = await this.listUsers();
      for (const user of users) {
        const tree = await this.readUserTree(user.id);
        walk(tree.roots);
      }
    }

    const results: SearchResultItem[] = [];
    for (const docId of allIds) {
      const record = await this.getDocument(docId);
      if (!record) {
        continue;
      }
      if (viewerUser !== undefined) {
        const role = AuthDatabase.resolveEffectiveRole(viewerUser, record.meta);
        if (role === "none") {
          continue;
        }
      }
      if (!query) {
        results.push({
          id: record.meta.id,
          docNumber: record.meta.docNumber,
          spaceOwnerId: record.meta.spaceOwnerId,
          title: record.meta.title,
          updatedAt: record.meta.updatedAt,
          snippet: record.markdown.replace(/^# .*\n+/, "").slice(0, 120).trim()
        });
        continue;
      }
      const numberMatch =
        strippedNumberQuery.length > 0 &&
        String(record.meta.docNumber).includes(strippedNumberQuery);
      const titleMatch = record.meta.title.toLowerCase().includes(query);
      const tagMatch = (record.meta.tags ?? []).some((tag) => tag.toLowerCase().includes(query));
      const lowerMd = record.markdown.toLowerCase();
      const bodyIndex = lowerMd.indexOf(query);
      if (!numberMatch && !titleMatch && !tagMatch && bodyIndex === -1) {
        continue;
      }
      let snippet = "";
      if (bodyIndex >= 0) {
        const start = Math.max(0, bodyIndex - 36);
        const end = Math.min(record.markdown.length, bodyIndex + query.length + 76);
        snippet = record.markdown.slice(start, end).replace(/\s+/g, " ").trim();
      } else {
        snippet = record.markdown.replace(/^# .*\n+/, "").slice(0, 120).trim();
      }
      results.push({
        id: record.meta.id,
        docNumber: record.meta.docNumber,
        spaceOwnerId: record.meta.spaceOwnerId,
        title: record.meta.title,
        updatedAt: record.meta.updatedAt,
        snippet
      });
    }
    return results.slice(0, 30);
  }
}
const VALID_ASSET_NAME = /^[a-zA-Z0-9._-]{1,128}$/;
const VALID_USER_ID = /^[a-zA-Z0-9_-]{2,48}$/;
const VALID_TRASH_KEY = /^[a-zA-Z0-9_-]{3,96}$/;

const USER_COLOR_PALETTE = [
  "#2563eb",
  "#059669",
  "#d97706",
  "#7c3aed",
  "#db2777",
  "#0891b2",
  "#ea580c"
];

interface RegistryState {
  nextDocNumber: number;
  byNumber: Record<string, string>;
}

const EXTENSION_BY_MIME: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/svg+xml": ".svg",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
  "application/xml": ".drawio",
  "text/xml": ".drawio"
};

const MIME_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".drawio": "application/xml",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".yml": "text/yaml; charset=utf-8",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".tar": "application/x-tar",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation"
};
