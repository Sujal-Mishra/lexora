import { fork, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { NativeOcrError, NativeTesseractSession, type NativeTextResult } from "./nativeTesseract.js";
import { textFault } from "./textQuality.js";
import { configuredProvider, RemoteOcrSession, REMOTE_LIMITS, type OcrProvider } from "./remoteOcr.js";
import type { PDFPageProxy } from "pdfjs-dist";
import type { LegalProvision } from "../types.js";

export type OcrFailureCode =
  | "OCR_INVALID_FILE" | "OCR_UNSUPPORTED_TYPE" | "OCR_ENCRYPTED" | "OCR_TOO_LARGE"
  | "OCR_TOO_MANY_PAGES" | "OCR_NO_TEXT" | "OCR_TIMEOUT" | "OCR_BUSY" | "OCR_ENGINE_FAILURE";

const retryable = new Set<OcrFailureCode>(["OCR_TIMEOUT", "OCR_BUSY", "OCR_ENGINE_FAILURE"]);

export class OcrProcessingError extends Error {
  readonly retryable: boolean;
  constructor(readonly code: OcrFailureCode, message: string) {
    super(message);
    this.name = "OcrProcessingError";
    this.retryable = retryable.has(code);
  }
}

export const OCR_LIMITS = Object.freeze({
  bytes: 25 * 1024 * 1024,
  /** Whole document. Only pages that must be recognised from an image count towards ocrPages. */
  pages: 300,
  ocrPages: 60,
  /** Long-running workers can take a whole scanned paper book; hosted functions cannot. */
  longOcrPages: 300,
  pixels: 12_000_000,
  maxDimension: 8000,
  maxPdfDimension: 20_000,
  perPageText: 250_000,
  totalText: 1_000_000,
  timeoutMs: 120_000,
  longTimeoutMs: 1_200_000,
  /** Long-running workers read this many pages at once with one thread each: twice as fast as one page with four. */
  parallelPages: 4,
  concurrentDocuments: 2,
});

export interface OcrPageResult {
  page: number;
  text: string;
  source: "text-layer" | "ocr" | "empty";
  /** Tesseract word-recognition confidence (0-100), not proof of accuracy or legal verification. */
  confidence: number | null;
}

export interface ExtractedLegalMetadata {
  courtName: string;
  caseNumber?: string;
  category: "fir" | "court_order" | "pleading" | "contract" | "other";
  detectedProvisions: LegalProvision[];
  keyTakeaways: string[];
  petitioner?: string;
  respondent?: string;
  pages: number;
  /** Legacy presentation field; N/A unless every nonblank page was OCR'ed with measurable confidence. */
  concordance: string;
  rawText: string;
  pageResults: OcrPageResult[];
  warnings: string[];
  summaryText: string;
  executiveSummary: string;
  modelUsed: string;
}

/** Ends the warning for a page that was given up on, so a case can say it was not included. */
export const UNREAD_PAGE = " took too long to recognise and was not read.";

type Format = "pdf" | "png" | "jpeg";
type Progress = (percent: number, message: string) => void;
const require = createRequire(import.meta.url);

const fail = (code: OcrFailureCode, message: string): never => { throw new OcrProcessingError(code, message); };

function checkDimensions(width: number, height: number): void {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    fail("OCR_INVALID_FILE", "The image dimensions are invalid.");
  }
  if (width > OCR_LIMITS.maxDimension || height > OCR_LIMITS.maxDimension || width * height > OCR_LIMITS.pixels) {
    fail("OCR_TOO_LARGE", "Image dimensions exceed the local OCR pixel limit.");
  }
}

function checkJpeg(buffer: Buffer): void {
  // Inspect dimensions before invoking the native/wasm decoder; no embedded paths are read.
  let cursor = 2;
  const frameMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  while (cursor < buffer.length) {
    if (buffer[cursor++] !== 0xff) fail("OCR_INVALID_FILE", "Malformed JPEG marker.");
    while (cursor < buffer.length && buffer[cursor] === 0xff) cursor++;
    if (cursor >= buffer.length) break;
    const marker = buffer[cursor++];
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (cursor + 2 > buffer.length) break;
    const length = buffer.readUInt16BE(cursor);
    if (length < 2 || cursor + length > buffer.length) fail("OCR_INVALID_FILE", "Malformed JPEG segment.");
    if (frameMarkers.has(marker)) {
      if (length < 8) fail("OCR_INVALID_FILE", "Malformed JPEG frame.");
      checkDimensions(buffer.readUInt16BE(cursor + 5), buffer.readUInt16BE(cursor + 3));
      return;
    }
    cursor += length;
  }
  fail("OCR_INVALID_FILE", "JPEG dimensions could not be determined.");
}

