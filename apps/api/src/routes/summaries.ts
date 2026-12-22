import { Hono } from "hono";
import { getDocumentSummary, listDocumentSummaries } from "../db/queries.js";
import type { AuthVariables } from "../middlewares/auth.js";

export const summaryRoutes = new Hono<{ Variables: AuthVariables }>();

function summaryResponse(result: NonNullable<Awaited<ReturnType<typeof getDocumentSummary>>>) {
  const { summary, title } = result;
  let keyTakeaways: string[] = [];
  try {
    const parsed: unknown = JSON.parse(summary.keyTakeaways || "[]");
    if (Array.isArray(parsed)) keyTakeaways = parsed.filter((item): item is string => typeof item === "string");
  } catch {}
  return { ...summary, title, keyTakeaways };
}

summaryRoutes.get("/", async (c) => {
  return c.json((await listDocumentSummaries(c.get("tenantId"))).map(summaryResponse));
});

summaryRoutes.get("/:id", async (c) => {
  const summary = await getDocumentSummary(c.get("tenantId"), c.req.param("id"));
  return summary ? c.json(summaryResponse(summary)) : c.json({ error: "Summary not found" }, 404);
});
