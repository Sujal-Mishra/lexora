import { createHash, randomUUID } from "node:crypto";
import { open, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { boundedPdfBytes, requirePdf, MAX_PDF_BYTES, parseManifest, type Entry } from "./manifest.js";
import { judgmentBody, docketNumber } from "./judgmentText.js";
import { DATTAM_ATTRIBUTION, DATTAM_DATASET, DATTAM_ORIGIN } from "./types.js";
import type { PublicPrecedentStore } from "./store.js";
import type { RetrievalEmbedder } from "../services/retrievalIndex.js";

export class SourceIntegrityError extends Error {
  constructor() {
    super("Reviewed source SHA-256 mismatch; quarantine the PDF and review the manifest before retrying");
    this.name = "SourceIntegrityError";
  }
}

function verifyDigest(data: Buffer, expectedSha256: string): string {
  const digest = createHash("sha256").update(data).digest("hex");
  if (digest !== expectedSha256) throw new SourceIntegrityError();
  return digest;
}

/** Open a cached file once, read at most the configured limit even if it grows
 * concurrently, then verify the exact bytes used for PDF parsing. */
async function readCached(file: string): Promise<Buffer | null> {
  const handle = await open(file, "r").catch(error => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  });
  if (!handle) return null;
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.size > MAX_PDF_BYTES) throw new Error("Invalid or oversized cached PDF");
    const buffer = Buffer.alloc(MAX_PDF_BYTES + 1);
    let offset = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
      if (offset > MAX_PDF_BYTES) throw new Error("Cached PDF exceeds byte limit");
    }
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

/** Downloads only the fixed public source. A bad cache fails closed; never
 * silently replace it or learn an expected digest from the untrusted bytes. */
export async function loadReviewedPdf(entry: Entry, pdfDir: string, fetchPdf: typeof fetch = fetch) {
  const reviewed = parseManifest([entry])[0];
  const url = DATTAM_ORIGIN + "/data/pdf/year=" + reviewed.year + "/english/" + reviewed.path + "_EN.pdf";
  const file = path.join(pdfDir, reviewed.path + "_EN.pdf");
  const cached = await readCached(file);
  if (cached) {
    const sourceSha256 = verifyDigest(cached, reviewed.expectedSha256);
    return { data: requirePdf(cached), url, sourceSha256 };
  }

  const response = await fetchPdf(url, { redirect: "error", signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error("PDF download failed (" + response.status + ")");
  const data = await boundedPdfBytes(response);
  const sourceSha256 = verifyDigest(data, reviewed.expectedSha256);
  requirePdf(data);
  // Publish a cache file only after verification. Unique temp file avoids
  // cross-process .part collisions; no paths or digests are logged.
  const temp = file + "." + randomUUID() + ".part";
  const handle = await open(temp, "wx");
  try {
    try { await handle.writeFile(data); } finally { await handle.close(); }
    await rename(temp, file);
  } finally {
    await unlink(temp).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    });
  }
  return { data, url, sourceSha256 };
}

async function pageTexts(data: Buffer): Promise<string[]> {
  const task = getDocument({ data: new Uint8Array(data), verbosity: 0, isEvalSupported: false });
  try {
    const document = await task.promise, pages: string[] = [];
    if (document.numPages > 100) throw new Error("PDF exceeds page limit");
    for (let number = 1; number <= document.numPages; number++) {
      const content = await (await document.getPage(number)).getTextContent();
      pages.push(content.items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "").join("").replaceAll("\0", ""));
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

/** Shared production importer boundary: verification happens before PDF
 * parsing, embedding or any change to the active judgment edition. */
export async function ingestReviewedPrecedent(
  entry: Entry, pdfDir: string, store: PublicPrecedentStore, embedder: RetrievalEmbedder,
  accessedAt: string, fetchPdf: typeof fetch = fetch,
) {
  const reviewed = parseManifest([entry])[0];
  const { data, url, sourceSha256 } = await loadReviewedPdf(reviewed, pdfDir, fetchPdf);
  const texts = await pageTexts(data), pages = judgmentBody(texts);
  if (!pages.length) throw new Error("judgment text not located");
  return store.ingest({
    collection: "dattam_aws_sci", country: "IN", jurisdiction: "IN-national", court: "Supreme Court of India", courtLevel: "supreme",
    bench: reviewed.bench.slice(0, 300), benchStatus: "dataset-reported", year: reviewed.year, decisionDate: reviewed.decisionDate,
    neutralCitation: reviewed.neutralCitation, caseId: docketNumber(texts[0]) ?? reviewed.neutralCitation, reporterCitation: reviewed.reporterCitation,
    title: reviewed.title.slice(0, 300), language: "en", topics: [], statutes: [], sourceUrl: url, officialUrl: null,
    datasetUrl: DATTAM_DATASET, metadataUrl: DATTAM_ORIGIN + "/metadata/parquet/year=" + reviewed.year + "/metadata.parquet",
    license: "CC-BY-4.0", attribution: DATTAM_ATTRIBUTION, sourceEdition: "Digital Supreme Court Reports " + reviewed.year + ", court text without headnotes",
    accessedAt, sourceSha256, totalSourcePages: texts.length, sourceCoverage: "excerpt", pages,
  }, embedder);
}
