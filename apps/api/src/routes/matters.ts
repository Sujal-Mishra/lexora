import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { requireCounsel, type AuthVariables } from "../middlewares/auth.js";
import { addMatterDocuments, conflictReviews, createMatter, deleteMatter, getMatter, listMatters, matterEvidence, MAX_MATTER_DOCUMENTS, removeMatterDocument, reviewConflict, updateMatter } from "../db/matters.js";
import { analyseMatter } from "../services/caseAnalysis.js";

export const matterRoutes = new Hono<{ Variables: AuthVariables }>();

const optional = (max: number) => z.string().trim().max(max).transform(value => value || null).nullable().optional();
const details = z.object({ title: z.string().trim().min(1).max(300), caseNumber: optional(150), courtName: optional(255) }).strict();
const uuid = z.string().uuid();
const missing = { error: "Matter not found" };

// Malformed IDs are reported like unknown ones.
matterRoutes.use("/:id/*", async (c, next) => uuid.safeParse(c.req.param("id")).success ? next() : c.json(missing, 404));
matterRoutes.use("/:id", async (c, next) => uuid.safeParse(c.req.param("id")).success ? next() : c.json(missing, 404));

matterRoutes.get("/", async c => c.json(await listMatters(c.get("tenantId"))));
matterRoutes.post("/", zValidator("json", details), async c => {
  const id = await createMatter(c.get("tenantId"), c.get("userId"), c.req.valid("json"));
  return c.json(await getMatter(c.get("tenantId"), id), 201);
});
matterRoutes.get("/:id", async c => {
  const matter = await getMatter(c.get("tenantId"), c.req.param("id"));
  return matter ? c.json(matter) : c.json(missing, 404);
});
matterRoutes.patch("/:id", zValidator("json", details.partial()), async c => {
  if (!await updateMatter(c.get("tenantId"), c.req.param("id"), c.req.valid("json"))) return c.json(missing, 404);
  return c.json(await getMatter(c.get("tenantId"), c.req.param("id")));
});
matterRoutes.delete("/:id", requireCounsel, async c =>
  await deleteMatter(c.get("tenantId"), c.req.param("id")) ? c.body(null, 204) : c.json(missing, 404));

matterRoutes.post("/:id/documents", zValidator("json", z.object({ documentIds: z.array(uuid).min(1).max(MAX_MATTER_DOCUMENTS) }).strict()), async c => {
  const result = await addMatterDocuments(c.get("tenantId"), c.req.param("id"), c.req.valid("json").documentIds);
  if (result === "missing") return c.json({ error: "Matter or document not found" }, 404);
  if (result === "full") return c.json({ error: `A matter can hold ${MAX_MATTER_DOCUMENTS} documents` }, 409);
  return c.json(await getMatter(c.get("tenantId"), c.req.param("id")));
});
matterRoutes.delete("/:id/documents/:documentId", async c => {
  const documentId = c.req.param("documentId");
  if (!uuid.safeParse(documentId).success || !await removeMatterDocument(c.get("tenantId"), c.req.param("id"), documentId)) return c.json({ error: "Document is not in this matter" }, 404);
  return c.body(null, 204);
});

matterRoutes.get("/:id/timeline", async c => {
  const evidence = await matterEvidence(c.get("tenantId"), c.req.param("id"));
  if (!evidence) return c.json(missing, 404);
  return c.json({ analysed: evidence.documents.length, waiting: evidence.waiting, failed: evidence.failed, unreadPages: evidence.unreadPages, events: analyseMatter(evidence.documents).timeline() });
});
matterRoutes.get("/:id/conflicts", async c => {
  const evidence = await matterEvidence(c.get("tenantId"), c.req.param("id"));
  if (!evidence) return c.json(missing, 404);
  const reviews = await conflictReviews(c.get("tenantId"), c.req.param("id"));
  return c.json({ analysed: evidence.documents.length, waiting: evidence.waiting, failed: evidence.failed, unreadPages: evidence.unreadPages,
    conflicts: analyseMatter(evidence.documents).conflicts().map(conflict => ({ ...conflict, review: reviews.get(conflict.id) ?? "open" })) });
});
matterRoutes.put("/:id/conflicts/:key", requireCounsel, zValidator("json", z.object({ state: z.enum(["confirmed", "dismissed", "open"]) }).strict()), async c => {
  const key = c.req.param("key");
  if (!/^[a-f0-9]{64}$/.test(key) || !await reviewConflict(c.get("tenantId"), c.req.param("id"), key, c.get("userId"), c.req.valid("json").state)) return c.json({ error: "Conflict not found" }, 404);
  return c.body(null, 204);
});
