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

export const authMiddleware: MiddlewareHandler<{ Variables: AuthVariables }> = async (c, next) => {
  const authorization = c.req.header("authorization");
  const token = authorization ? /^Bearer ([a-f0-9]{64})$/i.exec(authorization)?.[1] : getCookie(c, SESSION_COOKIE);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) {
    return c.json({ error: "Authentication required" }, 401);
  }

  const origin = c.req.header("origin");
  if (!authorization && !["GET", "HEAD", "OPTIONS"].includes(c.req.method) && origin && origin !== webOrigin) {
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
