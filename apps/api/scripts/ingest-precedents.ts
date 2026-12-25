import "dotenv/config";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { PublicPrecedentStore } from "../src/publicPrecedent/store.js";
import { DATTAM_ATTRIBUTION, DATTAM_DATASET, DATTAM_ORIGIN } from "../src/publicPrecedent/types.js";
import { judgmentBody, docketNumber } from "../src/publicPrecedent/judgmentText.js";
import { getLocalRetrievalEmbedder, disposeLocalRetrievalEmbedder } from "../src/services/retrievalEmbeddingRuntime.js";

/** Download and index the judgments in a manifest. Safe to stop and rerun: finished cases are skipped. */
const { values } = parseArgs({ options: { manifest: { type: "string" }, "pdf-dir": { type: "string" } } });
const connectionString = process.env.LEXORA_PRECEDENT_DATABASE_URL;
if (!values.manifest || !values["pdf-dir"] || !connectionString) {
  throw new Error("Usage: LEXORA_PRECEDENT_DATABASE_URL=... precedents:ingest -- --manifest <file> --pdf-dir <dir>");
}
type Entry = { path: string; year: number; title: string; bench: string; neutralCitation: string; reporterCitation: string | null; decisionDate: string };
const pdfDir = path.resolve(values["pdf-dir"]);
const entries = JSON.parse(await readFile(values.manifest, "utf8")) as Entry[];
await mkdir(pdfDir, { recursive: true });

async function pdf(entry: Entry): Promise<{ data: Buffer; url: string }> {
  const url = `${DATTAM_ORIGIN}/data/pdf/year=${entry.year}/english/${entry.path}_EN.pdf`;
  const file = path.join(pdfDir, entry.path + "_EN.pdf");
  try { return { data: await readFile(file), url }; } catch { /* not downloaded yet */ }
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error("download " + response.status);
  const data = Buffer.from(await response.arrayBuffer());
  await writeFile(file + ".part", data); await rename(file + ".part", file);
  return { data, url };
}
async function pageTexts(data: Buffer): Promise<string[]> {
  const task = getDocument({ data: new Uint8Array(data), verbosity: 0, isEvalSupported: false });
  try {
    const document = await task.promise, pages: string[] = [];
    for (let number = 1; number <= document.numPages; number++) {
      const content = await (await document.getPage(number)).getTextContent();
      pages.push(content.items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "").join("").replaceAll("\0", ""));
    }
    return pages;
  } finally { await task.destroy(); }
}

const accessedAt = new Date().toISOString().slice(0, 10);
const store = await PublicPrecedentStore.open({ connectionString });
const embedder = await getLocalRetrievalEmbedder();
const counts: Record<string, number> = {};
const started = Date.now();
let next = 0, done = 0;
// Downloads overlap; the model itself runs one batch at a time.
async function lane() {
  for (let entry = entries[next++]; entry; entry = entries[next++]) {
    let status: string;
    try {
      const { data, url } = await pdf(entry);
      const texts = await pageTexts(data), pages = judgmentBody(texts);
      if (!pages.length) throw new Error("judgment text not located");
      ({ status } = await store.ingest({
        collection: "dattam_aws_sci", country: "IN", jurisdiction: "IN-national", court: "Supreme Court of India", courtLevel: "supreme",
        bench: entry.bench.slice(0, 300), benchStatus: "dataset-reported", year: entry.year, decisionDate: entry.decisionDate,
        neutralCitation: entry.neutralCitation, caseId: docketNumber(texts[0]) ?? entry.neutralCitation, reporterCitation: entry.reporterCitation,
        title: entry.title.slice(0, 300), language: "en", topics: [], statutes: [], sourceUrl: url, officialUrl: null,
        datasetUrl: DATTAM_DATASET, metadataUrl: `${DATTAM_ORIGIN}/metadata/parquet/year=${entry.year}/metadata.parquet`,
        license: "CC-BY-4.0", attribution: DATTAM_ATTRIBUTION, sourceEdition: `Digital Supreme Court Reports ${entry.year}, court text without headnotes`,
        accessedAt, sourceSha256: createHash("sha256").update(data).digest("hex"), totalSourcePages: texts.length, sourceCoverage: "excerpt", pages,
      }, embedder));
    } catch (error) {
      status = "skipped";
      console.warn(`${entry.neutralCitation}: ${error instanceof Error ? error.message.slice(0, 160) : "failed"}`);
    }
    counts[status] = (counts[status] ?? 0) + 1;
    if (++done % 20 === 0) console.info(`${done}/${entries.length} in ${Math.round((Date.now() - started) / 1000)}s`);
  }
}
await Promise.all(Array.from({ length: 4 }, lane));
console.info(JSON.stringify({ ...counts, corpus: await store.stats() }));
await store.close();
await disposeLocalRetrievalEmbedder();
