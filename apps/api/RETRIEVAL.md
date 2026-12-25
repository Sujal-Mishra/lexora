# Private legal passage retrieval (development)

This feature is separate from the original authenticated document list search. It is off unless the server sets `LEXORA_RETRIEVAL_ENABLED=1`, applies reviewed migration 0005 and configures the local embedder. No public legal corpus is imported, no external inference fallback, and no legal conclusions are generated.

## Source and index lifecycle

* OCR remains unchanged. In its commit, `document_extractions.page_results` writes fire an additive SQL trigger to invalidate the previous generation atomically and enqueue a new per-document durable index row. An identical page result update does not requeue, and pre-existing ready extraction rows are queued by the migration. Soft deletion and extraction deletion cascade the entire generation.
* Tenant, document, generation and parent keys are scoped by composite foreign keys; stale generations cannot persist or appear in current search. An explicit reindex request is idempotent while queued/running/retry.
* A separate worker invokes `runOneRetrievalIndex(embedder)` once per task, never inside OCR or HTTP search. It claims one ready source using PostgreSQL `FOR UPDATE SKIP LOCKED`; 180s fenced lease, three attempts with 30/60-second retry delay, stale running reclaim, and a 120s default cooperative budget; a run that reaches it saves its finished passages and requeues the document without using an attempt. 4000 children/parents, 400000 postings, 8 inputs per embedding batch. External hosting must supervise the process with a hard wall timeout; JavaScript cannot preempt a hung native model call. There is no unbounded continuous poll or unconfigured worker.
* The exact E5 adapter contract is interface `RetrievalEmbedder`: model/revision/quantization/platform-independent embedding-space ID, exact token counter for passage input including framing, documents/queries separate and normalized 384d vectors. The chunker verifies exact half-open UTF-16 source spans and max 384 tokens (target 256); its rough tokenizer is rejected. Indexed model identity is stored, and incompatible vectors are never ranked together. Database vector norm and dimensions are enforced. No fixture adapter is used in production.
* Index writes occur atomically only after rechecking document status, tenant, generation and active lease under locks. No extracted text, query, model input, filename, credentials, or embedding is intentionally logged.

## API

All routes require the existing server-maintained session. The tenant is obtained from the session, not the JSON/query string. Input caps: 8KiB request, 1000-character query, 24 distinct lexical terms, 16 citation identifiers, top 30.

* `POST /api/search/passages`: JSON `{ "query":"धारा १३८(२)", "mode":"lexical"|"hybrid", "documentId"?:uuid, "limit"?:1..30 }`. Lexical baseline is independent of semantic ranking: actual BM25 (k1=1.2, b=0.75), tenant-local corpus statistics with explicit document restriction honored. Exact legal section/article/subsection, common docket and reporter citations form a separate exact channel. Unicode NFKC, Devanagari digits and punctuation normalization apply to the derived index only, never evidence.
* Semantic ranking is exhaustive pgvector cosine distance, limited to exact model embedding-space identity in the current tenant. No approximate search or fake scores. Private hybrid ranking defaults to `dense-first-v1`: typed exact legal identifiers first (more matched identifiers first, then semantic/lexical ranks), ordinary compatible dense passages in cosine rank order, and lexical-only candidates afterwards when space remains. Lexical-only search and unavailable hybrid fallback use `lexical-exact-v1` and preserve the prior exact/BM25 ordering. The legacy reciprocal-rank aggregation (k=60, weights 1/1/2) remains a comparison baseline and the existing `rank.score` is diagnostic only, not the dense-first sort key or a relevance confidence. Explicit `rankingPolicy` states the actual policy used. No equal-score fusion, similarity cutoff, or lexical quota is claimed to be calibrated. Candidates per channel=80; ties are deterministic. The result reports effective/requested mode, actual ranking policy, compatible indexed documents (full model/revision/quantization/token-counter identity) and pending counts. Lexical mode intentionally does not require query inference. A hybrid request without a configured local embedder returns 503; a stale model index is not passed off as hybrid.
* `GET /api/search/passages/:id/context`: returns exact child plus current parent context reconstructed from the persisted OCR pages, with one-based page IDs and half-open UTF-16 offsets. At most 12000 UTF-16 units for parent context; if too large, returns the exact child and marks `completeParent=false`. Foreign/deleted/obsolete IDs return 404. Every returned citation is reconstructed from the current extraction and compared to stored child evidence; mismatches fail closed. OCR evidence still requires human verification against the original scan.
* `POST /api/search/documents/:id/reindex`: counsel/admin only, tenant-scoped, 202 queued; staff 403, foreign/deleted/unavailable 404. Does not expose index data or model input.

The combined branch provides a lazy, singleton, hash-verified local int8 E5 model for hybrid queries; lexical queries never require model initialization. Set the server-controlled absolute E5_ASSETS_DIR only after provisioning pinned assets. There is no default model loading, production deploy, scheduler, remote service or live migration. Run `npm run build && npm run retrieval:index-one` in a separately supervised one-job process with an OS/container 150-second hard timeout. The worker exits after one attempt; an approved scheduler/wake integration must be added separately before production use. A unit fixture adapter only verifies SQL; the optional real model integration is separate.

