import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { createSession } from "../db/queries.js";

export const SESSION_COOKIE = "lexora_session";
export const SESSION_SECONDS = 60 * 60 * 24 * 7;

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return `scrypt:${salt.toString("hex")}:${key.toString("hex")}`;
}

export async function verifyPassword(password: string, storedHash?: string | null) {
  const [, saltHex, hashHex] = (storedHash || "").split(":");
  const valid = /^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/.test(storedHash || "");
  const salt = valid ? Buffer.from(saltHex, "hex") : Buffer.alloc(16);
  const expected = valid ? Buffer.from(hashHex, "hex") : Buffer.alloc(64);
  const actual = await derive(password, salt);
  return timingSafeEqual(actual, expected) && valid;
}

export function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export async function issueSession(userId: string, expectedPasswordHash: string | null) {
  if (!expectedPasswordHash) return null;
  const token = randomBytes(32).toString("hex");
  const created = await createSession(userId, expectedPasswordHash, hashToken(token), new Date(Date.now() + SESSION_SECONDS * 1000));
  return created ? token : null;
}
