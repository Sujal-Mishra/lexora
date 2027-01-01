import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import pg from "pg";
import { put as clientPut } from "@vercel/blob/client";
import { head, del, BlobNotFoundError } from "@vercel/blob";
import { devanagariFixture, pdf } from "../tests/fixtures/scan.mjs";

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const syntheticPrefix="Synthetic hosted proof ";
const invalid=message=>{throw Error(message)};
function check(condition,message){if(!condition)invalid(message)}

/** No generic DATABASE_URL, API base URI or real account can select a target. */
export function proofConfig(env){
  check(env.LEXORA_RUN_HOSTED_PROOF==="1","Explicit hosted synthetic proof opt-in required");
  const origin=env.LEXORA_PROOF_ORIGIN;
  const expectedHost=env.LEXORA_PROOF_EXPECTED_DEPLOYMENT_HOST;
  check(typeof origin==="string"&&/^https:\/\/lexora-[a-z0-9]+-[a-z0-9-]+\.vercel\.app$/.test(origin)&&!origin.includes("-git-")&&new URL(origin).hostname===expectedHost,
    "Exact unique Vercel deployment host required (no aliases)");
  const connection=env.LEXORA_PROOF_DATABASE_URL;
  let db;try{db=new URL(connection)}catch{invalid("Dedicated proof DATABASE_URL required")}
  const direct=env.LEXORA_PROOF_EXPECTED_DB_HOST;
  check(typeof direct==="string"&&/^ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech$/.test(direct)&&!direct.includes("-pooler.")&&
    /^(postgres|postgresql):$/.test(db.protocol)&&db.hostname===direct&&db.pathname==="/lexora"&&db.username&&db.password&&db.hash===""&&
    ["require","verify-full"].includes(db.searchParams.get("sslmode")),"Exact direct schema-only Neon proof host and database required");
  const tenant=env.LEXORA_PROOF_TENANT_ID,user=env.LEXORA_PROOF_USER_ID,chamber=env.LEXORA_PROOF_CHAMBER;
  check(uuid.test(tenant??"")&&uuid.test(user??"")&&chamber?.startsWith(syntheticPrefix)&&chamber.length<=120,"Explicit synthetic fixture owner required");
  const storeId=env.LEXORA_PROOF_EXPECTED_STORE_ID,blobToken=env.LEXORA_PROOF_BLOB_TOKEN,marker=env.LEXORA_PROOF_BLOB_MARKER;
  check(/^[a-zA-Z0-9]+$/.test(storeId??"")&&blobToken?.startsWith("vercel_blob_rw_"+storeId+"_")&&
    /^lexora-private-check\/[a-f0-9-]{36}\.txt$/.test(marker??""),"Exact approved private development Blob store required");
  const name=env.LEXORA_PROOF_DEVELOPER_NAME,password=env.LEXORA_PROOF_DEVELOPER_PASSWORD;
  check(name?.startsWith("synthetic-proof-")&&password?.length>=16,"Synthetic developer credential required");
  const mode=env.LEXORA_PROOF_MODE??"queue";
  check(["queue","schedule"].includes(mode),"Unknown proof mode");
  return {origin,connection,direct,tenant,user,chamber,storeId,blobToken,marker,name,password,mode};
}

