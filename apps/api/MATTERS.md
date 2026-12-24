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
| Date one slip away, two documents | 281 of 470 (60%) |
| Date one slip away, inside one document | 130 of 299 (43%) |
| Date changed to a distant one, two documents | 45 of 470 (10%) |
| Amount with one wrong digit, two documents | 53 of 63 (84%) |

Untouched judgments split into two documents gave about 0.3 findings each, some of them real errors in the published text.
Two invented cases (employment, property sale) scored once, before any adjustment for them: 9 of 10 planted contradictions, no false ones.
Real High Court documents (2,924 PDFs, 25 courts, AWS open data, CC-BY-4.0): 2,908 read. The rest were restricted, over 300 pages, over 60 scanned pages, or not valid PDFs. Broken text layers are read from the page image.
160 real cases with 4 to 7 orders each: 0.16 findings per case (0.82 before headings, signing dates, portal stamps and counsel names were handled). Their true contradictions were not labelled, so this measures noise, not what was missed.
Real pleadings, FIRs, handwriting and phone photos have not been measured.

Run locally with `npm run dev` and `npm run worker:local`. Test with `npm run test:matters`.
