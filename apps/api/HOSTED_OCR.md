# Lexora optional hosted OCR (development)

Default unchanged: local Tesseract 5 with pinned English/Hindi tessdata_best. The optional remote native page engine is an explicit operator selection, never chosen by the browser or a document. No remote fallback is automatic. Do not switch production until the appropriate owner has approved the deployment and data flow.

## Data flow and trust boundaries

1. The signed-in browser reserves an upload, uploads directly to the private Vercel Blob store, and finalizes with its own tenant/session. Finalization verifies the object and atomically writes an immutable original record and a queued PostgreSQL job.
2. A trusted scheduler invokes a separate Node worker, not the browser-facing Vercel API. It claims at most one eligible job in a short transaction using a row lock (SKIP LOCKED), attempts and an expiring lease. The request waits for the one attempt; no infinite polling or after-response task.
3. The worker fetches exact tenant-scoped immutable original bytes using its own approved development Blob credential, checking size, MIME and ETag. An isolated child process performs PDF.js text extraction and local rasterization with native Canvas. Only scanned/short raster pages are re-encoded and sent over TLS to the configured Python recognition service; no filename, original PDF, object URL/key, database credentials, user identity, or Blob token is transmitted. Raster conversion and metadata stripping occur inside the parser process.
4. Python native Tesseract 5.5.4 + checksum-pinned English/Hindi models accepts one bounded page and returns actual text, confidence, coordinates, engine/model metadata. The Node worker validates the response, preserves physical page provenance and constructs extractive summaries/citations without AI claims.
5. The existing Postgres job lease is renewed every 20 seconds while running. Terminal writes are fenced by the live lease token and committed transactionally with page results, summary and document status. Retryable errors use bounded backoff; a crashed worker is reclaimed after its 150-second lease and attempt limit. No raw page text or tokens are logged. Browser watches persisted status.

Remote caps: 6 MiB per raster, 2600px wide, 3600px high, 8 megapixels, 45 seconds maximum per client request and 120 seconds per document extraction including PDF rendering. The provider validates its own limits too. Some large images are resized/re-encoded; quality may differ from local. Long scanned documents may exceed the two-minute extraction budget and eventually fail after retries. Chunked resumable per-page jobs are a future refinement, not implemented. Existing local OCR remains default and unchanged. Only choose remote when the receiving service is trusted to handle these document images; private legal data must not be used on a synthetic test endpoint.

## Worker-only settings

All values below are server-side, never VITE_, never committed:

    LEXORA_OCR_PROVIDER=remote
    LEXORA_OCR_REMOTE_ORIGIN=https://<verified-page-service-origin>/
    LEXORA_OCR_REMOTE_TOKEN=<private bearer credential>
    LEXORA_JOB_CONSUMER_ENABLED=1
    LEXORA_JOB_CONSUMER_TOKEN=<independent random scheduler secret>

The remote origin is fixed, HTTPS-only with no path, query, credentials or redirects. Before enabling, run verifyConfiguredOcrRuntime or test the authenticated /health with pinned engine/model and size agreement. The health readiness field reports the isolate-local model cache; cold cache is not a claim of failed capability. Verify actual synthetic recognition before relying on it. Local worker: npm run worker:dev uses the selected provider and fails preflight when unavailable. The hosted path is src/jobConsumer.ts (emitted dist/jobConsumer.js), unmounted in app.ts, default-closed. POST /jobs/run-one requires the scheduler bearer token and an empty body; returns {"claimed":true} (one attempt ran, not necessarily succeeded) or false (none eligible). A trigger uses no user-controlled job, tenant or path. Simultaneous requests in one isolate return busy; database leases fence other isolates.

## Neon scheduled invocation

