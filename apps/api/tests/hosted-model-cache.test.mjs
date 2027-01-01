import test from "node:test";
import assert from "node:assert/strict";
import {createReadStream} from "node:fs";
import {lstat,readFile} from "node:fs/promises";
import {join} from "node:path";
import {Readable} from "node:stream";
import {verifyHostedModelAssets,materializeHostedModel,HOSTED_E5_FILES} from "../dist/services/hostedModelCache.js";

const marker="lexora-private-check/00000000-0000-4000-8000-000000000001.txt";
const env={LEXORA_HOSTED_MODEL_CACHE:"1",BLOB_READ_WRITE_TOKEN:"vercel_blob_rw_testStore_secret",LEXORA_BLOB_PRIVATE_MARKER:marker};
const privateMeta=(key,size,type)=>({pathname:key,url:"https://teststore.private.blob.vercel-storage.com/"+key,size,contentType:type,etag:"synthetic-exact-etag"});
const keyOf=f=>"lexora-search-model/"+f.sha256+"/"+f.name;
const modelMeta=f=>privateMeta(keyOf(f),f.size,"application/octet-stream");
const defaultHead=async key=>{if(key===marker)return privateMeta(key,36,"text/plain");const f=HOSTED_E5_FILES.find(f=>key===keyOf(f));assert.ok(f);return modelMeta(f);};
const fail=()=>assert.fail("Provider must not be called");

test("hosted model requires explicit flag and exact scoped token/marker",async()=>{
  for(const bad of [{...env,LEXORA_HOSTED_MODEL_CACHE:"0"},{...env,BLOB_READ_WRITE_TOKEN:"fake"},{...env,LEXORA_BLOB_PRIVATE_MARKER:"other.txt"}])
    await assert.rejects(verifyHostedModelAssets(bad,{head:fail,get:fail}),/configuration|explicitly/);
});
test("public or wrong-store marker rejects before any model download",async()=>{
  await assert.rejects(verifyHostedModelAssets(env,{head:async()=>({...privateMeta(marker,36,"text/plain"),url:"https://teststore.public.blob.vercel-storage.com/"+marker}),get:fail}),/marker/);
});
test("wrong model origin or size rejects before materializing",async()=>{
  const one=HOSTED_E5_FILES[0];
  for(const blob of [{...modelMeta(one),url:"https://other.private.blob.vercel-storage.com/"+keyOf(one)},{...modelMeta(one),size:one.size+1},{...modelMeta(one),etag:"different"}]){
    await assert.rejects(materializeHostedModel(env,{head:defaultHead,get:async()=>({statusCode:200,blob,headers:new Headers(),stream:new Response("bad").body})}),/metadata/);
  }
});
test("truncated model fails byte-and-digest verification, no fallback",async()=>{
  const one=HOSTED_E5_FILES[0];
  await assert.rejects(verifyHostedModelAssets(env,{head:defaultHead,get:async()=>({statusCode:200,blob:modelMeta(one),headers:new Headers(),stream:new Response("bad").body})}),/integrity/);
});
test("oversize stream is cancelled at pinned byte ceiling",async()=>{
  const one=HOSTED_E5_FILES[0];let count=0,canceled=false;
  const stream=new ReadableStream({pull(controller){count++;controller.enqueue(new Uint8Array(1024*1024));},cancel(){canceled=true;}});
  await assert.rejects(verifyHostedModelAssets(env,{head:defaultHead,get:async()=>({statusCode:200,blob:modelMeta(one),headers:new Headers(),stream})}),/byte budget/);
  assert.ok(count<=Math.ceil(one.size/(1024*1024))+2);
  assert.ok(canceled);
});
test("real pinned assets stream to private temporary files and dispose cleanly",{skip:!process.env.E5_ASSETS_DIR,timeout:60000},async()=>{
  const dir=process.env.E5_ASSETS_DIR;let reads=0;
  const provider={head:defaultHead,get:async key=>{
    const file=HOSTED_E5_FILES.find(f=>key===keyOf(f));assert.ok(file);reads++;
    return {statusCode:200,blob:{...modelMeta(file),size:0,etag:"W/"+modelMeta(file).etag},headers:new Headers({"content-encoding":"br"}),stream:Readable.toWeb(createReadStream(join(dir,file.name)))};
  }};
  const result=await materializeHostedModel(env,provider);
  try{
    assert.equal(reads,2);
    for(const file of HOSTED_E5_FILES){
      const st=await lstat(join(result.directory,file.name));
      assert.equal(st.size,file.size);
      if(process.platform!=="win32")assert.equal(st.mode&0o077,0);
    }
    // Real native E5 uses the same graph, tokenizer and embedding space from this cache.
    const {createE5Embedder}=await import("../dist/services/embeddingService.js");
    const model=await createE5Embedder({assetsDir:result.directory});
    try{const vectors=await model.embedQueries(["court order","न्यायालय आदेश"]);assert.equal(vectors.length,2);assert.ok(vectors.every(v=>v.length===384&&v.every(Number.isFinite)));}
    finally{await model.dispose();}
  }finally{await result.dispose();}
  await assert.rejects(lstat(result.directory),{code:"ENOENT"});
});

