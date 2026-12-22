# Lexora private ingestion architecture (development)

Web and mobile users authenticate against the existing server-side session and
tenant checks. The web fetches GET /api/documents/upload-config to choose its
transport. Uploads accept PDF, PNG, JPEG up to 25 MiB; TIFF and unsupported
types are rejected rather than partially extracted.

## Private Vercel Blob path

1. An authenticated caller reserves an upload with filename, exact byte length
   and supported MIME type. The API picks a UUID and a tenant-qualified staging
   pathname, and verifies the configured credential's store is private.
2. It returns a short-lived (10 minutes), pathname-scoped private Blob client
   token with exact MIME, maximum bytes and no overwrites. The browser uses
   @vercel/blob/client put to transfer bytes directly to staging. No long-lived
   secret or client-supplied object URL enters the API.
3. The browser finalizes using only the authenticated reservation ID. The server
   validates staging owner, path, provider metadata, private hostname, size,
   timestamp, content type, ETag and actual magic bytes. It hashes the bytes,
   promotes to a separate server-only immutable final key without overwrite,
   and reads the final bytes back to verify integrity. A browser token cannot
   write the final key. Retried or concurrent finalization produces one document
   and one queued job, including recovery after an ambiguous provider result.
4. A PostgreSQL transaction writes both metadata and the queued job. Size,
   content type and provider ETag are retained. The tenant-authorized original
   stream verifies metadata, failing closed on alteration. The public API never
   exposes storage credentials, keys, provider URLs or ETags.
5. A separate long-running Node worker atomically claims jobs using SELECT FOR
   UPDATE SKIP LOCKED. A renewable 150-second lease, heartbeat every 20 seconds,
   and UUID fencing token prevent stale completion writes. Bounded retries and
   terminal failure persist. A Vercel request does not execute extraction.
6. The worker reads private original bytes, checks metadata and signature,
   and runs isolated PDF.js/native Tesseract 5 English+Hindi extraction. The UI polls durable
   progress. Saved originals and queued jobs survive the API/worker restarting.
7. Staging tokens expire after 10 minutes, staging storage has two-day TTL, and
   unfinalized reservations expire after 24h. Cleanup under a row lock can remove
   expired staging and unfinalized orphan final copies, never finalized
   originals. Client tokens are not stored in the DB.

Ownership is enforced by composite tenant foreign keys and scoped application
queries. The storage adapter isolates provider details; local disk is for
loopback-only development, disabled on Vercel. S3-compatible storage is a
possible future adapter; client-only storage would be a different feature
without remote processing, cross-device recovery or collaborative originals.

## Operational prerequisites and limits

- Use a dedicated private Blob store under the Lexora project. The existing
  lexora-dev-private store is connected to Development only. Never use these
  testing credentials for client legal records or another application's store.
- For the API/worker, configure LEXORA_STORAGE_MODE=blob,
  BLOB_READ_WRITE_TOKEN, and LEXORA_BLOB_PRIVATE_MARKER in ignored server-only
  environment. The latter points to an innocuous existing private object
  lexora-private-check/<UUID>.txt. API verifies HEAD and the private Blob
  hostname before issuing upload tokens. No VITE_ credential variables.
- The app caps 25 MiB/file; 5 pending/user; 6 new reservations/day/user;
  8/day/tenant; 15/day globally; 200 MiB logical/tenant and 400 MiB global.
  The latter is designed to bound simultaneous staging/final copies to 800 MiB.
  Account-level limits and other stores' transfer/storage/operations are
  separate. This is not a billing/availability guarantee.
- Apply 0001_document_ingestion and 0002_original_integrity first to an approved
  isolated database branch using a direct database URL. No runtime automatic
  migration. Back up/approve any shared or live schema change separately.
- Start and supervise the separate long-running worker with npm run worker:start
  after build. Worker hosting is not provisioned. OCR is not claimed complete
  just because the original is saved. A stopped worker leaves durable queued
  jobs for later processing.
- The stable deployed preview keeps upload disabled. The new private Blob
  implementation is not deployed there. Serverless request-size restrictions
  are addressed by browser direct transfer; a production original streaming
  path should be rechecked against provider function limits before launch.

## Testing and repeatable local browser fixture

The real-Blob browser test requires the approved dedicated store credentials in
ignored apps/api/.env, Node/npm, Docker with cached pgvector/pgvector:pg16,
the local web/API dependencies, and Chrome. From the repo root run:

    powershell -NoProfile -ExecutionPolicy Bypass -File apps/api/scripts/test-blob-browser-fixture.ps1 -ExpectedDevelopmentStoreId <store token ID without store_ prefix>

The runner provisions an empty disposable local PostgreSQL database, applies
migrations, creates a fresh synthetic developer, and installs pinned Playwright
in temporary tooling only. It opens a fresh isolated Chrome browser against
ephemeral loopback-only web/API servers; tests developer login, real direct Blob
transfer of a generated scanned bilingual PDF, queued document creation, real native OCR, ready UI, original viewer and
byte equality, denied anonymous provider access, and logout. No real participant
credentials/documents, existing tenant or shared Neon DB is used. It deletes
the exact synthetic Blob objects, fixture database and tooling and shuts down
temporary servers; the printed URL is only accessible during that test. The native worker runs by default and the UI reaches ready; use -StorageOnly to pause it.

The tests/ingestion.integration.test.mjs suite separately checks real private
provider metadata validation, concurrent/idempotent finalization, tenant
original authorization, quota, cleanup and queue lease fencing. It needs the
same explicit local fixture/expected dedicated store guards. The older
scripts/test-ingestion-fixture.ps1 exercises Phase 1, developer auth and tenant
persistence in disposable local PostgreSQL without private Blob calls.

Independent generated PDF/image OCR tests: npm run test:ocr. Shared Neon
migrations, sustained worker hosting and any production deployment remain
separate approved tasks.

Native runtime setup, pinned model hashes and platform requirements: NATIVE_OCR.md.
