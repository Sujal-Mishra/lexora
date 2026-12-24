# Matters: timeline and inconsistencies

A matter groups a chamber's documents. `GET /api/matters/:id/timeline` and `/conflicts` are computed on request from the
current page text (`document_extractions`), so there is no index to rebuild. Only counsel's decisions on conflicts are stored.

- `src/services/caseFacts.ts` finds dates, amounts, names and reference numbers, each with its page and exact offsets.
- `src/services/caseAnalysis.ts` merges and compares them across documents.

These are rules, not a language model, and nothing leaves the server. Known limits:

- Event labels come from the nearest legal keyword. Unclear ones are labelled "Event".
- Only conflicts between different documents are reported. If one record uses both values, they are treated as separate events.
- Rewording can hide a conflict, so an empty list does not prove the records agree.
- Names are read from English text with a title (Mr., Smt.) or "son of" wording. Hindi support covers dates, amounts and common event words.

Run locally with `npm run dev` and `npm run worker:local`. Test with `npm run test:matters`.