async function precheck(pool,c){
  const result=(await pool.query("select current_database() as db, (select count(*)::int from tenants) tenants, "+
    "(select count(*)::int from users) users, (select count(*)::int from documents) docs, "+
    "(select count(*)::int from document_uploads) uploads, "+
    "(select count(*)::int from tenants t join users u on u.tenant_id=t.id where t.id=$1 and u.id=$2 and t.name=$3 and u.email like '%@example.invalid') fixture",
    [c.tenant,c.user,c.chamber])).rows[0];
  check(result.db==="lexora"&&result.tenants===1&&result.users===1&&result.docs===0&&result.uploads===0&&result.fixture===1,
    "Proof database must contain only the exact synthetic fixture account and no documents/uploads");
}
async function checkedPrivateBlob(c,key){
  const meta=await head(key,{token:c.blobToken,abortSignal:AbortSignal.timeout(30_000)});
  const url=new URL(meta.url);
  check(meta.pathname===key&&url.protocol==="https:"&&url.hostname===(c.storeId+".private.blob.vercel-storage.com").toLowerCase()&&url.pathname==="/"+key,
    "Unexpected private Blob metadata");
  return meta;
}
async function jsonResponse(response,status,phase){
  check(status.includes(response.status),phase+" returned HTTP "+response.status);
  check(response.headers.get("content-type")?.includes("application/json"),phase+" did not return JSON");
  return response.json();
}
async function countReceipts(pool,prefix){
  return (await pool.query("select count(*)::int n from document_job_invocations where invocation_id like $1",[prefix+":%"])).rows[0].n;
}
async function resultFor(pool,c,id){
  return (await pool.query("select j.status as job_status,j.attempts,d.status as doc_status,e.page_results,s.model_used,r.status as index_status "+
    "from documents d join document_jobs j on j.document_id=d.id and j.tenant_id=d.tenant_id "+
    "left join document_extractions e on e.document_id=d.id and e.tenant_id=d.tenant_id "+
    "left join document_summaries s on s.document_id=d.id "+
    "left join retrieval_indexes r on r.document_id=d.id and r.tenant_id=d.tenant_id "+
    "where d.id=$1 and d.tenant_id=$2",[id,c.tenant])).rows[0];
}
async function poll(pool,c,id){
  const end=Date.now()+480_000;
  while(Date.now()<end){
    const data=await resultFor(pool,c,id);
    if(data?.job_status==="failed"||data?.index_status==="failed")invalid("Hosted OCR or indexing reached a terminal failure");
    if(data?.job_status==="succeeded"&&data?.doc_status==="ready"&&data?.index_status==="ready")return data;
    await wait(4_000);
  }
  invalid("Hosted OCR or indexing did not complete within bounded proof window");
}
async function cleanup(pool,c,id,filename,keys){
  if(!id)return;
  // Do not remove input bytes under a potentially still-active worker or
  // destroy evidence of a failed proof. Leave the failed isolated fixture for
  // explicit inspection/cleanup instead.
  const data=await resultFor(pool,c,id);
  if(data?.job_status!=="succeeded"||data?.index_status!=="ready")invalid("Fixture retained for inspection; not safely terminal");
  const matched=(await pool.query("select count(*)::int n from documents where id=$1 and tenant_id=$2 and filename=$3",[id,c.tenant,filename])).rows[0].n;
  check(matched===1,"Cleanup refused mismatched fixture");
  for(const key of keys)try{await del(key,{token:c.blobToken,abortSignal:AbortSignal.timeout(30_000)})}catch(e){if(!(e instanceof BlobNotFoundError))invalid("Exact synthetic Blob cleanup failed");}
  await pool.query("delete from documents where id=$1 and tenant_id=$2 and filename=$3",[id,c.tenant,filename]);
  check((await pool.query("select count(*)::int n from documents where id=$1 and tenant_id=$2",[id,c.tenant])).rows[0].n===0,"Exact synthetic document cleanup failed");
}

