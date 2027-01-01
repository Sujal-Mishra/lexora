# Matters: timeline and inconsistencies

A matter groups a chamber's documents. `GET /api/matters/:id/timeline` and `/conflicts` are computed on request from the
current page text (`document_extractions`), so there is no index to rebuild. Only counsel's decisions on conflicts are stored.

- `src/services/caseFacts.ts` finds dates, amounts, names and reference numbers, each with its page and exact offsets.
- `src/services/caseAnalysis.ts` merges and compares them across documents.

These are rules, not a language model, and nothing leaves the server. Known limits:

- Event labels come from the nearest legal keyword. Unclear ones are labelled "Event".
- Between documents, values that one record itself uses side by side are treated as separate events. Inside one document, only a
  date used once that is one slip away from a repeated date is reported.
- Rewording can hide a conflict, so an empty list does not prove the records agree.
- Names are read from English text with a title (Mr., Smt.), a role ("accused No. 2 ...") or "son of" wording. Hindi support covers dates, amounts and common event words.

## Measured

Planted errors in public Supreme Court judgments that describe one event or sum on two pages, scored on judgments not used for tuning:

| Planted error | Caught |
|---|---|
| Date one slip away, two documents | 267 of 473 (56%) |
| Date one slip away, inside one document | 122 of 302 (40%) |
| Date changed to a distant one, two documents | 42 of 473 (9%) |
| Amount with one wrong digit, two documents | 53 of 63 (84%) |

Untouched judgments split into two documents gave about 0.3 findings each, some of them real errors in the published text.
Two invented cases (employment, property sale) scored once, before any adjustment for them: 9 of 10 planted contradictions, no false ones.
Real High Court documents (2,924 PDFs, 25 courts, AWS open data, CC-BY-4.0): 2,908 read. The rest were restricted, over 300 pages, over 60 scanned pages, or not valid PDFs. Broken text layers are read from the page image.
160 real cases with 4 to 7 orders each: 0.11 findings per case (0.82 before headings, signing dates, portal stamps and counsel names were handled). Their true contradictions were not labelled, so this measures noise, not what was missed.
Real case files uploaded through the website (published by the National Green Tribunal and the CBI: replies, affidavits, inspection reports, FIRs): 103 files in 17 folders. 102 were read; one has 334 pages, over the 300-page limit. 13 of 13 checked FIR registration dates were on the timeline.
Findings on those files need a person. On four cases not used for tuning: 16 findings, 4 per case. By the developer's own reading, not a lawyer's, roughly one finding in three was worth raising (for example one FIR dated both 19.8.1991 and 29.8.1991); the rest were separate events or scan errors.
Alerts are ordered by how closely the words beside the two values match, so two versions of one fact come before two separate events. On 12 further unseen cases (40 files) later rule changes did not reduce the count (about 2 per case); only the order improved.
Files over 25 MB (31 of 318 tribunal files) cannot be uploaded. Handwriting and phone photos have not been measured.

Long-running workers read up to 300 scanned pages, four at a time, for up to 20 minutes. Hosted functions keep 60 pages and two minutes.

Run locally with `npm run dev` and `npm run worker:local`. Test with `npm run test:matters`.

## Running the analysis

Analysis runs in a worker thread (`analysisRunner.ts`), so a large matter does not hold up other requests. One run produces both views; results stay in memory, up to 20 matters per server, under a key that changes when a document is added, removed, renamed or read again. Nothing is written to the database. At most two worker analyses run at once and 20 wait; each worker has a 1 GB heap limit. See the end-to-end budget and admission below.

A matter holding more than 40 million characters of extracted text is refused with a message (413) before it is loaded. On an Apple M4, a synthetic matter of that size took about 17 seconds. Hosted speed has not been measured.


## Consistent evidence and finding reviews

One metadata query establishes the exact member/status/warning counts, content digest and size. Worker admission may wait; before loading any page data, the loader starts a short repeatable-read transaction and validates that key again. Concurrent revisions are rejected with HTTP 409 and never cached under the old key. Oversized matters are refused with HTTP 413 before the page data is transferred. No transaction stays open while the worker runs or a cached result is used.

