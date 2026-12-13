import { rename, writeFile } from "node:fs/promises";
import { nanoid } from "nanoid";

export class KeyedAsyncLock {
  private readonly locks = new Map<string, Promise<unknown>>();

  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const cleanup = next.then(
      () => {
        if (this.locks.get(key) === cleanup) {
          this.locks.delete(key);
        }
      },
      () => {
        if (this.locks.get(key) === cleanup) {
          this.locks.delete(key);
        }
      }
    );
    this.locks.set(key, cleanup);
    return next;
  }
}

export async function writeTextAtomic(filePath: string, content: string): Promise<void> {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${nanoid(6)}.tmp`;
  await writeFile(tmpPath, content, "utf8");
  await rename(tmpPath, filePath);
}

export async function writeJsonAtomic(filePath: string, payload: unknown): Promise<void> {
  await writeTextAtomic(filePath, `${JSON.stringify(payload, null, 2)}\n`);
}

export async function writeBinaryAtomic(filePath: string, bytes: Uint8Array): Promise<void> {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${nanoid(6)}.tmp`;
  await writeFile(tmpPath, Buffer.from(bytes));
  await rename(tmpPath, filePath);
}
