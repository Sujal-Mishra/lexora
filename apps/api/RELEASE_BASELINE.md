# Lexora release checks for #6, #7 and #8

Measured 2026-12-27 on a disposable Linux x64 container on Docker Desktop, 16 logical CPUs available, Node 24.24.0, PostgreSQL 17 with pgvector, Tesseract 5.5.6 and the pinned int8 multilingual E5 CPU model. The API and web builds passed. The release suite passed 63/63 with the real asset flags. This is a local engineering baseline. Hosted approval remains open.

## Worker readiness · #6

The API stores the private original and a durable job. The OCR worker reads text layers or rasterizes scans, then commits page evidence under a live lease. Retrieval indexes become searchable once complete. Provider messages wake workers while PostgreSQL owns the state. A valid OCR wake now checks for outstanding index jobs even when OCR preflight fails. Invalid or disabled deliveries cannot start this check. The OCR error still propagates for provider retry.

The benchmark uploaded an image-only bilingual PDF through authenticated Hono multipart handling, raced duplicate receipts, expired a worker lease, refused its stale completion, verified zero partial extractions, ran native English/Hindi recognition and indexed with pinned E5. Hybrid search recovered both scripts. Redelivery and a second index pass found no extra work. Remote OCR contract tests used a mock provider and the emitted child entry point. Local disk stood in for private Blob.

### Packaging

Uncompressed Linux dependency estimates in bytes, using the same compiled API for both configs. The previous column uses the config at 94789ff. The sandbox model directory contained only the published tokenizer and int8 graph.

| Function | Previous | Revised |
| --- | ---: | ---: |
| API | 222,485,483 | 222,485,483 |
| OCR | 70,332,601 | 42,771,407 |
| Index | 189,130,017 | 189,130,017 |

A second test mounted the local OCR models and FP32 conversion files too. Automatic tracing initially raised the API estimate to 720,051,769 bytes. Explicit exclusions reduced it to 222,486,472 bytes. OCR and index traces were 42,772,396 and 189,131,006 bytes respectively. The hosted worker uses remote OCR, so the local language files remain in the native service.

