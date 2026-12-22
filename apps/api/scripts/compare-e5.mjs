#!/usr/bin/env node
import fs from "node:fs/promises";
import { parseArgs } from "node:util";
const {values} = parseArgs({options:{fp32:{type:"string"},int8:{type:"string"},output:{type:"string"}}});
if(!values.fp32||!values.int8||!values.output) throw new Error("Provide --fp32 FILE --int8 FILE --output FILE.");
const a=JSON.parse(await fs.readFile(values.fp32,"utf8")), b=JSON.parse(await fs.readFile(values.int8,"utf8"));
if(a.variant!=="fp32"||b.variant!=="int8"||a.fixtureSha256!==b.fixtureSha256||
  a.metadata.modelId!==b.metadata.modelId||a.metadata.revision!==b.metadata.revision||
  a.metadata.tokenizerSha256!==b.metadata.tokenizerSha256||a.metadata.policy!==b.metadata.policy||
  JSON.stringify(a.machine)!==JSON.stringify(b.machine)) throw new Error("Unmatched comparison cohorts.");
const stats=(x)=>({n:x.length,min:Math.min(...x),mean:x.reduce((s,v)=>s+v,0)/x.length,max:Math.max(...x)});
const cosine=(x,y)=>x.reduce((s,v,i)=>s+v*y[i],0)/(Math.hypot(...x)*Math.hypot(...y));
const paired=kind=>{
  const sample=a.vectors[kind], other=new Map(b.vectors[kind].map(x=>[x.id,x.vector]));
  if(sample.length!==other.size||sample.some(x=>!other.has(x.id))) throw new Error("Unmatched vectors.");
  return sample.map(x=>({id:x.id,cosine:cosine(x.vector,other.get(x.id)),
    maxAbsoluteDifference:Math.max(...x.vector.map((v,i)=>Math.abs(v-other.get(x.id)[i])))}));
};
const key=x=>x.queryId+":"+x.targetLanguage+":"+x.group;
const ranks=new Map(b.rows.map(row=>[key(row),row]));
if(ranks.size!==a.rows.length||a.rows.some(row=>!ranks.has(key(row))))throw new Error("Unmatched ranking rows.");
const agreements=a.rows.map(row=>{
  const other=ranks.get(key(row));
  if(JSON.stringify(row.gold)!==JSON.stringify(other.gold))throw new Error("Unmatched relevance labels.");
  const top5=new Set(other.top10.slice(0,5).map(x=>x.id));
  return {queryId:row.queryId,targetLanguage:row.targetLanguage,group:row.group,
    sameTop1:row.top10[0].id===other.top10[0].id,
    top5Overlap:row.top10.slice(0,5).filter(x=>top5.has(x.id)).length/5,
    fp32GoldRanks:row.positions,int8GoldRanks:other.positions};
});
const docs=paired("documents"), queries=paired("queries");
const report={
  fixture:a.fixture,fixtureSha256:a.fixtureSha256,machine:a.machine,
  fp32:{metadata:a.metadata,performance:a.performance,cohorts:a.cohorts},
  int8:{metadata:b.metadata,performance:b.performance,cohorts:b.cohorts},
  vectorCosine:{documents:stats(docs.map(x=>x.cosine)),queries:stats(queries.map(x=>x.cosine))},
  maxAbsoluteVectorDifference:{documents:stats(docs.map(x=>x.maxAbsoluteDifference)),queries:stats(queries.map(x=>x.maxAbsoluteDifference))},
  rankAgreement:{top1:stats(agreements.map(x=>Number(x.sameTop1))),top5Overlap:stats(agreements.map(x=>x.top5Overlap))},
  cohortDifferences:Object.fromEntries(Object.keys(a.cohorts).map(key=>[key,
    {recall1:b.cohorts[key].recall1-a.cohorts[key].recall1,
    recall5:b.cohorts[key].recall5-a.cohorts[key].recall5,
    ndcg10:b.cohorts[key].ndcg10-a.cohorts[key].ndcg10}])),
  rows:agreements,perVector:{documents:docs,queries},
};
await fs.writeFile(values.output,JSON.stringify(report,null,2)+"\n",{flag:"wx"});
console.log(JSON.stringify({vectorCosine:report.vectorCosine,rankAgreement:report.rankAgreement,
  cohortDifferences:report.cohortDifferences},null,2));
