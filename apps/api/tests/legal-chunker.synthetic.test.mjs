import assert from "node:assert/strict";
import test from "node:test";
import {
  chunkLegalDocument, readSourceSpans, APPROXIMATE_TOKEN_COUNTER,
} from "../dist/services/legalChunker.js";

// Exact test-only counter: Unicode grapheme units + 2 framing units. It is
// deliberately NOT the future embedding model's tokenizer.
const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
const exactCounter = {
  id: "synthetic-grapheme-segmentation-v1",
  count(text) { return [...segmenter.segment(text)].length + 2; },
};
const tokenOptions = { documentId: "synthetic-document-1", targetTokens: 65, maxTokens: 80, tokenCounter: exactCounter };

function verify(pages, result, counter) {
  const byPage = new Map(pages.map(({ page, text }) => [page, { text, hits: new Uint8Array(text.length) }]));
  const byParent = new Map(result.parents.map((parent) => [parent.id, parent]));
  const seen = new Set();
  for (const [i, child] of result.children.entries()) {
    assert.equal(child.ordinal, i);
    assert.ok(!seen.has(child.id), "distinct occurrences get distinct IDs");
    seen.add(child.id);
    assert.ok(byParent.get(child.parentId).childIds.includes(child.id));
    assert.equal(child.text, readSourceSpans(pages, child.spans));
    assert.equal(child.tokenCount, counter.count(child.embeddingText));
    assert.ok(child.tokenCount <= result.maxTokens);
    assert.ok(child.embeddingText.endsWith(child.text));
    assert.equal(child.sourceRevision, result.sourceRevision);
    for (const span of child.spans) {
      const row = byPage.get(span.page);
      assert.ok(span.end > span.start);
      const validCuts = new Set([0, ...[...segmenter.segment(row.text)].map((g) => g.index), row.text.length]);
      assert.ok(validCuts.has(span.start), "start must be a grapheme boundary");
      assert.ok(validCuts.has(span.end), "end must be a grapheme boundary");
      for (let j = span.start; j < span.end; j++) row.hits[j]++;
      const parent = byParent.get(child.parentId);
      assert.ok(parent.spans.some((p) => p.page === span.page && p.start <= span.start && p.end >= span.end));
    }
  }
  for (const { text, hits } of byPage.values()) {
    for (let j = 0; j < text.length; j++) {
      assert.ok(hits[j] <= 1, "source occurrences never duplicated");
      if (/\S/u.test(text[j])) assert.equal(hits[j], 1, "no nonblank source lost at " + j);
    }
  }
  for (const parent of result.parents) {
    assert.ok(parent.childIds.length);
    for (const heading of parent.headings) {
      assert.equal(readSourceSpans(pages, heading.spans), heading.text);
    }
  }
}

test("bilingual headings, numbered sections and clause hierarchy with exact source spans", () => {
  const pages = [
    { page: 1, text: "CHAPTER I – GENERAL\r\nSection 1. Terms\r\n(a) Payment shall be due on 12/03/2026.\r\n(b) No. 22 of 2025. A notice was issued.\r\n" },
    { page: 2, text: "धारा २: परिभाषाएँ\n(क) न्यायालय ने अंतरिम आदेश जारी किया।\n(ख) पक्षकार की सूचना देवनागरी में है।\n" },
    { page: 3, text: "२. अधिकार क्षेत्र\nन्यायालय की शक्ति इस खंड में वर्णित है।\n" },
  ];
  const result = chunkLegalDocument(pages, tokenOptions);
  verify(pages, result, exactCounter);
  assert.ok(result.parents.find((p) => p.headings.some((h) => h.text.includes("Section 1"))));
  assert.ok(result.parents.find((p) => p.headings.some((h) => h.text.includes("धारा २"))));
  assert.ok(result.parents.find((p) => p.headings.some((h) => h.text.includes("२. अधिकार क्षेत्र"))));
  assert.equal(result.requiresTokenizerVerification, false);
  assert.ok(result.children.some((c) => c.text.startsWith("(क)")));
  assert.ok(result.children.some((c) => c.text.startsWith("(ख)")));
});

