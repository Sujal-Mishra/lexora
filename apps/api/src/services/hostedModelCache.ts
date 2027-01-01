import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { get, head } from "@vercel/blob";
import { E5_QUANTIZED_SHA256, E5_TOKENIZER_SHA256 } from "./embeddingService.js";

export const HOSTED_E5_FILES = Object.freeze([
  Object.freeze({ name: "model-uint8.onnx", size: 118_330_479, sha256: E5_QUANTIZED_SHA256 }),
  Object.freeze({ name: "tokenizer.json", size: 17_082_730, sha256: E5_TOKENIZER_SHA256 }),
]);
export const HOSTED_MODEL_TIMEOUT_MS = 45_000;
type Asset = typeof HOSTED_E5_FILES[number];
type Provider = { head: typeof head; get: typeof get };
type Scope = { token: string; store: string; marker: string };

const keyOf = (file: Asset) => `lexora-search-model/${file.sha256}/${file.name}`;

function scopeFrom(env: NodeJS.ProcessEnv): Scope {
  if (env.LEXORA_HOSTED_MODEL_CACHE !== "1") throw Error("Hosted model cache is not explicitly enabled.");
  const token = env.BLOB_READ_WRITE_TOKEN?.trim() ?? "";
  const store = /^vercel_blob_rw_([a-zA-Z0-9]+)_/.exec(token)?.[1]?.toLowerCase();
  const marker = env.LEXORA_BLOB_PRIVATE_MARKER ?? "";
  if (!store || !/^lexora-private-check\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.txt$/.test(marker))
    throw Error("Hosted model private-store configuration is invalid.");
  return { token, store, marker };
}

function matches(scope: Scope, pathname: string, meta: { pathname: string; url: string }) {
  try {
    const url = new URL(meta.url);
    return meta.pathname === pathname && url.protocol === "https:" && !url.username && !url.password &&
      !url.port && !url.search && !url.hash && url.hostname === scope.store + ".private.blob.vercel-storage.com" &&
      url.pathname === "/" + pathname;
  } catch { return false; }
}

async function checkMarker(scope: Scope, provider: Provider, signal: AbortSignal) {
  const meta = await provider.head(scope.marker, { token: scope.token, abortSignal: signal });
  if (!matches(scope, scope.marker, meta) || meta.contentType !== "text/plain" ||
      !Number.isSafeInteger(meta.size) || meta.size < 1 || meta.size > 256)
    throw Error("Hosted model private-store marker verification failed.");
}

/** Stream through a strict size/digest guard into the chosen sink. Never accumulate
 * the model in memory or accept an alternate key, URL, size, or model revision. */
async function consume(scope: Scope, file: Asset, provider: Provider, signal: AbortSignal, sink: () => Writable) {
  const key = keyOf(file);
  // On Vercel Blob compressed transfers may omit Content-Length; the SDK
  // reports size=0 in that case. Require exact immutable HEAD metadata and
  // matching GET etag/path, then enforce the decoded stream's exact bytes/hash.
  const expected = await provider.head(key, { token: scope.token, abortSignal: signal });
  if (!matches(scope, key, expected) || expected.size !== file.size ||
      expected.contentType !== "application/octet-stream" || !expected.etag)
    throw Error("Pinned hosted model metadata mismatch.");
  const result = await provider.get(key, { token: scope.token, access: "private", useCache: false, abortSignal: signal });
  if (!result || result.statusCode !== 200 || !result.stream)
    throw Error("Pinned hosted model asset unavailable.");
  const sizeMatches = result.blob.size === file.size ||
    (result.blob.size === 0 && result.headers.get("content-length") === null);
  // Content encoding may weaken the representation etag (W/). The pinned
  // decoded SHA-256, not the etag alone, establishes artifact integrity.
  const etagMatches = !!result.blob.etag && result.blob.etag.replace(/^W\//, "") === expected.etag.replace(/^W\//, "");
  if (!matches(scope, key, result.blob) || !sizeMatches || !etagMatches ||
      result.blob.contentType !== "application/octet-stream") {
    void result.stream.cancel().catch(() => {});
    throw Error("Pinned hosted model metadata mismatch.");
  }
  let size = 0;
  const hash = createHash("sha256");
  const verified = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      if (size > file.size) return done(Error("Pinned hosted model exceeds its byte budget."));
      hash.update(chunk); done(null, chunk);
    },
    flush(done) {
      if (size !== file.size || hash.digest("hex") !== file.sha256)
        return done(Error("Pinned hosted model integrity check failed."));
      done();
    },
  });
  await pipeline(Readable.fromWeb(result.stream as unknown as NodeReadableStream<Uint8Array>), verified, sink(), { signal });
}

export async function verifyHostedModelAssets(env: NodeJS.ProcessEnv = process.env, provider: Provider = { get, head }) {
  const scope = scopeFrom(env);
  const signal = AbortSignal.timeout(HOSTED_MODEL_TIMEOUT_MS);
  await checkMarker(scope, provider, signal);
  for (const file of HOSTED_E5_FILES) {
    await consume(scope, file, provider, signal, () => new Writable({ write(_chunk, _encoding, done) { done(); } }));
  }
}

/** Only files created in this unique mode-0700 OS temp directory are touched.
 * Directory is never shared with another process, tenant, deployment or source tree. */
export async function materializeHostedModel(env: NodeJS.ProcessEnv = process.env, provider: Provider = { get, head }) {
  const scope = scopeFrom(env);
  const signal = AbortSignal.timeout(HOSTED_MODEL_TIMEOUT_MS);
  await checkMarker(scope, provider, signal);
  const directory = await mkdtemp(join(tmpdir(), "lexora-e5-"));
  try {
    for (const file of HOSTED_E5_FILES) {
      const final = join(directory, file.name), part = final + ".part";
      // The destination is a fresh mode-0700 directory; open exclusively, fail
      // closed on partial bytes. Publish only the fully verified regular file.
      await consume(scope, file, provider, signal, () => createWriteStream(part, { flags: "wx", mode: 0o600 }));
      await rename(part, final);
    }
    return { directory, dispose: () => rm(directory, { recursive: true, force: true }) };
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}
