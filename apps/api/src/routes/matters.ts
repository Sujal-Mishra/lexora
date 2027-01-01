import { Hono, type Context } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { requireCounsel, type AuthVariables } from "../middlewares/auth.js";
import { addMatterDocuments, conflictReviews, createMatter, deleteMatter, getMatter, listMatters, matterEvidence, MatterEvidenceChanged, MatterTooLarge, MAX_MATTER_DOCUMENTS, removeMatterDocument, reviewConflict, updateMatter } from "../db/matters.js";
import { AnalysisUnavailable, runAnalysis } from "../services/analysisRunner.js";
import { withAnalysisDeadline, type AnalysisDeadline } from "../services/analysisDeadline.js";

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

/** One authenticated admission budget covers metadata, worker queue/execution,
 * evidence, conflict-review reads and the final guarded review transaction. */
async function analysed<Part extends "timeline" | "conflicts">(c: Context<{ Variables: AuthVariables }>, part: Part, scope: AnalysisDeadline) {
  const evidence = await matterEvidence(c.get("tenantId"), c.req.param("id")!, scope.signal);
  if (!evidence) return { refused: c.json(missing, 404) };
  const { key, load, ...counts } = evidence;
  return { key, counts, value: await runAnalysis(key, load, part, scope) };
}
async function analysisResponse(c: Context<{ Variables: AuthVariables }>, work: (scope: AnalysisDeadline) => Promise<Response>) {
  try { return await withAnalysisDeadline(c.req.raw.signal, work); }
  catch (error) {
    if (error instanceof MatterTooLarge) return c.json({ error: "This matter holds too much text to check at once. Split it into smaller matters." }, 413);
    if (error instanceof MatterEvidenceChanged) return c.json({ error: error.message }, 409);
    if (error instanceof AnalysisUnavailable) {
      c.header("Retry-After", "60");
      // A connection lost during COMMIT cannot prove the written state.
      // The review PUT is idempotent; refresh before attempting again.
      const retry = c.req.method === "PUT" ? ". Refresh the review and try again in a minute." : ". Try again in a minute.";
      return c.json({ error: error.message + retry }, 503);
    }
    throw error;
  }
}
matterRoutes.get("/:id/timeline", c => analysisResponse(c, async scope => {
  const result = await analysed(c, "timeline", scope);
  return result.refused ?? c.json({ ...result.counts, events: result.value });
}));
matterRoutes.get("/:id/conflicts", c => analysisResponse(c, async scope => {
  const result = await analysed(c, "conflicts", scope);
  if (result.refused) return result.refused;
  const reviews = await conflictReviews(c.get("tenantId"), c.req.param("id"), scope.signal);
  return c.json({ ...result.counts, revision: result.key, conflicts: result.value.map(conflict => ({ ...conflict, review: reviews.get(conflict.id) ?? "open" })) });
}));
matterRoutes.put("/:id/conflicts/:key", requireCounsel, zValidator("json", z.object({ state: z.enum(["confirmed", "dismissed", "open"]), revision: z.string().regex(/^[a-f0-9]{64}$/).optional() }).strict()), c => analysisResponse(c, async scope => {
  const key = c.req.param("key");
  const notFound = { error: "Conflict not found" };
  if (!/^[a-f0-9]{64}$/.test(key)) return c.json(notFound, 404);
  const finding = await analysed(c, "conflicts", scope);
  if (finding.refused) return finding.refused;
  const requestedRevision = c.req.valid("json").revision;
  if (requestedRevision && requestedRevision !== finding.key) return c.json({ error: "The matter evidence changed. Refresh and try again." }, 409);
  if (!finding.value.some(conflict => conflict.id === key)) return c.json(notFound, 404);
  const result = await reviewConflict(c.get("tenantId"), c.req.param("id"), key, c.get("userId"), c.req.valid("json").state, finding.key, scope.signal);
  if (result === "missing") return c.json(notFound, 404);
  if (result === "forbidden") return c.json({ error: "Counsel access required" }, 403);
  if (result === "stale") return c.json({ error: "The matter evidence changed. Refresh and try again." }, 409);
  return c.body(null, 204);
}));