function identify(buffer: Buffer): Format {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return fail("OCR_INVALID_FILE", "The document is empty.");
  if (buffer.length > OCR_LIMITS.bytes) return fail("OCR_TOO_LARGE", "The document exceeds the 25 MiB OCR limit.");
  if (buffer.subarray(0, 5).equals(Buffer.from("%PDF-"))) return "pdf";
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    if (buffer.length < 33 || buffer.readUInt32BE(8) !== 13 || buffer.toString("ascii", 12, 16) !== "IHDR") {
      return fail("OCR_INVALID_FILE", "Malformed PNG header.");
    }
    checkDimensions(buffer.readUInt32BE(16), buffer.readUInt32BE(20));
    return "png";
  }
  if (buffer.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) {
    checkJpeg(buffer);
    return "jpeg";
  }
  return fail("OCR_UNSUPPORTED_TYPE", "Only PDF, PNG and JPEG documents are supported by the local OCR engine.");
}

function cleanText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/ +\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function useful(text: string): boolean {
  return /[\p{L}\p{N}]{2,}/u.test(text);
}

function limitPageText(text: string): string {
  if (text.length > OCR_LIMITS.perPageText) return fail("OCR_TOO_LARGE", "A page exceeds the extracted-text limit.");
  return text;
}

function pushPage(results: OcrPageResult[], page: OcrPageResult): void {
  if (page.text.length + results.reduce((total, item) => total + item.text.length, 0) > OCR_LIMITS.totalText) {
    fail("OCR_TOO_LARGE", "Extracted document text exceeds the configured character limit.");
  }
  results.push(page);
}

function pageText(page: PDFPageProxy): Promise<string> {
  return page.getTextContent({ includeMarkedContent: false }).then((content) => {
    const pieces: string[] = [];
    let length = 0;
    for (const item of content.items) {
      if (!("str" in item)) continue;
      length += item.str.length + 1;
      if (length > OCR_LIMITS.perPageText) fail("OCR_TOO_LARGE", "A page exceeds the extracted-text limit.");
      pieces.push(item.str, item.hasEOL ? "\n" : " ");
    }
    return cleanText(pieces.join(""));
  });
}

function pdfAssetDirectory(): string {
  return dirname(require.resolve("pdfjs-dist/package.json")).replace(/\\/g, "/");
}

function classify(header: string): Pick<ExtractedLegalMetadata, "courtName" | "category"> {
  // Only explicit header text is used; a cited court in a later argument is not the document's forum.
  const courts: [RegExp, string][] = [
    [/^\s*(?:IN THE\s+)?SUPREME COURT OF INDIA\b/im, "Supreme Court of India"],
    [/^\s*(?:IN THE\s+)?(?:HIGH COURT OF DELHI|DELHI HIGH COURT)\b/im, "High Court of Delhi"],
    [/^\s*(?:IN THE\s+)?(?:HIGH COURT OF JUDICATURE AT BOMBAY|BOMBAY HIGH COURT)\b/im, "High Court of Bombay"],
    [/^\s*(?:BEFORE THE\s+)?ARBITRAL TRIBUNAL\b/im, "Arbitral Tribunal"],
  ];
  const courtName = courts.find(([pattern]) => pattern.test(header))?.[1] ?? "Unknown court";
  let category: ExtractedLegalMetadata["category"] = "other";
  if (/^\s*(?:FIRST INFORMATION REPORT|FIR\s*(?:NO\.?|NUMBER))\b/im.test(header)) category = "fir";
  else if (/^\s*(?:SPECIAL LEAVE PETITION|WRIT PETITION|BAIL APPLICATION|COUNTER AFFIDAVIT|PLEADING)\b/im.test(header)) category = "pleading";
  else if (/^\s*(?:JUDGMENT|ORDER|DECREE)\s*[:.]?\s*$/im.test(header)) category = "court_order";
  else if (/^\s*(?:AGREEMENT|CONTRACT|ARBITRAL AWARD)\b/im.test(header)) category = "contract";
  return { courtName, category };
}

