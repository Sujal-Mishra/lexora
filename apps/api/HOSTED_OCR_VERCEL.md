# Vercel orchestration fallback (developer release only)

This alternative hosts the bounded Node orchestration on Vercel. The actual native OCR remains the existing verified private Neon Python page service. Do not enable real uploads until the isolated Vercel provider proof passes, including private queue delivery and the emitted Node child's actual native Canvas/PDF.js behavior. Existing Neon Node worker proof uploads failed due desktop network; no Node worker/schedule was activated there.

## Flow and recovery

- Signed-in, tenant-scoped Blob finalization atomically commits the immutable document and PostgreSQL queued job first. Only afterwards, publish a minimal `{version:1,kind:"wake"}` to `lexora-ocr-wake-v1` with a stable hashed document idempotency key. No document bytes, names, tenant, URLs or credentials are in messages. A failed publish leaves successful durable finalization intact.
- Vercel's private `queue/v2beta` push consumer has maxConcurrency=1 and a 300-second function limit. The existing OCR processor enforces 120 seconds; original download, remote preflight and DB operations retain explicit bounds. An additional branch-bound PostgreSQL direct-session advisory lock serializes active jobs across deployment isolates. The existing job lease/heartbeat fence, attempts, and terminal writes remain authoritative. Receipt+claim commit together; duplicate provider message IDs or schedule execution IDs cannot consume a second job. If the lock/DB/provider fails, the consumer retries without claiming unguarded work.
- After a bounded one-job attempt, a remaining eligible/future durable job receives at most one delayed wake per delivery (5–300 seconds). Retryable DB states and interrupted leases retain their timestamps. The Vercel Schedules static recovery occurrence `lexora-ocr-recovery` sends a private queue wake every 30 minutes, independent of producer publish success; it also performs at most one existing bounded expired-upload cleanup. Recovery scheduled delivery is jittered and not instant; 30-minute cadence + Hobby jitter can delay recovery.
- Provider queue receipts are hashed, body shape strictly validated, one active group, max five provider redeliveries with bounded exponential backoff, message TTL 24h; durable application job state remains after transport expiry. No queue consumer can be invoked from browser/public URL when Vercel applies its private trigger configuration. Raw external queue route must be verified denied on deployed candidate.

