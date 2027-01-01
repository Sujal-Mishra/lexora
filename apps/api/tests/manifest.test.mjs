import test from "node:test";
import assert from "node:assert/strict";
import {parseManifest,boundedPdf,MAX_PDF_BYTES} from "../dist/publicPrecedent/manifest.js";

const row={path:"2024_1_100_110",year:2024,title:"Synthetic",bench:"Panel",neutralCitation:"2024 INSC 1",reporterCitation:null,decisionDate:"2024-02-01",expectedSha256:"a".repeat(64)};
test("reviewed manifest is bounded, rejects conflicts and collapses exact repeats",()=>{
  assert.deepEqual(parseManifest([row,row]),[row]);
  for(const change of [{path:"../file"},{year:2020},{decisionDate:"2024-02-31"},{path:"2024_1_100_120"},{title:"Conflict"}])
    assert.throws(()=>parseManifest([row,{...row,...change}]));
  assert.throws(()=>parseManifest(Array(751).fill(row)));
  for(const bad of [{...row,expectedSha256:undefined},{...row,expectedSha256:"abc"},{...row,expectedSha256:"g".repeat(64)}]) assert.throws(()=>parseManifest([bad]));
  assert.throws(()=>parseManifest([row,{...row,expectedSha256:"b".repeat(64)}]));
});
test("PDF stream enforces actual byte count even without a length header",async()=>{
  assert.equal((await boundedPdf(new Response("%PDF-test"))).toString(),"%PDF-test");
  await assert.rejects(boundedPdf(new Response("html")),/Expected PDF/);
  await assert.rejects(boundedPdf(new Response(new Uint8Array(MAX_PDF_BYTES+1))),/byte limit/);
});

import {createHash} from "node:crypto";
import {mkdtemp,readFile,readdir,writeFile,rm} from "node:fs/promises";
import path from "node:path";
import {tmpdir} from "node:os";
import {loadReviewedPdf,ingestReviewedPrecedent,SourceIntegrityError} from "../dist/publicPrecedent/reviewedImporter.js";
import {PublicPrecedentStore} from "../dist/publicPrecedent/store.js";

function syntheticPdf(text) {
  const content="BT /F1 12 Tf 40 700 Td (JUDGMENT / ORDER OF THE SUPREME COURT) Tj 0 -18 Td ("+text+") Tj ET";
  const objects=["<< /Type /Catalog /Pages 2 0 R >>","<< /Type /Pages /Kids [3 0 R] /Count 1 >>","<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>","<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>","<< /Length "+Buffer.byteLength(content)+" >>\nstream\n"+content+"\nendstream"];
  let pdf="%PDF-1.4\n";const offsets=[0];
  objects.forEach((object,i)=>{offsets.push(Buffer.byteLength(pdf));pdf+=(i+1)+" 0 obj\n"+object+"\nendobj\n";});
  const xref=Buffer.byteLength(pdf);
  pdf+="xref\n0 "+offsets.length+"\n0000000000 65535 f \n"+offsets.slice(1).map(n=>String(n).padStart(10,"0")+" 00000 n \n").join("")+"trailer\n<< /Size "+offsets.length+" /Root 1 0 R >>\nstartxref\n"+xref+"\n%%EOF\n";
  return Buffer.from(pdf);
}
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
test("downloaded and cached PDFs checked before publication, parsing, embedding, or active-edition replacement",{timeout:120000},async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"lexora-reviewed-pdf-"));
  process.env.LEXORA_PUBLIC_PRECEDENT_ENABLED="1";
  const db=await PublicPrecedentStore.open();
  let embeds=0,downloads=0;
  const vector=()=>Array.from({length:384},(_,i)=>Number(i===0));
  const embedder={modelId:"fixture",revision:"1",quantization:"fixture",embeddingSpace:"reviewed-integrity-test",tokenCounter:{id:"fixture-count",count:s=>Math.ceil(s.length/2)+2},embedDocuments:async a=>{embeds+=a.length;return a.map(vector);},embedQueries:async a=>a.map(vector)};
  const good=syntheticPdf("Synthetic reviewed evidence about property and payment.");
  const substitute=syntheticPdf("Synthetic substituted evidence about unrelated liabilities.");
  const entry={...row,expectedSha256:sha(good)};
  const file=path.join(root,entry.path+"_EN.pdf");
  const sourceFetch=bytes=>async(url,options)=>{
    downloads++;
    assert.equal(url,"https://indian-supreme-court-judgments.s3.ap-south-1.amazonaws.com/data/pdf/year=2024/english/2024_1_100_110_EN.pdf");
    assert.equal(options.redirect,"error");
    return new Response(bytes);
  };
  const offline=async()=>{throw new Error("cached path unexpectedly requested network");};
  try {
    await assert.rejects(ingestReviewedPrecedent(entry,root,db,embedder,"2026-12-31",sourceFetch(substitute)),SourceIntegrityError);
    await assert.rejects(loadReviewedPdf(entry,root,sourceFetch(Buffer.from("not a PDF"))),SourceIntegrityError);
    assert.equal(embeds,0);
    assert.deepEqual(await readdir(root),[]);
    assert.equal((await db.lookup("IN",entry.neutralCitation)).records.length,0);
    const initial=await ingestReviewedPrecedent(entry,root,db,embedder,"2026-12-31",sourceFetch(good));
    assert.equal(initial.status,"indexed");
    assert.deepEqual(await readFile(file),good);
    assert.deepEqual(await readdir(root),[entry.path+"_EN.pdf"]);
    assert.equal((await db.lookup("IN",entry.neutralCitation)).records[0].sourceSha256,entry.expectedSha256);
    const cached=await ingestReviewedPrecedent(entry,root,db,embedder,"2026-12-31",offline);
    assert.equal(cached.status,"unchanged");
    const embeddingsBefore=embeds;
    await writeFile(file,substitute);
    await assert.rejects(ingestReviewedPrecedent(entry,root,db,embedder,"2026-12-31",offline),SourceIntegrityError);
    assert.equal(embeds,embeddingsBefore);
    assert.equal(downloads,3);
    assert.deepEqual(await readFile(file),substitute); // operator must explicitly quarantine
    const active=await db.search({country:"IN",query:"property",mode:"lexical"});
    assert.ok(active.results.length);
    assert.equal(active.results[0].editionId,initial.editionId);
    assert.ok(active.results.every(hit=>!hit.text.includes("substituted")));
    await assert.rejects(loadReviewedPdf({...entry,path:"../escape"},root,offline));
  } finally {await db.close();delete process.env.LEXORA_PUBLIC_PRECEDENT_ENABLED;assert.ok(path.dirname(path.resolve(root))===path.resolve(tmpdir())&&path.basename(root).startsWith("lexora-reviewed-pdf-"));await rm(root,{recursive:true,force:true});}
});