function findCaseNumber(text: string): string | undefined {
  const match = text.match(/\b(?:special leave petition(?:\s*\((?:civil|crl|criminal)\))?|diary|civil appeal|writ petition(?:\s*\((?:civil|crl)\))?|arbitration (?:petition|application|case)|criminal (?:appeal|application|misc))\s*(?:no\.?|number)\s*[:.]?\s*\d+\s*(?:of|\/|-)\s*\d{4}\b/i);
  return match?.[0].trim().slice(0, 100);
}

function actualCitations(pages: OcrPageResult[]): LegalProvision[] {
  const citations: LegalProvision[] = [];
  const seen = new Set<string>();
  for (const page of pages) {
    for (const line of page.text.split("\n")) {
      const expression = /\b(?:Article|Art\.|Section|Sec\.)\s+\d+[A-Za-z]?(?:\s*\([0-9A-Za-z]+\)){0,3}/gi;
      for (const match of line.matchAll(expression)) {
        const citation = match[0];
        const key = page.page + "|" + citation.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const index = match.index ?? 0;
        // Only link an Act when the citation is immediately followed by its printed title.
        const act = line.slice(index + citation.length).match(/^\s+of (?:the )?([A-Z][A-Za-z &,\-]{1,80}\bAct(?:,?\s+\d{4})?)\b/i)?.[1];
        // Preserve the literal source characters, never insert statutory wording or an interpretation.
        const excerpt = line.slice(Math.max(0, index - 180), index + citation.length + 240).trim();
        citations.push({
          actName: act ?? "Act not identified in source excerpt",
          sectionNumber: citation,
          heading: "Citation as printed (not verified)",
          verbatimQuote: excerpt,
          docketReference: "Page " + page.page,
        });
        if (citations.length >= 100) return citations;
      }
    }
  }
  return citations;
}

function excerpts(pages: OcrPageResult[]): string[] {
  return pages.filter((page) => page.source !== "empty").slice(0, 5).map((page) => {
    const text = page.text.slice(0, 350).trim();
    return "Page " + page.page + " (" + page.source + "): " + text + (page.text.length > 350 ? " ..." : "");
  });
}

function metadataFromPages(pages: OcrPageResult[], warnings: string[], provider:OcrProvider): ExtractedLegalMetadata {
  const present = pages.filter((page) => useful(page.text));
  if (!present.length) return fail("OCR_NO_TEXT", "No readable text was found in the document.");
  const header = present[0].text.slice(0, 1000);
  const allText = present.map((page) => page.text).join("\n");
  const pageResults = pages;
  const ocrPages = present.filter((page) => page.source === "ocr");
  const hasTextLayer = present.some((page) => page.source === "text-layer");
  const measured = ocrPages.length > 0 && ocrPages.length === present.length &&
    ocrPages.every((page) => page.confidence !== null);
  const concordance = measured
    ? "OCR " + (ocrPages.reduce((sum, page) => sum + (page.confidence ?? 0), 0) / ocrPages.length).toFixed(1) + "%"
    : "N/A";
  const keyTakeaways = excerpts(pages);
  const engine=provider==="remote"?"remote native Tesseract 5 eng+hin":"native Tesseract 5 eng+hin";
  const modelUsed = hasTextLayer && ocrPages.length ? "PDF.js + "+engine+" (extractive)"
    : hasTextLayer ? "PDF.js (extractive)" : engine+" (extractive)";
  warnings.push("Text extraction is not legal verification; OCR confidence is not document accuracy.");
  if (hasTextLayer) warnings.push("Pages with substantial native text are not exhaustively OCR'ed for images or annotations.");
  if (ocrPages.length) warnings.push("Native English and Hindi OCR; handwriting, other languages and poor scans may be incomplete.");
  return {
    ...classify(header),
    caseNumber: findCaseNumber(header),
    detectedProvisions: actualCitations(pages),
    keyTakeaways,
    pages: pages.length,
    concordance,
    rawText: pages.map((page) => "--- Page " + page.page + " [" + page.source + "] ---\n" + page.text).join("\n\n"),
    pageResults,
    warnings: [...new Set(warnings)],
    summaryText: "Extractive source excerpts (not legal analysis):\n\n" + keyTakeaways.join("\n\n"),
    executiveSummary: "Extracted readable text from " + present.length + " of " + pages.length
      + " page(s). Excerpts and citations are taken from the source; verify against the original. No legal conclusions were generated.",
    modelUsed,
  };
}