The conflict API returns a revision fingerprint; the web includes it in every decision. Existing clients may omit it, but cannot review a finding absent from the current analysis. Unknown/stale finding IDs return 404, and an explicitly stale revision returns 409. A valid finding is rechecked under short matter, member, document and extraction locks at commit; evidence changed after analysis returns 409, not a discarded or incorrect review. Counsel role is checked at request entry and again before the write. Existing valid finding decisions remain intact (no schema migration or rewrite of review history).

Regression checks:

- npm run build --prefix apps/api
- node --test apps/api/tests/matter-integrity.integration.test.mjs
- for real PostgreSQL MVCC and lock interleavings, set LEXORA_TEST_MATTER_REAL_PG=1 and rerun the test; it provisions a fresh loopback-only pgvector/PG17 container and removes only that container.
- archive.browser.integration.test.mjs covers a stale conflict card and its explicit refresh workflow with the real Hono API and browser.

## Analysis deadlines and overload

Authenticated timeline/conflict reads and review updates share a monotonic end-to-end budget starting
at analysis admission, before reading matter metadata. The default is 120,000 ms;
`LEXORA_MATTER_ANALYSIS_TIMEOUT_MS` may specify an integer from 1 through 120,000
where a shorter host/request budget is needed. The budget covers admission wait,
metadata and extraction loading, the worker queue, computation, cleanup and the
conflict-review read and final guarded review transaction. An unusable current result is a retryable 503 (+ Retry-After:
60); oversized matters still receive 413. Normal authentication runs before the
analysis gate, as do unrelated routes.

There are eight admitted authenticated requests and twenty waiting per process;
matter DB reads are separately limited to four active and twenty waiting against
the existing ten-connection pool; CPU analysis remains two active and twenty
waiting. Each DB phase also has a maximum 30-second budget, further shortened to
the remaining parent deadline. The borrowed connection gets a PostgreSQL server
statement timeout; completed reads reset it before returning to the pool. A
timed-out/disconnected request destroys the borrowed connection, and a cancelled
pool acquisition retains its bounded slot until it resolves/rejects; a late
connection is destroyed immediately. A DB server that has not yet detected a
socket close retains its statement timeout as a fallback. This is per-process
backpressure, not a distributed rate limiter.

Matching in-flight evidence requests share the same worker and original run
deadline. A departing reader does not abort another active reader, and no new work is started once all readers leave (a cancelled DB operation drains or terminates
its connection). A partial timeline is not a successful response: both views
must complete and the worker must exit within budget before either is cached.
Cancelled and failed work is never cached. The next explicit caller may retry
without a silent second run extending the original request. Worker termination
starts on every path; if a native worker fails to exit, that slot remains fenced
rather than claiming free capacity. A supervisor must restart a process whose
worker cannot be stopped; no JavaScript timer can preempt synchronous native
code or a stalled host. Cache holds at most 20 completed results per process.

Conflict mutations retain their evidence-version lock and check the remaining budget before and after the guarded write. A blocked write rolls back; a lost connection during COMMIT has an inherently uncertain outcome, so the 503 tells counsel to refresh the review before retrying the idempotent PUT, never claims the write did not happen. The browser disables review actions and refreshes server evidence before permitting another attempt, including network failures.

Verification (locked dependencies and disposable synthetic records):

- `npm --prefix apps/api run test:matters` ΓÇö existing matter, case analysis and
  runner regressions plus deterministic admission, deadline, partial-result,
  worker-exit/cleanup and coalesced-reader cancellation tests.
- `npm --prefix apps/api run test:matter-deadline` ΓÇö creates a fresh pinned
  PostgreSQL/pgvector Docker container on an ephemeral loopback port, a real
  Hono HTTP server, and seeded synthetic records. Forces a blocked metadata
  read with a PostgreSQL lock, exercises HTTP timeout and actual client
  disconnect, confirms the server no longer has blocked queries before unlocking,
  checks health during the blockage and retries successfully. It also blocks a revision-verified review write, confirms no late row was committed, then retries the valid review. No supplied database
  URL, live document, external OCR or paid service is used. Docker required.
