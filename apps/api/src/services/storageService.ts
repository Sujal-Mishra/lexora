import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

const UPLOADS_DIR = path.resolve(process.env.UPLOADS_DIR || "uploads");

function filePath(tenantId: string, storageKey: string) {
  const prefix = `local/${tenantId}/`;
  if (!storageKey.startsWith(prefix)) return null;
  const name = storageKey.slice(prefix.length);
  if (!/^[a-f0-9-]{36}$/.test(name)) return null;
  return path.join(UPLOADS_DIR, tenantId, name);
}

export const storageService = {
  async saveFile(tenantId: string, buffer: Buffer) {
    const storageKey = `local/${tenantId}/${randomUUID()}`;
    const target = filePath(tenantId, storageKey)!;
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    await fs.writeFile(target, buffer, { flag: "wx", mode: 0o600 });
    return storageKey;
  },
  async getFileBuffer(tenantId: string, storageKey: string) {
    const target = filePath(tenantId, storageKey);
    if (!target) return null;
    try {
      return await fs.readFile(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  },
  async removeFile(tenantId: string, storageKey: string) {
    const target = filePath(tenantId, storageKey);
    if (target) await fs.rm(target, { force: true });
  },
};
