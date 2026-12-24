import { createHash } from "node:crypto";

/**
 * Lexora legal chunks v1. Offsets use half-open UTF-16 coordinates in the exact
 * OCR pageResults[].text supplied by the caller, never raw PDF coordinates.
 */
export const LEGAL_CHUNKER_VERSION = "lexora-legal-chunker-v1";

export interface ChunkPage {
  readonly page: number;
  readonly text: string;
}

export interface PageSpan {
  /** One-based source page number. */
  readonly page: number;
  readonly start: number;
  readonly end: number;
}

export interface TokenCounter {
  /** Include a tokenizer revision and input-prefix policy in this ID. */
  readonly id: string;
  /** Count the complete embedding input, including any model-specific framing. */
  count(text: string): number;
}

export interface ChunkOptions {
  readonly documentId: string;
  readonly maxTokens?: number;
  readonly targetTokens?: number;
  readonly tokenCounter?: TokenCounter;
}

export interface LegalHeading {
  readonly kind: "chapter" | "section" | "heading";
  readonly text: string;
  readonly spans: PageSpan[];
}

export interface LegalParent {
  readonly id: string;
  readonly documentId: string;
  readonly sourceRevision: string;
  readonly ordinal: number;
  /** Nearest chapter and current section/heading when present. */
  readonly headings: LegalHeading[];
  /** Complete section extent; fetch these exact source slices for context. */
  readonly spans: PageSpan[];
  readonly childIds: string[];
}

export interface LegalChild {
  readonly id: string;
  readonly parentId: string;
  readonly documentId: string;
  readonly sourceRevision: string;
  readonly ordinal: number;
  /**
   * Source text reconstructed from spans, with one newline between successive
   * nonempty page intersections. The only synthetic characters are these page separators.
   */
  readonly text: string;
  readonly spans: PageSpan[];
  /** Original source headings (not legal conclusions). */
  readonly headings: LegalHeading[];
  /** Input for embedding, with optional repeated source-heading context. */
  readonly embeddingText: string;
  readonly tokenCount: number;
  readonly counterId: string;
}

export interface ChunkResult {
  readonly version: string;
  readonly sourceRevision: string;
  readonly counterId: string;
  /** True only when caller provided a real versioned tokenizer. */
  readonly requiresTokenizerVerification: boolean;
  readonly targetTokens: number;
  readonly maxTokens: number;
  readonly parents: LegalParent[];
  readonly children: LegalChild[];
}

type Range = { start: number; end: number };
type PageRange = Range & { page: number };
type Marker = Range & { kind: LegalHeading["kind"] | "clause" };
type Section = Range & { headings: LegalHeading[]; clauseStarts: number[] };

/** Rough planning count, NOT a model tokenizer: ASCII ~3 letters/unit, other
 * code points one unit, punctuation counts individually. Final embedding
 * must provide its exact tokenizer; this mode never claims a model ceiling.
 */
export const APPROXIMATE_TOKEN_COUNTER: TokenCounter = Object.freeze({
  id: "lexora-unicode-estimate-v1",
  count(text: string): number {
    let count = 0;
    for (const match of text.matchAll(/[A-Za-z0-9]+|[^\x00-\x7f]|[^\s]/gu)) {
      const word = match[0];
      count += /^[A-Za-z0-9]+$/.test(word) ? Math.ceil(word.length / 3) : 1;
    }
    return count;
  },
});
const MAX_SOURCE_UNITS = 1_000_000;
const MAX_PAGES = 300;
const MAX_DOCUMENT_ID_LENGTH = 512;
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

function hash(parts: readonly (string | number | PageSpan[])[]): string {
  return createHash("sha256").update(JSON.stringify(parts), "utf8").digest("hex");
}

function checkedCount(counter: TokenCounter, text: string): number {
  const value = counter.count(text);
  if (!Number.isSafeInteger(value) || value < 0) throw new TypeError("Token counter must return a nonnegative safe integer.");
  if (text.trim() && value === 0) throw new TypeError("Token counter returned zero for nonblank text.");
  return value;
}

function boundedInteger(value: number, name: string, low: number, high: number): number {
  if (!Number.isSafeInteger(value) || value < low || value > high)
    throw new RangeError(name + " must be an integer in [" + low + ", " + high + "].");
  return value;
}