Explicit native includes keep the Linux runtime and exclude conversion intermediates. The OCR function retains PDF.js legacy code, worker, fonts, maps, WASM and native Skia. The [standard Vercel limit](https://vercel.com/docs/functions/limitations) includes runtime layers. Local traces omit platform overhead and can have parser and optional dependency warnings. They include emitted JS entries because the tracer cannot fully parse the TS wrappers. **Only the actual build can establish final size.** After an isolated preview build with retrieval enabled, run `npm --prefix apps/api run check:functions` at the root. It inspects the three .func directories, enforces a conservative 250,000,000-byte ceiling, checks native files and hashes both model assets. Missing outputs fail.

### Remaining protected preview proof and rollback

Follow [the hosted configuration](HOSTED_OCR_VERCEL.md) with a disposable schema-only DB, private Blob, developer authentication and an unaliased protected preview. Keep hosted ingestion off outside that isolated proof. Check direct worker access is denied, verify the remote engine health and pinned revision, then repeat the synthetic scan through Blob finalization. Record provider delivery, retry and recovery schedule timestamps, job attempts, one extraction per document, ready index counts and a page-linked search result. Confirm original bytes stayed private and unchanged. Retain only redacted counts and timings. No provider credentials, live uploads or production aliases were used here.

For rollback, set LEXORA_HOSTED_INGESTION_READY=0 first. Let leases settle, disable LEXORA_OCR_QUEUE_ENABLED and LEXORA_RETRIEVAL_ENABLED on the preview and restore the last known working build. Preserve pending jobs, indexes and receipts. Recheck gates before resuming. No schema migration is introduced.

## Public judgments · #7

The [public selector](scripts/select-public-precedent.py) verifies the metadata partition and five individually pinned PDF digests. Source credit goes to Pradeep Vanga / Dattam Labs, [Indian Supreme Court Judgments](https://registry.opendata.aws/indian-supreme-court-judgments/), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Lexora extracted selected judicial pages and derived indexes. No endorsement is implied. No source PDF, extracted text or model is distributed in this change.

The evaluator ingested five 2024 Supreme Court of India judgments, 15 body pages and 69 passages into a separate in-memory public database. It replayed each source, required unchanged editions and verified country, court, year, exact normalized neutral citation, PDF URL, digest and page anchors. The authenticated API accepts court, year and citation together. The web preview offers year, citation and three search modes within its single court. Citation-only queries work without E5.

Each case has one direct English query, one paraphrase and one Hindi query in [the evaluator](scripts/evaluate-precedents.mjs). The label is a single expected judgment. We rank distinct cases by first appearance among 25 passages. Missing cases score zero. MRR is mean reciprocal rank. Times cover one sequential warm-store search per query, excluding model startup and ingestion.

| Mode | Top 1 | Top 3 | MRR | p50 ms | p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Lexical | 9/15 | 10/15 | 0.622 | 9.4 | 15.6 |
| Semantic | 13/15 | 14/15 | 0.917 | 24.4 | 40.3 |
| Hybrid | 13/15 | 14/15 | 0.917 | 23.0 | 31.2 |

All five Hindi queries missed in lexical mode. Both vector modes placed the telecom Hindi query fourth. The questions were authored from the reviewed subject labels. The small tax-focused sample cannot establish general legal recall, relevance across courts or authority. Expand in reviewed batches across years, subjects, courts and languages with source permission, edition, sensitivity and withdrawal checks. Add independently labelled questions with multiple relevant cases and no-answer controls before changing ranking defaults.

The separate manifest importer now caps each run at 750 entries and 4 MB of metadata, refuses conflicting duplicates, limits PDFs to 8 MB and 100 pages and disallows redirects. Use a reviewed manifest and a dedicated database. The evaluation never invokes the network importer.

## Isolation and concurrency · #8

Each participant has a synthetic session in a different chamber. Negative controls cover missing and invalid tokens, foreign documents and passage context, foreign search, same-tenant upload ownership, staff writes and matter permissions. The harness creates a fresh loopback PostgreSQL container, applies migrations and uses temporary local originals. It does not accept a service URL.

Before the queue change, 23 of 30 simultaneous hybrid searches returned HTTP 503 in one run. The previous shared admission limit was four. The revised serial session admits up to 64 single-query requests and keeps the four-request limit for bulk work. The suite checks overload refusal and correct returned vectors.

Final repeat, nearest-rank p50 / p95 / p99 in milliseconds.

| Stage | 30 participants | 60 participants |
| --- | ---: | ---: |
| Upload | 91 / 105 / 109 | 90 / 114 / 116 |
| Matter creation | 66 / 75 / 75 | 76 / 86 / 87 |
| Attach document | 65 / 71 / 71 | 106 / 113 / 113 |
| Matter view | 30 / 35 / 52 | 75 / 88 / 88 |
| Upload response to processor start | 2345 / 4144 / 5315 | 4272 / 8024 / 8418 |
| Worker | 248 / 340 / 348 | 245 / 302 / 314 |
| Index | 26 / 39 / 42 | 23 / 33 / 44 |
| Hybrid search | 121 / 176 / 177 | 205 / 321 / 322 |

| Participants | API failures | Wall time | Node CPU | Peak sampled RSS |
| --- | ---: | ---: | ---: | ---: |
| 30 | 0/150 | 5.807 s | 2.885 s | 701 MiB |
| 60 | 0/300 | 9.059 s | 5.330 s | 714 MiB |

Both runs used synchronized Hono request bursts, two worker lanes, one short text-layer PDF per participant and one deliberately retried job per cohort. Matter reads overlap processing. Search follows indexing. Queue time includes matter setup, storage reads and retry backoff. The two worker lanes dominate queue delay. One warm process served both cohorts in order. RSS sampled every 50 ms and CPU cover the parent Node process only. PostgreSQL, OCR child processes, network, browsers, login cost, hosted concurrency and large scans are outside these numbers. Do not extrapolate production capacity.

## Reproduction

Run from the repository root with Docker and Node 24. Use [the pinned E5 setup](../../docs/E5_EMBEDDING.md) and [native model setup](NATIVE_OCR.md). Keep just model-uint8.onnx and tokenizer.json in the mounted model directory. Generate sample.json following [the five-case selector instructions](public-precedent/README.md#run-the-isolated-proof), using the actual access date. Input files stay outside source control.

```sh
npm ci --prefix apps/api --workspaces=false --ignore-scripts --no-audit --no-fund
docker build -f apps/api/scripts/release.Dockerfile -t lexora-release:local .
docker run -d --rm --name lexora-release --network none \
  -v "$PWD/apps/api/.e5-assets:/project/apps/api/.e5-assets:ro" \
  -v "$PWD/apps/api/.ocr-runtime/tessdata_best:/project/apps/api/.ocr-runtime/tessdata_best:ro" \
  -v "$PWD/.ocr-runtime/sample.json:/sample.json:ro" lexora-release:local
docker exec -e LEXORA_TEST_PUBLIC_REAL=1 -e LEXORA_PUBLIC_SAMPLE_MANIFEST=/sample.json lexora-release npm run test:release
docker exec lexora-release node scripts/evaluate-precedents.mjs /sample.json
docker exec lexora-release node scripts/check-functions.mjs --trace
npm --prefix apps/api run benchmark:release -- lexora-release
docker stop lexora-release
```

The host runner launches pgvector/pgvector:pg17 in the test container's network namespace. The DB listens on loopback only. On a compatible native host with the assets configured, omit the container name to run against a new Docker DB on an ephemeral loopback port. The benchmark emits BASELINE JSON lines. To compare a prior config, pass its path inside the container after --trace. The trace uses @vercel/nft 1.3.0 and picomatch 4.0.4. No external service is required during the tests.