// Re-encoding occurs exclusively in the crash-isolated parser, never in the
// host process. Raster dimensions are bounded before the remote provider receives bytes.
function remoteScale(width:number,height:number):number{
  return Math.min(1,(REMOTE_LIMITS.width-1)/width,(REMOTE_LIMITS.height-1)/height,
    Math.sqrt((REMOTE_LIMITS.pixels-REMOTE_LIMITS.width-REMOTE_LIMITS.height)/(width*height)));
}
function remoteRaster(canvas:import("@napi-rs/canvas").Canvas):Buffer {
  const png=canvas.toBuffer("image/png");
  if(png.length<=REMOTE_LIMITS.bytes)return png;
  for(const quality of [95,85,75]){
    const jpeg=canvas.toBuffer("image/jpeg",quality);
    if(jpeg.length<=REMOTE_LIMITS.bytes)return jpeg;
  }
  return fail("OCR_TOO_LARGE","Raster page exceeds the remote OCR byte limit.");
}
async function runExtraction(buffer: Buffer, format: Format, report: Progress, provider:OcrProvider, long = false): Promise<ExtractedLegalMetadata> {
  const started = Date.now(), scanLimit = long ? OCR_LIMITS.longOcrPages : OCR_LIMITS.ocrPages;
  // One slow page must not lose the document, but running out of time for the whole document still fails.
  const slowPage = (error: unknown) => error instanceof OcrProcessingError && error.code === "OCR_TIMEOUT"
    && Date.now() - started < (long ? OCR_LIMITS.longTimeoutMs : OCR_LIMITS.timeoutMs) - 15_000;
  const pages: OcrPageResult[] = [];
  const warnings: string[] = [];
  let activePage = 1;
  let pageCount = 1, recognised = 0, finished = 0;
  async function recognize(data: Buffer, page = activePage): Promise<OcrPageResult> {
    report(15 + Math.floor(65 * Math.min(finished, page - 1) / pageCount), "Recognizing page " + page + " of " + pageCount + (provider==="remote"?" with hosted OCR.":" locally."));
    const native = await requestNativeOcr(data);
    const text = limitPageText(cleanText(native.text));
    return useful(text)
      ? { page, source: "ocr", confidence: native.confidence, text }
      : { page, source: "empty", confidence: null, text: "" };
  }
  {
    report(10, "Opening document locally.");
    if (format === "pdf") {
      const { getDocument, OPS, AnnotationMode } = await import("pdfjs-dist/legacy/build/pdf.mjs");
      const { createCanvas } = await import("@napi-rs/canvas");
      const root = pdfAssetDirectory();
      const task = getDocument({
        data: Uint8Array.from(buffer),
        stopAtErrors: true,
        isEvalSupported: false,
        useWorkerFetch: false,
        disableAutoFetch: true,
        disableStream: true,
        disableRange: true,
        isOffscreenCanvasSupported: false,
        isImageDecoderSupported: false,
        maxImageSize: OCR_LIMITS.pixels,
        canvasMaxAreaInBytes: OCR_LIMITS.pixels * 4,
        cMapUrl: root + "/cmaps/",
        cMapPacked: true,
        standardFontDataUrl: root + "/standard_fonts/",
        wasmUrl: root + "/wasm/",
        verbosity: 0,
      });
      try {
        const document = await task.promise;
        if ((await document.getPermissions()) !== null) {
          fail("OCR_ENCRYPTED", "Encrypted or restricted PDFs are not supported; upload an authorized unencrypted copy.");
        }
        pageCount = document.numPages;
        if (!Number.isSafeInteger(pageCount) || pageCount < 1) fail("OCR_INVALID_FILE", "The PDF has no valid pages.");
        if (pageCount > OCR_LIMITS.pages) fail("OCR_TOO_MANY_PAGES", "The PDF exceeds the 300-page limit.");
        const imageOps = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject,
          OPS.paintImageXObjectRepeat, OPS.paintInlineImageXObjectGroup, OPS.paintImageMaskXObject]);
        // Pages are recognised side by side but always stored in page order.
        const slots: OcrPageResult[] = [], reading = new Set<Promise<void>>(), window = long ? OCR_LIMITS.parallelPages : 1;
        let broken: { error: unknown } | undefined, characters = 0;
        // Counted as each page finishes: an oversized document stops here instead of being read to the end first.
        const store = (result: OcrPageResult) => {
          characters += result.text.length;
          if (characters > OCR_LIMITS.totalText) fail("OCR_TOO_LARGE", "Extracted document text exceeds the configured character limit.");
          slots[result.page - 1] = result; finished++;
        };
        for (activePage = 1; activePage <= pageCount; activePage++) {
          if (broken) throw broken.error;
          report(15 + Math.floor(65 * finished / pageCount), "Extracting page " + activePage + " of " + pageCount + ".");
          const page = await document.getPage(activePage);
          try {
            const text = await pageText(page);
            // A short native layer may consist only of a page number or stamp on a scanned image.
            const enoughNative = text.replace(/[^\p{L}\p{N}]/gu, "").length >= 40;
            // The layer can also be present but wrong: broken fonts store text nobody can read.
            const fault = textFault(text);
            const shouldOcr = Boolean(fault) || !useful(text) || (!enoughNative && (await page.getOperatorList()).fnArray.some((op) => imageOps.has(op)));
            if (!shouldOcr) {
              store({ page: activePage, source: "text-layer", text, confidence: null });
              continue;
            }
            if (++recognised > scanLimit) fail("OCR_TOO_MANY_PAGES", "The PDF has more than " + scanLimit + " scanned or unreadable pages. Split it and upload the parts.");
            const base = page.getViewport({ scale: 1 });
            if (!Number.isFinite(base.width) || !Number.isFinite(base.height) || base.width <= 0 || base.height <= 0 ||
                base.width > OCR_LIMITS.maxPdfDimension || base.height > OCR_LIMITS.maxPdfDimension) {
              fail("OCR_TOO_LARGE", "The PDF page has unsupported dimensions.");
            }
            let scale = Math.min(2.5, (OCR_LIMITS.maxDimension - 1) / base.width,
              (OCR_LIMITS.maxDimension - 1) / base.height, Math.sqrt((OCR_LIMITS.pixels - 2 * OCR_LIMITS.maxDimension) / (base.width * base.height)));
            if(provider==="remote")scale*=remoteScale(base.width*scale,base.height*scale);
            const viewport = page.getViewport({ scale });
            const width = Math.ceil(viewport.width);
            const height = Math.ceil(viewport.height);
            checkDimensions(width, height);
            const canvas = createCanvas(width, height), number = activePage;
            // Release native canvas backing allocation as soon as the page is recognised.
            const release = () => { canvas.width = 1; canvas.height = 1; };
            try {
              const ctx = canvas.getContext("2d");
              await page.render({ canvas: canvas as unknown as HTMLCanvasElement,
                canvasContext: ctx as unknown as CanvasRenderingContext2D, viewport,
                annotationMode: AnnotationMode.DISABLE, background: "white" }).promise;
            } catch (error) { release(); throw error; }
            const encode = (source: typeof canvas) => provider==="remote"?remoteRaster(source):source.toBuffer("image/png");
            const read = async (): Promise<OcrPageResult> => {
              let extracted: OcrPageResult;
              try { extracted = await recognize(encode(canvas), number); }
              catch (error) {
                if (!slowPage(error)) throw error;
                const small = createCanvas(Math.ceil(width / 2), Math.ceil(height / 2));
                try {
                  small.getContext("2d").drawImage(canvas, 0, 0, small.width, small.height);
                  extracted = await recognize(encode(small), number);
                } catch (again) {
                  if (!slowPage(again)) throw again;
                  warnings.push("Page " + number + UNREAD_PAGE);
                  return { page: number, source: "empty", text: "", confidence: null };
                } finally { small.width = 1; small.height = 1; }
              }
              if (extracted.source === "empty" && useful(text) && !fault) {
                warnings.push("OCR returned no readable text on page " + number + "; the available native text was retained.");
                return { page: number, source: "text-layer", text, confidence: null };
              }
              if (extracted.source === "empty") warnings.push("Page " + number + " contained no readable text.");
              if (fault) warnings.push("Page " + number + " had an unreadable text layer and was read from its image.");
              return extracted;
            };
            const work: Promise<void> = read().then(store).catch((error: unknown) => { broken ??= { error }; })
              .finally(() => { release(); reading.delete(work); });
            reading.add(work);
            if (reading.size >= window) await Promise.race(reading);
          } finally { page.cleanup(); }
        }
        await Promise.all(reading);
        if (broken) throw broken.error;
        for (const result of slots) pushPage(pages, result);
      } catch (error) {
        if (error instanceof OcrProcessingError) throw error;
        if (error && typeof error === "object" && "name" in error && error.name === "PasswordException") {
          fail("OCR_ENCRYPTED", "Password-protected PDFs are not supported.");
        }
        fail("OCR_INVALID_FILE", "The PDF could not be read or rasterized.");
      } finally { await task.destroy().catch(() => {}); }
    } else {
      if(provider==="native")pushPage(pages, await recognize(buffer));
      else {
        // Strip input image metadata and safely downscale to the remote service limit.
        const {createCanvas,loadImage}=await import("@napi-rs/canvas");
        let image:Awaited<ReturnType<typeof loadImage>>;
        try{image=await loadImage(buffer);}catch{return fail("OCR_INVALID_FILE","The image could not be decoded.");}
        checkDimensions(image.width,image.height);
        const scale=remoteScale(image.width,image.height);
        const canvas=createCanvas(Math.max(1,Math.floor(image.width*scale)),Math.max(1,Math.floor(image.height*scale)));
        try{
          const ctx=canvas.getContext("2d");ctx.fillStyle="#ffffff";ctx.fillRect(0,0,canvas.width,canvas.height);
          ctx.drawImage(image,0,0,canvas.width,canvas.height);
          pushPage(pages,await recognize(remoteRaster(canvas)));
        }finally{canvas.width=1;canvas.height=1;}
      }
    }
    report(85, "Preparing page-aware source excerpts and citation matches.");
    const result = metadataFromPages(pages, warnings, provider);
    report(95, "Source extraction completed.");
    return result;
  }
}