function createSource(input: readonly ChunkPage[]): { text: string; pages: PageRange[] } {
  if (!Array.isArray(input) || input.length > MAX_PAGES) throw new RangeError("Invalid page count.");
  const pages: PageRange[] = [];
  const chunks: string[] = [];
  let size = 0;
  let last = 0;
  for (const page of input) {
    if (!page || !Number.isSafeInteger(page.page) || page.page <= last || typeof page.text !== "string")
      throw new TypeError("Supply unique, ascending positive page numbers with extracted text.");
    if (page.text.length > MAX_SOURCE_UNITS - size) throw new RangeError("Extracted source exceeds the chunking size limit.");
    const start = size;
    chunks.push(page.text);
    size += page.text.length;
    pages.push({ page: page.page, start, end: size });
    size++; // one virtual newline between pages (not present in source spans)
    last = page.page;
  }
  return { text: chunks.join("\n"), pages };
}

function pageSpans(range: Range, pages: PageRange[]): PageSpan[] {
  const result: PageSpan[] = [];
  for (const page of pages) {
    if (page.start >= range.end) break;
    if (page.end <= range.start) continue;
    const start = Math.max(range.start, page.start) - page.start;
    const end = Math.min(range.end, page.end) - page.start;
    if (start < end) result.push({ page: page.page, start, end });
  }
  return result;
}

/** Reconstruct exact slices. Provides a review/citation utility, not a
 * replacement for rendering the original case document. */
export function readSourceSpans(pages: readonly ChunkPage[], spans: readonly PageSpan[]): string {
  const map = new Map(pages.map((p) => [p.page, p.text]));
  let previousPage = 0;
  return spans.map(({ page, start, end }) => {
    const text = map.get(page);
    if (text === undefined || !Number.isSafeInteger(page) || page <= previousPage ||
        !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < 0 || end <= start || end > text.length)
      throw new RangeError("Invalid source span.");
    previousPage = page;
    return text.slice(start, end);
  }).join("\n");
}

// Explicit bilingual markers, with OCR-tolerant whitespace/punctuation.
// Numeric-only labels are treated as clauses, not legal section claims.
function markerKind(line: string): Marker["kind"] | undefined {
  const s = line.trim();
  if (!s) return undefined;
  if (/^(?:chapter|part|schedule|annexure|appendix|अध्याय|भाग|अनुसूची|परिशिष्ट)\s+[\p{N}\p{L}]/iu.test(s))
    return "chapter";
  if (/^(?:section|sec\.?|article|art\.?|rule|order|clause|धारा|अनुच्छेद|अनुछेद|नियम|आदेश|खंड|खण्ड)\s*[\p{N}]/iu.test(s))
    return "section";
  // Stand-alone numbered headings (e.g. "1. Definitions", "२. क्षेत्र") have
  // no sentence punctuation or obvious operative modal. Ambiguous lines
  // remain clause boundaries rather than asserted legal hierarchy.
  const outline = s.match(/^[\p{N}]+[\p{L}]?[.)–—:]\s+(.+)$/u)?.[1];
  if (outline && outline.length <= 90 && /^[\p{L}\p{M}]/u.test(outline) &&
      !/[.!?।॥;]$/u.test(outline) &&
      !/\b(?:shall|must|will|was|were|does|did|has|have|is|are)\b/iu.test(outline) &&
      !/(?:होगा|होगी|हैं|है|करेगा|करेगी)(?:\s|$)/u.test(outline) &&
      outline.split(/\s+/u).length <= 10) return "heading";
  // Numbering in an explicit outline may use legal identifiers such as 5A.
  if (/^(?:[\p{N}]+[\p{L}]?(?:[.\-][\p{N}]+)*[.)–—:]\s+|\((?:[\p{N}]+[\p{L}]?|[a-z]{1,4}|[क-ह])\)\s*|[a-z][.)]\s+)/iu.test(s))
    return "clause";
  if (s.length >= 4 && s.length <= 120) {
    if (/^(?:background|facts(?: of the case)?|issues(?: for determination)?|findings|reasons|order|judgment|judgement|relief(?: sought)?|conclusion|prayer|arguments|submissions|तथ्य|मामले के तथ्य|पृष्ठभूमि|निर्णय|आदेश|निष्कर्ष|प्रार्थना|तर्क|मुद्दे|विवाद के मुद्दे)\s*[:ः]?$/iu.test(s))
      return "heading";
    // Do not classify arbitrary OCR uppercase runs, IDs, or page numbers as headings.
  }
  return undefined;
}

