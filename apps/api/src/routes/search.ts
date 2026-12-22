import { Hono } from "hono";
import { listDocumentsForTenant } from "../db/queries.js";
import type { AuthVariables } from "../middlewares/auth.js";

export const searchRoutes = new Hono<{ Variables: AuthVariables }>();

searchRoutes.get("/", async (c) => {
  const q = (c.req.query("q") || "").trim().toLowerCase();
  const category = c.req.query("category") || "All";
  const docs = await listDocumentsForTenant(c.get("tenantId"));
  return c.json(docs.filter((doc) => {
    const matchesQuery = !q || [doc.filename, doc.title, doc.courtName, doc.category, doc.ocrText]
      .some((value) => value?.toLowerCase().includes(q));
    const matchesCategory = category === "All" ||
      (category === "Briefs" && doc.category === "pleading") ||
      (category === "Precedents" && doc.category === "court_order") ||
      (category === "Statutes" && doc.category === "contract");
    return matchesQuery && matchesCategory;
  }));
});
