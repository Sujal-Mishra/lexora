import test from "node:test";
import assert from "node:assert/strict";
import { createCanvas } from "@napi-rs/canvas";
import { existsSync, mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from "node:fs";
import { join, dirname, basename, resolve } from "node:path";
import { tmpdir } from "node:os";
import { NativeOcrError, NATIVE_TESSERACT, parseNativeTsv, runNativeCommand } from "../dist/services/nativeTesseract.js";
import { textFault } from "../dist/services/textQuality.js";
import { OCR_LIMITS, OcrProcessingError, processDocumentOcr } from "../dist/services/ocrService.js";

// All fixtures are generated in memory, never from user, court or client documents.
import { pdf, devanagariFixture } from "./fixtures/scan.mjs";
function image() {
  const width = 1200;
  const height = 420;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#000000";
  const family = process.platform === "linux" ? "Liberation Sans" : "Arial";
  ctx.font = "bold 64px " + family;
  ctx.fillText("LEXORA SYNTHETIC SCAN", 48, 115);
  ctx.font = "48px " + family;
  ctx.fillText("Sample reference document", 48, 230);
  ctx.fillText("Testing local text recognition", 48, 315);
  return { width, height, png: canvas.toBuffer("image/png"), jpeg: canvas.toBuffer("image/jpeg", 95) };
}
function expectFailure(code) {
  return (error) => error instanceof OcrProcessingError && error.code === code;
}
const textLines = [
  "IN THE SUPREME COURT OF INDIA",
  "Civil Appeal No. 123 of 2026",
  "Section 34 of the Fictitious Test Act, 2026 is cited.",
  "This is a synthetic fixture without a finding or judgment.",
];

test("text-layer PDF yields actual page text, no fabricated conclusions or confidence", async () => {
  const result = await processDocumentOcr(pdf([{ lines: textLines }]), "not-actually.jpg");
  assert.equal(result.pages, 1);
  assert.equal(result.pageResults[0].page, 1);
  assert.equal(result.pageResults[0].source, "text-layer");
  assert.equal(result.pageResults[0].confidence, null);
  assert.match(result.rawText, /Civil Appeal No\. 123 of 2026/);
  assert.match(result.rawText, /Page 1 \[text-layer\]/);
  assert.equal(result.courtName, "Supreme Court of India");
  assert.equal(result.caseNumber, "Civil Appeal No. 123 of 2026");
  assert.equal(result.concordance, "N/A");
  assert.ok(result.detectedProvisions.some((p) => p.sectionNumber === "Section 34" && p.docketReference === "Page 1"
    && p.verbatimQuote.includes("Fictitious Test Act")));
  assert.ok(!result.summaryText.includes("patent illegality"));
  assert.match(result.summaryText, /not legal analysis/);
  assert.match(result.executiveSummary, /No legal conclusions/);
  assert.equal(result.category, "other");
});

test("unknown metadata is honest and not derived from a filename", async () => {
  const result = await processDocumentOcr(pdf([{ lines: ["Ordinary synthetic file, with no court or case identifier."] }]), "SUPREME_COURT_DIARY_2026.pdf");
  assert.equal(result.courtName, "Unknown court");
  assert.equal(result.caseNumber, undefined);
  assert.deepEqual(result.detectedProvisions, []);
  assert.equal(result.concordance, "N/A");
});

test("local PNG and JPEG OCR recognizes synthetic image, with measured confidence", { timeout: 100_000 }, async () => {
  const fixture = image();
  for (const bytes of [fixture.png, fixture.jpeg]) {
    const result = await processDocumentOcr(bytes, "synthetic");
    assert.equal(result.pages, 1);
    assert.equal(result.pageResults[0].source, "ocr");
    assert.ok(result.pageResults[0].confidence >= 0 && result.pageResults[0].confidence <= 100);
    assert.match(result.rawText, /LEXORA\s+SYNTHETIC\s+SCAN/i);
    assert.match(result.concordance, /^OCR [\d.]+%$/);
    assert.equal(result.courtName, "Unknown court");
    assert.equal(result.caseNumber, undefined);
    assert.match(result.modelUsed, /Tesseract/);
  }
});

test("image-only PDF is rasterized and OCR'ed; mixed PDF preserves per-page provenance", { timeout: 100_000 }, async () => {
  const fixture = image();
  const first = { lines: ["Synthetic native text layer with enough characters for reliable extraction."] };
  const scanned = { jpeg: fixture.jpeg, width: fixture.width, height: fixture.height };
  const scanOnly = await processDocumentOcr(pdf([scanned]), "scan-only.pdf");
  assert.equal(scanOnly.pages, 1);
  assert.equal(scanOnly.pageResults[0].source, "ocr");
  assert.match(scanOnly.pageResults[0].text, /LEXORA\s+SYNTHETIC\s+SCAN/i);
  assert.match(scanOnly.concordance, /^OCR [\d.]+%$/);
  const result = await processDocumentOcr(pdf([first, scanned]), "synthetic.pdf");
  assert.equal(result.pages, 2);
  assert.deepEqual(result.pageResults.map((p) => [p.page, p.source]), [[1, "text-layer"], [2, "ocr"]]);
  assert.equal(result.pageResults[0].confidence, null);
  assert.ok(result.pageResults[1].confidence >= 0 && result.pageResults[1].confidence <= 100);
  assert.match(result.pageResults[1].text, /LEXORA\s+SYNTHETIC\s+SCAN/i);
  assert.match(result.rawText, /Page 2 \[ocr\]/);
  assert.equal(result.concordance, "N/A");
});

test("blank pages are flagged; wholly empty documents are rejected, never fabricated", { timeout: 100_000 }, async () => {
  const result = await processDocumentOcr(pdf([{ lines: ["Readable synthetic page for the local engine test."] }, { lines: [] }]), "partial.pdf");
  assert.equal(result.pages, 2);
  assert.equal(result.pageResults[1].source, "empty");
  assert.equal(result.pageResults[1].text, "");
  assert.ok(result.warnings.some((warning) => warning.includes("Page 2")));
  await assert.rejects(processDocumentOcr(pdf([{ lines: [] }]), "blank.pdf"), expectFailure("OCR_NO_TEXT"));
});

test("invalid, unsupported, encrypted and oversized inputs fail explicitly", async () => {
  await assert.rejects(processDocumentOcr(Buffer.alloc(0), "empty.pdf"), expectFailure("OCR_INVALID_FILE"));
  await assert.rejects(processDocumentOcr(Buffer.from("This text is not a valid PDF."), "fake.pdf"), expectFailure("OCR_UNSUPPORTED_TYPE"));
  await assert.rejects(processDocumentOcr(Buffer.from([73, 73, 42, 0]), "unsupported.tiff"), expectFailure("OCR_UNSUPPORTED_TYPE"));
  await assert.rejects(processDocumentOcr(Buffer.from("%PDF-1.4\ninvalid"), "bad.pdf"), expectFailure("OCR_INVALID_FILE"));
  await assert.rejects(processDocumentOcr(pdf([{ lines: textLines }], { protectedPdf: true }), "protected.pdf"), expectFailure("OCR_ENCRYPTED"));
  await assert.rejects(processDocumentOcr(Buffer.alloc(OCR_LIMITS.bytes + 1), "large"), expectFailure("OCR_TOO_LARGE"));
  const png = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
  png.writeUInt32BE(13, 8); png.write("IHDR", 12); png.writeUInt32BE(100_000, 16); png.writeUInt32BE(100_000, 20);
  await assert.rejects(processDocumentOcr(png, "oversized.png"), expectFailure("OCR_TOO_LARGE"));
  const tooMany = Array.from({ length: OCR_LIMITS.pages + 1 }, () => ({ lines: textLines }));
  await assert.rejects(processDocumentOcr(pdf(tooMany), "long.pdf"), expectFailure("OCR_TOO_MANY_PAGES"));
});

test("concurrency is bounded and missing local language data fails without CDN fallback", { timeout: 100_000 }, async () => {
  const fixture = pdf([{ lines: textLines }]);
  const first = processDocumentOcr(fixture, "one.pdf");
  const second = processDocumentOcr(fixture, "two.pdf");
  await assert.rejects(processDocumentOcr(fixture, "third.pdf"), (error) =>
    expectFailure("OCR_BUSY")(error) && error.retryable);
  await Promise.all([first, second]);
  const saved = process.env.OCR_TESSDATA_DIR;
  process.env.OCR_TESSDATA_DIR = "not-an-absolute-local-path";
  try {
    await assert.rejects(processDocumentOcr(image().png, "missing-model.png"), (error) =>
      expectFailure("OCR_ENGINE_FAILURE")(error) && error.retryable);
  } finally {
    if (saved === undefined) delete process.env.OCR_TESSDATA_DIR;
    else process.env.OCR_TESSDATA_DIR = saved;
  }
});


test("native eng+hin recognizes clean synthetic Hindi and mixed court-style fields", {timeout:100_000},async()=>{
  const hindi=await processDocumentOcr(devanagariFixture().png,"synthetic-hindi.png");
  assert.equal(hindi.pageResults[0].source,"ocr");
  assert.match(hindi.rawText,/न्यायालय\s+आदेश/u);
  assert.match(hindi.rawText,/रवि\s+कुमार/u);
  assert.match(hindi.rawText,/सीमा\s+शर्मा/u);
  assert.match(hindi.modelUsed,/native Tesseract 5 eng\+hin/);
  assert.ok(hindi.pageResults[0].confidence!==null&&hindi.pageResults[0].confidence>=0&&hindi.pageResults[0].confidence<=100);
  const mixed=await processDocumentOcr(devanagariFixture(true).jpeg,"synthetic-mixed.jpg");
  assert.match(mixed.rawText,/न्यायालय\s+आदेश/u);
  assert.match(mixed.rawText,/123\/2026/);
  assert.match(mixed.rawText,/15\/01\/2027/);
  assert.match(mixed.rawText,/रवि\s+कुमार/u);
});

test("mixed PDF containing a Hindi scan preserves per-page provenance", {timeout:100_000},async()=>{
  const h=devanagariFixture(true);
  const result=await processDocumentOcr(pdf([{lines:textLines},{jpeg:h.jpeg,width:h.width,height:h.height}]),"mixed-hindi.pdf");
  assert.deepEqual(result.pageResults.map(p=>p.source),["text-layer","ocr"]);
  assert.match(result.pageResults[1].text,/123\/2026/);
  assert.match(result.pageResults[1].text,/न्यायालय/u);
  assert.equal(result.pageResults[0].confidence,null);
  assert.equal(result.concordance,"N/A");
});

test("native TSV preserves UTF-8 and confidence mean without fabricating confidence",()=>{
  const header="level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n";
  const rows=["5\t1\t1\t1\t1\t1\t1\t1\t5\t5\t80.0\tन्यायालय","5\t1\t1\t1\t1\t2\t2\t1\t5\t5\t40.0\tORDER","5\t1\t1\t1\t2\t1\t1\t2\t5\t5\t-1\t123"];
  const r=parseNativeTsv(Buffer.from(header+rows.join("\n"),"utf8"));
  assert.equal(r.text,"न्यायालय ORDER\n123");
  assert.equal(r.confidence,60);
  assert.deepEqual(parseNativeTsv(Buffer.from(header)),{text:"",confidence:null});
  assert.throws(()=>parseNativeTsv(Buffer.from("invalid")),e=>e instanceof NativeOcrError&&e.code==="OCR_ENGINE_FAILURE");
});

test("native subprocess has hard timeout, cancellation and bounded stdout", {timeout:10_000},async()=>{
  const start=Date.now();
  await assert.rejects(runNativeCommand(process.execPath,["-e","setTimeout(()=>{},30000)"],{timeoutMs:100}),
    e=>e instanceof NativeOcrError&&e.code==="OCR_TIMEOUT");
  assert.ok(Date.now()-start<5000);
  const abort=new AbortController();
  const running=runNativeCommand(process.execPath,["-e","setTimeout(()=>{},30000)"],{timeoutMs:5000,signal:abort.signal});
  setTimeout(()=>abort.abort(),100);
  await assert.rejects(running,e=>e instanceof NativeOcrError&&e.code==="OCR_TIMEOUT");
  await assert.rejects(runNativeCommand(process.execPath,["-e","process.stdout.write('X'.repeat(100000))"],{timeoutMs:5000,stdoutLimit:100}),
    e=>e instanceof NativeOcrError&&e.code==="OCR_TOO_LARGE");
});

test("missing binary and corrupt raster fail clearly; digital files need no engine", {timeout:100_000},async()=>{
  const saved=process.env.OCR_TESSERACT_BIN;
  const missing=join(tmpdir(),"lexora-nonexistent-native-binary-"+Date.now()+".exe");
  process.env.OCR_TESSERACT_BIN=missing;
  try {
    await assert.rejects(processDocumentOcr(image().png,"synthetic.png"),e=>expectFailure("OCR_ENGINE_FAILURE")(e)&&e.retryable);
    const digital=await processDocumentOcr(pdf([{lines:textLines}]),"digital.pdf");
    assert.equal(digital.pageResults[0].source,"text-layer");
  }finally{if(saved===undefined)delete process.env.OCR_TESSERACT_BIN;else process.env.OCR_TESSERACT_BIN=saved;}
  const corrupt=image().png.subarray(0,33);
  await assert.rejects(processDocumentOcr(corrupt,"corrupt.png"),expectFailure("OCR_INVALID_FILE"));
});

test("pinned model checksum mismatch fails closed, even with correct declared bytes", {timeout:15_000},async()=>{
  const saved=process.env.OCR_TESSDATA_DIR,temporary=mkdtempSync(join(tmpdir(),"lexora-ocr-model-fixture-"));
  assert.equal(dirname(resolve(temporary)),resolve(tmpdir()));
  assert.ok(basename(temporary).startsWith("lexora-ocr-model-fixture-"));
  const forged=join(temporary,"eng.traineddata");
  try {
    writeFileSync(forged,Buffer.alloc(NATIVE_TESSERACT.models.eng.size));
    process.env.OCR_TESSDATA_DIR=temporary;
    await assert.rejects(processDocumentOcr(image().png,"tampered-model-fixture.png"),
      e=>expectFailure("OCR_ENGINE_FAILURE")(e)&&e.retryable&&/checksum/i.test(e.message));
  }finally{
    if(saved===undefined)delete process.env.OCR_TESSDATA_DIR;else process.env.OCR_TESSDATA_DIR=saved;
    if(existsSync(forged))unlinkSync(forged);rmdirSync(temporary);
  }
});

test("spots text layers that do not say what the page shows", () => {
  const good = ["The petitioner was appointed on 12.03.2016 as a clerk in the office of the respondent and has served without a break since then.",
    "3. Sri. B. K. Rao S/o. Late M. N. Rao, Aged about 50 years, R/o. No. 14, 2nd Cross, Station Road, Mysuru - 570001. 4. Smt. A. Devi W/o. R. Das, Aged 41 years",
    "याचिकाकर्ता ने दिनांक 12.03.2016 को आवेदन प्रस्तुत किया था और न्यायालय ने उसे स्वीकार किया है तथा आदेश पारित किया गया।", "Page 3 of 9", ""];
  for (const text of good) assert.equal(textFault(text), undefined, text);
  assert.equal(textFault("! \"#$%&' ()*+ ,-./ 0123 !! \"\"# $$% &&' ((( )*+ ,,- ./0 %%$ #\"! '&% *)( +,- /.- $#\" !!\" ##$ %&' ()* +,-"), "symbols");
  assert.equal(textFault("I N T H E H I G H C O U R T O F B O M B A Y A T G O A W R I T P E T I T I O N"), "spaced");
  assert.equal(textFault("The Session s Ju dge, Sou t h Sik k im at Nam ch i. By t h e im pu gn ed Ju dgm en t , t h e Appellan t h as been con vict ed"), "spaced");
  assert.equal(textFault("izkFkhZ us vkosnu U;k;ky; esa is'k fd;k gS vkSj vfHk;qDr dks tekur ij fjgk djus dk vkns'k fn;k x;k gS"), "legacy-hindi");
});
test("reads the page image when the text layer is scrambled", async () => {
  // Drawn as text, so the picture shows the same symbols; what matters is that the layer is not trusted.
  const scrambled = ["! # $ % & ' * + , - . / 0 1 2 3 ! # $ %", "%% && '' ** ++ ,, -- .. // ## $$ !! %%", "$#! %&' *+, -./ !#$ %&* +,- ./# $%&"];
  const result = await processDocumentOcr(pdf([{ lines: textLines }, { lines: scrambled }]), "mixed.pdf");
  assert.equal(result.pageResults[0].source, "text-layer"); assert.notEqual(result.pageResults[1].source, "text-layer");
});
test("long digital documents are read, and only pages needing recognition count towards the scan limit", async () => {
  const result = await processDocumentOcr(pdf(Array.from({ length: OCR_LIMITS.ocrPages + 40 }, () => ({ lines: textLines }))), "long.pdf");
  assert.equal(result.pages, OCR_LIMITS.ocrPages + 40); assert.ok(result.pageResults.every(page => page.source === "text-layer"));
});

test("an oversized document is refused as soon as the text limit is passed", async () => {
  const lines = Array.from({ length: 100 }, (_, i) => ("Synthetic evidence line " + i + " for the limit on the text of one document. ").repeat(6).trim());
  const file = pdf(Array.from({ length: 120 }, () => ({ lines, small: true })));
  const limitPage = Math.ceil(OCR_LIMITS.totalText / lines.join(" ").length);
  let last = 0;
  await assert.rejects(processDocumentOcr(file, "large.pdf", (_percent, message) => { last = Math.max(last, Number(/page (\d+) of/.exec(message ?? "")?.[1] ?? 0)); }), error => error.code === "OCR_TOO_LARGE");
  assert.ok(last > 0 && last <= limitPage + OCR_LIMITS.parallelPages + 2, `stopped at page ${last}, limit reached on page ${limitPage}`);
});