function findSections(text: string, pages: PageRange[]): Section[] {
  const sections: Section[] = [];
  let start = 0;
  let headings: LegalHeading[] = [];
  let chapter: LegalHeading | undefined;
  let clauseStarts: number[] = [];
  const flush = (end: number) => {
    if (end > start && text.slice(start, end).trim())
      sections.push({ start, end, headings, clauseStarts });
    start = end;
    clauseStarts = [];
  };
  // CRLF and LF boundaries, and virtual page boundaries, preserve exact slices.
  for (const match of text.matchAll(/[^\r\n]+/gu)) {
    const line = match[0];
    const pos = match.index;
    const kind = markerKind(line);
    if (!kind) continue;
    if (kind === "clause") {
      if (pos > start) clauseStarts.push(pos);
      continue;
    }
    flush(pos);
    // Keep the exact heading line; its source coordinates remain independently reviewable.
    const heading: LegalHeading = {
      kind,
      text: line,
      spans: pageSpans({ start: pos, end: pos + line.length }, pages),
    };
    if (kind === "chapter") {
      chapter = heading;
      headings = [heading];
    } else {
      headings = chapter ? [chapter, heading] : [heading];
    }
  }
  flush(text.length);
  return sections;
}

function upperBound(values: readonly number[], value: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    if (values[mid] <= value) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Ordered boundaries: paragraph, sentence, visual line, word. A sentence
 * period must be followed by space and an uppercase/Devanagari start, not
 * a decimal or abbreviation; danda and common terminators are supported.
 */
function preferredBoundaries(text: string, offset: number): number[][] {
  const make = (pattern: RegExp) => [...text.matchAll(pattern)].map((m) => offset + m.index + m[0].length);
  return [
    make(/(?:\r?\n|\r)[ \t]*(?:\r?\n|\r)+/gu),
    make(/(?:[!?।॥]+|(?<!\b[A-Z])(?<!\b(?:Mr|Ms|Dr|No|Sec|Art|v|vs))\.)["'”’)\]]*[ \t]+(?=[\p{Lu}\u0900-\u097f])/giu),
    make(/(?:\r\n|\n|\r)/gu),
    make(/\s+/gu),
  ];
}

/** Pick a preferred structural cut close to target; every candidate is verified against the complete input. */
function findEnd(
  at: number, end: number, boundaries: number[][],
  count: (start: number, end: number) => number, target: number, max: number,
  boundaryAtOrBefore: (position: number) => number,
  nextGraphemeEnd: (position: number) => number,
): number {
  // Probe exponentially, measuring only complete graphemes. Counts may be
  // locally non-monotone with BPE/SentencePiece; only measured fits can win.
  let probe = Math.min(end, at + 64);
  let safe = at;
  let upper = end;
  while (true) {
    const cut = boundaryAtOrBefore(probe);
    if (cut > at) {
      const tokenCount = count(at, cut);
      if (tokenCount > max) { upper = probe; break; }
      safe = cut;
      if (cut === end) return safe;
      if (tokenCount >= target) { upper = probe; break; }
    }
    if (probe === end) break;
    probe = Math.min(end, at + 2 * (probe - at));
  }

  // Narrow the target neighborhood. Binary search is only a performance
  // heuristic; no candidate is trusted without the complete-input count.
  let low = safe;
  let high = upper;
  while (low + 1 < high) {
    const mid = low + Math.floor((high - low) / 2);
    const cut = boundaryAtOrBefore(mid);
    if (cut <= at) { low = mid; continue; }
    const current = count(at, cut);
    if (current <= target) { safe = Math.max(safe, cut); low = mid; }
    else high = mid;
  }
  const floor = at + Math.max(1, Math.floor((safe - at) * 0.55));
  for (const list of boundaries) {
    let i = upperBound(list, safe) - 1;
    while (i >= 0 && list[i] >= floor && list[i] > at) {
      const cut = list[i--];
      if (boundaryAtOrBefore(cut) === cut && count(at, cut) <= max) return cut;
    }
  }
  if (safe > at) return safe;
  const first = nextGraphemeEnd(at);
  if (first > at && first <= end && count(at, first) <= max) return first;
  // Never silently corrupt or truncate a pathological oversized combining cluster.
  throw new RangeError("A source grapheme cannot fit within the configured token limit.");
}

/** Child text starts/ends on source coordinates; source is never normalized or
 * corrected. Index/search should preserve the version and pass the embedding
 * model's actual token counter before embedding.
 */
export function chunkLegalDocument(pages: readonly ChunkPage[], options: ChunkOptions): ChunkResult {
  if (!options || typeof options.documentId !== "string" || !options.documentId.trim() ||
      options.documentId.length > MAX_DOCUMENT_ID_LENGTH) throw new TypeError("A valid documentId is required.");
  const maxTokens = boundedInteger(options.maxTokens ?? 384, "maxTokens", 8, 4096);
  const targetTokens = boundedInteger(options.targetTokens ?? Math.min(352, maxTokens), "targetTokens", 8, maxTokens);
  const counter = options.tokenCounter ?? APPROXIMATE_TOKEN_COUNTER;
  if (!counter || typeof counter.id !== "string" || !counter.id.trim() || typeof counter.count !== "function")
    throw new TypeError("A versioned token counter is required.");
  const source = createSource(pages);
  const sourceRevision = hash([LEGAL_CHUNKER_VERSION, ...pages.flatMap((p) => [p.page, p.text])]);
  const configHash = hash([options.documentId, sourceRevision, counter.id, targetTokens, maxTokens]);
  const parents: LegalParent[] = [];
  const children: LegalChild[] = [];
  const map = new Map(pages.map((p) => [p.page, p.text]));
  function extract(range: Range): { text: string; spans: PageSpan[] } {
    const spans = pageSpans(range, source.pages);
    const content = spans.map((span) => map.get(span.page)!.slice(span.start, span.end)).join("\n");
    return { text: content, spans };
  }
  for (const section of findSections(source.text, source.pages)) {
    const parentSpans = pageSpans(section, source.pages);
    const parentId = hash([configHash, "parent", parentSpans]);
    const parent: LegalParent = {
      id: parentId, documentId: options.documentId, sourceRevision,
      ordinal: parents.length, headings: section.headings, spans: parentSpans, childIds: [],
    };
    parents.push(parent);
    // Respect explicitly numbered clauses; each may expand into fallback children.
    const cuts = [...new Set([section.start, ...section.clauseStarts, section.end])].sort((a,b) => a-b);
    for (let part = 0; part + 1 < cuts.length; part++) {
      const partStart = cuts[part];
      let at = partStart;
      const end = cuts[part + 1];
      const partText = source.text.slice(partStart, end);
      const boundaries = preferredBoundaries(partText, partStart);
      const segmentation = graphemes.segment(partText);
      const boundaryAtOrBefore = (position: number) => {
        if (position >= end) return end;
        return partStart + (segmentation.containing(position - partStart)?.index ?? 0);
      };
      const nextGraphemeEnd = (position: number) => {
        const segment = segmentation.containing(position - partStart);
        return segment ? partStart + segment.index + segment.segment.length : end;
      };
      while (at < end) {
        // Reuse an exact source heading only if it occupies no more than 1/4
        // of the budget. The parent still carries omitted long headings.
        const candidate = section.headings.filter((h) => !source.text.slice(at, at + h.text.length).startsWith(h.text))
          .map((h) => h.text).join("\n");
        let headingPrefix = candidate && checkedCount(counter, candidate + "\n\n") <= Math.floor(maxTokens / 4)
          ? candidate + "\n\n" : "";
        // Repeated heading context is optional. Do not reject a source
        // grapheme that fits by itself simply because a heading was attached.
        if (headingPrefix && checkedCount(counter, headingPrefix +
            extract({ start: at, end: nextGraphemeEnd(at) }).text) > maxTokens)
          headingPrefix = "";
        const compose = (start: number, finish: number) => headingPrefix + extract({ start, end: finish }).text;
        const count = (start: number, finish: number) => checkedCount(counter, compose(start, finish));
        const finish = findEnd(at, end, boundaries, count, targetTokens, maxTokens, boundaryAtOrBefore, nextGraphemeEnd);
        const content = extract({ start: at, end: finish });
        if (content.text.trim()) {
          const embeddingText = headingPrefix + content.text;
          const tokenCount = checkedCount(counter, embeddingText);
          if (tokenCount > maxTokens) throw new Error("Chunk token ceiling violated.");
          const child: LegalChild = {
            id: hash([configHash, "child", content.spans]), parentId,
            documentId: options.documentId, sourceRevision, ordinal: children.length,
            text: content.text, spans: content.spans, headings: section.headings,
            embeddingText, tokenCount, counterId: counter.id,
          };
          children.push(child);
          parent.childIds.push(child.id);
        }
        at = finish;
      }
    }
  }
  return {
    version: LEGAL_CHUNKER_VERSION, sourceRevision, counterId: counter.id,
    requiresTokenizerVerification: !options.tokenCounter || counter === APPROXIMATE_TOKEN_COUNTER ||
      counter.id === APPROXIMATE_TOKEN_COUNTER.id, targetTokens, maxTokens, parents, children,
  };
}
