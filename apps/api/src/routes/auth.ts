import { Hono } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { changePassword, deleteSession, findSession, getUserByEmail, registerChambers } from "../db/queries.js";
import { authMiddleware, webOrigin, type AuthVariables } from "../middlewares/auth.js";
import { hashPassword, issueSession, verifyPassword, SESSION_COOKIE, SESSION_SECONDS } from "../services/authService.js";

export const authRoutes = new Hono<{ Variables: AuthVariables }>();

export const emailSchema = z.string().trim().toLowerCase().email().max(255);
export const passwordSchema = z.string().min(12).max(128);
const loginSchema = z.object({ email: emailSchema, password: z.string().min(1).max(128) });
const registerSchema = z.object({
  email: emailSchema, password: passwordSchema, fullName: z.string().trim().min(1).max(255),
  chamberName: z.string().trim().min(1).max(255), barRoll: z.string().trim().max(100).optional(),
});

const cookieOptions = {
  path: "/", httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "Lax" as const,
};

const attempts = new Map<string, { failures: number; expires: number }>();
const LOGIN_WINDOW = 15 * 60 * 1000;

function profile(user: { id: string; tenantId: string; fullName: string; email: string; role: string;
  designation: string | null; barCouncilId: string | null }, tenant: { name: string }) {
  return {
    id: user.id, tenantId: user.tenantId, name: user.fullName, email: user.email, role: user.role,
    designation: user.designation, barRollNumber: user.barCouncilId, chamber: tenant.name,
  };
}

authRoutes.use("*", async (c, next) => {
  const origin = c.req.header("origin");
  if (origin && origin !== webOrigin && c.req.method !== "GET") {
    return c.json({ error: "Origin not permitted" }, 403);
  }
  await next();
});

authRoutes.post("/login", zValidator("json", loginSchema), async (c) => {
  const { email, password } = c.req.valid("json");
  const now = Date.now();
  for (const [key, attempt] of attempts) if (attempt.expires <= now) attempts.delete(key);
  const prior = attempts.get(email);
  if (prior && prior.failures >= 8) {
    return c.json({ error: "Too many attempts. Try again later." }, 429);
  }
  if (attempts.size >= 10000 && !prior) return c.json({ error: "Too many attempts. Try again later." }, 429);
  attempts.set(email, { failures: (prior?.failures || 0) + 1, expires: prior?.expires || now + LOGIN_WINDOW });
  const user = await getUserByEmail(email);
  const valid = await verifyPassword(password, user?.passwordHash);
  if (!user || !valid) {
    return c.json({ error: "Invalid email or password" }, 401);
  }
  attempts.delete(email);
  const token = await issueSession(user.id, user.passwordHash);
  if (!token) return c.json({ error: "Invalid email or password" }, 401);
  setCookie(c, SESSION_COOKIE, token, { ...cookieOptions, maxAge: SESSION_SECONDS });
  return c.json({ user: profile(user, user.tenant), ...(c.req.header("x-lexora-client") === "mobile" ? { token } : {}) });
});

authRoutes.post("/register", zValidator("json", registerSchema), async (c) => {
  const input = c.req.valid("json");
  try {
    const { user, tenant } = await registerChambers({ ...input, passwordHash: await hashPassword(input.password) });
    const token = await issueSession(user.id, user.passwordHash);
    if (!token) return c.json({ error: "Chambers created. Sign in to continue." }, 409);
    setCookie(c, SESSION_COOKIE, token, { ...cookieOptions, maxAge: SESSION_SECONDS });
    return c.json({ user: profile(user, tenant), ...(c.req.header("x-lexora-client") === "mobile" ? { token } : {}) }, 201);
  } catch (error) {
    const code = (error as { code?: string; cause?: { code?: string } }).cause?.code || (error as { code?: string }).code;
    if (code === "23505") return c.json({ error: "Email is already registered" }, 409);
    throw error;
  }
});

authRoutes.get("/me", authMiddleware, async (c) => {
  const session = await findSession(c.get("sessionHash"));
  if (!session) return c.json({ error: "Session expired or invalid" }, 401);
  return c.json({ user: profile(session.user, session.tenant) });
});

authRoutes.post("/logout", authMiddleware, async (c) => {
  await deleteSession(c.get("sessionHash"));
  deleteCookie(c, SESSION_COOKIE, cookieOptions);
  return c.json({ success: true });
});

authRoutes.post("/change-password", authMiddleware, zValidator("json", z.object({
  currentPassword: z.string().min(1).max(128), newPassword: passwordSchema,
})), async (c) => {
  const session = await findSession(c.get("sessionHash"));
  if (!session) return c.json({ error: "Session expired" }, 401);
  const input = c.req.valid("json");
  const user = await getUserByEmail(session.user.email);
  if (!user?.passwordHash || !(await verifyPassword(input.currentPassword, user.passwordHash))) {
    return c.json({ error: "Current password is incorrect" }, 400);
  }
  if (!await changePassword(user.id, user.passwordHash, await hashPassword(input.newPassword))) {
    return c.json({ error: "Password changed concurrently. Sign in again." }, 409);
  }
  deleteCookie(c, SESSION_COOKIE, cookieOptions);
  return c.json({ success: true });
});

// Mail delivery must be configured before offering public password recovery.
authRoutes.post("/forgot-password", zValidator("json", z.object({ email: emailSchema })), (c) => {
  return c.json({ error: "Email recovery is unavailable. Contact your chambers administrator." }, 503);
});

export default authRoutes;
