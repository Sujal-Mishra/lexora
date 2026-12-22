import test from "node:test";
import assert from "node:assert/strict";
import {createCanvas} from "@napi-rs/canvas";
import {REMOTE_LIMITS,RemoteOcrSession,configuredProvider} from "../dist/services/remoteOcr.js";
import {NATIVE_TESSERACT} from "../dist/services/nativeTesseract.js";
import {processDocumentOcr} from "../dist/services/ocrService.js";
import {createJobConsumer} from "../dist/jobConsumer.js";

const env={LEXORA_OCR_PROVIDER:"remote",LEXORA_OCR_REMOTE_ORIGIN:"https://synthetic.example.test",LEXORA_OCR_REMOTE_TOKEN:"synthetic-fixture-only-token-000000000000"};
const png=createCanvas(120,80).toBuffer("image/png");
const wrap=(obj,status=200)=>new Response(JSON.stringify(obj),{status,headers:{"Content-Type":"application/json"}});
const engine={engine:"tesseract-5.5.4",modelCommit:NATIVE_TESSERACT.modelRevision};
const failure=code=>e=>e?.code===code;
function mockResult(init,extra={}){
  const body=Buffer.from(init.body);
  return {pageId:init.headers["X-Page-Id"],...engine,
    width:body.readUInt32BE(16),height:body.readUInt32BE(20),text:"SYNTHETIC PAGE",confidence:93.5,
    words:[{text:"SYNTHETIC",confidence:93.5,bbox:[1,1,20,20]},{text:"PAGE",confidence:93.5,bbox:[21,1,30,20]}],timingMs:{decode:1,models:0,init:2,recognition:6,workerTotal:9,serverTotal:12},...extra};
}
function remote(fn, deadline=5000, signal=new AbortController().signal,config=env){
  return new RemoteOcrSession(signal,Date.now()+deadline,config,fn);
}
function temporarily(values,callback){
  const old={};for(const [key,value] of Object.entries(values)){old[key]=process.env[key];if(value===undefined)delete process.env[key];else process.env[key]=value;}
  return Promise.resolve().then(callback).finally(()=>{for(const [key,value] of Object.entries(old)){if(value===undefined)delete process.env[key];else process.env[key]=value;}});
}
test("remote explicit opt-in, fixed https origin, secret required; local is unchanged",()=>{
  assert.equal(configuredProvider({}),"native");
  assert.throws(()=>configuredProvider({LEXORA_OCR_PROVIDER:"bogus"}),failure("OCR_ENGINE_FAILURE"));
  for(const origin of ["http://service.example.test","https://u@service.example.test","https://service.example.test/other","https://service.example.test/?q=1","https://localhost/"])
    assert.throws(()=>remote(fetch,5000,new AbortController().signal,{...env,LEXORA_OCR_REMOTE_ORIGIN:origin}),failure("OCR_ENGINE_FAILURE"));
  assert.throws(()=>remote(fetch,5000,new AbortController().signal,{...env,LEXORA_OCR_REMOTE_TOKEN:""}),failure("OCR_ENGINE_FAILURE"));
});
test("remote POST sends exactly sanitized raster, random page ID, fixed bearer, no redirect",async()=>{
  const s=remote(async(url,init)=>{
    assert.equal(url.href,"https://synthetic.example.test/recognize");assert.equal(init.method,"POST");
    assert.equal(init.redirect,"error");assert.equal(init.headers.Authorization,"Bearer "+env.LEXORA_OCR_REMOTE_TOKEN);
    assert.equal(init.headers["Content-Type"],"image/png");
    assert.match(init.headers["X-Page-Id"],/^[0-9a-f-]{36}$/);
    assert.deepEqual(Buffer.from(init.body),png);
    return wrap(mockResult(init));
  });
  assert.deepEqual(await s.recognize(png),{text:"SYNTHETIC PAGE",confidence:93.5});
  const whitespace=remote(async(_,init)=>wrap(mockResult(init,{words:[{text:"SYNTHETIC",confidence:95,bbox:[1,1,20,20]},{text:" ",confidence:90,bbox:[1,1,21,20]}]})));
  assert.equal((await whitespace.recognize(png)).text,"SYNTHETIC PAGE");
});
test("health validates pinned engine/model/readiness and contract limits",async()=>{
  const response={...engine,ok:true,ready:true,maxBytes:REMOTE_LIMITS.bytes,maxPixels:REMOTE_LIMITS.pixels,maxWidth:REMOTE_LIMITS.width,maxHeight:REMOTE_LIMITS.height,timeoutMs:30000,languages:["eng","hin"]};
  const s=remote(async(url,init)=>{assert.equal(url.pathname,"/health");assert.equal(init.method,"GET");return wrap(response)});
  assert.match(await s.verify(),/Remote native Tesseract/);
  assert.match(await remote(async()=>wrap({...response,ready:false})).verify(),/cold model cache/);
  for(const extra of [{ready:"invalid"},{modelCommit:"wrong"},{maxBytes:20}])await assert.rejects(remote(async()=>wrap({...response,...extra})).verify(),failure("OCR_ENGINE_FAILURE"));
});
test("invalid response, mismatched IDs/dimensions/models, oversized body and words are rejected",async()=>{
  for(const extra of [{pageId:"wrong"},{modelCommit:"wrong"},{width:121},{confidence:101},{words:[{text:"X",confidence:90,bbox:[0,0,500,1]}]}])
    await assert.rejects(remote(async(_,init)=>wrap(mockResult(init,extra))).recognize(png),failure("OCR_ENGINE_FAILURE"));
  await assert.rejects(remote(async()=>new Response("x",{headers:{"Content-Type":"application/json","Content-Length":String(REMOTE_LIMITS.responseBytes+1)}})).recognize(png),failure("OCR_ENGINE_FAILURE"));
  await assert.rejects(remote(async()=>new Response("x",{headers:{"Content-Type":"text/plain"}})).recognize(png),failure("OCR_ENGINE_FAILURE"));
});
test("HTTP errors are bounded; no fallback and no sensitive upstream errors returned",async()=>{
  for(const [status,code] of [[400,"OCR_INVALID_FILE"],[413,"OCR_TOO_LARGE"],[415,"OCR_INVALID_FILE"],[429,"OCR_ENGINE_FAILURE"],[401,"OCR_ENGINE_FAILURE"],[503,"OCR_ENGINE_FAILURE"],[504,"OCR_TIMEOUT"]])
    await assert.rejects(remote(async()=>wrap({error:"SECRET UPSTREAM BODY"},status)).recognize(png),e=>failure(code)(e)&&!String(e).includes("SECRET"));
  let requests=0;
  await assert.rejects(remote(async(_url,init)=>{requests++;await new Promise((resolve,reject)=>init.signal.addEventListener("abort",()=>reject(new Error("sensitive")),{once:true}));},35).recognize(png),failure("OCR_TIMEOUT"));
  assert.equal(requests,1);
});
test("actual process isolation re-encodes image, uses remote provider exclusively and reports provenance",async()=>{
  await temporarily(env,async()=>{
    const previous=globalThis.fetch;let calls=0;
    globalThis.fetch=async(url,init)=>{calls++;
      const result=mockResult(init);assert.ok(result.width<=2600&&result.height<=3600&&result.width*result.height<=8_000_000);
      return wrap({...result,text:"SYNTHETIC OCR LINE",words:[{text:"SYNTHETIC",confidence:90,bbox:[1,1,20,20]}]});
    };
    try{
      const canvas=createCanvas(3000,3000);canvas.getContext("2d").fillRect(0,0,3000,3000);
      const result=await processDocumentOcr(canvas.toBuffer("image/png"),"synthetic.png");
      assert.equal(calls,1);assert.equal(result.pageResults[0].text,"SYNTHETIC OCR LINE");
      assert.equal(result.pageResults[0].source,"ocr");
      assert.match(result.modelUsed,/remote native Tesseract/);
      globalThis.fetch=async()=>wrap({error:"mock unavailable"},503);
      await assert.rejects(processDocumentOcr(png,"synthetic.png"),failure("OCR_ENGINE_FAILURE"));
    }finally{globalThis.fetch=previous;}
  });
});
test("standalone worker endpoint: default closed, bearer only, empty body, one attempt and busy response",async()=>{
  const key="synthetic-scheduler-only-token-0000000000";let runs=0,release;
  const app=createJobConsumer(async()=>{runs++;await new Promise(resolve=>{release=resolve});return true;});
  const req=(headers={},body)=>app.request("/jobs/run-one",{method:"POST",headers,...(body===undefined?{}:{body})});
  await temporarily({LEXORA_JOB_CONSUMER_ENABLED:undefined,LEXORA_JOB_CONSUMER_TOKEN:key,LEXORA_OCR_PROVIDER:"remote"},async()=>{
    assert.equal((await req()).status,503);
  });
  await temporarily({LEXORA_JOB_CONSUMER_ENABLED:"1",LEXORA_JOB_CONSUMER_TOKEN:key,LEXORA_OCR_PROVIDER:"remote"},async()=>{
    const auth={Authorization:"Bearer "+key};
    assert.equal((await req()).status,401);
    assert.equal((await req({Authorization:"Bearer wrong"})).status,401);
    assert.equal((await req(auth,'{"tenantId":"bad"}')).status,400);assert.equal(runs,0);
    const first=req(auth);for(let i=0;i<100&&!release;i++)await new Promise(r=>setTimeout(r,5));
    assert.equal(runs,1);assert.equal((await req(auth)).status,429);release();
    const response=await first;assert.equal(response.status,200);assert.deepEqual(await response.json(),{claimed:true});
    assert.equal(runs,1);
    const idle=createJobConsumer(async()=>false);
    assert.deepEqual(await(await idle.request("/jobs/run-one",{method:"POST",headers:auth})).json(),{claimed:false});
  });
});


