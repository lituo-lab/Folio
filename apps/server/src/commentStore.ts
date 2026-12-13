import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { nanoid } from "nanoid";
import type { CommentMessage, CommentThread } from "@folio/shared";
import { writeJsonAtomic, type KeyedAsyncLock } from "./storagePrimitives.js";

export interface CommentStoreDeps {
  getDocDir: (docId: string) => string;
  hasDocument: (docId: string) => Promise<boolean>;
  lock: KeyedAsyncLock;
}

export class CommentStore {
  private readonly deps: CommentStoreDeps;

  constructor(deps: CommentStoreDeps) {
    this.deps = deps;
  }

  private getCommentsPath(docId: string): string {
    return path.join(this.deps.getDocDir(docId), "comments.json");
  }

  async getComments(docId: string): Promise<CommentThread[]> {
    const commentsPath = this.getCommentsPath(docId);
    if (!existsSync(commentsPath)) {
      return [];
    }
    const raw = await readFile(commentsPath, "utf8");
    return JSON.parse(raw) as CommentThread[];
  }

  private async writeComments(docId: string, threads: CommentThread[]): Promise<void> {
    await writeJsonAtomic(this.getCommentsPath(docId), threads);
  }

  async createThread(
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
    return this.deps.lock.run(`comments:${docId}`, async () => {
      if (!(await this.deps.hasDocument(docId))) {
        throw new Error(`Document not found: ${docId}`);
      }
      const now = new Date().toISOString();
      const thread: CommentThread = {
        id: `thr_${nanoid(8)}`,
        kind: input.kind === "question" ? "question" : "comment",
        status: "open",
        anchor: {
          quote: input.quote.trim().slice(0, 240),
          prefix: input.prefix?.slice(-48),
          suffix: input.suffix?.slice(0, 48),
          from: input.from,
          to: input.to
        },
        messages: [
          {
            id: `msg_${nanoid(8)}`,
            authorId: "local",
            authorName: input.authorName?.trim() || "成员",
            body: input.body.trim(),
            createdAt: now
          }
        ],
        createdAt: now,
        updatedAt: now
      };
      const threads = await this.getComments(docId);
      threads.unshift(thread);
      await this.writeComments(docId, threads);
      return thread;
    });
  }

  async replyThread(
    docId: string,
    threadId: string,
    input: { body: string; authorName?: string; acceptedAnswer?: boolean }
  ): Promise<CommentThread | null> {
    return this.deps.lock.run(`comments:${docId}`, async () => {
      const threads = await this.getComments(docId);
      const target = threads.find((item) => item.id === threadId);
      if (!target) {
        return null;
      }
      const now = new Date().toISOString();
      const message: CommentMessage = {
        id: `msg_${nanoid(8)}`,
        authorId: "local",
        authorName: input.authorName?.trim() || "成员",
        body: input.body.trim(),
        createdAt: now,
        acceptedAnswer: Boolean(input.acceptedAnswer)
      };
      target.messages.push(message);
      target.updatedAt = now;
      await this.writeComments(docId, threads);
      return target;
    });
  }

  async updateThread(
    docId: string,
    threadId: string,
    patch: { status?: "open" | "resolved"; acceptedMessageId?: string }
  ): Promise<CommentThread | null> {
    return this.deps.lock.run(`comments:${docId}`, async () => {
      const threads = await this.getComments(docId);
      const target = threads.find((item) => item.id === threadId);
      if (!target) {
        return null;
      }
      if (patch.status) {
        target.status = patch.status;
      }
      if (patch.acceptedMessageId) {
        for (const message of target.messages) {
          message.acceptedAnswer = message.id === patch.acceptedMessageId;
        }
        target.status = "resolved";
      }
      target.updatedAt = new Date().toISOString();
      await this.writeComments(docId, threads);
      return target;
    });
  }

  async deleteThread(docId: string, threadId: string): Promise<boolean> {
    return this.deps.lock.run(`comments:${docId}`, async () => {
      const threads = await this.getComments(docId);
      const nextThreads = threads.filter((item) => item.id !== threadId);
      if (nextThreads.length === threads.length) {
        return false;
      }
      await this.writeComments(docId, nextThreads);
      return true;
    });
  }
}