## Release preflight (offline, no database access)

Before enabling the feature, provision the pinned quantized model and tokenizer from
[the E5 guide](../../docs/E5_EMBEDDING.md) outside the public output directory. Run
`npm run build` then `E5_ASSETS_DIR=/absolute/private/e5-assets npm run retrieval:preflight`
on the target CPU host with an external hard timeout. The probe loads the actual
hash-verified native runtime, runs two fixed synthetic English/Hindi passages and
queries, checks normalized 384-dimensional vectors and distinct query/passage
framing, then releases the model. Missing/corrupt assets or failed inference return
nonzero without logging input, credentials or paths. No database or feature flag
is needed for this probe.

A passing probe does **not** enable search or prove hosted indexing: separately
review migration 0005, verify worker scheduling/lease recovery against a disposable
database, confirm that indexed rows become searchable and verify tenant boundaries
through the web API. Keep the production flag off until both worker and query host
are ready. If semantic inference is temporarily unavailable, the web API returns
503 and the UI can explicitly retry the same query in exact-word mode.

## Test

`npm ci --workspaces=false` then `npm run test:retrieval` runs against an ephemeral PostgreSQL WASM database with real pgvector 0.8.7 and migrations 0000–0005 over the PostgreSQL wire protocol, using only synthetic English/Hindi/case fixtures. It exercises true cosine/BM25, citation normalization, separate tenants, authentication, staff reindex denial, stale index worker, failed embedding retry, soft delete, idempotency, and corrupted evidence rejection. No live DATABASE_URL used. For actual pinned local int8 integration run `LEXORA_TEST_REAL_E5=1 E5_ASSETS_DIR=/absolute/approved/assets npm run test:retrieval`; a missing or corrupt artifact fails rather than silently using the fixture. WASM multiplexes connections rather than testing independent native PostgreSQL backend sessions; production-scale multi-worker lock races, index performance and hosted deployment remain additional evidence requirements.

## Future public precedent corpus

Public historical legal precedents are not tenant documents and must not be inserted into these private tables. Design a separately provenance-governed public corpus and separate collections with country-first jurisdiction → court → bench → year metadata/filter hierarchy, explicit ingest permissions/licensing and authoritative original-source citations. Public lexical corpus IDF and semantic vectors must remain separate from tenant-private corpus and be queried as an explicitly authorized second source, with separate index-generation semantics, country/jurisdiction filtering, and default private-only retrieval. Any cross-collection fusion needs separate scoring, access checks and source labels; no shared tenant identifier or global search over private text. No bulk ingestion or public storage is included now.

## Private search interface (isolated development)

An authenticated GET `/api/search/config` exposes only `{passageSearchEnabled: boolean}`. The existing browser Documents search remains the default and retains its existing contract. When this gate is true, Search also offers a Passages view. Meaning + words explicitly calls hybrid search, Exact words explicitly calls lexical passage search. A compatible-index downgrade is labeled, not represented as semantic retrieval. The document scope selector includes extracted tenant documents; pending counts disclose incomplete indexing. Search input is sent only on submit, not on every keystroke or in a URL; source excerpts are rendered as plain text and the authenticated original links use PDF page anchors. Source coordinates are extraction-text offsets, not geometric PDF bounding boxes. No public corpus, chatbot, legal conclusions, or fabricated citation confidence is introduced.

Browser fixture (disposable PostgreSQL through PGlite, never the configured hosted DB): install Playwright Core 1.66.1 into a separate tooling directory, then set `LEXORA_BROWSER_DRIVER` to its absolute index.mjs path and `LEXORA_CHROME_EXECUTABLE` to the installed Chromium/Chrome executable. From apps/api run `npm run build` and `node --test tests/retrieval.browser.integration.test.mjs`. The default vectors are explicitly synthetic; the verified PGlite pgvector engine, auth, HTTP, Vite and browser are real. Set `LEXORA_TEST_REAL_E5=1` plus the hash-verified absolute `E5_ASSETS_DIR` to run the same fixture through actual local E5. This never uses customer documents. The screenshots are temporary synthetic artifacts under ignored dist/.
### Ranking policy verification

Run `npm run build && node --test tests/retrieval-ranking.synthetic.test.mjs tests/retrieval.integration.test.mjs`. The rank-order fixtures are intentionally synthetic; they exercise an equal-RRF distractor, exact-reference priority, lexical mode, limit, ties, and model identity downgrade. Apply the previously documented real E5 environment for actual embedding integration. A separate public-domain bilingual reference retrieval study motivated dense-first: on 42 cross-language targets, dense Recall@5 97.62% vs equal RRF 95.24%; English-to-Hindi Recall@1 66.67% vs 47.62%. Those public excerpt results are not a validated effect on private chambers data, legal-answer quality, or general relevance. Before any production enablement, validate on approved representative private-like labeled corpora. No public-corpus ingestion is included in this patch.
