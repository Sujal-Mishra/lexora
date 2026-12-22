#!/usr/bin/env node
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { createE5Embedder, E5_MAX_TOKENS } from "../dist/services/embeddingService.js";
import { chunkLegalDocument } from "../dist/services/legalChunker.js";

const { values } = parseArgs({ options: {
  assets: { type: "string" }, variant: { type: "string", default: "int8" },
  output: { type: "string" }, threads: { type: "string", default: "4" },
  batch: { type: "string", default: "8" },
} });
if (!values.assets || !values.output || !["int8","fp32"].includes(values.variant)) {
  throw new Error("Provide --assets ABSOLUTE_PATH --variant int8|fp32 --output FILE.");
}
const started = performance.now();
const fixturePath = new URL("../tests/fixtures/e5-bilingual-legal.synthetic.json", import.meta.url);
const fixtureBytes = await fs.readFile(fixturePath);
const fixture = JSON.parse(fixtureBytes.toString("utf8"));
const stats = (numbers) => {
  const sorted = [...numbers].sort((a,b) => a-b);
  const q = (p) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
  return { count: sorted.length, min: sorted[0], p50: q(0.5), p95: q(0.95), max: sorted.at(-1),
    mean: sorted.reduce((n,x)=>n+x,0)/sorted.length };
};
const dot = (a,b) => a.reduce((s,x,i) => s+x*b[i], 0);
const norm = (v) => Math.sqrt(dot(v,v));
const engine = await createE5Embedder({
  assetsDir: values.assets, variant: values.variant, threads: Number(values.threads), batchSize: Number(values.batch),
});
const initialized = performance.now();
try {
  const warmStart = performance.now();
  await engine.embedQueries(["synthetic warm-up only"]);
  const warmupMs = performance.now()-warmStart;
  const beginDocuments = performance.now();
  const docVectors = await engine.embedDocuments(fixture.documents.map((d)=>d.text));
  const documentsMs = performance.now()-beginDocuments;
  const queries = [...fixture.queries, ...fixture.citationQueries];
  const queryVectors = [];
  const queryMs = [];
  for (const query of queries) {
    const t = performance.now();
    queryVectors.push((await engine.embedQueries([query.text]))[0]);
    queryMs.push(performance.now()-t);
  }
  for (const v of [...docVectors,...queryVectors]) {
    if (v.length!==384 || !v.every(Number.isFinite) || Math.abs(norm(v)-1)>1e-6)
      throw new Error("Invalid embedding vector.");
  }
  const retested = (await engine.embedQueries([queries[0].text]))[0];
  const deterministicMaxAbsDiff = Math.max(...retested.map((x,i)=>Math.abs(x-queryVectors[0][i])));

  function rank(qIndex, lang) {
    return fixture.documents.map((d,i)=>({id:d.id,topic:d.topic,language:d.language,score:dot(queryVectors[qIndex], docVectors[i])}))
      .filter((r)=>lang==="all" || r.language===lang)
      .sort((a,b)=>b.score-a.score || a.id.localeCompare(b.id));
  }
  const rows = [];
  for (let i=0;i<queries.length;i++) {
    const query=queries[i];
    const languages = i<fixture.queries.length ? ["en","hi","all"] : ["all"];
    for (const targetLanguage of languages) {
      const gold=fixture.documents.filter((d)=>d.topic===query.topic&&(targetLanguage==="all"||d.language===targetLanguage)).map((d)=>d.id);
      const ranked=rank(i,targetLanguage);
      const positions=gold.map((id)=>1+ranked.findIndex((r)=>r.id===id));
      rows.push({queryId:query.id,sourceLanguage:query.language,targetLanguage,group:i<fixture.queries.length?"semantic":"citation",
        gold,positions,top10:ranked.slice(0,10).map(({id,score})=>({id,score}))});
    }
  }
  const metrics = (rs) => {
    const mean = (xs)=>xs.reduce((s,x)=>s+x,0)/xs.length;
    const recall = (k)=>mean(rs.map((r)=>r.positions.filter((p)=>p<=k).length/r.gold.length));
    const mrr = mean(rs.map((r)=>1/Math.min(...r.positions)));
    const ndcg = mean(rs.map((r)=>{
      const dcg=r.positions.reduce((s,p)=>s+(p<=10?1/Math.log2(p+1):0),0);
      const idcg=r.gold.reduce((s,_,i)=>s+1/Math.log2(i+2),0);
      return dcg/idcg;
    }));
    return {queries:rs.length, recall1:recall(1),recall3:recall(3),recall5:recall(5),recall10:recall(10),mrr,ndcg10:ndcg};
  };
  const semantic = rows.filter((r)=>r.group==="semantic");
  const cohorts = {};
  for (const source of ["en","hi"]) for (const target of ["en","hi","all"]) {
    cohorts[source+"->"+target] = metrics(semantic.filter((r)=>r.sourceLanguage===source&&r.targetLanguage===target));
  }
  cohorts["semantic-target-language"] = metrics(semantic.filter((r)=>r.targetLanguage!=="all"));
  cohorts["semantic-all"] = metrics(semantic.filter((r)=>r.targetLanguage==="all"));
  cohorts.citation=metrics(rows.filter((r)=>r.group==="citation"));

  // Strict real-tokenizer validation directly through the chunker, plus
  // representative near-ceiling passage timings not used in ranking scores.
  const pages=[
    { page:1,text:"Section 9. Synthetic procedure\n"+"A party submitted written notice and the hearing record. ".repeat(130)},
    { page:2,text:"धारा ९: काल्पनिक प्रक्रिया\n"+"पक्षकार ने लिखित सूचना और सुनवाई का अभिलेख प्रस्तुत किया। ".repeat(130)},
  ];
  const chStart=performance.now();
  const chunked=chunkLegalDocument(pages,{documentId:"synthetic-long-e5",maxTokens:384,targetTokens:352,tokenCounter:engine.tokenCounter});
  const chunkingMs=performance.now()-chStart;
  if (chunked.requiresTokenizerVerification || chunked.children.some((c)=>c.tokenCount>384||c.tokenCount!==engine.tokenCounter.count(c.embeddingText)))
    throw new Error("Real tokenizer chunk budget violation.");
  const longInputs=chunked.children.filter((c)=>c.tokenCount>=300).slice(0,4);
  if (longInputs.length<2) throw new Error("Missing near-ceiling synthetic chunks.");
  const longStarted=performance.now();
  await engine.embedDocuments(longInputs.map((c)=>c.embeddingText));
  const longBatchMs=performance.now()-longStarted;
  let overlimitRejected=false;
  const deliberatelyLong="अधिकार और न्यायालय की सूचना। ".repeat(400);
  try {await engine.embedDocuments([deliberatelyLong]);}
  catch(e){if(e.name==="E5TokenLimitError") overlimitRejected=true; else throw e;}
  if (!overlimitRejected) throw new Error("Overlong input wasn't rejected.");
  const result={
    fixture:fixture.fixture,fixtureSha256:createHash("sha256").update(fixtureBytes).digest("hex"),
    variant:values.variant,metadata:engine.metadata,
    machine:{platform:process.platform,arch:process.arch,node:process.version,cpu:os.cpus()[0]?.model,
      logicalCpus:os.availableParallelism(),ramBytes:os.totalmem(),threads:Number(values.threads),batchSize:Number(values.batch)},
    performance:{coldInitializeMs:initialized-started,warmupMs,documentsMs,documentsPerSecond:1000*fixture.documents.length/documentsMs,
      perQueryLatencyMs:stats(queryMs),documentTokens:stats(fixture.documents.map((d)=>engine.tokenCounter.count(d.text))),
      queryTokens:stats(queries.map((q)=>engine.countQueryTokens(q.text))),chunkingMs,
      longBatchMs,longTokens:longInputs.map((c)=>c.tokenCount),
      peakProcessRssMiB:process.resourceUsage().maxRSS/1024,deterministicMaxAbsDiff,overlimitRejected},
    chunking:{children:chunked.children.length,maxTokens:Math.max(...chunked.children.map(c=>c.tokenCount)),counterId:chunked.counterId},
    cohorts,rows,
    vectors:{documents:fixture.documents.map((d,i)=>({id:d.id,vector:docVectors[i]})),queries:queries.map((q,i)=>({id:q.id,vector:queryVectors[i]}))}
  };
  await fs.writeFile(values.output,JSON.stringify(result,null,2)+"\n",{flag:"wx"});
  console.log(JSON.stringify({variant:result.variant,metadata:result.metadata,documents:fixture.documents.length,queries:queries.length,
    performance:result.performance,chunking:result.chunking,cohorts:result.cohorts},null,2));
} finally { await engine.dispose(); }
