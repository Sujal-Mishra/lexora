# Legal chunking (isolated component)

`apps/api/src/services/legalChunker.ts` implements a deterministic offline
passage splitter over existing OCR `pageResults` (`{page,text}`). No external
files, databases, embeddings or OCR engines are called.

- Parent: ordered source spans covering a section, chapter/heading metadata,
  and child IDs. Parent text is not bounded for embedding. Expand an authorized
  matching child into relevant parent spans under separate context limits.
- Child: exact source passage, page spans, parent/document IDs, source revision,
  ordinal, and distinct `embeddingText` that may repeat short source headings.
  Heading provenance is supplied separately.
- Spans are zero-based UTF-16 `[start,end)` within persisted extracted page
  text, with one-based source page number. They are not pixel/PDF coordinates.
  `readSourceSpans` reconstructs source slices, joining nonempty intersections
  with a newline. Standalone blank chunks may be omitted; all nonblank source
  characters are retained. Repeated embedding context is not source evidence.
- IDs hash document identity, exact ordered page-content revision, chunker
  version, counter ID/settings, role and spans. Repeated text at different
  coordinates gets distinct IDs; changing source/configuration invalidates IDs.
  Supply globally unique document IDs; enforce tenant isolation in retrieval.

English/Hindi chapter, section, heading and clause labels (including Devanagari
digits) are heuristic structure hints, not verified legal claims. The fallback
prefers paragraph, sentence, line, word and Unicode grapheme boundaries.
No translation, OCR correction, generated legal text or semantic model is used.
Multi-page continuations can stay together.

```ts
const prepared = chunkLegalDocument(extraction.pageResults, {
  documentId,
  maxTokens: 384,
  targetTokens: 352,
});
// prepared.requiresTokenizerVerification is true with the default estimate.
```

Default target: 352 estimated units, ceiling 384 estimated units. These are
**not** E5/model tokens. Before index writes, rerun with the actual pinned
tokenizer via the synchronous `tokenCounter: {id,count(text)}` adapter. The
counter must include model-specific document prefixes and special tokens, and
its ID must identify tokenizer revision and framing. The component checks each
fully constructed input against the supplied counter's ceiling and rejects
invalid counters or an indivisible over-limit grapheme instead of silently
truncating. The caller must supply an accurate tokenizer; a splitter cannot
verify it. Parent expansion, ranking, embeddings, persistence, API wiring
and deployment are excluded.

## Verification

```sh
npm --prefix apps/api run build
node --test apps/api/tests/legal-chunker.synthetic.test.mjs
```

Eleven synthetic tests cover bilingual structure, multi-page offsets, repeated
source, deterministic IDs, CRLF, OCR artifacts, grapheme boundaries,
malformed input, supplied-counter ceilings, non-monotone counting and a
250,000-character stress case. A test-only exact grapheme counter with framing
exercises the strict ceiling; no real embedding tokenizer was installed or
measured.
