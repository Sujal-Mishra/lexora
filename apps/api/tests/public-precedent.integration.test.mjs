import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {PublicPrecedentStore} from "../dist/publicPrecedent/store.js";
import {createPublicPrecedentPreview} from "../dist/publicPrecedent/api.js";
const sha=s=>createHash("sha256").update(s).digest("hex");
const embed=(s)=>Array.from({length:384},(_,i)=>i===(/cheque|चेक|138/i.test(s)?0:1)?1:0);
const fixture={modelId:"test-fixture",revision:"1",quantization:"test",embeddingSpace:"test-vector-only",tokenCounter:{id:"test-counter",count:s=>Math.ceil(s.length/2)+2},embedDocuments:async a=>a.map(embed),embedQueries:async a=>a.map(embed)};
function source(country,text,citation="2024 INSC 1",edition="v1"){
  return {collection:"synthetic",country,jurisdiction:country+"-national",court:"Synthetic court "+country,bench:"Synthetic panel",benchStatus:"synthetic",courtLevel:"supreme",year:2024,decisionDate:"2024-03-01",neutralCitation:citation,caseId:"SYNTHETIC",reporterCitation:null,title:"Synthetic test only "+country,language:"en",topics:["cheque"],statutes:[{name:"Synthetic Act",section:"138"}],sourceUrl:"https://example.invalid/test.pdf",officialUrl:null,datasetUrl:"https://example.invalid",metadataUrl:"https://example.invalid/meta",license:"CC-BY-4.0",attribution:"Synthetic test only, not a real public judgment.",sourceEdition:edition,accessedAt:"2026-12-22",sourceSha256:sha(text),totalSourcePages:10,sourceCoverage:"excerpt",pages:[{page:3,text}]};
}
test("separate public schema, country/gate filters, revisions and takedown",{timeout:120000},async()=>{
  delete process.env.LEXORA_PUBLIC_PRECEDENT_ENABLED;
  await assert.rejects(()=>PublicPrecedentStore.open({synthetic:true}),/disabled/);
  process.env.LEXORA_PUBLIC_PRECEDENT_ENABLED="1";
  const db=await PublicPrecedentStore.open({synthetic:true});
  try{
    const inCase=source("IN","Section 138. Synthetic cheque notice. धारा १३८.");
    const first=await db.ingest(inCase,fixture);assert.equal(first.status,"indexed");
    const duplicate=await db.ingest(inCase,fixture);assert.equal(duplicate.status,"unchanged");
    await db.ingest(source("GB","Section 138. Synthetic foreign cheque evidence."),fixture);
    const hi=await db.ingest({...source("IN","धारा १३८. चेक की सूचना का सिंथेटिक उदाहरण।","2024 INSC 2"),language:"hi",caseId:"SYNTHETIC-HI"},fixture);
    const semantic=await db.search({country:"IN",query:"cheque notice"},fixture);
    assert.equal(semantic.mode,"semantic");assert.equal(semantic.rankPolicy,"semantic-first-exact-priority");
    assert.ok(semantic.results.some(r=>r.caseKey===hi.caseKey&&r.language==="hi"));
    const explicit=await db.search({country:"IN",query:"2024 INSC 1"},fixture);
    assert.equal(explicit.results[0].caseKey,first.caseKey);assert.equal(explicit.results[0].rank.exact,true);
    await assert.rejects(()=>db.ingest({...inCase,collection:"dattam_aws_sci"},fixture));
    const hit=await db.search({country:"IN",query:"धारा १३८",mode:"hybrid",statute:"Synthetic Act",section:"138"},fixture);
    assert.ok(hit.results.length);assert.ok(hit.results.every(r=>r.country==="IN"&&r.collection==="synthetic"));
    const inHit=hit.results.find(r=>r.caseKey===first.caseKey);assert.ok(inHit);assert.equal(inHit.spans[0].page,3);assert.equal(inHit.source.sha256,inCase.sourceSha256);
    // A question sharing no word with the judgments still gets the nearest in meaning, marked as such.
    const paraphrase=await db.search({country:"IN",query:"dishonoured banker instrument",mode:"hybrid"},fixture);
    assert.ok(paraphrase.results.length);assert.equal(paraphrase.mode,"hybrid");assert.equal(paraphrase.meaningOnly,true);
    assert.equal((await db.search({country:"IN",query:"cheque",mode:"hybrid"},fixture)).meaningOnly,false);
    // Meaning is not a lexical search; a semantic candidate with no returned
    // lexical or exact evidence still needs a no-word-match warning.
    const unrelated=await db.search({country:"IN",query:"zzqxv",mode:"semantic"},fixture);
    assert.ok(unrelated.results.length);
    assert.equal(unrelated.meaningOnly,true);
    assert.equal((await db.search({country:"IN",query:"cheque",mode:"semantic"},fixture)).meaningOnly,false);
    assert.equal((await db.search({country:"IN",query:"2024 INSC 1",mode:"semantic"},fixture)).meaningOnly,false);
    assert.equal((await db.search({country:"IN",query:"zzqxv",mode:"semantic",year:2023},fixture)).meaningOnly,false);
    // A Hindi question against English source passages must preserve the
    // intentional cross-language caveat, not imply lexical overlap is required.
    const hindiToEnglish=await db.search({country:"IN",query:"\u0915\u093e\u0928\u0942\u0928",mode:"semantic",language:"en"},fixture);
    assert.ok(hindiToEnglish.results.length);
    assert.equal(hindiToEnglish.meaningOnly,false);
    assert.equal((await db.search({country:"IN",query:"dishonoured banker instrument",mode:"lexical"},fixture)).results.length,0);
    const exact=await db.lookup("IN","2024INSC1");assert.equal(exact.records.length,1);assert.equal(exact.kind,"exact-case-identifier");
    assert.equal((await db.lookup("US","2024INSC1")).records.length,0);
    assert.equal((await db.lookup("IN","SYNTHETIC")).records.length,1);
    const api=createPublicPrecedentPreview(db,fixture);
    const request=(path,body)=>api.request(path,{method:"POST",body:JSON.stringify(body)});
    assert.equal((await request("/search",{query:"cheque"})).status,400);
    assert.equal((await request("/search",{country:"IN",query:"cheque",tenantId:"foreign"})).status,400);
    assert.equal((await request("/search",{country:"IN",query:"cheque",year:2023})).status,200);
    assert.equal((await (await request("/search",{country:"IN",query:"cheque",year:2023})).json()).results.length,0);
    assert.equal((await request("/lookup",{country:"IN",citation:"2024 INSC 1"})).status,200);
    const revision=await db.ingest(source("IN","Replacement synthetic evidence about property only.","2024 INSC 1","v2"),fixture);
    assert.equal(revision.caseKey,first.caseKey);assert.notEqual(revision.editionId,first.editionId);
    assert.equal((await db.ingest(inCase,fixture)).status,"historical");
    const updated=await db.search({country:"IN",query:"property",mode:"hybrid"},fixture);
    assert.ok(updated.results.filter(x=>x.caseKey===first.caseKey).every(x=>x.editionId===revision.editionId&&x.text.includes("Replacement")));assert.ok(updated.results.some(x=>x.editionId===revision.editionId));
    assert.equal(await db.takeDown(first.caseKey,"verified-error"),true);
    assert.equal((await db.lookup("IN","2024INSC1")).records.length,0);
    assert.ok((await db.search({country:"IN",query:"property",mode:"hybrid"},fixture)).results.every(r=>r.caseKey!==first.caseKey));
    await assert.rejects(()=>db.ingest(inCase,fixture),/Withdrawn/);
    assert.equal((await db.lookup("GB","2024INSC1")).records.length,1);
  }finally{await db.close();}
});
test("actual approved public Dattam source excerpts and pinned E5 retrieval",{skip:process.env.LEXORA_TEST_PUBLIC_REAL!=="1",timeout:240000},async()=>{
  const path=process.env.LEXORA_PUBLIC_SAMPLE_MANIFEST;assert.ok(path);
  const rows=JSON.parse(await readFile(path,"utf8"));
  assert.ok(rows.length>=1&&rows.length<=20);
  process.env.LEXORA_PUBLIC_PRECEDENT_ENABLED="1";
  const {createE5Embedder}=await import("../dist/services/embeddingService.js");
  const model=await createE5Embedder({assetsDir:process.env.E5_ASSETS_DIR,variant:"int8",threads:2,batchSize:8});
  const db=await PublicPrecedentStore.open();
  try{
    let chunks=0;
    for(const source of rows){const result=await db.ingest(source,model);assert.equal(result.status,"indexed");chunks+=result.chunks;
      assert.equal((await db.lookup("IN",source.neutralCitation)).records.length,1);assert.equal((await db.lookup("IN",source.caseId)).records.length,1);}
    const result=await db.search({country:"IN",court:"Supreme Court of India",year:2024,query:"central excise tax goods valuation",mode:"hybrid",limit:10},model);
    assert.equal(result.mode,"hybrid");assert.ok(result.results.length);assert.ok(result.results.every(r=>r.collection==="dattam_aws_sci"&&r.source.license==="CC-BY-4.0"&&r.source.coverage==="excerpt"&&r.source.sha256.length===64));
    const hindi=await db.search({country:"IN",query:"केंद्रीय उत्पाद शुल्क माल मूल्यांकन",limit:10},model);
    assert.equal(hindi.mode,"semantic");assert.ok(hindi.results.some(x=>x.language==="en"&&["2024 INSC 354","2024 INSC 470"].includes(x.neutralCitation)));
    const exact=await db.search({country:"IN",query:"2024 INSC 470",limit:3},model);assert.equal(exact.results[0].neutralCitation,"2024 INSC 470");assert.equal(exact.results[0].rank.exact,true);
    assert.equal((await db.search({country:"GB",query:"tax",mode:"lexical"})).results.length,0);
    console.info("Actual public sample",JSON.stringify({cases:rows.length,chunks,queryHits:result.results.length,firstCitation:result.results[0].neutralCitation}));
  }finally{await db.close();await model.dispose();}
});
