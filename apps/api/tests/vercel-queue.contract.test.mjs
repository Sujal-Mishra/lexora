import test from "node:test";
import assert from "node:assert/strict";
import {queueEnabled,producerEnabled,notifyFinalizedDocument,deliveryReceipt,consumeWake,OCR_QUEUE_TOPIC,OCR_RECOVERY_NAME,OCR_RECOVERY_CRON} from "../dist/services/hostedWake.js";
const env={LEXORA_PROTECTED_PREVIEW:"1",LEXORA_AUTH_MODE:"developer",LEXORA_OCR_QUEUE_ENABLED:"1",LEXORA_STORAGE_MODE:"blob",LEXORA_OCR_PROVIDER:"remote",LEXORA_HOSTED_INGESTION_READY:"1"};
const message={version:1,kind:"wake"};
const meta={messageId:"msg_fixture",topicName:OCR_QUEUE_TOPIC,deliveryCount:1};
test("OCR outage preserves retry and wakes pending indexes only on valid enabled deliveries",async()=>{
 const ids=[];
 const deliver=(body,enabled)=>consumeWake(body,meta,async()=>{throw Error("OCR offline");},
   async()=>null,undefined,{...env,LEXORA_RETRIEVAL_ENABLED:enabled},async id=>{ids.push(id);});
 assert.equal(await deliver({},"1"),"invalid");
 await assert.rejects(deliver(message,"0"),/OCR offline/);
 assert.deepEqual(ids,[]);
 await assert.rejects(deliver(message,"1"),/OCR offline/);
 assert.deepEqual(ids,[meta.messageId]);
});
const scheduled={scheduleId:"sch_fixture",executionId:"schx_fixture",name:OCR_RECOVERY_NAME,namespace:"default",scheduledAt:new Date().toISOString(),expression:OCR_RECOVERY_CRON,source:"static"};
test("producer and consumer gates are fail-closed independently",()=>{
 assert.equal(queueEnabled({}),false);assert.equal(producerEnabled({}),false);
 assert.equal(queueEnabled({...env,LEXORA_ISOLATED_HOSTED_PROOF:"1",VERCEL_ENV:"production"}),false);
 assert.equal(queueEnabled({...env,LEXORA_ISOLATED_HOSTED_PROOF:"1"}),false);
 assert.equal(queueEnabled({...env,LEXORA_ISOLATED_HOSTED_PROOF:"1",VERCEL_ENV:"preview"}),true);
 assert.equal(queueEnabled({...env,LEXORA_HOSTED_INGESTION_READY:"0"}),true);
 assert.equal(producerEnabled({...env,LEXORA_HOSTED_INGESTION_READY:"0"}),false);
 for(const key of ["LEXORA_PROTECTED_PREVIEW","LEXORA_AUTH_MODE","LEXORA_OCR_QUEUE_ENABLED","LEXORA_STORAGE_MODE","LEXORA_OCR_PROVIDER"])assert.equal(queueEnabled({...env,[key]:"wrong"}),false);
});
test("only committed document wake hint, no identity/file data, stable idempotency on publish retries",async()=>{
 const sends=[];const publish=async(...args)=>sends.push(args);
 const id="11111111-1111-4111-8111-111111111111";
 assert.equal(await notifyFinalizedDocument(id,publish,env),true);
 assert.equal(await notifyFinalizedDocument(id,publish,env),true);
 assert.equal(sends.length,2);
 assert.equal(sends[0][0],OCR_QUEUE_TOPIC);assert.deepEqual(sends[0][1],message);
 assert.equal(sends[0][2].idempotencyKey,sends[1][2].idempotencyKey);
 assert.equal(sends[0][2].idempotencyKey.includes(id),false);
 assert.equal(sends[0][2].region,"iad1");assert.equal(sends[0][2].retentionSeconds,86400);
 assert.equal(await notifyFinalizedDocument(id,publish,{...env,LEXORA_HOSTED_INGESTION_READY:"0"}),false);
 assert.equal(await notifyFinalizedDocument("invalid",publish,env),false);assert.equal(sends.length,2);
});
test("publish failure is nonfatal after durable commit; recovery schedule remains valid",async()=>{
 assert.equal(await notifyFinalizedDocument("11111111-1111-4111-8111-111111111111",async()=>{throw Error("synthetic outage")},env),false);
 assert.match(deliveryReceipt(scheduled,meta),/^vercel-schedule:[a-f0-9]{64}$/);
 let processed=0;assert.equal(await consumeWake(scheduled,meta,async()=>{processed++;return true},async()=>null,async()=>assert.fail("unexpected publish"),env),"processed");
 assert.equal(processed,1);
});
test("strict message shape, provider topic/occurrence, no caller-supplied scope or payload",()=>{
 assert.match(deliveryReceipt(message,meta),/^vercel-queue:[a-f0-9]{64}$/);
 for(const bad of [null,[],{}, {...message,tenantId:"fake"},{...message,documentId:"fake"},{...message,version:2},{...scheduled,payload:{}},{...scheduled,name:"wrong"},{...scheduled,source:"dynamic"},{...scheduled,scheduledAt:"1900-01-01T00:00:00Z"},{...scheduled,expression:"* * * * *"}])assert.equal(deliveryReceipt(bad,meta),null);
 assert.equal(deliveryReceipt(message,{...meta,topicName:"other"}),null);
 assert.equal(deliveryReceipt(message,{...meta,messageId:"a b"}),null);
 assert.equal(deliveryReceipt(message,{...meta,deliveryCount:0}),null);
});
test("duplicate message and schedule deliveries use identical receipt and chain key; stale lease recovery delayed",async()=>{
 const receipts=new Set(),sends=[];let claims=0;
 const run=async(receipt)=>{if(receipts.has(receipt))return false;receipts.add(receipt);claims++;return true};
 const publish=async(...args)=>sends.push(args);
 const due=async()=>new Date(Date.now()+80_000);
 await consumeWake(message,meta,run,due,publish,env);
 await consumeWake(message,{...meta,deliveryCount:2},run,due,publish,env);
 assert.equal(claims,1);assert.equal(sends.length,2);assert.equal(sends[0][2].idempotencyKey,sends[1][2].idempotencyKey);
 assert.ok(sends[0][2].delaySeconds>=79&&sends[0][2].delaySeconds<=81);
 await consumeWake(scheduled,meta,run,due,publish,env);
 await consumeWake(scheduled,{...meta,messageId:"different_retry_id"},run,due,publish,env);
 assert.equal(claims,2);assert.equal(sends[2][2].idempotencyKey,sends[3][2].idempotencyKey);
});
test("disabled/invalid delivery cannot touch DB; worker errors propagate for bounded provider retries",async()=>{
 const no=async()=>assert.fail("DB or queue touched");
 assert.equal(await consumeWake(message,meta,no,no,no,{}),"disabled");
 assert.equal(await consumeWake({...message,documentId:"x"},meta,no,no,no,env),"invalid");
 await assert.rejects(consumeWake(message,meta,async()=>{throw Error("synthetic worker busy")},no,no,env),/worker busy/);
});
test("chain delay bounded; failed continuation preserves database retry and periodic recovery",async()=>{
 const delays=[];const run=async()=>true;
 const publish=async(_topic,_message,opts)=>delays.push(opts.delaySeconds);
 await consumeWake(message,meta,run,async()=>new Date(Date.now()-5000),publish,env);
 await consumeWake(message,{...meta,messageId:"msg_second"},run,async()=>new Date(Date.now()+900000),publish,env);
 assert.deepEqual(delays,[5,300]);
 assert.equal(await consumeWake(message,meta,run,async()=>new Date(Date.now()+1000),async()=>{throw Error("synthetic outage")},env),"processed");
});

