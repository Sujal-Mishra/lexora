import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { existsSync } from "node:fs";
import assert from "node:assert/strict";
export function pdf(pages, { protectedPdf = false } = {}) {
  const objects = [null, null];
  const append = (body) => {
    objects.push(Buffer.isBuffer(body) ? body : Buffer.from(body));
    return objects.length;
  };
  const stream = (data, extra = "") => {
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
    return Buffer.concat([Buffer.from("<< /Length " + bytes.length + " " + extra + " >>\nstream\n"), bytes, Buffer.from("\nendstream")]);
  };
  const font = append("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const kids = [];
  for (const entry of pages) {
    let contents;
    let resources = "<< /Font << /F1 " + font + " 0 R >>";
    if (entry.jpeg) {
      const image = append(stream(entry.jpeg, "/Type /XObject /Subtype /Image /Width "
        + entry.width + " /Height " + entry.height + " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode"));
      resources += " /XObject << /Im1 " + image + " 0 R >>";
      contents = append(stream("q\n600 0 0 210 0 0 cm\n/Im1 Do\nQ\n"));
    } else {
      const escape = (line) => line.replace(/[\\()]/g, "\\$&");
      // "small" fits a whole page of text on the sheet: text outside it is not extracted.
      const commands = (entry.lines || []).map((line, i) =>
        (entry.small ? "BT /F1 2 Tf 5 " + (205 - 2 * i) : "BT /F1 16 Tf 32 " + (180 - 24 * i)) + " Td (" + escape(line) + ") Tj ET").join("\n");
      contents = append(stream(commands));
    }
    resources += " >>";
    const page = append("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 210] /Resources "
      + resources + " /Contents " + contents + " 0 R >>");
    kids.push(page + " 0 R");
  }
  objects[0] = Buffer.from("<< /Type /Catalog /Pages 2 0 R >>");
  objects[1] = Buffer.from("<< /Type /Pages /Kids [" + kids.join(" ") + "] /Count " + kids.length + " >>");
  let encrypted = "";
  if (protectedPdf) {
    // The password metadata intentionally has no valid user password. This synthetic
    // document must be rejected before any text extraction, not decrypted or processed.
    const encrypt = append("<< /Filter /Standard /V 1 /R 2 /Length 40 /P -4 /O <" + "11".repeat(32)
      + "> /U <" + "22".repeat(32) + "> >>");
    encrypted = " /Encrypt " + encrypt + " 0 R /ID [<" + "aa".repeat(16) + "><" + "aa".repeat(16) + ">]";
  }
  const chunks = [Buffer.from("%PDF-1.4\n")];
  const offsets = [0];
  let offset = chunks[0].length;
  objects.forEach((body, i) => {
    const chunk = Buffer.concat([Buffer.from((i + 1) + " 0 obj\n"), body, Buffer.from("\nendobj\n")]);
    offsets.push(offset);
    chunks.push(chunk);
    offset += chunk.length;
  });
  chunks.push(Buffer.from("xref\n0 " + offsets.length + "\n0000000000 65535 f \n"
    + offsets.slice(1).map((n) => String(n).padStart(10, "0") + " 00000 n \n").join("")
    + "trailer\n<< /Size " + offsets.length + " /Root 1 0 R" + encrypted + " >>\nstartxref\n" + offset + "\n%%EOF\n"));
  return Buffer.concat(chunks);
}

export function devanagariFixture(mixed=false) {
  const candidates=[
    process.env.OCR_TEST_DEVANAGARI_FONT,
    "C:\\Windows\\Fonts\\NIRMALA.TTF",
    "C:/Windows/Fonts/Nirmala.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf",
    "/usr/share/fonts/opentype/noto/NotoSansDevanagari-Regular.otf",
  ].filter(Boolean);
  const font=candidates.find(existsSync);
  assert.ok(font,"Install a Devanagari font or set OCR_TEST_DEVANAGARI_FONT for synthetic Hindi fixtures.");
  GlobalFonts.registerFromPath(font,"LexoraFixtureHindi");
  const width=1200,height=420,canvas=createCanvas(width,height),ctx=canvas.getContext("2d");
  ctx.fillStyle="#fff";ctx.fillRect(0,0,width,height);ctx.fillStyle="#000";
  ctx.font="bold 58px LexoraFixtureHindi";ctx.fillText("न्यायालय आदेश",48,90);
  ctx.font="48px LexoraFixtureHindi";ctx.fillText("आवेदक रवि कुमार",48,180);
  if(mixed){
    ctx.font=process.platform==="linux"?"bold 46px Liberation Sans":"bold 46px Arial";ctx.fillText("CASE NO. 123/2026",48,270);
    ctx.fillText("DATE 15/01/2027",48,350);
  }else{
    ctx.fillText("प्रतिवादी सीमा शर्मा",48,270);ctx.fillText("सुनवाई दिनांक 15 जनवरी 2027",48,350);
  }
  return {width,height,png:canvas.toBuffer("image/png"),jpeg:canvas.toBuffer("image/jpeg",95)};
}