test("warm runtime shares one model download and native session across concurrent searches",async()=>{
  const {createRetrievalRuntime}=await import("../dist/services/retrievalEmbeddingRuntime.js");
  let downloads=0,starts=0,disposes=0,removes=0;
  let release;const gate=new Promise(r=>{release=r;});
  const fake={dispose:async()=>{disposes++;}};
  const runtime=createRetrievalRuntime({env:{VERCEL:"1",LEXORA_RETRIEVAL_ENABLED:"1"},
    materialize:async()=>{downloads++;await gate;return {directory:"/synthetic-cache",dispose:async()=>{removes++;}};},
    embed:async options=>{starts++;assert.equal(options.assetsDir,"/synthetic-cache");return fake;}
  });
  const waits=Array.from({length:12},()=>runtime.get());
  assert.equal(downloads,1);assert.equal(starts,0);release();
  assert.ok((await Promise.all(waits)).every(model=>model===fake));assert.equal(starts,1);
  assert.equal(await runtime.get(),fake);assert.equal(downloads,1);
  await runtime.dispose();assert.equal(disposes,1);assert.equal(removes,1);
});
test("failure cleans assets, coalesces concurrent requests, and backs off before retry",async()=>{
  const {createRetrievalRuntime}=await import("../dist/services/retrievalEmbeddingRuntime.js");
  let now=1,downloads=0,removes=0;
  const runtime=createRetrievalRuntime({env:{VERCEL:"1",LEXORA_RETRIEVAL_ENABLED:"1"},now:()=>now,
    materialize:async()=>{downloads++;return {directory:"/synthetic",dispose:async()=>{removes++;}};},
    embed:async()=>{throw Error("sensitive internal failure");}
  });
  const results=await Promise.allSettled(Array.from({length:5},()=>runtime.get()));
  assert.ok(results.every(r=>r.status==="rejected"&&r.reason.message==="EMBEDDER_UNAVAILABLE"));
  assert.equal(downloads,1);assert.equal(removes,1);
  await assert.rejects(runtime.get(),/EMBEDDER_UNAVAILABLE/);assert.equal(downloads,1);
  now+=30001;await assert.rejects(runtime.get(),/EMBEDDER_UNAVAILABLE/);assert.equal(downloads,2);assert.equal(removes,2);
});
test("disabled and explicit local mode never access private hosted Blob",async()=>{
  const {createRetrievalRuntime}=await import("../dist/services/retrievalEmbeddingRuntime.js");
  const disabled=createRetrievalRuntime({env:{LEXORA_RETRIEVAL_ENABLED:"0",VERCEL:"1"},materialize:fail,embed:fail});
  await assert.rejects(disabled.get(),/EMBEDDER_UNAVAILABLE/);
  const model={dispose:async()=>{}};
  const local=createRetrievalRuntime({env:{LEXORA_RETRIEVAL_ENABLED:"1",E5_ASSETS_DIR:"/local-assets"},materialize:fail,
    embed:async options=>{assert.equal(options.assetsDir,"/local-assets");return model;}});
  assert.equal(await local.get(),model);await local.dispose();
});
