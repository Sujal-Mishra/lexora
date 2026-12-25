import type { ChunkPage } from "../services/legalChunker.js";

// The report prints headnotes, citation lists and counsel before the court's own words.
const BODY_START = /^[ \t]*(?:judgment\s*\/\s*order of the supreme court|the (?:following )?(?:judgment|order)s?\*?(?: and order)? of the court (?:was|were) (?:delivered|passed)(?: by|\s*:))[^\n]*$/im;
const BODY_END = /^[ \t]*[†*]?\s*headnotes prepared by\b/im;

/** Only the court's text, keeping each PDF page number. Empty when the start cannot be located. */
export function judgmentBody(pages: readonly string[]): ChunkPage[] {
  const first = pages.findIndex(text => BODY_START.test(text));
  if (first < 0) return [];
  const body: ChunkPage[] = [];
  for (let index = first; index < pages.length; index++) {
    let text = pages[index];
    if (index === first) { const start = BODY_START.exec(text)!; text = text.slice(start.index + start[0].length); }
    const end = BODY_END.exec(text);
    if (end) text = text.slice(0, end.index);
    text = text.trim();
    if (text) body.push({ page: index + 1, text });
    if (end) break;
  }
  return body;
}

/** Case number printed under the title, e.g. "Civil Appeal No. 2348 of 2021". */
export function docketNumber(firstPage: string): string | null {
  const match = /\(\s*((?:[A-Z][\w.()/ ]{2,60}?)\s*Nos?\.?\s*[\d][\d\s,\-–&/]*\s*of\s*\d{4})/.exec(firstPage.slice(0, 2500));
  return match ? match[1].replace(/\s+/g, " ").trim() : null;
}