type ChildMessage =
  | { kind: "progress"; percent: number; message: string }
  | { kind: "result"; result: ExtractedLegalMetadata }
  | { kind: "error"; code: OcrFailureCode; message: string }
  | { kind: "native-request"; requestId: number; buffer: Buffer };

type ChildJob = { kind: "job"; format: Format; buffer: Buffer; provider:OcrProvider; long: boolean };
type NativeResponse =
  | { kind: "native-result"; requestId: number; result: NativeTextResult }
  | { kind: "native-error"; requestId: number; code: OcrFailureCode; message: string };
let nativeSequence=0;

/** Native CLI belongs to the OCR coordinator, not the crash-isolated PDF child.
 * The coordinator can cancel and wait for both direct child processes even if
 * a native Canvas/PDF parser crashes or reaches the document deadline.
 */
function requestNativeOcr(buffer:Buffer):Promise<NativeTextResult>{
  const requestId=++nativeSequence;
  return new Promise((resolve,reject)=>{
    if(!process.send||!process.connected)return reject(new OcrProcessingError("OCR_ENGINE_FAILURE","Native OCR coordinator is unavailable."));
    const onMessage=(message:unknown)=>{
      if(!message||typeof message!=="object"||!("requestId" in message))return;
      const response=message as NativeResponse;
      if(response.requestId!==requestId)return;
      process.off("message",onMessage);
      if(response.kind==="native-result")resolve(response.result);
      else if(response.kind==="native-error")reject(new OcrProcessingError(response.code,response.message));
      else reject(new OcrProcessingError("OCR_ENGINE_FAILURE","Invalid native OCR coordinator response."));
    };
    process.on("message",onMessage);
    process.send({kind:"native-request",requestId,buffer} satisfies ChildMessage,error=>{
      if(error){process.off("message",onMessage);reject(new OcrProcessingError("OCR_ENGINE_FAILURE","Native OCR coordinator is unavailable."));}
    });
  });
}
const childArgument = "--lexora-ocr-child";
let activeDocuments = 0;

