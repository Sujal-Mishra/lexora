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
3. Set `LEXORA_RETRIEVAL_ENABLED=1`, `LEXORA_HOSTED_MODEL_CACHE=1`, and the exact private Blob marker/token for **both build and runtime**. The build streams and verifies both pinned artifacts without retaining them in the deployment. A cold search/API or index worker independently verifies and streams the two artifacts once into a new private temporary directory, loads the same pinned CPU model, then reuses that session within the warm process. Model download is bounded by the pinned byte counts and a 45-second deadline; failed starts remove partial files and back off for 30 seconds. No public model URL, model substitution, or silent fallback. With retrieval off, no download occurs. Cold-start Blob traffic and latency need separate hosted measurement before beta.

### Size and limits

`excludeFiles` in `vercel.json` drops native libraries for other systems and the embedded test database. The previous bundled-model trace on macOS estimated about 215 MB for the API and 190 MB for the indexer; the actual provider results were larger. Lexora’s conservative uncompressed release budget is 250 MB.

A real isolated January 2 preview reported 373.06 MB for the API and 354.68 MB for search despite the smaller local estimates, so the estimate alone is not a release gate. The hosted build now explicitly prunes the foreign-platform native binaries from the pinned ONNX Runtime and tokenizer packages before file tracing. The exact Linux x64 glibc CPU binaries, native tokenizer and canvas are retained; the E5 model and tokenizer data are available through the private verified cache. The pruner fails closed if the runtime architecture, pinned versions, selected binaries or foreign layouts differ. It never runs during ordinary local installation/build. CI applies the same pruner before the Linux synthetic release suite. Actual hosted native pruning removed 300,776,748 bytes during the build, but the provider-reported API/search sizes stayed at 373.06/354.68 MB. Do not claim pruning alone reduced the deployed packages. The follow-up moves both model files outside every function bundle, into the verified private cold-start cache described above. The actual provider size and regression results must be rechecked; a local trace is not proof.

Checked locally: contract tests, a disposable PostgreSQL database, the real model, and an in-memory queue with duplicate deliveries. The January 2 baseline hosted preview passed live queue delivery, native OCR, private original integrity, bilingual retrieval, isolation, scheduled recovery and lock retry. This new packaging/cache candidate must independently repeat the hosted package and runtime checks using synthetic files; do not assume the previous candidate proves this one.

## Reproducible isolated hosted proof (not a production rollout)

For a generated test-only deployment, set `LEXORA_ISOLATED_HOSTED_PROOF=1` **on that deployment only**. Vercel must supply its exact `VERCEL_URL` and `VERCEL_ENV=preview`; the browser-origin exception accepts only that exact generated host, with developer protection enabled. The flag fails closed outside Vercel preview. This is application-layer authentication, not a claim of Vercel SSO protection. Confirm SSO/protection status independently; do not change project-wide deployment settings to obtain it.

Before running the following, confirm provider identity and scope separately: an unaliased unique deployment (not `-git-` alias), the exact schema-only Neon endpoint with a single synthetic account and no documents/uploads, the named private non-production Blob store, a separately verified private OCR endpoint, and sufficient included provider quota. Configure the test account ID in the deployment's scoped `LEXORA_DEVELOPER_ACCOUNTS`; public registration stays closed. Do not make the fixture reachable from production or any live alias. The harness refuses unexpected hosts, credentials without exact store identity, and non-synthetic fixture names. The independent provider checks are essential, not replaced by matching strings.

After API build, launch `node scripts/prove-vercel-hosted.mjs` from `apps/api`. Supply only process-local environment values (no checked-in env file, no credential in command history or evidence):

- `LEXORA_RUN_HOSTED_PROOF=1`, `LEXORA_PROOF_MODE=queue` (default), `LEXORA_PROOF_ORIGIN`, `LEXORA_PROOF_EXPECTED_DEPLOYMENT_HOST`.
- `LEXORA_PROOF_DATABASE_URL`: direct isolated schema-only Neon `lexora` connection, TLS required; `LEXORA_PROOF_EXPECTED_DB_HOST` is the independently verified exact direct endpoint.
- `LEXORA_PROOF_TENANT_ID`, `LEXORA_PROOF_USER_ID`, `LEXORA_PROOF_CHAMBER` (must start with `Synthetic hosted proof `), `LEXORA_PROOF_DEVELOPER_NAME` (starts with `synthetic-proof-`), and `LEXORA_PROOF_DEVELOPER_PASSWORD`.
- `LEXORA_PROOF_BLOB_TOKEN`, `LEXORA_PROOF_BLOB_MARKER`, and `LEXORA_PROOF_EXPECTED_STORE_ID` (the token's store ID component, without `store_`).

The first run signs in like the browser, proves public registration and unauthenticated access denied, stages one synthetic bilingual scanned PDF, races two finalize calls, and requires one ready document/postgres job/index plus a genuine provider receipt. It checks remote OCR provenance, Hindi and English field extraction, byte-identical authenticated original, direct private Blob denial, and real hybrid retrieval with source spans reconstructed byte-for-character from page 1. It requires both actual OCR and actual index completion, not a mocked provider.

After the successful run's exact document/Blob cleanup, repeat with `LEXORA_PROOF_MODE=schedule`. This commits a scoped synthetic job without publishing a wake and simulates worker interruption by taking and expiring its lease. Manually run **one** approved static schedule occurrence for the isolated candidate after the harness prints readiness; never activate a global or production schedule for this test. It requires a new provider schedule receipt, a second attempt, rejection of the stale attempt, and the same indexing and private-file checks. This is an expired-lease fault fixture, not proof of forcibly killing a provider process. For actual queue redelivery, independently observe the provider retrying the same transport message ID and the corresponding single deduplicated DB receipt; duplicate HTTP finalize calls alone cannot prove remote redelivery.

Successful runs remove only their exact synthetic Blob keys and document. A failed/timeout run intentionally retains its isolated evidence; inspect and remove only its exact fixture records/keys after any worker is safely terminal. Finally remove the temporary synthetic account and verify the branch returns to its original empty state. Do not delete any shared provider service. Save only aggregate counts, sanitized function/provider logs and artifact sizes; never save credential strings, uploaded bytes, storage URLs or user records. No hosted readiness assertion is earned by running the configuration unit tests alone.
