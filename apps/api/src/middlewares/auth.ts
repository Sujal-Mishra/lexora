import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { findSession } from "../db/queries.js";
import { hashToken, SESSION_COOKIE } from "../services/authService.js";
import { authPolicy } from "../services/authPolicy.js";

export type UserRole = "admin" | "advocate" | "staff";
export type AuthVariables = {
  tenantId: string;
  userId: string;
  userRole: UserRole;
  sessionHash: string;
};

export const webOrigin = process.env.WEB_ORIGIN || "http://localhost:3000";
const protectedPreviewOrigins = new Set([
  "https://lexora.sujikadosa.cv",
  "https://lexora-sandy.vercel.app",
]);
export function allowedWebOrigin(origin: string, requestUrl: string) {
  if (process.env.LEXORA_PROTECTED_PREVIEW !== "1") return origin === webOrigin;
  // A protected, explicitly opted-in isolated proof must be reachable through
  // its immutable deployment URL without assigning production aliases. Vercel
  // sets VERCEL_URL to that unique host. Never use Host/Forwarded headers or a
  // browser-supplied origin to choose it, and do not relax production access.
  const deploymentHost = process.env.VERCEL_URL?.trim();
  const isolatedProofOrigin =
    process.env.LEXORA_ISOLATED_HOSTED_PROOF === "1" &&
    process.env.VERCEL_ENV?.trim() === "preview" &&
    deploymentHost && /^lexora-[a-z0-9-]+\.vercel\.app$/.test(deploymentHost)
      ? "https://" + deploymentHost : null;
  if (!protectedPreviewOrigins.has(origin) && origin !== isolatedProofOrigin) return false;
  try {
    const url = new URL(requestUrl);
    // The Vercel Web Request keeps the actual request URL; do not infer
    // trust from Host, X-Forwarded-Host, or unrelated Vercel hostnames.
    return !url.username && !url.password && origin === url.origin;
  } catch {
    return false;
  }
}

export const authMiddleware: MiddlewareHandler<{ Variables: AuthVariables }> = async (c, next) => {
  const authorization = c.req.header("authorization");
  const token = authorization ? /^Bearer ([a-f0-9]{64})$/i.exec(authorization)?.[1] : getCookie(c, SESSION_COOKIE);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) {
    return c.json({ error: "Authentication required" }, 401);
  }

  const origin = c.req.header("origin");
  if (!authorization && !["GET", "HEAD", "OPTIONS"].includes(c.req.method) && origin && !allowedWebOrigin(origin,c.req.url)) {
    return c.json({ error: "Origin not permitted" }, 403);
  }

  const digest = hashToken(token);
  const session = await findSession(digest);
  if (!session || !authPolicy.permitsUser(session.user.id)) {
    return c.json({ error: "Session expired or invalid" }, 401);
  }
  c.set("tenantId", session.user.tenantId);
  c.set("userId", session.user.id);
  c.set("userRole", session.user.role);
  c.set("sessionHash", digest);
  await next();
};

export const requireAdmin: MiddlewareHandler<{ Variables: AuthVariables }> = async (c, next) => {
  if (c.get("userRole") !== "admin") return c.json({ error: "Chambers administrator access required" }, 403);
  await next();
};

export const requireCounsel: MiddlewareHandler<{ Variables: AuthVariables }> = async (c, next) => {
  if (c.get("userRole") === "staff") return c.json({ error: "Counsel access required" }, 403);
  await next();
};
