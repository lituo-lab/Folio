import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { DocumentRevisionDetail, DocumentRevisionSummary, ProseMirrorNode } from "@folio/shared";

const execFileAsync = promisify(execFile);
const VALID_GIT_HASH = /^[0-9a-f]{7,40}$/i;

const GIT_IGNORE_RULES = [
  ".trash/",
  ".backup-token",
  "logs/",
  "*.tmp",
  ".DS_Store",
  "**/.DS_Store",
  "folio.db",
  "folio.db-*",
  "**/collab.yjs",
  "**/collab.yjs.bak.*",
  "# Keep Git history lightweight: text docs & DrawIO/SVG stay versioned, large binary media/attachments live in workspace/docs/*/assets/",
  "docs/*/assets/*",
  "!docs/*/assets/*.drawio",
  "!docs/*/assets/*.svg",
  "!docs/*/assets/*.txt",
  "!docs/*/assets/*.md",
  "!docs/*/assets/*.json",
  "!docs/*/assets/*.yaml",
  "!docs/*/assets/*.yml",
  "!docs/*/assets/*.csv",
  ""
].join("\n");

interface PendingThrottledCommit {
  docId: string;
  message: string;
  authorName: string;
  relativePaths: string[];
  timer: NodeJS.Timeout | null;
}

export class WorkspaceGitHistory {
  private readonly rootDir: string;
  private ready = false;
  private queue: Promise<void> = Promise.resolve();
  private readonly lastAutoCommitAt = new Map<string, number>();
  private readonly pendingCommits = new Map<string, PendingThrottledCommit>();
  private lastError: { message: string; at: string } | null = null;
  private lastCommitAt: string | null = null;
  private commitsSinceGc = 0;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  private async runGit(args: string[]): Promise<string> {
    const { stdout } = await execFileAsync("git", args, {
      cwd: this.rootDir,
      maxBuffer: 10 * 1024 * 1024
    });
    return stdout;
  }

  private async clearStaleIndexLock(): Promise<void> {
    const lockPath = path.join(this.rootDir, ".git", "index.lock");
    if (!existsSync(lockPath)) {
      return;
    }
    try {
      const info = await stat(lockPath);
      const ageMs = Date.now() - info.mtimeMs;
      if (info.size === 0 || ageMs > 15_000) {
        await unlink(lockPath).catch(() => {});
      }
    } catch {
      // ignore
    }
  }

  async init(): Promise<void> {
    try {
      const gitDir = path.join(this.rootDir, ".git");
      if (!existsSync(gitDir)) {
        await this.runGit(["init", "-q"]);
        await this.runGit(["config", "user.name", "Folio"]);
        await this.runGit(["config", "user.email", "folio@local"]);
        await this.runGit(["config", "gc.auto", "200"]);
        await writeFile(
          path.join(this.rootDir, ".gitignore"),
          GIT_IGNORE_RULES,
          "utf8"
        );
      } else {
        await this.clearStaleIndexLock();
        await this.runGit(["config", "gc.auto", "200"]).catch(() => {});
        await writeFile(path.join(this.rootDir, ".gitignore"), GIT_IGNORE_RULES, "utf8");
        await this.untrackIgnoredBinaries();
      }
      this.ready = true;
      await this.commitSnapshot("chore: initialize workspace history", "Folio");
    } catch {
      this.ready = false;
    }
  }

  private async untrackIgnoredBinaries(): Promise<void> {
    try {
      const trackedIgnored = (
        await this.runGit(["ls-files", "-c", "-i", "--exclude-standard"])
      ).trim();
      if (!trackedIgnored) {
        return;
      }
      const paths = trackedIgnored.split("\n").filter(Boolean);
      if (paths.length > 0) {
        await this.runGit(["rm", "--cached", "-q", "--", ...paths]);
      }
    } catch {
      // ignore
    }
  }

  commitSnapshot(
    message: string,
    authorName = "Folio",
    relativePaths?: string[],
    options?: { allowEmpty?: boolean; throwOnError?: boolean }
  ): Promise<void> {
    if (!this.ready) {
      return Promise.resolve();
    }
    const task = this.queue.then(async () => {
      try {
        await this.clearStaleIndexLock();
        const addArgs =
          relativePaths && relativePaths.length > 0 ? ["add", "-A", "--", ...relativePaths] : ["add", "-A"];
        await this.runGit(addArgs);
        const stagedDiff = (await this.runGit(["diff", "--cached", "--name-only"])).trim();
        if (!stagedDiff && !options?.allowEmpty) {
          return;
        }
        const safeAuthor = authorName.replace(/[<>]/g, "").trim() || "Folio";
        const commitArgs = [
          "-c",
          `user.name=${safeAuthor}`,
          "-c",
          "user.email=folio@local",
          "commit",
          "-q",
          "-m",
          message
        ];
        if (options?.allowEmpty) {
          commitArgs.push("--allow-empty");
        }
        await this.runGit(commitArgs);
        this.lastCommitAt = new Date().toISOString();
        this.lastError = null;
        this.commitsSinceGc += 1;
        if (this.commitsSinceGc >= 100) {
          this.commitsSinceGc = 0;
          await this.runGit(["gc", "--auto", "--quiet"]).catch(() => {});
        }
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : String(error);
        this.lastError = { message: errMsg, at: new Date().toISOString() };
        console.error(`[Folio Git] commit failed (${message}):`, errMsg);
        if (options?.throwOnError) {
          throw new Error(`Git 快照提交失败: ${errMsg}`);
        }
      }
    });
    this.queue = task.catch(() => {});
    return task;
  }

