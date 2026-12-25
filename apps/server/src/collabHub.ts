import { existsSync } from "node:fs";
import { readdir, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import type { ProseMirrorNode } from "@folio/shared";
import { writeBinaryAtomic } from "./storagePrimitives.js";
import {
  populateYXmlFragmentFromProseMirror,
  yDocToProseMirrorJson
} from "./yjsToProsemirror.js";

export interface CollabSocket {
  readonly OPEN: number;
  readonly readyState: number;
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
  on(event: "message", listener: (raw: Buffer | ArrayBuffer | Buffer[]) => void): void;
  on(event: "close", listener: () => void): void;
  on(event: "pong", listener: () => void): void;
  off?: (event: "message" | "close", listener: (...args: any[]) => void) => void;
  ping?: () => void;
  terminate?: () => void;
}

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;

interface SocketSessionMeta {
  userId: string;
  displayName: string;
  controlledClientIds: Set<number>;
  alive: boolean;
}

interface RoomEntry {
  docId: string;
  ydoc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  sockets: Map<CollabSocket, SocketSessionMeta>;
  saveTimer: NodeJS.Timeout | null;
  heartbeatTimer: NodeJS.Timeout | null;
  dirtyVersion: number;
  persistedVersion: number;
  persistChain: Promise<void>;
  hasClientUpdate: boolean;
  destroyed: boolean;
  lastEditorId: string;
  lastEditorName: string;
}

export interface CollabPersistPayload {
  docId: string;
  title?: string;
  content: ProseMirrorNode;
  editorId?: string;
  editorName: string;
}

export interface CollabInitialDoc {
  title: string;
  content: ProseMirrorNode;
}

export class CollabHub {
  private readonly docsDir: string;
  private readonly rooms = new Map<string, RoomEntry>();
  private readonly pendingRooms = new Map<string, Promise<RoomEntry>>();
  private readonly onRoomPersisted?: (payload: CollabPersistPayload) => Promise<void>;
  private readonly loadInitialDocument?: (docId: string) => Promise<CollabInitialDoc | null>;

  constructor(
    docsDir: string,
    options?: {
      onRoomPersisted?: (payload: CollabPersistPayload) => Promise<void>;
      loadInitialDocument?: (docId: string) => Promise<CollabInitialDoc | null>;
    }
  ) {
    this.docsDir = path.resolve(docsDir);
    this.onRoomPersisted = options?.onRoomPersisted;
    this.loadInitialDocument = options?.loadInitialDocument;
  }

  private getYjsPath(docId: string): string {
    return path.join(this.docsDir, docId, "collab.yjs");
  }

  private pruneOrphanAwareness(room: RoomEntry): void {
    const activeClientIds = new Set<number>();
    for (const meta of room.sockets.values()) {
      for (const cid of meta.controlledClientIds) {
        activeClientIds.add(cid);
      }
    }
    const staleIds: number[] = [];
    for (const cid of room.awareness.getStates().keys()) {
      if (!activeClientIds.has(cid)) {
        staleIds.push(cid);
      }
    }
    if (staleIds.length > 0) {
      awarenessProtocol.removeAwarenessStates(room.awareness, staleIds, null);
    }
  }

  private evictSocketFromRoom(room: RoomEntry, socket: CollabSocket): void {
    const meta = room.sockets.get(socket);
    if (!meta) return;
    const controlledIds = Array.from(meta.controlledClientIds);
    room.sockets.delete(socket);
    if (controlledIds.length > 0) {
      awarenessProtocol.removeAwarenessStates(room.awareness, controlledIds, null);
    }
    this.pruneOrphanAwareness(room);
  }

  private async getOrCreateRoom(docId: string): Promise<RoomEntry> {
    const existing = this.rooms.get(docId);
    if (existing && !existing.destroyed) {
      return existing;
    }
    const inflight = this.pendingRooms.get(docId);
    if (inflight) {
      const awaited = await inflight;
      if (!awaited.destroyed && this.rooms.get(docId) === awaited) {
        return awaited;
      }
    }

    const createPromise = (async (): Promise<RoomEntry> => {
      const ydoc = new Y.Doc();
      const yjsPath = this.getYjsPath(docId);
      let loadedFromSnapshot = false;
      if (existsSync(yjsPath)) {
        try {
          const snapshot = await readFile(yjsPath);
          if (snapshot.byteLength > 0) {
            Y.applyUpdate(ydoc, new Uint8Array(snapshot), "server-load");
            loadedFromSnapshot = ydoc.getXmlFragment("default").length > 0;
          }
        } catch {
          // Start fresh if snapshot is unreadable
        }
      }
      if (this.loadInitialDocument) {
        try {
          const initial = await this.loadInitialDocument(docId);
          if (initial) {
            if (!loadedFromSnapshot) {
              populateYXmlFragmentFromProseMirror(ydoc, initial.content, "default");
            }
            if (initial.title.trim() && ydoc.getMap<string>("meta").get("title") !== initial.title) {
              ydoc.transact(() => {
                ydoc.getMap<string>("meta").set("title", initial.title);
                ydoc.getMap<string>("meta").set("seeded", "1");
              }, "server-seed");
            } else if (!loadedFromSnapshot && initial.title.trim()) {
              ydoc.transact(() => {
                ydoc.getMap<string>("meta").set("seeded", "1");
              }, "server-seed");
            }
          }
        } catch (err) {
          console.error(`[Folio Collab] loadInitialDocument failed (${docId}):`, err);
        }
      }

      const awareness = new awarenessProtocol.Awareness(ydoc);
      const room: RoomEntry = {
        docId,
        ydoc,
        awareness,
        sockets: new Map(),
        saveTimer: null,
        heartbeatTimer: null,
        dirtyVersion: 0,
        persistedVersion: 0,
        persistChain: Promise.resolve(),
        hasClientUpdate: false,
        destroyed: false,
        lastEditorId: "",
        lastEditorName: "Folio"
      };

      // 定时心跳清理半开僵尸连接（如直接关页/网络切换未发 FIN），避免右上角出现幽灵协作者
      room.heartbeatTimer = setInterval(() => {
        if (room.destroyed) return;
        for (const [client, meta] of Array.from(room.sockets.entries())) {
          if (client.readyState !== client.OPEN) {
            this.evictSocketFromRoom(room, client);
            continue;
          }
          if (!meta.alive) {
            try {
              client.terminate ? client.terminate() : client.close(1001, "Heartbeat timeout");
            } catch {
              // ignore
            }
            this.evictSocketFromRoom(room, client);
            continue;
          }
          meta.alive = false;
          try {
            client.ping?.();
          } catch {
            // ignore
          }
        }
        this.pruneOrphanAwareness(room);
      }, 15_000);
      room.heartbeatTimer.unref?.();

      ydoc.on("update", (update: Uint8Array, origin: unknown) => {
        if (origin === "server-seed" || origin === "server-load") {
          return;
        }
        if (origin === "comments-notify" || origin === "server-title-sync") {
          const encoder = encoding.createEncoder();
          encoding.writeVarUint(encoder, MSG_SYNC);
          syncProtocol.writeUpdate(encoder, update);
          const payload = encoding.toUint8Array(encoder);
          for (const client of room.sockets.keys()) {
            if (client.readyState === client.OPEN) {
              client.send(payload);
            }
          }
          return;
        }
        const originMeta =
          origin && room.sockets.has(origin as CollabSocket)
            ? room.sockets.get(origin as CollabSocket)
            : undefined;
        if (originMeta) {
          room.lastEditorId = originMeta.userId;
          room.lastEditorName = originMeta.displayName;
        }
        room.hasClientUpdate = true;
        room.dirtyVersion += 1;
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MSG_SYNC);
        syncProtocol.writeUpdate(encoder, update);
        const payload = encoding.toUint8Array(encoder);
        for (const client of room.sockets.keys()) {
          if (client !== origin && client.readyState === client.OPEN) {
            client.send(payload);
          }
        }
        this.schedulePersist(room);
      });

      awareness.on(
        "update",
        (
          changes: { added: number[]; updated: number[]; removed: number[] },
          origin: unknown
        ) => {
          const changedClients = [...changes.added, ...changes.updated, ...changes.removed];
          if (origin && room.sockets.has(origin as CollabSocket)) {
            const controlled = room.sockets.get(origin as CollabSocket)!.controlledClientIds;
            for (const id of changes.added) controlled.add(id);
            for (const id of changes.updated) controlled.add(id);
            for (const id of changes.removed) controlled.delete(id);
          }
          const encoder = encoding.createEncoder();
          encoding.writeVarUint(encoder, MSG_AWARENESS);
          encoding.writeVarUint8Array(
            encoder,
            awarenessProtocol.encodeAwarenessUpdate(awareness, changedClients)
          );
          const payload = encoding.toUint8Array(encoder);
          for (const client of room.sockets.keys()) {
            if (client.readyState === client.OPEN) {
              client.send(payload);
            }
          }
        }
      );

      this.rooms.set(docId, room);
      return room;
    })();

    this.pendingRooms.set(docId, createPromise);
    try {
      return await createPromise;
    } finally {
      if (this.pendingRooms.get(docId) === createPromise) {
        this.pendingRooms.delete(docId);
      }
    }
  }

  private schedulePersist(room: RoomEntry): void {
    if (room.destroyed) {
      return;
    }
    if (room.saveTimer) {
      clearTimeout(room.saveTimer);
    }
    room.saveTimer = setTimeout(() => {
      room.saveTimer = null;
      void this.persistRoom(room).catch((err) => {
        console.error(`[Folio Collab] persistRoom failed (${room.docId}):`, err);
      });
    }, 1000);
  }

  private async persistRoom(room: RoomEntry): Promise<void> {
    const run = room.persistChain.then(async () => {
      while (!room.destroyed) {
        const docDir = path.join(this.docsDir, room.docId);
        if (!existsSync(docDir)) {
          return;
        }
        const hasBody = room.ydoc.getXmlFragment("default").length > 0;
        const rawTitle = room.ydoc.getMap("meta").get("title");
        const syncedTitle = typeof rawTitle === "string" && rawTitle.trim() ? rawTitle.trim() : undefined;
        if (!hasBody && !syncedTitle) {
          return;
        }
        const targetVersion = room.dirtyVersion;
        if (!room.hasClientUpdate && targetVersion <= room.persistedVersion) {
          return;
        }
        const targetPath = this.getYjsPath(room.docId);
        const state = Y.encodeStateAsUpdate(room.ydoc);
        await writeBinaryAtomic(targetPath, state);
        if (targetVersion > room.persistedVersion && this.onRoomPersisted) {
          const authoritativeContent = hasBody
            ? yDocToProseMirrorJson(room.ydoc, "default")
            : null;
          if (authoritativeContent) {
            await this.onRoomPersisted({
              docId: room.docId,
              title: syncedTitle,
              content: authoritativeContent,
              editorId: room.lastEditorId || undefined,
              editorName: room.lastEditorName
            });
          }
          room.persistedVersion = targetVersion;
        }
        if (room.dirtyVersion <= room.persistedVersion) {
          break;
        }
      }
    });
    room.persistChain = run.catch(() => {});
    return run;
  }

  syncRoomTitle(docId: string, title: string): void {
    const room = this.rooms.get(docId);
    if (!room || room.destroyed || !title.trim()) return;
    const metaMap = room.ydoc.getMap<string>("meta");
    if (metaMap.get("title") === title) return;
    room.ydoc.transact(() => {
      metaMap.set("title", title);
    }, "server-title-sync");
  }

  async flushRoom(docId: string): Promise<void> {
    const room = this.rooms.get(docId);
    if (!room) return;
    if (room.saveTimer) {
      clearTimeout(room.saveTimer);
      room.saveTimer = null;
    }
    await this.persistRoom(room);
  }

  async flushAllRooms(): Promise<void> {
    const entries = Array.from(this.rooms.values());
    for (const room of entries) {
      if (room.saveTimer) {
        clearTimeout(room.saveTimer);
        room.saveTimer = null;
      }
      await this.persistRoom(room);
    }
  }

  disconnectUser(userId: string, reason = "Account permission revoked"): number {
    let closed = 0;
    for (const room of this.rooms.values()) {
      for (const [socket, meta] of room.sockets.entries()) {
        if (meta.userId === userId) {
          try {
            socket.close(4003, reason);
            closed += 1;
          } catch {
            // ignore
          }
        }
      }
    }
    return closed;
  }

  async recheckDocPermissions(
    docId: string,
    canEditUser: (userId: string) => Promise<boolean> | boolean
  ): Promise<number> {
    const room = this.rooms.get(docId);
    if (!room) return 0;
    let closed = 0;
    for (const [socket, meta] of Array.from(room.sockets.entries())) {
      const allowed = await canEditUser(meta.userId);
      if (!allowed) {
        try {
          socket.close(4003, "Document edit permission revoked");
          closed += 1;
        } catch {
          // ignore
        }
      }
    }
    return closed;
  }

  hasActiveRoom(docId: string): boolean {
    const room = this.rooms.get(docId);
    return Boolean(room && room.sockets.size > 0);
  }

  notifyCommentsUpdated(docId: string): void {
    const room = this.rooms.get(docId);
    if (!room || room.destroyed || room.sockets.size === 0) return;
    room.ydoc.transact(() => {
      room.ydoc.getMap<string>("meta").set("commentsUpdatedAt", String(Date.now()));
    }, "comments-notify");
  }

  getStats(): { activeRooms: number; connectedClients: number } {
    let connectedClients = 0;
    for (const room of this.rooms.values()) {
      connectedClients += room.sockets.size;
    }
    return { activeRooms: this.rooms.size, connectedClients };
  }

  async flushAndShutdown(): Promise<void> {
    const entries = Array.from(this.rooms.values());
    for (const room of entries) {
      if (room.saveTimer) {
        clearTimeout(room.saveTimer);
        room.saveTimer = null;
      }
      if (room.heartbeatTimer) {
        clearInterval(room.heartbeatTimer);
        room.heartbeatTimer = null;
      }
      await this.persistRoom(room).catch(() => {});
      room.destroyed = true;
      for (const client of room.sockets.keys()) {
        try {
          client.close(1001, "Server shutting down");
        } catch {
          // ignore
        }
      }
      room.awareness.destroy();
      room.ydoc.destroy();
      this.rooms.delete(room.docId);
    }
  }

  async invalidateRoom(
    docId: string,
    closeCode = 4009,
    closeReason = "Document restored or reset"
  ): Promise<void> {
    const inflight = this.pendingRooms.get(docId);
    if (inflight) {
      await inflight.catch(() => {});
    }
    const room = this.rooms.get(docId);
    if (room) {
      room.destroyed = true;
      if (room.saveTimer) {
        clearTimeout(room.saveTimer);
        room.saveTimer = null;
      }
      if (room.heartbeatTimer) {
        clearInterval(room.heartbeatTimer);
        room.heartbeatTimer = null;
      }
      await room.persistChain.catch(() => {});
      for (const client of room.sockets.keys()) {
        try {
          client.close(closeCode, closeReason);
        } catch {
          // ignore
        }
      }
      room.awareness.destroy();
      room.ydoc.destroy();
      this.rooms.delete(docId);
    }
    const yjsPath = this.getYjsPath(docId);
    if (existsSync(yjsPath)) {
      const backupPath = `${yjsPath}.bak.${Date.now()}`;
      await rename(yjsPath, backupPath).catch(() => {});
      const docDir = path.join(this.docsDir, docId);
      const bakFiles = (await readdir(docDir).catch(() => []))
        .filter((name) => name.startsWith("collab.yjs.bak."))
        .sort()
        .reverse();
      for (const stale of bakFiles.slice(3)) {
        await rm(path.join(docDir, stale), { force: true }).catch(() => {});
      }
    }
  }

  async handleConnection(
    docId: string,
    socket: CollabSocket,
    actor: { userId: string; displayName: string },
    earlyQueue?: {
      messages: Array<Buffer | ArrayBuffer | Buffer[]>;
      detach: () => void;
    }
  ): Promise<void> {
    if (socket.readyState !== socket.OPEN) {
      earlyQueue?.detach();
      return;
    }
    const localEarly: Array<Buffer | ArrayBuffer | Buffer[]> = [];
    const localBuffer = (raw: Buffer | ArrayBuffer | Buffer[]) => {
      if (localEarly.length < 64) localEarly.push(raw);
    };
    if (!earlyQueue) {
      socket.on("message", localBuffer);
    }
    const room = await this.getOrCreateRoom(docId);
    if (socket.readyState !== socket.OPEN) {
      earlyQueue?.detach();
      socket.off?.("message", localBuffer);
      return;
    }
    room.sockets.set(socket, {
      userId: actor.userId,
      displayName: actor.displayName,
      controlledClientIds: new Set(),
      alive: true
    });
    socket.on("pong", () => {
      const meta = room.sockets.get(socket);
      if (meta) meta.alive = true;
    });

    const syncEncoder = encoding.createEncoder();
    encoding.writeVarUint(syncEncoder, MSG_SYNC);
    syncProtocol.writeSyncStep1(syncEncoder, room.ydoc);
    socket.send(encoding.toUint8Array(syncEncoder));

    const awarenessStates = room.awareness.getStates();
    if (awarenessStates.size > 0) {
      const awarenessEncoder = encoding.createEncoder();
      encoding.writeVarUint(awarenessEncoder, MSG_AWARENESS);
      encoding.writeVarUint8Array(
        awarenessEncoder,
        awarenessProtocol.encodeAwarenessUpdate(room.awareness, Array.from(awarenessStates.keys()))
      );
      socket.send(encoding.toUint8Array(awarenessEncoder));
    }

    const handleIncomingMessage = (raw: Buffer | ArrayBuffer | Buffer[]) => {
      const meta = room.sockets.get(socket);
      if (meta) meta.alive = true;
      try {
        const buf = Array.isArray(raw)
          ? Buffer.concat(raw)
          : raw instanceof ArrayBuffer
            ? Buffer.from(raw)
            : raw;
        const decoder = decoding.createDecoder(new Uint8Array(buf));
        const messageType = decoding.readVarUint(decoder);

        if (messageType === MSG_SYNC) {
          const encoder = encoding.createEncoder();
          encoding.writeVarUint(encoder, MSG_SYNC);
          syncProtocol.readSyncMessage(decoder, encoder, room.ydoc, socket);
          if (encoding.length(encoder) > 1 && socket.readyState === socket.OPEN) {
            socket.send(encoding.toUint8Array(encoder));
          }
        } else if (messageType === MSG_AWARENESS) {
          awarenessProtocol.applyAwarenessUpdate(
            room.awareness,
            decoding.readVarUint8Array(decoder),
            socket
          );
          this.pruneOrphanAwareness(room);
        }
      } catch {
        // ignore malformed binary packet
      }
    };

    socket.on("message", handleIncomingMessage);
    if (earlyQueue) {
      earlyQueue.detach();
      for (const queued of earlyQueue.messages.splice(0)) {
        handleIncomingMessage(queued);
      }
    } else {
      socket.off?.("message", localBuffer);
      for (const queued of localEarly.splice(0)) {
        handleIncomingMessage(queued);
      }
    }

    socket.on("close", () => {
      this.evictSocketFromRoom(room, socket);
      if (room.sockets.size === 0) {
        if (room.saveTimer) {
          clearTimeout(room.saveTimer);
          room.saveTimer = null;
        }
        void this.persistRoom(room).then(() => {
          if (
            room.sockets.size === 0 &&
            room.dirtyVersion <= room.persistedVersion &&
            !room.destroyed &&
            this.rooms.get(docId) === room
          ) {
            if (room.heartbeatTimer) {
              clearInterval(room.heartbeatTimer);
              room.heartbeatTimer = null;
            }
            room.destroyed = true;
            room.awareness.destroy();
            room.ydoc.destroy();
            this.rooms.delete(docId);
          }
        }).catch(() => {});
      }
    });
  }
}