test("references a genuine cross-page continuation with independent page offsets", () => {
  const pages = [
    { page: 1, text: "Section 9: Notice\nThe notice was" },
    { page: 2, text: "served on 20 June 2026.\nThis is a synthetic record." },
  ];
  const result = chunkLegalDocument(pages, { ...tokenOptions, targetTokens: 145, maxTokens: 160 });
  verify(pages, result, exactCounter);
  const combined = result.children.find((c) => c.spans.length === 2);
  assert.ok(combined, "small section can cross a physical page boundary");
  assert.match(combined.text, /notice was\nserved/);
  assert.deepEqual(combined.spans, [
    { page: 1, start: 0, end: pages[0].text.length },
    { page: 2, start: 0, end: pages[1].text.length },
  ]);
});

test("preserves repeated text by occurrence and deterministic IDs; changed input invalidates version", () => {
  const text = "Section 3. Dues\n(a) The same exact line.\n(b) The same exact line.\n";
  const input = [{ page: 1, text }, { page: 2, text }];
  const first = chunkLegalDocument(input, tokenOptions);
  const second = chunkLegalDocument(input, tokenOptions);
  assert.deepEqual(first, second);
  verify(input, first, exactCounter);
  const same = first.children.filter((c) => c.text.includes("The same exact line."));
  assert.ok(same.length >= 4);
  assert.equal(new Set(same.map((c) => c.id)).size, same.length);
  const changed = chunkLegalDocument([{ page: 1, text: text + "x" }, { page: 2, text }], tokenOptions);
  assert.notEqual(first.sourceRevision, changed.sourceRevision);
  assert.ok(!changed.children.some((c) => first.children.some((old) => old.id === c.id)));
  const other = chunkLegalDocument(input, { ...tokenOptions, documentId: "synthetic-document-2" });
  assert.equal(first.sourceRevision, other.sourceRevision);
  assert.notEqual(first.children[0].id, other.children[0].id);
});

test("recursive fallback handles long paragraphs, no-space OCR, emoji and combining marks", () => {
  const pages = [
    { page: 1, text: "Facts\n" + "The court considered Case No. 54/2026. " .repeat(25) + "\n\n" +
      "क्‍षत्रियअधिकारमाेन्\u0301".repeat(70) + "👩🏽‍⚖️".repeat(30) + "\n\n" + "x".repeat(320) },
    { page: 4, text: "  \n" },
    { page: 5, text: "न्यायालय\nI।l0O rn m broken hy-\nphenated words २0२६.\n" },
  ];
  const result = chunkLegalDocument(pages, tokenOptions);
  verify(pages, result, exactCounter);
  assert.ok(result.children.length > 15);
  assert.ok(result.children.some((c) => c.text.includes("👩🏽‍⚖️")));
  assert.ok(result.children.some((c) => c.text.includes("hy-\nphenated")));
  assert.ok(!result.children.some((c) => c.spans.some((s) => s.page === 2)));
});

test("source heading prefix is counted but source evidence remains unmodified", () => {
  const pages = [{ page: 1, text: "Section 4\n" + "paragraph text. ".repeat(50) }];
  const result = chunkLegalDocument(pages, { ...tokenOptions, maxTokens: 88, targetTokens: 70 });
  verify(pages, result, exactCounter);
  const prefixed = result.children.find((c) => c.embeddingText !== c.text);
  assert.ok(prefixed);
  assert.equal(prefixed.embeddingText, "Section 4\n\n" + prefixed.text);
  assert.equal(prefixed.text, readSourceSpans(pages, prefixed.spans));
  const long = [{ page: 1, text: "Section 10: " + "X".repeat(110) + "\n" + "more text ".repeat(30) }];
  const longResult = chunkLegalDocument(long, tokenOptions);
  verify(long, longResult, exactCounter);
  assert.ok(longResult.children.every((c) => c.text === c.embeddingText));
});

test("default count is explicitly approximate, even when explicitly passed", () => {
  const pages = [{ page: 1, text: "मानव अधिकार। " + "case text ".repeat(300) }];
  const a = chunkLegalDocument(pages, { documentId: "estimated" });
  const b = chunkLegalDocument(pages, { documentId: "estimated", tokenCounter: APPROXIMATE_TOKEN_COUNTER });
  assert.deepEqual(a, b);
  assert.equal(a.requiresTokenizerVerification, true);
  assert.equal(a.maxTokens, 384);
  verify(pages, a, APPROXIMATE_TOKEN_COUNTER);
});

