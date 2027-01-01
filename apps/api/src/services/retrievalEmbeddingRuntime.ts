import { createE5Embedder, type E5Embedder, type E5EmbeddingOptions } from "./embeddingService.js";
import { materializeHostedModel } from "./hostedModelCache.js";

const FAILURE_COOLDOWN_MS = 30_000;
type Runtime = { embedder: E5Embedder; removeAssets?: () => Promise<void> };
type Options = {
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  materialize?: typeof materializeHostedModel;
  embed?: (options: E5EmbeddingOptions) => Promise<E5Embedder>;
};

/** Server-only constructor. Tests inject dependencies; HTTP never configures
 * an asset path, model, retry timing, or credentials. */
export function createRetrievalRuntime({ env = process.env, now = Date.now,
  materialize = materializeHostedModel, embed = createE5Embedder }: Options = {}) {
  let active: Promise<Runtime>|undefined;
  let disposing: Promise<void>|undefined;
  let retryAfter = 0;

  async function get(): Promise<E5Embedder> {
    if (env.LEXORA_RETRIEVAL_ENABLED !== "1") throw Error("EMBEDDER_UNAVAILABLE");
    if (disposing) await disposing;
    if (!active) {
      if (now() < retryAfter) throw Error("EMBEDDER_UNAVAILABLE");
      // Exactly one model download/session start per warm process, including
      // concurrent authenticated search requests and indexer calls.
      const attempt = (async () => {
        let assets: Awaited<ReturnType<typeof materializeHostedModel>>|undefined;
        try {
          if (env.VERCEL) assets = await materialize(env);
          const directory = assets?.directory ?? env.E5_ASSETS_DIR;
          if (!directory) throw Error("EMBEDDER_UNAVAILABLE");
          const embedder = await embed({ assetsDir: directory, variant: "int8", threads: 2, batchSize: 8 });
          if (assets) console.info("Lexora pinned E5 model initialized from private cache");
          return { embedder, removeAssets: assets?.dispose };
        } catch {
          await assets?.dispose().catch(() => {});
          throw Error("EMBEDDER_UNAVAILABLE");
        }
      })();
      active = attempt;
      void attempt.catch(() => {
        if (active === attempt) { active = undefined; retryAfter = now() + FAILURE_COOLDOWN_MS; }
      });
    }
    return (await active).embedder;
  }

  async function dispose() {
    if (disposing) return disposing;
    const model = active;
    disposing = (async () => {
      if (model) {
        try {
          const runtime = await model;
          try { await runtime.embedder.dispose(); }
          finally { await runtime.removeAssets?.(); }
        } catch { /* No model/session data in logs. */ }
      }
      if (active === model) active = undefined;
      retryAfter = 0;
    })();
    try { await disposing; } finally { disposing = undefined; }
  }

  return { get, dispose };
}
const runtime = createRetrievalRuntime();
export const getLocalRetrievalEmbedder = runtime.get;
export const disposeLocalRetrievalEmbedder = runtime.dispose;
