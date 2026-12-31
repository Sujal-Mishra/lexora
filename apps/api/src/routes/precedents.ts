import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import type { AuthVariables } from "../middlewares/auth.js";
import { PublicPrecedentStore } from "../publicPrecedent/store.js";
import { getLocalRetrievalEmbedder } from "../services/retrievalEmbeddingRuntime.js";
import { E5TokenLimitError } from "../services/embeddingService.js";
import type { RetrievalEmbedder } from "../services/retrievalIndex.js";

/**
 * Public judgments for signed-in chambers. The corpus lives in its own database;
 * nothing private is written there and queries are not stored.
 */
export const precedentRoutes = new Hono<{ Variables: AuthVariables }>();

let opening: Promise<PublicPrecedentStore> | undefined;
let embedderOverride: RetrievalEmbedder | undefined;
/** Trusted server/test wiring only; never reachable from HTTP. */
export function configurePrecedents(store: PublicPrecedentStore, embedder?: RetrievalEmbedder) {
  opening = Promise.resolve(store); embedderOverride = embedder;
}
const enabled = () => process.env.LEXORA_PUBLIC_PRECEDENT_ENABLED === "1" && Boolean(opening || process.env.LEXORA_PRECEDENT_DATABASE_URL);
function corpus() {
  opening ??= PublicPrecedentStore.open({ connectionString: process.env.LEXORA_PRECEDENT_DATABASE_URL })
    .catch(error => { opening = undefined; throw error; });
  return opening;
}

const searchBody = z.object({
  court: z.string().trim().min(1).max(300).optional(),
  citation: z.string().trim().min(1).max(300).optional(),
  query: z.string().trim().min(1).max(1000),
  mode: z.enum(["hybrid", "semantic", "lexical"]).default("hybrid"),
  year: z.number().int().min(1900).max(2100).optional(),
  limit: z.number().int().min(1).max(25).default(15),
}).strict();

precedentRoutes.get("/config", async c => {
  if (!enabled()) return c.json({ enabled: false });
  try { return c.json({ enabled: true, ...await (await corpus()).stats() }); }
  catch { return c.json({ enabled: false }); }
});
precedentRoutes.post("/search", bodyLimit({ maxSize: 8192 }), zValidator("json", searchBody), async c => {
  if (!enabled()) return c.json({ error: "Precedent search is not enabled" }, 503);
  const query = c.req.valid("json");
  let embedder = embedderOverride;
  if (query.mode !== "lexical" && !embedder) {
    try { embedder = await getLocalRetrievalEmbedder(); }
    catch { return c.json({ error: "Local semantic model unavailable" }, 503); }
  }
  try { return c.json(await (await corpus()).search({ country: "IN", ...query }, embedder)); }
  catch (error) {
    if (error instanceof E5TokenLimitError) return c.json({ error: "Query is too long" }, 400);
    throw error;
  }
});