test("empty, blank pages, and malformed input are distinguished", () => {
  assert.deepEqual(chunkLegalDocument([{ page: 1, text: "\n  \n" }], tokenOptions).children, []);
  assert.deepEqual(chunkLegalDocument([], tokenOptions).parents, []);
  assert.throws(() => chunkLegalDocument([{ page: 2, text: "a" }, { page: 1, text: "b" }], tokenOptions), /ascending/);
  assert.throws(() => chunkLegalDocument([{ page: 1, text: "a" }, { page: 1, text: "b" }], tokenOptions), /ascending/);
  assert.throws(() => chunkLegalDocument([{ page: 1, text: "x".repeat(1_000_001) }], tokenOptions), /size limit/);
  assert.throws(() => chunkLegalDocument([{ page: 0, text: "a" }], tokenOptions), /ascending/);
  assert.throws(() => chunkLegalDocument([{ page: 1, text: "a" }], { ...tokenOptions, maxTokens: 0 }), /maxTokens/);
  assert.throws(() => readSourceSpans([{page: 1, text: "x"}], [{ page: 1, start: 0, end: 2 }]), /source span/);
});

test("counter errors and oversized grapheme fail safely; no over-limit silent truncation", () => {
  const pages = [{ page: 1, text: "a\u0301".repeat(10) }];
  assert.throws(() => chunkLegalDocument(pages, { ...tokenOptions, tokenCounter: { id: "bad", count: () => -1 } }), /nonnegative/);
  assert.throws(() => chunkLegalDocument(pages, { ...tokenOptions, tokenCounter: { id: "bad", count: () => 0 } }), /zero/);
  const giant = [{ page: 1, text: "क" + "\u093c".repeat(100) }];
  assert.throws(() => chunkLegalDocument(giant, {
    ...tokenOptions, maxTokens: 8, targetTokens: 8,
    tokenCounter: { id: "codepoint-test", count: (text) => [...text].length },
  }), /grapheme cannot fit/);
});

test("large source remains bounded, with no dropped characters in unbroken OCR", () => {
  const text = "x".repeat(250_000);
  const pages = [{ page: 1, text }];
  const result = chunkLegalDocument(pages, { documentId: "synthetic-stress" });
  let end = 0;
  for (const chunk of result.children) {
    assert.equal(chunk.spans[0].start, end);
    end = chunk.spans[0].end;
    assert.ok(chunk.tokenCount <= result.maxTokens);
  }
  assert.equal(end, text.length);
  assert.equal(result.children.map((c) => c.text).join(""), text);
});

test("word boundaries adjoining combining marks and non-monotone counters are safe", () => {
  const pages = [{ page: 1, text: ("Notice \u0301ocr 👩🏽‍⚖️ क्‍ष  . Another line.\n").repeat(12) }];
  const counter = { id: "synthetic-nonmonotone", count(text) {
    const n = [...segmenter.segment(text)].length;
    return n + (n % 11 === 0 ? 15 : 2);
  } };
  const result = chunkLegalDocument(pages, { ...tokenOptions, targetTokens: 37, maxTokens: 46, tokenCounter: counter });
  verify(pages, result, counter);
  assert.throws(() => readSourceSpans(pages, [
    { page: 1, start: 0, end: 5 }, { page: 1, start: 6, end: 10 },
  ]), /source span/);
});

test("drops optional context when an indivisible source grapheme fits without it", () => {
  const sign = "👩🏽‍⚖️";
  const pages = [{ page: 1, text: "Order\n(a)  \n" + sign }];
  const counter = { id: "synthetic-heavy-grapheme", count(text) {
    return [...segmenter.segment(text)].reduce((sum, { segment }) => sum + (segment === sign ? 30 : 1), 2);
  }};
  const result = chunkLegalDocument(pages, {...tokenOptions, tokenCounter: counter, maxTokens: 32, targetTokens: 24});
  verify(pages, result, counter);
  const child = result.children.find((c) => c.text === sign);
  assert.ok(child);
  assert.equal(child.embeddingText, sign);
  assert.equal(child.tokenCount, 32);
});
