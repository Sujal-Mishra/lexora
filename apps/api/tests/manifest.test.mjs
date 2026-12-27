import test from "node:test";
import assert from "node:assert/strict";
import {parseManifest,boundedPdf,MAX_PDF_BYTES} from "../dist/publicPrecedent/manifest.js";

const row={path:"2024_1_100_110",year:2024,title:"Synthetic",bench:"Panel",neutralCitation:"2024 INSC 1",reporterCitation:null,decisionDate:"2024-02-01"};
test("reviewed manifest is bounded, rejects conflicts and collapses exact repeats",()=>{
  assert.deepEqual(parseManifest([row,row]),[row]);
  for(const change of [{path:"../file"},{year:2020},{decisionDate:"2024-02-31"},{path:"2024_1_100_120"},{title:"Conflict"}])
    assert.throws(()=>parseManifest([row,{...row,...change}]));
  assert.throws(()=>parseManifest(Array(751).fill(row)));
});
test("PDF stream enforces actual byte count even without a length header",async()=>{
  assert.equal((await boundedPdf(new Response("%PDF-test"))).toString(),"%PDF-test");
  await assert.rejects(boundedPdf(new Response("html")),/Expected PDF/);
  await assert.rejects(boundedPdf(new Response(new Uint8Array(MAX_PDF_BYTES+1))),/byte limit/);
});
