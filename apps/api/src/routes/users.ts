import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { createUserSchema, updateUserSchema } from "../validators/schemas.js";
import { createUser, getUserById, listUsersForTenant, updateUser } from "../db/queries.js";
import { requireAdmin, type AuthVariables } from "../middlewares/auth.js";
import { hashPassword } from "../services/authService.js";

export const usersRouter = new Hono<{ Variables: AuthVariables }>();

usersRouter.get("/", requireAdmin, async (c) => {
  return c.json({ success: true, data: await listUsersForTenant(c.get("tenantId")), error: null });
});

usersRouter.get("/:id", async (c) => {
  if (c.get("userRole") !== "admin" && c.req.param("id") !== c.get("userId")) {
    return c.json({ error: "Counsel profile not found" }, 404);
  }
  const user = await getUserById(c.get("tenantId"), c.req.param("id"));
  return user ? c.json({ success: true, data: user, error: null }) : c.json({ error: "Counsel profile not found" }, 404);
});

usersRouter.post("/", requireAdmin, zValidator("json", createUserSchema), async (c) => {
  const { password, ...input } = c.req.valid("json");
  try {
    const user = await createUser({ ...input, tenantId: c.get("tenantId"), passwordHash: await hashPassword(password) });
    return c.json({ success: true, data: user, error: null }, 201);
  } catch (error) {
    const code = (error as { code?: string; cause?: { code?: string } }).cause?.code || (error as { code?: string }).code;
    if (code === "23505") return c.json({ error: "Email is already registered" }, 409);
    throw error;
  }
});

usersRouter.patch("/:id", requireAdmin, zValidator("json", updateUserSchema), async (c) => {
  const id = c.req.param("id");
  const { password, ...input } = c.req.valid("json");
  if (id === c.get("userId") && input.role && input.role !== "admin") {
    return c.json({ error: "You cannot remove your own administrator role" }, 400);
  }
  const user = await updateUser(c.get("tenantId"), id, {
    ...input, ...(password ? { passwordHash: await hashPassword(password) } : {}),
  });
  return user ? c.json({ success: true, data: user, error: null }) : c.json({ error: "Counsel profile not found" }, 404);
});
