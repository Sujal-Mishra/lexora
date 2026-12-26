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

Analysis runs in a worker thread (`analysisRunner.ts`), so a large matter does not hold up other requests. One run produces both views; results stay in memory, up to 20 matters per server, under a key that changes when a document is added, removed, renamed or read again. Nothing is written to the database. At most two matters run at once and 20 wait; each run has 120 seconds and 1 GB.

A matter holding more than 40 million characters of extracted text is refused with a message (413) before it is loaded. On an Apple M4, a synthetic matter of that size took about 17 seconds. Hosted speed has not been measured.
