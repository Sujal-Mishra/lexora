/**
 * Offline CPU embeddings for pinned intfloat/multilingual-e5-small.
 * No network resolution, API key, model downloads or automatic fallback.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { TokenCounter } from "./legalChunker.js";

export const E5_MODEL_ID = "intfloat/multilingual-e5-small";
export const E5_REVISION = "614241f622f53c4eeff9890bdc4f31cfecc418b3";
export const E5_DIMENSIONS = 384;
export const E5_MAX_TOKENS = 384;
export const E5_FP32_SHA256 = "ca456c06b3a9505ddfd9131408916dd79290368331e7d76bb621f1cba6bc8665";
export const E5_TOKENIZER_SHA256 = "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39";
// The approved converted graph digest is pinned after reproducible provisioning.
export const E5_QUANTIZED_SHA256 = "c9391bd927dbf1aadedde96db8ad660034be110d04de4eb4ee6ec323d5dab618";
const E5_QUANTIZATION = "onnxruntime-1.31.1-dynamic-u8u8-per-channel";
const POLICY = "e5-passage-query-prefix-mask-mean-l2-v1";
const TOKENIZER_VERSION = "tokenizers-1.0.0";
const COUNTER_ID = E5_MODEL_ID + "@" + E5_REVISION + "/" + TOKENIZER_VERSION +
  "/passage-prefix-specials/no-truncation/" + E5_TOKENIZER_SHA256;

export interface E5EmbeddingOptions {
  /** Trusted server-controlled, absolute directory; never sourced from a document or request. */
  assetsDir: string;
  /** FP32 is an explicit benchmark control, never an implicit production fallback. */
  variant?: "int8" | "fp32";
  threads?: number;
  batchSize?: number;
}
export interface E5Metadata {
  readonly modelId: string;
  readonly revision: string;
  readonly quantization: string;
  readonly modelArtifactSha256: string;
  readonly tokenizerSha256: string;
  readonly policy: string;
  readonly dimensions: number;
  readonly maxTokens: number;
  readonly counterId: string;
  /** Include this exact identity in storage/query compatibility checks. */
  readonly embeddingSpace: string;
}

export interface E5Embedder extends E5Metadata {
  readonly metadata: E5Metadata;
  readonly tokenCounter: TokenCounter;
  countQueryTokens(text: string): number;
  embedDocuments(texts: readonly string[]): Promise<number[][]>;
  embedQueries(texts: readonly string[]): Promise<number[][]>;
  dispose(): Promise<void>;
}

type Role = "passage" | "query";
type Encoded = { ids: Uint32Array; typeIds: Uint32Array; attentionMask: Uint32Array };
const MAX_TEXT_UNITS = 1_000_000; // permits precise counting during chunking, never an inference length
const MAX_BATCH_REQUEST = 128;
const PAD_ID = 1;
const BOS_ID = 0;
const EOS_ID = 2;
// Fixed and explicit: the exporter must be a single verified graph, not external data.
const GRAPH_NAMES = new Set(["input_ids", "attention_mask", "token_type_ids"]);
const OUTPUT_NAME = "last_hidden_state";

function integer(value: number, name: string, min: number, max: number) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw new RangeError(name + " out of range.");
  return value;
}

/** Error contains the observed count, but never private passage text. */
export class E5TokenLimitError extends Error {
  constructor(readonly observedTokens: number) {
    super("E5 input exceeds the " + E5_MAX_TOKENS + "-token budget (observed " + observedTokens + ").");
    this.name = "E5TokenLimitError";
  }
}

async function verifyFile(path: string, expected: string): Promise<void> {
  if (!/^[0-9a-f]{64}$/u.test(expected)) throw new Error("E5 asset digest is not pinned.");
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("E5 asset is not a regular local file.");
  const h = createHash("sha256");
  for await (const data of createReadStream(path)) h.update(data);
  if (h.digest("hex") !== expected) throw new Error("E5 asset integrity check failed.");
}

function validateText(text: string, allowBlank: boolean): void {
  if (typeof text !== "string" || text.length > MAX_TEXT_UNITS || (!allowBlank && !text.trim()))
    throw new TypeError("E5 input must be bounded, nonempty text.");
}

/** Mean pool using the true attention mask; then L2 normalize each row.
 * Float32 hidden states come from the ONNX graph. JS accumulation is float64.
 */