import {readFileSync,mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {indexQueueEnabled,wakeIndexer,consumeIndexWake,INDEX_QUEUE_TOPIC} from "../dist/services/hostedWake.js";
import {fetchModel,uploadModel} from "../dist/hostedSearchModel.js";
const indexEnv={...env,LEXORA_RETRIEVAL_ENABLED:"1"},indexMessage={version:1,kind:"index"},indexMeta={messageId:"msg_index",topicName:INDEX_QUEUE_TOPIC,deliveryCount:1};
test("search indexing wake needs both the queue and passage search enabled, and carries no document data",async()=>{
 assert.equal(indexQueueEnabled(env),false);assert.equal(indexQueueEnabled({...indexEnv,LEXORA_OCR_QUEUE_ENABLED:"0"}),false);assert.equal(indexQueueEnabled(indexEnv),true);
 const sends=[];const publish=async(...args)=>sends.push(args);
 assert.equal(await wakeIndexer("cause",new Date(),publish,env),false);
 assert.equal(await wakeIndexer("cause",new Date(),publish,indexEnv),true);
 assert.equal(await wakeIndexer("cause",new Date(Date.now()+900_000),publish,indexEnv),true);
 assert.equal(sends.length,2);assert.equal(sends[0][0],INDEX_QUEUE_TOPIC);assert.deepEqual(sends[0][1],indexMessage);
 assert.equal(sends[0][2].delaySeconds,undefined);assert.equal(sends[1][2].delaySeconds,300);
 assert.equal(sends[0][2].idempotencyKey,sends[1][2].idempotencyKey);
 assert.equal(await wakeIndexer("cause",new Date(),async()=>{throw Error("synthetic outage")},indexEnv),false);
});
test("an indexing wake works only when something is due and continues in a new function while work is left",async()=>{
 const no=async()=>assert.fail("unexpected work");
 assert.equal(await consumeIndexWake(indexMessage,indexMeta,no,no,no,env),"disabled");
 for(const bad of [null,{},{...indexMessage,documentId:"x"},message])assert.equal(await consumeIndexWake(bad,indexMeta,no,no,no,indexEnv),"invalid");
 assert.equal(await consumeIndexWake(indexMessage,meta,no,no,no,indexEnv),"invalid");
 assert.equal(await consumeIndexWake(indexMessage,indexMeta,no,async()=>null,no,indexEnv),"idle");
 let runs=0;const sends=[];const publish=async(...args)=>sends.push(args);
 const dues=[new Date(Date.now()-1),new Date(Date.now()-1)];
 assert.equal(await consumeIndexWake(indexMessage,indexMeta,async()=>{runs++},async()=>dues.shift()??null,publish,indexEnv),"processed");
 assert.equal(runs,1);assert.equal(sends.length,1);
 const last=[new Date(Date.now()-1)];
 await consumeIndexWake(indexMessage,indexMeta,async()=>{runs++},async()=>last.shift()??null,no,indexEnv);assert.equal(runs,2);
 // A document leased by another run, or waiting to be retried, is not touched early.
 await consumeIndexWake(indexMessage,indexMeta,no,async()=>new Date(Date.now()+60_000),publish,indexEnv);
 assert.ok(sends[1][2].delaySeconds>=59&&sends[1][2].delaySeconds<=60);
 await assert.rejects(consumeIndexWake(indexMessage,indexMeta,async()=>{throw Error("model missing")},async()=>new Date(0),no,indexEnv),/model missing/);
});
test("hosted configuration keeps the indexer private and triggered by its own topic",()=>{
 const config=JSON.parse(readFileSync(new URL("../../../vercel.json",import.meta.url),"utf8"));
 const indexer=config.functions["api/search-queue.ts"];
 assert.equal(indexer.experimentalTriggers[0].topic,INDEX_QUEUE_TOPIC);assert.equal(indexer.maxDuration,300);
 assert.equal(config.functions["api/ocr-queue.ts"].experimentalTriggers[0].topic,OCR_QUEUE_TOPIC);
 for(const fn of Object.values(config.functions)){
   assert.ok(fn.excludeFiles.includes(".ocr-runtime/**"));
   assert.ok(fn.excludeFiles.includes(".e5-assets/**"));
 }
 for(const key of ["api/index.ts","api/search-queue.ts"]){
   assert.ok(!config.functions[key].includeFiles.includes("model-uint8.onnx"));
   assert.ok(!config.functions[key].includeFiles.includes("tokenizer.json"));
 }
 assert.ok(config.functions["api/index.ts"].excludeFiles.includes("pdfjs-dist/**/*.map"));
 for(const fn of Object.values(config.functions))for(const key of ["includeFiles","excludeFiles"])assert.ok((fn[key]??"").length<=256);
});
test("only the approved model can be uploaded or placed in a build",async()=>{
 const dir=mkdtempSync(path.join(tmpdir(),"lexora-model-")),before=process.env.BLOB_READ_WRITE_TOKEN;
 process.env.BLOB_READ_WRITE_TOKEN="synthetic";
 try{
  writeFileSync(path.join(dir,"model-uint8.onnx"),"altered");
  await assert.rejects(uploadModel(dir,{head:async()=>assert.fail(),put:async()=>assert.fail()}),/not the approved version/);
  const body=()=>new Response("altered").body;
  await assert.rejects(fetchModel(path.join(dir,"out"),{get:async()=>({statusCode:200,stream:body()})}),/not the approved version/);
  await assert.rejects(fetchModel(path.join(dir,"out"),{get:async()=>null}),/not been uploaded/);
 }finally{rmSync(dir,{recursive:true});if(before===undefined)delete process.env.BLOB_READ_WRITE_TOKEN;else process.env.BLOB_READ_WRITE_TOKEN=before;}
});