test("Neon schedule path fails closed until explicitly verified and denies malformed/foreign deliveries",async()=>{
  const id="trigger-12345678-1234-1234-1234-123456789abc",inv="synthetic-invocation-123";
  const payload={version:1,invocation_id:inv,trigger:{type:"schedule",id,name:"fixture"},data:{scheduled_at:new Date().toISOString()},previous_attempts:[]};
  let calls=[];
  const app=createJobConsumer(async invocation=>{calls.push(invocation);return true;});
  const req=(body=payload,header=inv)=>app.request("/jobs/neon-schedule",{method:"POST",
    headers:{"Content-Type":"application/json",...(header?{"X-Neon-Trigger-Invocation-Id":header}:{})},body:JSON.stringify(body)});
  const config={LEXORA_JOB_CONSUMER_ENABLED:"1",LEXORA_OCR_PROVIDER:"remote",LEXORA_NEON_SCHEDULE_TRIGGER_ID:id};
  await temporarily({...config,LEXORA_NEON_TRIGGER_INGRESS:undefined},async()=>{assert.equal((await req()).status,503);});
  await temporarily({...config,LEXORA_NEON_TRIGGER_INGRESS:"verified-neon-only"},async()=>{
    assert.equal((await req(payload,"")).status,401);
    assert.equal((await req(payload,"other")).status,400);
    assert.equal((await req({...payload,version:2})).status,400);
    assert.equal((await req({...payload,trigger:{...payload.trigger,type:"storage_object_created"}})).status,400);
    assert.equal((await req({...payload,trigger:{...payload.trigger,id:"trigger-ffffffff-ffff-ffff-ffff-ffffffffffff"}})).status,400);
    assert.equal((await req({...payload,data:{scheduled_at:"1900-01-01T00:00:00Z"}})).status,400);
    assert.equal((await req({...payload,pad:"x".repeat(65_536)})).status,400);
    assert.equal(calls.length,0);
    assert.deepEqual(await(await req()).json(),{claimed:true});
    assert.deepEqual(calls,[id+":"+inv]);
  });
});

