import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { PublicPrecedentStore } from "../dist/publicPrecedent/store.js";
import { createE5Embedder } from "../dist/services/embeddingService.js";

// One direct query, one paraphrase and one Hindi query per reviewed subject.
// Labels are neutral citation numbers, never indexed as query examples.
const queries = [
  [148,"telecom distributor commission"],[148,"Is withholding required on prepaid SIM discounts?"],
  [148,"मोबाइल वितरक के कमीशन पर स्रोत पर कर कटौती"],
  [354,"labelling chocolate manufacture"],[354,"Can putting labels on confectionery amount to making a product?"],
  [354,"चॉकलेट पर लेबल लगाना क्या निर्माण है"],
  [470,"central excise valuation packaging"],[470,"When does retail sale price determine duty on packaged goods?"],
  [470,"पैक किए गए माल का खुदरा मूल्य और उत्पाद शुल्क"],
  [53,"income tax reassessment"],[53,"When can a completed assessment be reopened for escaped income?"],
  [53,"आयकर का पुनर्मूल्यांकन और नोटिस"],
  [781,"banking securities income tax"],[781,"How should a bank account for its investments for tax purposes?"],
  [781,"बैंक की प्रतिभूतियों पर आयकर"]
];
const file=process.argv[2];
assert.ok(file && (await stat(file)).size<=2_000_000,"Supply the bounded selector output");
const rows=JSON.parse(await readFile(file,"utf8"));
assert.equal(rows.length,5);
assert.equal(new Set(rows.map(r=>r.sourceSha256)).size,5);
assert.deepEqual(rows.map(r=>r.neutralCitation).sort(),[...new Set(queries.map(([id])=>"2024 INSC "+id))].sort());
process.env.LEXORA_PUBLIC_PRECEDENT_ENABLED="1";
const store=await PublicPrecedentStore.open(); // in-memory, never reads private DATABASE_URL
let model;
try {
  model=await createE5Embedder({assetsDir:resolve(process.env.E5_ASSETS_DIR||".e5-assets"),variant:"int8",threads:2,batchSize:8});
  for(const row of rows){
    assert.equal(row.pages.length,3);
    assert.equal((await store.ingest(row,model)).status,"indexed");
    assert.equal((await store.ingest(row,model)).status,"unchanged");
    const filter={country:"IN",court:row.court,year:row.year,citation:row.neutralCitation,query:row.neutralCitation,mode:"lexical"};
    const hits=(await store.search(filter)).results;
    assert.ok(hits.length);
    for(const hit of hits){
      assert.equal(hit.neutralCitation,row.neutralCitation);
      assert.equal(hit.source.url,row.sourceUrl);
      assert.equal(hit.source.sha256,row.sourceSha256);
      assert.ok(hit.spans.every(s=>row.pages.some(p=>p.page===s.page)));
    }
    for(const change of [{year:2023},{court:"Other"},{citation:"2024 INSC 99999"}])
      assert.equal((await store.search({...filter,...change})).results.length,0);
  }
  console.log(await store.stats());
  for(const mode of ["lexical","semantic","hybrid"]){
    const times=[],ranks=[];
    for(const [id,query] of queries){
      const start=performance.now();
      const response=await store.search({country:"IN",query,mode,limit:25},model);
      times.push(performance.now()-start);
      assert.equal(response.mode,mode);
      const cases=[...new Set(response.results.map(r=>r.neutralCitation))];
      ranks.push(cases.indexOf("2024 INSC "+id)+1);
    }
    times.sort((a,b)=>a-b);
    console.log(JSON.stringify({mode,ranks,top1:ranks.filter(r=>r===1).length,top3:ranks.filter(r=>r>0&&r<=3).length,
      mrr:ranks.reduce((sum,r)=>sum+(r?1/r:0),0)/queries.length,p50:times[7],p95:times[14]}));
  }
}finally{await model?.dispose();await store.close();}