export async function runProof(c) {
  let sid="",id=null,phase="scope checks",finished=false;
  const keys=new Set(),filename="synthetic-proof-"+randomUUID()+".pdf";
  const pool=new pg.Pool({connectionString:c.connection,max:2,connectionTimeoutMillis:8000,query_timeout:10000,statement_timeout:10000});
  const request=(path,{method="GET",body,cookie=true}={})=>{
    const url=new URL(path,c.origin);
    check(url.origin===c.origin,"Cross-origin proof request refused");
    return fetch(url,{method,signal:AbortSignal.timeout(35_000),redirect:"error",headers:{
      "Origin":c.origin,...(cookie&&sid?{Cookie:sid}:{}),...(body?{"Content-Type":"application/json"}:{})},
      ...(body?{body:JSON.stringify(body)}:{})});
  };
  try{
    await precheck(pool,c);
    const marker=await checkedPrivateBlob(c,c.marker);
    check(marker.contentType==="text/plain"&&marker.size>=1&&marker.size<=256,"Invalid private store marker");
    phase="developer auth and route isolation";
    const config=await jsonResponse(await request("/api/auth/config",{cookie:false}),[200],"auth config");
    check(config.mode==="developer"&&!config.registrationEnabled,"Public registration is not closed");
    for(const route of ["/api/documents","/api/search/config"]){
      check((await request(route,{cookie:false})).status===401,"Unauthenticated API was not denied");
    }
    check((await request("/api/auth/register",{method:"POST",body:{},cookie:false})).status===403,"Registration endpoint was not denied");
    const login=await request("/api/auth/login",{method:"POST",body:{name:c.name,password:c.password},cookie:false});
    const who=await jsonResponse(login,[200],"proof login");
    check(who.user?.id===c.user&&who.user?.tenantId===c.tenant,"Authenticated tenant mismatches proof database");
    const cookie=login.headers.getSetCookie?.().find(value=>value.startsWith("lexora_session="));
    check(cookie?.includes("HttpOnly")&&cookie?.includes("Secure"),"Secure browser session missing");
    sid=cookie.split(";")[0];
    for(const route of ["/api/ocr-queue","/api/search-queue"]){
      // Direct HTTP requests (even logged-in) must not be routed to workers.
      check([401,403,404,405].includes((await request(route,{method:"POST",body:{version:1,kind:"wake"}})).status),"Direct worker HTTP invocation was not denied");
    }
    const upload=await jsonResponse(await request("/api/documents/upload-config"),[200],"upload config");
    const search=await jsonResponse(await request("/api/search/config"),[200],"search config");
    check(upload.mode==="blob"&&upload.enabled&&search.passageSearchEnabled,"Private upload or retrieval not enabled");
    const receiptPrefix=c.mode==="queue"?"vercel-queue":"vercel-schedule";
    const receiptsBefore=await countReceipts(pool,receiptPrefix);
    phase="synthetic private Blob upload";
    const bytes=pdf([devanagariFixture(true)]);
    const reservation=await jsonResponse(await request("/api/documents/uploads/initiate",{method:"POST",body:{filename,size:bytes.length,mimeType:"application/pdf"}}),[201],"initiate");
    check(uuid.test(reservation.uploadId)&&reservation.pathname==="blob/staging/"+c.tenant+"/"+reservation.uploadId+".pdf","Reservation scope mismatched");
    const stage=reservation.pathname,final="blob/final/"+c.tenant+"/"+reservation.uploadId+".pdf";
    keys.add(stage);keys.add(final);
    await clientPut(stage,new File([bytes],filename,{type:"application/pdf"}),{access:"private",token:reservation.clientToken,contentType:"application/pdf",multipart:false,abortSignal:AbortSignal.timeout(60_000)});
    if(c.mode==="queue"){
      phase="API finalization and duplicate retry";
      const both=await Promise.all([
        request("/api/documents/uploads/"+reservation.uploadId+"/finalize",{method:"POST"}),
        request("/api/documents/uploads/"+reservation.uploadId+"/finalize",{method:"POST"})]);
      check(both.map(x=>x.status).sort().join(",")==="200,201","Duplicate finalization failed idempotency check");
      const [a,b]=await Promise.all(both.map(x=>jsonResponse(x,[200,201],"finalize")));
      check(a.id===reservation.uploadId&&b.id===a.id,"Duplicate finalization changed document identity");
      id=a.id;
    } else {
      phase="isolated lost-wake/expired-lease fault fixture";
      // Do not alter project env or worker configuration. Commit an explicitly
      // scoped synthetic job without publishing a wake, then expire its test
      // lease to simulate process interruption. A genuine provider schedule
      // occurrence must recover it. This is not a process-level kill.
      Object.assign(process.env,{DATABASE_URL:c.connection,LEXORA_STORAGE_MODE:"blob",BLOB_READ_WRITE_TOKEN:c.blobToken,LEXORA_BLOB_PRIVATE_MARKER:c.marker});
      const {finalizeUpload,claimDocumentJob,failJob}=await import("../dist/db/documentJobs.js");
      const {storageService}=await import("../dist/services/storageService.js");
      const {closeDatabase}=await import("../dist/db/index.js");
      try{
        const finalized=await finalizeUpload(c.tenant,c.user,reservation.uploadId,r=>storageService.promoteUpload(r));
        check(finalized?.created&&finalized.document.id===reservation.uploadId,"Fault fixture finalization failed");
        id=finalized.document.id;
        const claim=await claimDocumentJob({tenantId:c.tenant,documentId:id},"fixture:"+randomUUID());
        check(claim?.document.id===id&&claim.job.attempts===1,"Fault fixture claim failed");
        const result=await pool.query("update document_jobs set lease_until=clock_timestamp()-interval '1 second',next_attempt_at=clock_timestamp()-interval '10 seconds' where document_id=$1 and tenant_id=$2 and status='running' and lease_token=$3",[id,c.tenant,claim.job.leaseToken]);
        check(result.rowCount===1,"Fault fixture expiry failed");
        console.log("FAULT FIXTURE READY: manually run the approved candidate's static recovery schedule once; do not activate any global/production schedule.");
        const state=await poll(pool,c,id);
        check(state.attempts===2&&await failJob(claim.job,"STALE",false)===false,"Recovery did not fence the old attempt");
      } finally {await closeDatabase();}
    }
    phase="provider completion and evidence";
    const state=await poll(pool,c,id);
    const page=state.page_results?.[0];
    check(page?.page===1&&page?.source==="ocr"&&page.text.includes("123/2026")&&page.text.includes("15/01/2027")&&/\u0928\u094d\u092f\u093e\u092f\u093e\u0932\u092f/u.test(page.text),
      "Synthetic Hindi/English OCR evidence mismatched");
    check(/remote native Tesseract/i.test(state.model_used??""),"Remote OCR provenance missing");
    check(await countReceipts(pool,receiptPrefix)>receiptsBefore,"New genuine provider receipt not observed");
    const counts=(await pool.query("select (select count(*)::int from document_jobs where document_id=$1 and tenant_id=$2) jobs, "+
      "(select count(*)::int from document_extractions where document_id=$1 and tenant_id=$2) extractions, "+
      "(select count(*)::int from retrieval_indexes where document_id=$1 and tenant_id=$2 and status='ready') indexes",[id,c.tenant])).rows[0];
    check(counts.jobs===1&&counts.extractions===1&&counts.indexes===1,"Duplicate or partial persisted extraction/index");
    const original=await request("/api/documents/"+id+"/file");
    check(original.status===200&&Buffer.from(await original.arrayBuffer()).equals(bytes),"Hosted original differs from synthetic input");
    check((await request("/api/documents/"+id+"/file",{cookie:false})).status===401,"Unauthenticated original API was not denied");
    const meta=await checkedPrivateBlob(c,final);
    check([401,403,404].includes((await fetch(meta.url,{redirect:"error",signal:AbortSignal.timeout(15000)})).status),"Direct private Blob read was not denied");
    phase="page-linked bilingual hybrid search";
    for(const query of ["CASE NO. 123/2026","\u0928\u094d\u092f\u093e\u092f\u093e\u0932\u092f \u0906\u0926\u0947\u0936"]){
      const result=await jsonResponse(await request("/api/search/passages",{method:"POST",body:{query,documentId:id,mode:"hybrid",limit:5}}),[200],"search");
      check(result.mode==="hybrid"&&result.semanticIndexedDocuments===1&&result.indexedDocuments===1,"Expected actual hybrid retrieval");
      const hit=result.results?.find(x=>x.documentId===id&&Array.isArray(x.spans)&&x.spans.length>0&&x.spans.every(span=>span.page===1&&span.start>=0&&span.end>span.start));
      check(hit&&/^[a-f0-9]{64}$/.test(hit.id),"Source-linked passage result missing");
      const context=await jsonResponse(await request("/api/search/passages/"+hit.id+"/context"),[200],"source context");
      check(context.documentId===id&&context.context?.spans?.length>0&&context.context.spans.every(span=>span.page===1&&span.start>=0&&span.end>span.start)&&context.context.text===context.context.spans.map(span=>page.text.slice(span.start,span.end)).join("\n"),"Retrieval context not linked to original source");
    }
    finished=true;
    console.log(JSON.stringify({proof:c.mode,jobAttempts:state.attempts,counts,originalIdentical:true,privateBlobDenied:true,providerReceiptObserved:true,hybridBilingual:true,sourceContext:true,elapsed:"bounded"}));
  } catch(e) {
    // Error objects from remote clients may hold headers or credentials. Do not log them.
    console.error("Hosted synthetic proof failed during "+phase+". Inspect only redacted counts/logs and the isolated fixture.");
    process.exitCode=1;
  } finally {
    if(sid)await request("/api/auth/logout",{method:"POST"}).catch(()=>{});
    if(finished)try{await cleanup(pool,c,id,filename,keys);console.log("Exact successful synthetic upload removed.");}catch{console.error("Exact fixture cleanup requires inspection.");process.exitCode=1;}
    else if(keys.size)console.error("Isolated synthetic fixture retained for investigation; cleanup only its exact keys and records when safe.");
    await pool.end().catch(()=>{});
  }
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{await runProof(proofConfig(process.env));}
  catch{console.error("Hosted proof refused configuration; no work started.");process.exitCode=1;}
}