Current official Vercel docs: [Queues trigger privacy, retry and concurrency](https://vercel.com/docs/queues/concepts), [SDK](https://vercel.com/docs/queues/sdk), [Schedules configuration](https://vercel.com/docs/schedules/configuration), [Hobby limits](https://vercel.com/docs/schedules/limits), [Hobby Functions 300-second max](https://vercel.com/docs/functions/configuring-functions/duration). Queue/Schedules availability is Beta; test actual account entitlement before enabling. Idle recovery runs incur function and DB usage; keep 30-minute cadence rather than polling or keeping database awake. No plan upgrade.

## Exact deployment variables

Use only the verified existing Lexora project and scoped, server-only settings, preserving developer access and existing environment. For a protected synthetic preview, set DATABASE_URL to the validated schema-only Neon proof branch, never the live branch. Set:

- `LEXORA_PROTECTED_PREVIEW=1`, `LEXORA_AUTH_MODE=developer`, existing authorized developer account configuration.
- `LEXORA_OCR_QUEUE_ENABLED=1`, `LEXORA_OCR_PROVIDER=remote`, `LEXORA_STORAGE_MODE=blob`.
- `LEXORA_WORKER_DB_HOST`: exact *direct* Neon endpoint hostname (without -pooler); driver validates it matches DATABASE_URL host after normalization and the database name is lexora, then uses same-branch direct session lock.
- `LEXORA_OCR_REMOTE_ORIGIN`, `LEXORA_OCR_REMOTE_TOKEN`: verified fixed HTTPS native OCR origin and private bearer. No main DB/Blob credentials pass to the Neon OCR service.
- `BLOB_READ_WRITE_TOKEN`, `LEXORA_BLOB_PRIVATE_MARKER`: exact approved Lexora private dev Blob store.
- `LEXORA_HOSTED_INGESTION_READY=0` by default. Only in the unaliased protected isolated synthetic candidate may the operator opt into 1 to prove actual finalize-to-queue. Live remains 0 until candidate passes and explicit rollout authorization is verified.

Do not add secrets to source or frontend variables. Queue SDK uses Vercel provider credentials/OIDC; no custom queue token or external scheduler HTTP secret. Queue consumer and public API are separate functions. Do not add any route/rewrite exposing private worker or mount it in Hono.

## Build and proof

`npm --prefix apps/api run build` precedes normal web build. The Vercel private queue function has explicit includeFiles for emitted dist OCR child, PDF.js native assets, and Canvas runtime package. The fixed child path is `apps/api/dist/services/ocrService.js` under runtime cwd; it fails closed if unavailable instead of forking bundled HTTP handler. The emitted child receives only sanitized environment. No noexec bypass.

Local checks:
```sh
npm --prefix apps/api run build
apps/api/node_modules/.bin/tsc --noEmit -p api/tsconfig.json
node --test apps/api/tests/vercel-queue.contract.test.mjs
LEXORA_PROTECTED_PREVIEW=1 LEXORA_OCR_QUEUE_ENABLED=1 node --test apps/api/tests/remote-ocr.contract.test.mjs
```
15 tests passed, including mocked publish failure, deduped receipt and delayed recovery, strict source/shape validation, actual child/native rasterization with a mock remote provider. Current official Vercel JSON schema validated. These local tests do not establish hosted account Beta entitlement or actual deployed binary function viability.

Required unaliased synthetic preview: inspect build output private trigger + schedule; verify direct external request to worker route denied; upload a synthetic scanned bilingual page/PDF via authenticated preview using isolated database/store scope; verify finalized queued job, provider queue invocation, actual Neon native result and persisted ready state, original bytes private and unchanged; retry duplicate safely, recover an interrupted lease and observe valid scheduler occurrence. Check the exact branch/host and verify remaining data counts. Do not process real legal documents or enable live upload until verified.

## Search indexing (hosted)

Reading a document queues it in `retrieval_indexes` within the same transaction. After each read, and on every 30-minute recovery wake, the OCR consumer checks that table and wakes a separate private function, `api/search-queue.ts`, through the topic `lexora-index-wake-v1`. Messages carry only `{version:1,kind:"index"}`. A reindex request also wakes it.

- One delivery indexes documents for up to 180 seconds of the 300-second limit, then wakes a new function if any are left. A document that does not finish keeps its completed passages and continues in the next run. Progress does not use up its three attempts. Search never shows a document before it is complete, and passages from a different model or chunker are discarded, not mixed.
- The function runs only when woken. With nothing due it returns before loading the model.

### Setup, once

1. Apply migrations through `0006_matters.sql` to the hosted database (0005 needs the `vector` extension).
2. With `BLOB_READ_WRITE_TOKEN` for the private store set: `npm run build && node dist/hostedSearchModel.js upload /absolute/e5-assets`. This stores about 135 MB. Only the pinned hashes are accepted, and nothing is written to a public store.
3. Set `LEXORA_RETRIEVAL_ENABLED=1` for both build and runtime, beside the variables above. The build then downloads and verifies the model into `apps/api/.e5-assets`, and fails if it is missing or altered. With the flag off, the build skips the model and nothing is indexed.

### Size and limits

`excludeFiles` in `vercel.json` drops native libraries for other systems and the embedded test database. Traced locally on macOS, code plus the 135 MB model is about 215 MB for the API and 190 MB for the indexer; the Linux canvas package may differ slightly. The standard limit is 250 MB.

Checked locally: contract tests, a disposable PostgreSQL database, the real model, and an in-memory queue with duplicate deliveries. **Not** checked: a real Vercel build, its actual size, speed and memory there, the Linux binaries, live queue delivery, or Neon. Prove these on the protected preview with synthetic files first.