The provider's native cron trigger does not send your bearer credential. Its trusted ingress strips outside X-Neon-* headers, then adds X-Neon-Trigger-Invocation-Id for a genuine scheduled delivery, as described in [Neon's trigger protocol](https://neon.com/docs/compute/functions/triggers/overview#confirming-a-request-came-from-neon). This authentication depends on that specific ingress; never expose this route behind a generic host or proxy. Only after a live external-header spoof test proves the trusted boundary and real schedule payload verification:

    LEXORA_NEON_TRIGGER_INGRESS=verified-neon-only
    LEXORA_NEON_SCHEDULE_TRIGGER_ID=trigger-<expected exact UUID>

Create a disabled schedule trigger first, targeting /jobs/neon-schedule on that exact function/branch, set its returned ID, check the active/denied gates, then enable at a conservative cadence with owner approval. This route checks bounded JSON (64 KiB), exact schedule type/ID, matching trusted invocation ID and occurrence age. The receipt (migration 0004) and job claim commit in the same transaction, so a duplicate delivered occurrence cannot claim a second document. A crash after claiming is recovered by a future scheduled occurrence after the lease expires; receipt retention seven days exceeds Neon's documented 72-hour retry lifespan. Expired receipts are pruned in small batches. Do not expose a synthetic test replay outside loopback. A new receipt table migration is required before enabling cron. A separate privileged, bounded cleanup invocation for expired Blob upload reservations is still required for hosted operation; the existing local worker cleanup remains in place.

Existing private Blob is not Neon Object Storage. Neon storage triggers do not watch Vercel Blob; cron or an authenticated external dispatcher are portable. Future finalize-push using Vercel Queues may supplement (not replace) the DB queue and periodic recovery; transactional finalization cannot depend on a successful third-party publish. This is not configured.

## Hosting prerequisites / limits

Neon Functions supports Node.js 24, Python 3.14, 2 GiB per isolate and 15 minutes to first response byte; archive limit 256 MiB compressed/1 GiB extracted. See [runtime limits](https://neon.com/docs/compute/functions/reference/runtime-limits), [Python packaging](https://neon.com/docs/compute/functions/python) and [deployment](https://neon.com/docs/compute/functions/deploy). This architecture is feasible in principle but the whole Node orchestrator has NOT been deployed or independently measured on Neon. Build an isolated Linux ARM64 Node package with emitted JS modules (including separate dist/services/ocrService.js used by fork), direct native @napi-rs/canvas ARM64 binary, PDF.js language/font/wasm assets, and runtime dependencies. Avoid single-file esbuild of the child entrypoint; an index.mjs re-export may be packaged with prebuilt modules and installed ARM64 dependencies using no-bundle. Validate archive contents, exact Node version, child process and native Canvas ABI, memory on realistic synthetic PDFs, remote page calls, and ingress stripping in an isolated free project. Do not copy the development .env, uploads, traineddata/cache or Windows binaries to deployment.

The isolated Python page service does not need Lexora database or Blob credentials. The eventual orchestrator must run in a Neon-supported region on the correct Lexora branch with the approved schema 0001/0002/0003/0004 and exact private store access, using injected branch DATABASE_URL rather than another project's database. Adopt a suitably restricted DB role and small pool for scaling; verify expected project/data bindings before claiming. Keep the OCR token separate and scoped to the intended service. No app live deployment, existing DB migration, or sharing secrets is implied by this local implementation. Check the user's free allowance and avoid paid resources; idle scheduled wakeups can still incur active/waiting compute and database usage.

## Verification

    npm run build
    node --test tests/remote-ocr.contract.test.mjs
    node --test tests/ocr.synthetic.test.mjs
    powershell -File scripts/test-job-receipt-fixture.ps1

These run entirely against mocks/generated files or an ephemeral loopback DB. Existing browser integration runner can exercise actual private development Blob with an authorized synthetic-page OCR endpoint:

    powershell -File scripts/test-blob-browser-fixture.ps1 -ExpectedDevelopmentStoreId <dedicated-dev-store-id> -RemoteOcrOrigin <verified-origin> -RemoteOcrTokenFile <protected-test-secret-path>

The fixture requires an isolated fresh database and the exact expected Blob store ID. It creates then deletes only its own synthetic objects/records, verifies remote OCR health, invokes one bearer-authenticated job and checks durable results, then verifies original PDF bytes remain private/unchanged. Do not set remote mode in shared app .env for this test.


Verified on Windows development fixture: actual private development Blob transfer, persisted queued synthetic bilingual scanned PDF, live isolated Neon Python OCR, authenticated one-job invocation, stored ready state and Hindi text in browser, exact original bytes and anonymous denial, second invocation returned idle. Browser fixture passed in 19.49 s and all generated test objects and the disposable local DB were removed. The full hosted Node worker and real Neon scheduler ingress are still unverified and not deployed.