export function poolE5Masked(hidden: Float32Array, dims: readonly number[], mask: BigInt64Array): number[][] {
  if (dims.length !== 3 || dims[2] !== E5_DIMENSIONS || dims[0] <= 0 || dims[1] <= 0 ||
      hidden.length !== dims[0] * dims[1] * E5_DIMENSIONS || mask.length !== dims[0] * dims[1])
    throw new Error("Unexpected E5 output tensor.");
  const [batch, sequence] = dims;
  const vectors: number[][] = [];
  for (let b = 0; b < batch; b++) {
    const result = new Array<number>(E5_DIMENSIONS).fill(0);
    let tokens = 0;
    for (let t = 0; t < sequence; t++) {
      const included = mask[b * sequence + t];
      if (included === 0n) continue;
      if (included !== 1n) throw new Error("Invalid E5 attention mask.");
      tokens++;
      const offset = (b * sequence + t) * E5_DIMENSIONS;
      for (let d = 0; d < E5_DIMENSIONS; d++) {
        const value = hidden[offset + d];
        if (!Number.isFinite(value)) throw new Error("Non-finite E5 hidden state.");
        result[d] += value;
      }
    }
    if (!tokens) throw new Error("Empty E5 attention mask.");
    let sumSquares = 0;
    for (let d = 0; d < E5_DIMENSIONS; d++) {
      result[d] /= tokens;
      sumSquares += result[d] * result[d];
    }
    const norm = Math.sqrt(sumSquares);
    if (!Number.isFinite(norm) || norm <= 0) throw new Error("Invalid E5 vector norm.");
    vectors.push(result.map((v) => v / norm));
  }
  return vectors;
}