  commitDocEditThrottled(
    docId: string,
    message: string,
    authorName: string,
    relativePaths: string[],
    minIntervalMs = 25_000
  ): Promise<void> {
    const now = Date.now();
    const prev = this.lastAutoCommitAt.get(docId) ?? 0;
    const existing = this.pendingCommits.get(docId);
    if (now - prev >= minIntervalMs && !existing) {
      this.lastAutoCommitAt.set(docId, now);
      return this.commitSnapshot(message, authorName, relativePaths);
    }
    if (existing?.timer) {
      clearTimeout(existing.timer);
    }
    const waitMs = Math.max(200, minIntervalMs - (now - prev));
    const entry: PendingThrottledCommit = {
      docId,
      message,
      authorName,
      relativePaths,
      timer: null
    };
    entry.timer = setTimeout(() => {
      this.pendingCommits.delete(docId);
      this.lastAutoCommitAt.set(docId, Date.now());
      void this.commitSnapshot(entry.message, entry.authorName, entry.relativePaths);
    }, waitMs);
    this.pendingCommits.set(docId, entry);
    return Promise.resolve();
  }

  async flush(): Promise<void> {
    const pending = Array.from(this.pendingCommits.values());
    this.pendingCommits.clear();
    for (const entry of pending) {
      if (entry.timer) {
        clearTimeout(entry.timer);
      }
      this.lastAutoCommitAt.set(entry.docId, Date.now());
      void this.commitSnapshot(entry.message, entry.authorName, entry.relativePaths);
    }
    await this.queue.catch(() => {});
  }

  getHealth(): {
    ready: boolean;
    pendingCommits: number;
    lastCommitAt: string | null;
    lastError: { message: string; at: string } | null;
  } {
    return {
      ready: this.ready,
      pendingCommits: this.pendingCommits.size,
      lastCommitAt: this.lastCommitAt,
      lastError: this.lastError
    };
  }

  async listDocumentHistory(docId: string, limit = 30): Promise<DocumentRevisionSummary[]> {
    if (!this.ready) {
      return [];
    }
    const relDocJson = `docs/${docId}/doc.json`;
    const relMetaJson = `docs/${docId}/meta.json`;
    try {
      const raw = await this.runGit([
        "log",
        `-n`,
        String(limit),
        "--pretty=format:%H%x1f%h%x1f%aI%x1f%an%x1f%s",
        "--",
        relDocJson,
        relMetaJson
      ]);
      if (!raw.trim()) {
        return [];
      }
      const revisions = raw
        .trim()
        .split("\n")
        .map((line) => {
          const [hash, shortHash, date, author, message] = line.split("\x1f");
          return { hash, shortHash, date, author, message };
        });
      const hashes = revisions.map((rev) => rev.hash);
      const labels = await this.getSnapshotLabels(docId, hashes);
      return revisions.map((rev) => ({
        ...rev,
        label: labels.get(rev.hash)
      }));
    } catch {
      return [];
    }
  }

  async renameSnapshot(docId: string, hash: string, label: string): Promise<boolean> {
    if (!this.ready || !VALID_GIT_HASH.test(hash)) {
      return false;
    }
    try {
      const noteRef = `folio-label-${docId}`;
      const cleanLabel = label.trim().slice(0, 120);
      if (!cleanLabel) {
        await this.runGit(["notes", `--ref=${noteRef}`, "remove", "--ignore-missing", hash]).catch(() => {});
        return true;
      }
      await this.runGit(["notes", `--ref=${noteRef}`, "add", "-f", "-m", cleanLabel, hash]);
      return true;
    } catch {
      return false;
    }
  }

  private async getSnapshotLabels(docId: string, hashes: string[]): Promise<Map<string, string>> {
    const labels = new Map<string, string>();
    if (!this.ready || hashes.length === 0) {
      return labels;
    }
    try {
      const noteRef = `folio-label-${docId}`;
      for (const hash of hashes) {
        try {
          const output = await this.runGit(["notes", `--ref=${noteRef}`, "show", hash]);
          const label = output.trim();
          if (label) {
            labels.set(hash, label);
          }
        } catch {
          // 该提交没有标签
        }
      }
    } catch {
      return labels;
    }
    return labels;
  }

  async readRevision(docId: string, hash: string): Promise<{
    detail: DocumentRevisionDetail;
    content: ProseMirrorNode;
    title?: string;
  } | null> {
    if (!this.ready || !VALID_GIT_HASH.test(hash)) {
      return null;
    }
    try {
      const metaLine = (
        await this.runGit(["show", "-s", "--format=%H%x1f%h%x1f%aI%x1f%an%x1f%s", hash])
      ).trim();
      const [fullHash, shortHash, date, author, message] = metaLine.split("\x1f");
      const docJsonRaw = await this.runGit(["show", `${hash}:docs/${docId}/doc.json`]);
      let markdown = "";
      try {
        markdown = await this.runGit(["show", `${hash}:docs/${docId}/doc.md`]);
      } catch {
        markdown = "";
      }
      let title: string | undefined;
      try {
        const metaJsonRaw = await this.runGit(["show", `${hash}:docs/${docId}/meta.json`]);
        const parsedMeta = JSON.parse(metaJsonRaw) as { title?: string };
        title = parsedMeta.title;
      } catch {
        title = undefined;
      }
      return {
        detail: {
          hash: fullHash,
          shortHash,
          date,
          author,
          message,
          markdown,
          title,
          content: JSON.parse(docJsonRaw) as ProseMirrorNode
        },
        content: JSON.parse(docJsonRaw) as ProseMirrorNode,
        title
      };
    } catch {
      return null;
    }
  }
}