/** The native canvas library must load in a dedicated OS process, not a Node worker
 * thread. On Windows, terminating a thread that first loads native Canvas can
 * access-violate the entire API process after successful PDF extraction. A separate
 * process also contains native parser crashes and gives a reliable kill boundary.
 */
export async function processDocumentOcr(
  buffer: Buffer,
  _filename: string,
  onProgress?: Progress,
): Promise<ExtractedLegalMetadata> {
  const format = identify(buffer);
  let provider:OcrProvider;
  // Validate explicit remote configuration before spawning or touching originals.
  try{provider=configuredProvider();if(provider==="remote")new RemoteOcrSession(new AbortController().signal,Date.now()+1);}
  catch{return fail("OCR_ENGINE_FAILURE","The configured OCR provider is unavailable.");}
  if (activeDocuments >= OCR_LIMITS.concurrentDocuments) {
    return fail("OCR_BUSY", "The local OCR engine is busy; retry later.");
  }
  activeDocuments++;
  try {
    // Vercel traces the emitted standalone child and its native/PDF assets
    // explicitly; never fork a bundled public handler or a request-provided path.
    const hosted=process.env.LEXORA_PROTECTED_PREVIEW==="1"&&process.env.LEXORA_OCR_QUEUE_ENABLED==="1";
    const long=!hosted&&!process.env.VERCEL&&provider==="native";
    const timeoutMs=long?OCR_LIMITS.longTimeoutMs:OCR_LIMITS.timeoutMs;
    const hostedChild=resolve(process.cwd(),"apps/api/dist/services/ocrService.js");
    if(hosted&&!existsSync(hostedChild))return fail("OCR_ENGINE_FAILURE","The isolated hosted OCR entrypoint is unavailable.");
    const moduleUrl = hosted?pathToFileURL(hostedChild):new URL(import.meta.url);
    let child: ChildProcess;
    try {
      // Do not inherit application credentials or NODE_OPTIONS in the parser process.
      // The local language model path and standard OS/runtime directories are sufficient.
      const env: NodeJS.ProcessEnv = {};
      for (const key of ["PATH", "Path", "SystemRoot", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR",
        "HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "FONTCONFIG_PATH", "FONTCONFIG_FILE"]) {
        if (process.env[key] !== undefined) env[key] = process.env[key];
      }
      child = fork(fileURLToPath(moduleUrl), [childArgument], {
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        serialization: "advanced",
        env,
        // Long-running workers have room for large scans; at 256 MB one real 49-page file ran out of memory.
        execArgv: ["--max-old-space-size=" + (long ? 1024 : 256), "--max-semi-space-size=32", "--stack-size=4096",
          ...(moduleUrl.pathname.endsWith(".ts") ? ["--import", pathToFileURL(require.resolve("tsx")).href] : [])],
        windowsHide: true,
      });
    } catch {
      return fail("OCR_ENGINE_FAILURE", "The isolated OCR process could not start.");
    }
    return await new Promise<ExtractedLegalMetadata>((resolve, reject) => {
      let result: ExtractedLegalMetadata | undefined;
      let failure: OcrProcessingError | undefined;
      const nativeAbort=new AbortController();
      const deadline=Date.now()+timeoutMs-2_000;
      const recognizer=provider==="remote"?new RemoteOcrSession(nativeAbort.signal,deadline):new NativeTesseractSession(nativeAbort.signal,deadline,long?1:undefined);
      const nativeWork=new Set<Promise<void>>(),nativeLimit=long?OCR_LIMITS.parallelPages:1;
      let closed=false;
      const timer = setTimeout(() => abort(new OcrProcessingError("OCR_TIMEOUT",
        "Document OCR exceeded its processing time limit.")), timeoutMs);

      function abort(error: OcrProcessingError) {
        failure ??= error;
        nativeAbort.abort();
        // Wait for process close before returning the concurrency slot to the queue.
        if (child.exitCode === null && child.signalCode === null) {
          try { child.kill("SIGKILL"); } catch { /* The close/error path resolves the job. */ }
        }
      }

      child.on("message", (value: unknown) => {
        if (failure || !value || typeof value !== "object" || !("kind" in value)) return;
        const message = value as ChildMessage;
        if(message.kind==="native-request"){
          if(nativeWork.size>=nativeLimit||!Number.isSafeInteger(message.requestId)||message.requestId<1||!Buffer.isBuffer(message.buffer)){
            abort(new OcrProcessingError("OCR_ENGINE_FAILURE","Invalid native OCR request."));return;
          }
          const work:Promise<void>=(async()=>{
            let response:NativeResponse;
            try {
              if(identify(message.buffer)==="pdf")throw new OcrProcessingError("OCR_INVALID_FILE","Native OCR expected a raster page.");
              const recognized=await recognizer.recognize(message.buffer);
              response={kind:"native-result",requestId:message.requestId,result:recognized};
            } catch(error) {
              const known=error instanceof NativeOcrError||error instanceof OcrProcessingError;
              response={kind:"native-error",requestId:message.requestId,
                code:known?error.code:"OCR_ENGINE_FAILURE",message:known?error.message:"Native OCR could not process the page."};
            }
            if(!closed&&child.connected&&!failure){
              child.send(response,error=>{if(error&&!closed)abort(new OcrProcessingError("OCR_ENGINE_FAILURE","Native OCR result could not be delivered."));});
            }
          })().catch(()=>{if(!closed)abort(new OcrProcessingError("OCR_ENGINE_FAILURE","Native OCR coordinator failed."));})
            .finally(()=>{nativeWork.delete(work);});
          nativeWork.add(work);
        } else if (message.kind === "progress") {
          try { void Promise.resolve(onProgress?.(message.percent, message.message)).catch(() => {}); }
          catch { /* The caller owns progress persistence. */ }
        } else if (message.kind === "result") result = message.result;
        else if (message.kind === "error") failure = new OcrProcessingError(message.code, message.message);
      });
      child.on("error", () => abort(new OcrProcessingError("OCR_ENGINE_FAILURE", "The isolated OCR process failed.")));
      child.on("close", async (code) => {
        clearTimeout(timer);
        closed=true;nativeAbort.abort();
        // Never release document concurrency until direct native CLI has exited.
        await Promise.all(nativeWork);
        if (failure) reject(failure);
        else if (code === 0 && result) resolve(result);
        else reject(new OcrProcessingError("OCR_ENGINE_FAILURE", "The OCR process exited before completing cleanly."));
      });
      child.send({ kind: "job", format, buffer, provider, long } satisfies ChildJob, (error) => {
        if (error) abort(new OcrProcessingError("OCR_ENGINE_FAILURE", "The OCR process could not receive the document."));
      });
    });
  } finally { activeDocuments--; }
}

// The child receives only bytes and an internally detected format over IPC, never
// a user-controlled path or URL. It is explicitly gated to the isolated entrypoint.
if (process.argv[2] === childArgument && process.send && process.connected) {
  let finishing = false;
  process.once("disconnect", () => {
    // Parent shutdown must not leave an orphaned process handling sensitive bytes.
    if (!finishing) process.exit(1);
  });
  process.once("message", (value: unknown) => {
    const job = value as ChildJob;
    const report: Progress = (percent, message) => {
      if (process.connected) process.send?.({ kind: "progress", percent, message } satisfies ChildMessage);
    };
    const finish = (message: ChildMessage) => {
      finishing = true;
      if (!process.connected || !process.send) return;
      process.send(message, (error: Error | null) => {
        if (error) process.exitCode = 1;
        if (process.connected) process.disconnect();
      });
    };
    void (async () => {
      if (!job || job.kind !== "job" || !Buffer.isBuffer(job.buffer) || identify(job.buffer) !== job.format || !["native","remote"].includes(job.provider)) {
        return fail("OCR_INVALID_FILE", "The OCR child received an invalid document.");
      }
      return runExtraction(job.buffer, job.format, report, job.provider, job.long === true);
    })().then((result) => finish({ kind: "result", result })).catch((error: unknown) => {
      const failure = error instanceof OcrProcessingError ? error
        : new OcrProcessingError("OCR_ENGINE_FAILURE", "The local OCR engine could not process the document.");
      finish({ kind: "error", code: failure.code, message: failure.message });
    });
  });
}
