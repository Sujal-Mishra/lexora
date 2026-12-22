# Native OCR runtime for Lexora MVP

Lexora uses native Tesseract 5 and exact official tessdata_best English + Hindi
for raster OCR. PDF.js still reads substantial text layers directly. Scanned
PDFs rasterize only required pages in the isolated PDF child; the parent OCR
coordinator sends each bounded raster through native Tesseract stdin/stdout.
There is no hosted OCR service, model CDN request during processing, generative
summary, or automatic legal verification.

## Exact versions and model provenance

- Verified Windows development binary: official Tesseract 5.5.6.20261219,
  Leptonica 1.87.0, from the publisher's GitHub release. Installed only in
  ignored apps/api/.ocr-runtime by extracting the release installer; no system
  installation, registry or PATH modification.
- Runtime requires native executable major 5, version 5.5.4 or later.
- Benchmark used tesserocr 2.13.0 binding with Tesseract 5.5.4 and Leptonica
  1.87.0 on a different cloud CPU. MVP uses the CLI, not the binding, so
  local timings / benchmark numbers are not interchangeable.
- Official tessdata_best commit e12c65a915945e4c28e237a9b52bc4a8f39a0cec.
  eng.traineddata: 15400601 bytes, SHA256
  8280aed0782fe27257a68ea10fe7ef324ca0f8d85bd2fd145d1c2b560bcb66ba.
  hin.traineddata: 11895564 bytes, SHA256
  bd2e65a2184af08a167b0be2439e91fa5edbc4394399ca2f692b843ae26e78d6.
- Sources: https://github.com/tesseract-ocr/tesseract/releases/tag/5.5.6
  and https://github.com/tesseract-ocr/tessdata_best/tree/e12c65a915945e4c28e237a9b52bc4a8f39a0cec.
- Fixed engine flags: eng+hin; OEM 1 (LSTM only); PSM 3 (automatic layout);
  OMP thread limit 4. No language guessing using a ground-truth label. The
  native CLI launches per raster page, no persistent classifier state.

## Windows local development

From repository root:

    powershell -NoProfile -ExecutionPolicy Bypass -File apps/api/scripts/setup-ocr-runtime.ps1
    npm --prefix apps/api run ocr:check

The script downloads only verified publisher artifacts, extracts native
executable/DLLs locally without executing either installer, and verifies
both exact language model hashes. It does not modify the machine environment.
Ignored .ocr-runtime is for local development; do not commit its binaries,
models or downloads. Runtime overrides are optional; default paths are
apps/api/.ocr-runtime/tesseract/tesseract.exe and
apps/api/.ocr-runtime/tessdata_best.

## Linux / worker deployment

Use Node 22 and a same-architecture native Tesseract >=5.5.4 <6. On a Linux
worker image, install a distribution package only if it meets the version
check; otherwise compile the official 5.5.6 tag with the target architecture's
C/C++ tooling, Leptonica and image codecs as described in the official
https://tesseract-ocr.github.io/tessdoc/Compiling.html guide. Configure
CMake with Release build, install prefix /usr/local, and build/install in a
separate builder stage; include the resulting executable and linked shared
libraries on the worker. Linux ARM64 requires an ARM64 Tesseract, Leptonica,
Node and @napi-rs/canvas installation, not the Windows executable or x64
libraries. Do not provision or deploy a worker host until separately approved.

    bash apps/api/scripts/setup-ocr-models.sh
    export OCR_TESSERACT_BIN=/usr/local/bin/tesseract
    export OCR_TESSDATA_DIR=/absolute/path/to/apps/api/.ocr-runtime/tessdata_best
    npm --prefix apps/api run ocr:check
    npm --prefix apps/api run build
    npm --prefix apps/api run worker:start

If using /usr/bin/tesseract, the executable override may be omitted. Store
the language weights in a trusted read-only deployment artifact/directory;
no client-provided paths or model content. Native executable and model files
must exist before serving jobs. The check and worker startup verify the
exact models, hashes and executable version before claiming any job. A
direct digital PDF extraction does not need the raster engine.

Deploy worker separately from the web/API request plane. Provision a durable
approved development PostgreSQL branch/schema (0001 and 0002 migrations),
private Blob configuration and worker credentials first. The stable public
preview remains upload-disabled until an approved migration and deployment.
A future request-triggered native worker (e.g. an approved Neon Functions
environment) requires a compatible Linux ARM64 package, sufficient per-job
memory/time, durable claim/retry/fencing and an approved wake mechanism.
No such host is provisioned or its performance measured by these tests.

## Limits, safety and confidence

- Original upload max 25 MiB; 60 PDF pages; raster dimensions 8000 px per
  side / 12 million pixels; output text per-page 250,000 and per-doc 1 million
  characters. Raster IPC also undergoes the original byte/magic/dimension checks.
- Native page timeout 45s; whole document limit 120s; up to 2 concurrent
  documents per process. Bounded stdout 8 MiB, diagnostics 64 KiB.
- Native CLI receives bytes on stdin and emits UTF-8 TSV. Executable and
  fixed argv come from server configuration, no shell, no filename/path or
  user prompt, no application secrets inherited, no temporary document file.
  Parent coordinator can abort direct native process if PDF child dies,
  and waits for native close before returning concurrency slot. Worker
  does not guess when invalid/corrupt/missing/oversized input arises.
- Per-page OCR confidence = arithmetic mean of actual valid recognized
  word scores, or null if none available. Digital text-layer pages have
  confidence null. Legacy OCR concordance is only a page-level summary
  when all nonblank pages are raster OCR; mixed/native-layer documents
  show N/A. It is not verified legal accuracy. Original review is essential,
  especially for handwriting, degraded scans and critical case/date/party values.
- Native process/worker failures are explicit retryable engine errors;
  unsupported/corrupt/empty/oversized inputs are permanent failures;
  no text/score/brief is invented.

## Tests

    npm --prefix apps/api run test:ocr
    npm --prefix apps/api run ocr:check

OCR tests use only generated English, Hindi and mixed court-style images,
digital/scanned/mixed PDFs, corrupt/unsupported/encrypted/blank/oversized
fixtures, confidence parser, actual native timeout/cancel/output limits and
missing binary/models. Windows uses Nirmala font already installed; Linux
can install Noto Sans Devanagari or configure OCR_TEST_DEVANAGARI_FONT for tests.

See INGESTION_ARCHITECTURE.md for the one-command private Blob browser fixture.
Its default mode runs the actual scoped durable queue worker against generated
scanned bilingual PDF and verifies ready UI, stored extraction/summary/job,
critical synthetic fields, exact original download and denied anonymous access.
Together with the unit suite this verifies the local MVP, not hosted deployment.

