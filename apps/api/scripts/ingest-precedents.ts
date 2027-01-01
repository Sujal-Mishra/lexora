import "dotenv/config";
import { mkdir, stat, readFile } from "node:fs/promises";
import { parseManifest } from "../src/publicPrecedent/manifest.js";
import { ingestReviewedPrecedent, SourceIntegrityError } from "../src/publicPrecedent/reviewedImporter.js";
import path from "node:path";
import { parseArgs } from "node:util";
import { PublicPrecedentStore } from "../src/publicPrecedent/store.js";
import { getLocalRetrievalEmbedder, disposeLocalRetrievalEmbedder } from "../src/services/retrievalEmbeddingRuntime.js";

/** Download and index the judgments in a manifest. Safe to stop and rerun: finished cases are skipped. */
const { values } = parseArgs({ options: { manifest: { type: "string" }, "pdf-dir": { type: "string" } } });
const connectionString = process.env.LEXORA_PRECEDENT_DATABASE_URL;
if (!values.manifest || !values["pdf-dir"] || !connectionString) {
  throw new Error("Usage: LEXORA_PRECEDENT_DATABASE_URL=... precedents:ingest -- --manifest <file> --pdf-dir <dir>");
}
const pdfDir = path.resolve(values["pdf-dir"]);
if ((await stat(values.manifest)).size > 4_000_000) throw Error("Manifest exceeds byte limit");
const entries = parseManifest(JSON.parse(await readFile(values.manifest, "utf8")));
await mkdir(pdfDir, { recursive: true });

const accessedAt = new Date().toISOString().slice(0, 10);
const store = await PublicPrecedentStore.open({ connectionString });
const embedder = await getLocalRetrievalEmbedder();
const counts: Record<string, number> = {};
const started = Date.now();
let next = 0, done = 0;
// Downloads overlap; the model itself runs one batch at a time.
async function lane() {
  for (let entry = entries[next++]; entry; entry = entries[next++]) {
    let status: string;
    try {
      ({ status } = await ingestReviewedPrecedent(entry, pdfDir, store, embedder, accessedAt));
    } catch (error) {
      status = error instanceof SourceIntegrityError ? "integrityRejected" : "skipped";
      console.warn(`${entry.neutralCitation}: ${error instanceof Error ? error.message.slice(0, 160) : "failed"}`);
    }
    counts[status] = (counts[status] ?? 0) + 1;
    if (++done % 20 === 0) console.info(`${done}/${entries.length} in ${Math.round((Date.now() - started) / 1000)}s`);
  }
}
await Promise.all(Array.from({ length: 4 }, lane));
console.info(JSON.stringify({ ...counts, corpus: await store.stats() }));
await store.close();
await disposeLocalRetrievalEmbedder();
if (counts.integrityRejected) process.exitCode = 1;
