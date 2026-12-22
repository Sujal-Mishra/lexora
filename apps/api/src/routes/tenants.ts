import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { updateTenantSchema } from "../validators/schemas.js";
import { getTenantById, updateTenant } from "../db/queries.js";
import { requireAdmin, type AuthVariables } from "../middlewares/auth.js";

export const tenantsRouter = new Hono<{ Variables: AuthVariables }>();

tenantsRouter.get("/", async (c) => {
  const tenant = await getTenantById(c.get("tenantId"));
  return c.json({ success: true, data: tenant ? [tenant] : [], error: null });
});

tenantsRouter.get("/:id", async (c) => {
  if (c.req.param("id") !== c.get("tenantId")) return c.json({ error: "Chambers not found" }, 404);
  const tenant = await getTenantById(c.get("tenantId"));
  return tenant ? c.json({ success: true, data: tenant, error: null }) : c.json({ error: "Chambers not found" }, 404);
});

// New chambers are created through registration.
tenantsRouter.post("/", (c) => c.json({ error: "Use chambers registration to create a new organization" }, 405));

tenantsRouter.patch("/:id", requireAdmin, zValidator("json", updateTenantSchema), async (c) => {
  if (c.req.param("id") !== c.get("tenantId")) return c.json({ error: "Chambers not found" }, 404);
  const updated = await updateTenant(c.get("tenantId"), c.req.valid("json"));
  return updated ? c.json({ success: true, data: updated, error: null }) : c.json({ error: "Chambers not found" }, 404);
});