export async function createE5Embedder(options: E5EmbeddingOptions): Promise<E5Embedder> {
  if (!options || typeof options.assetsDir !== "string" || !isAbsolute(options.assetsDir))
    throw new TypeError("E5 requires an absolute trusted local assets directory.");
  const variant = options.variant ?? "int8";
  if (variant !== "int8" && variant !== "fp32") throw new TypeError("Invalid E5 graph variant.");
  const threads = integer(options.threads ?? 2, "E5 CPU threads", 1, 8);
  const batchSize = integer(options.batchSize ?? 8, "E5 inference batch size", 1, 16);
  const modelSha = variant === "int8" ? E5_QUANTIZED_SHA256 : E5_FP32_SHA256;
  const quantization = variant === "int8" ? E5_QUANTIZATION : "publisher-fp32";
  const modelPath = join(options.assetsDir, variant === "int8" ? "model-uint8.onnx" : "model-fp32.onnx");
  const tokenizerPath = join(options.assetsDir, "tokenizer.json");
  await Promise.all([verifyFile(modelPath, modelSha), verifyFile(tokenizerPath, E5_TOKENIZER_SHA256)]);
  // Native modules are loaded only by this explicitly started runtime, not by
  // importing the API's type contract or a route on a deployment without E5.
  const [nativeTokenizer, ort] = await Promise.all([
    import("tokenizers"), import("onnxruntime-node"),
  ]);
  nativeTokenizer.setMaxThreads(1);
  const tokenizerJson = await readFile(tokenizerPath, "utf8");
  if (createHash("sha256").update(tokenizerJson, "utf8").digest("hex") !== E5_TOKENIZER_SHA256)
    throw new Error("E5 tokenizer integrity check failed.");
  const tokenizer = nativeTokenizer.Tokenizer.fromJson(tokenizerJson);

  const encode = (role: Role, text: string, allowBlank = false): Encoded => {
    validateText(text, allowBlank);
    const encoding = tokenizer.encode(role + ": " + text, {
      addSpecialTokens: true, padding: false, truncation: false,
    });
    const ids = encoding.ids;
    const typeIds = encoding.typeIds;
    const attentionMask = encoding.attentionMask;
    if (!ids.length || ids.length !== typeIds.length || ids.length !== attentionMask.length ||
      ids[0] !== BOS_ID || ids[ids.length - 1] !== EOS_ID ||
      attentionMask.some((m) => m !== 1))
      throw new Error("Unexpected E5 tokenizer framing.");
    return { ids, typeIds, attentionMask };
  };

  const tokenCounter: TokenCounter = Object.freeze({
    id: COUNTER_ID,
    // Blank/partial Unicode source ranges are valid chunker probes. The real
    // tokenizer counts the passage prefix and BOS/EOS even with no body text.
    count: (text: string) => encode("passage", text, true).ids.length,
  });
  const metadata: E5Metadata = Object.freeze({
    modelId: E5_MODEL_ID, revision: E5_REVISION, quantization,
    modelArtifactSha256: modelSha, tokenizerSha256: E5_TOKENIZER_SHA256,
    policy: POLICY, dimensions: E5_DIMENSIONS, maxTokens: E5_MAX_TOKENS,
    counterId: COUNTER_ID,
    embeddingSpace: E5_MODEL_ID + "@" + E5_REVISION + "/" + quantization + "/" + modelSha + "/" + POLICY,
  });
  const session = await ort.InferenceSession.create(modelPath, {
    executionProviders: ["cpu"],
    executionMode: "sequential",
    intraOpNumThreads: threads,
    interOpNumThreads: 1,
    graphOptimizationLevel: "all",
    enableCpuMemArena: true,
  });
  if (!session.inputNames.includes("input_ids") || !session.inputNames.includes("attention_mask") ||
      session.inputNames.some((name) => !GRAPH_NAMES.has(name)) || !session.outputNames.includes(OUTPUT_NAME)) {
    await session.release();
    throw new Error("Unexpected E5 ONNX graph contract.");
  }

  let accepting = true;
  let tail: Promise<unknown> = Promise.resolve();
  // Single searches retain at most one token-limited input each. Keep bulk
  // requests separately bounded and run both through the same serial session.
  const queued = { query: 0, bulk: 0 };
  function schedule<T>(kind: "query" | "bulk", fn: () => Promise<T>): Promise<T> {
    if (!accepting) return Promise.reject(new Error("E5 runtime is closed."));
    if (queued[kind] >= (kind === "query" ? 64 : 4)) return Promise.reject(new Error("E5 runtime is busy."));
    queued[kind]++;
    const work = tail.then(fn);
    tail = work.then(() => undefined, () => undefined).finally(() => { queued[kind]--; });
    return work;
  }

  async function embed(role: Role, texts: readonly string[]): Promise<number[][]> {
    if (!Array.isArray(texts) || texts.length > MAX_BATCH_REQUEST)
      throw new RangeError("E5 request exceeds the batch input limit.");
    // Validate and tokenize every input before performing any graph inference.
    const encoded = texts.map((text) => {
      const value = encode(role, text);
      if (value.ids.length > E5_MAX_TOKENS) throw new E5TokenLimitError(value.ids.length);
      return value;
    });
    return schedule(role === "query" && encoded.length === 1 ? "query" : "bulk", async () => {
      const vectors: number[][] = [];
      for (let start = 0; start < encoded.length; start += batchSize) {
        const batch = encoded.slice(start, start + batchSize);
        const width = Math.max(...batch.map((value) => value.ids.length));
        const ids = new BigInt64Array(batch.length * width).fill(BigInt(PAD_ID));
        const attention = new BigInt64Array(batch.length * width);
        const types = new BigInt64Array(batch.length * width);
        for (let b = 0; b < batch.length; b++) {
          const item = batch[b];
          for (let t = 0; t < item.ids.length; t++) {
            const i = b * width + t;
            ids[i] = BigInt(item.ids[t]);
            attention[i] = BigInt(item.attentionMask[t]);
            types[i] = BigInt(item.typeIds[t]);
          }
        }
        const shape = [batch.length, width];
        const feeds: Record<string, import("onnxruntime-node").Tensor> = {
          input_ids: new ort.Tensor("int64", ids, shape),
          attention_mask: new ort.Tensor("int64", attention, shape),
        };
        if (session.inputNames.includes("token_type_ids")) feeds.token_type_ids = new ort.Tensor("int64", types, shape);
        const outputs = await session.run(feeds, [OUTPUT_NAME]);
        const hidden = outputs[OUTPUT_NAME];
        if (!hidden || hidden.type !== "float32" || !(hidden.data instanceof Float32Array) ||
            hidden.dims[0] !== batch.length || hidden.dims[1] !== width)
          throw new Error("Unexpected E5 hidden state.");
        vectors.push(...poolE5Masked(hidden.data, hidden.dims, attention));
      }
      return vectors;
    });
  }

  let disposal: Promise<void> | undefined;
  return Object.freeze({
    ...metadata, metadata, tokenCounter,
    countQueryTokens: (text: string) => encode("query", text).ids.length,
    embedDocuments: (texts: readonly string[]) => embed("passage", texts),
    embedQueries: (texts: readonly string[]) => embed("query", texts),
    dispose() {
      accepting = false;
      disposal ??= tail.then(() => session.release());
      return disposal;
    },
  });
}
