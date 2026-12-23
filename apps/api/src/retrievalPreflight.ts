import { performance } from "node:perf_hooks";
import { createE5Embedder, E5_DIMENSIONS, E5_MODEL_ID, E5_REVISION, type E5Embedder } from "./services/embeddingService.js";

// Deliberately no dotenv/database imports: this is an offline deployment probe
// against fixed synthetic text, never a tenant or production database.
const samples = ["A court recorded the written notice.", "\u0905\u0926\u093e\u0932\u0924 \u0928\u0947 \u0932\u093f\u0916\u093f\u0924 \u0928\u094b\u091f\u093f\u0938 \u0926\u0930\u094d\u091c \u0915\u093f\u092f\u093e\u0964"];
const started = performance.now();
let model: E5Embedder | undefined;
let phase = "asset/runtime initialization";
const deadline = setTimeout(() => {
  console.error("Retrieval preflight exceeded its time budget.");
  process.exit(1);
}, 90_000);
try {
  if (!process.env.E5_ASSETS_DIR) throw new Error("Missing asset directory");
  model = await createE5Embedder({ assetsDir: process.env.E5_ASSETS_DIR, variant: "int8", threads: 2, batchSize: 8 });
  phase = "synthetic bilingual inference";
  const documents = await model.embedDocuments(samples);
  const queries = await model.embedQueries(samples);
  for (const vectors of [documents, queries]) {
    if (vectors.length !== samples.length || vectors.some(vector =>
      vector.length !== E5_DIMENSIONS || !vector.every(Number.isFinite) ||
      Math.abs(Math.hypot(...vector) - 1) > 1e-6)) throw new Error("Unexpected vector contract");
  }
  if (Math.max(...queries[0].map((value, index) => Math.abs(value - documents[0][index]))) <= 1e-5)
    throw new Error("Role-specific prefixes did not produce distinct vectors");
  phase = "runtime disposal";
  await model.dispose();
  model = undefined;
  console.info(JSON.stringify({
    status: "ready", model: E5_MODEL_ID, revision: E5_REVISION, dimensions: E5_DIMENSIONS,
    samples: samples.length, elapsedMs: Math.round(performance.now() - started),
  }));
} catch {
  console.error("Retrieval preflight failed: " + phase + ".");
  process.exitCode = 1;
} finally {
  if (model) {
    try { await model.dispose(); } catch { process.exitCode = 1; }
  }
  clearTimeout(deadline);
}
