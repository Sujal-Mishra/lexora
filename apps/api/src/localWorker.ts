import "dotenv/config";
import { setTimeout as pause } from "node:timers/promises";
import { runOneDocumentJob } from "./worker.js";
import { closeDatabase } from "./db/index.js";
import { runOneRetrievalIndex } from "./services/retrievalIndex.js";
import { getLocalRetrievalEmbedder, disposeLocalRetrievalEmbedder } from "./services/retrievalEmbeddingRuntime.js";
import { verifyConfiguredOcrRuntime } from "./services/remoteOcr.js";

/**
 * Local development only: one process that extracts text, then indexes it for search.
 * Hosted deployments keep the separate, supervised one-job workers.
 */
if (process.env.VERCEL) throw new Error("The local worker must not run on Vercel");
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { stopping = true; });

try { console.info("OCR ready: " + await verifyConfiguredOcrRuntime()); }
catch { console.warn("OCR is not configured: scanned pages and photos will fail. PDFs with selectable text still work."); }
const embedder = await getLocalRetrievalEmbedder().catch(() => undefined);
console.info(embedder ? "Search model ready" : "Search model is not configured: documents will not be indexed.");

console.info("Lexora local worker started");
async function loop(work: () => Promise<boolean>) {
  while (!stopping) {
    let worked = false;
    try { worked = await work(); }
    catch { console.warn("Lexora local worker temporarily unavailable"); await pause(3_000); }
    if (!worked && !stopping) await pause(1_500);
  }
}
// Two readers and one indexer, so a long scan does not hold up every other document.
const index = async () => {
  if (!embedder) return false;
  const state = await runOneRetrievalIndex(embedder, 600_000);
  if (state !== "idle") console.info("Search index: " + state);
  return state !== "idle";
};
await Promise.all([loop(() => runOneDocumentJob()), loop(() => runOneDocumentJob()), loop(index)]);
await disposeLocalRetrievalEmbedder();
await closeDatabase();
