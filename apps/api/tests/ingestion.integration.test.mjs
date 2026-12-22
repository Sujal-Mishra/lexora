
import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import pg from "pg";
import {head,del,BlobNotFoundError} from "@vercel/blob";
import {put as clientPut} from "@vercel/blob/client";

const db=new URL(process.env.DATABASE_URL||"http://invalid");
const storeId=process.env.LEXORA_BLOB_REAL_TEST_STORE_ID;
const token=process.env.BLOB_READ_WRITE_TOKEN;
assert.ok(process.env.LEXORA_ISOLATED_INGESTION_TEST==="1"&&process.env.LEXORA_BLOB_REAL_TEST==="1"&&
 db.hostname==="127.0.0.1"&&db.pathname==="/lexora_ingestion_fixture"&&
 storeId&&/^[a-z0-9]+$/i.test(storeId)&&token?.startsWith("vercel_blob_rw_"+storeId+"_")&&
 /^lexora-private-check\/[a-f0-9-]{36}\.txt$/.test(process.env.LEXORA_BLOB_PRIVATE_MARKER||""),
 "Run only against dedicated local PostgreSQL and explicitly authorized dedicated Blob store");
process.env.LEXORA_AUTH_MODE="public";process.env.LEXORA_STORAGE_MODE="blob";
const {default:app}=await import("../dist/app.js");
const {closeDatabase}=await import("../dist/db/index.js");
const {ownedUpload,claimDocumentJob,heartbeatJob,completeJob,failJob,getDocumentJob,MAX_PENDING_UPLOADS}=await import("../dist/db/documentJobs.js");
const {cleanupOneExpiredUpload}=await import("../dist/worker.js");
const {storageService,stagingPath,finalPath,MAX_FILE_SIZE}=await import("../dist/services/storageService.js");
const opts={token,abortSignal:AbortSignal.timeout(30_000)};
function pdf(){
 const content="BT /F1 12 Tf 40 700 Td (Lexora synthetic storage fixture.) Tj ET";
 const objects=["<< /Type /Catalog /Pages 2 0 R >>","<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
 "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
 "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
 "<< /Length "+Buffer.byteLength(content)+" >>\nstream\n"+content+"\nendstream"];
 let data="%PDF-1.4\n";const offsets=[0];objects.forEach((o,i)=>{offsets.push(Buffer.byteLength(data));data+=(i+1)+" 0 obj\n"+o+"\nendobj\n"});
 const xref=Buffer.byteLength(data);data+="xref\n0 "+offsets.length+"\n0000000000 65535 f \n"+offsets.slice(1).map(x=>String(x).padStart(10,"0")+" 00000 n \n").join("")+"trailer\n<< /Size "+offsets.length+" /Root 1 0 R >>\nstartxref\n"+xref+"\n%%EOF\n";
 return Buffer.from(data);
}
test("real private Blob: scoped transfer, immutable final, authenticated stream, idempotency and cleanup",async()=>{
 const pool=new pg.Pool({connectionString:process.env.DATABASE_URL}),tenants=[],keys=new Set();
 const sample=pdf();
 const request=(path,auth,method="GET",body)=>app.request("/api"+path,{method,headers:{...(auth?{Authorization:"Bearer "+auth}:{}),...(body===undefined?{}:{"Content-Type":"application/json"})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 async function register(label){const r=await app.request("/api/auth/register",{method:"POST",headers:{"Content-Type":"application/json","X-Lexora-Client":"mobile"},body:JSON.stringify({email:label+"-"+randomUUID()+"@example.invalid",password:"synthetic-integration-password",fullName:label,chamberName:"Synthetic "+label})});assert.equal(r.status,201);const v=await r.json();tenants.push(v.user.tenantId);return v;}
 async function initiate(a){const r=await request("/documents/uploads/initiate",a.token,"POST",{filename:"synthetic.pdf",size:sample.length,mimeType:"application/pdf"});assert.equal(r.status,201);const u=await r.json();assert.ok(u.clientToken.startsWith("vercel_blob_client_"+storeId+"_"));assert.equal(u.pathname,stagingPath(a.user.tenantId,u.uploadId,"application/pdf"));u.final=finalPath(a.user.tenantId,u.uploadId,"application/pdf");keys.add(u.pathname);keys.add(u.final);return u;}
 const upload=(u,bytes=sample,target=u.pathname,type="application/pdf")=>clientPut(target,new File([bytes],"synthetic.pdf",{type}),{access:"private",token:u.clientToken,contentType:type,multipart:false,abortSignal:AbortSignal.timeout(40000)});
 const finalize=(a,u)=>request("/documents/uploads/"+u.uploadId+"/finalize",a.token,"POST");
 const exists=async key=>{try{return await head(key,{token,abortSignal:AbortSignal.timeout(30000)});}catch(e){if(e instanceof BlobNotFoundError)return null;throw e;}};
 try{
   await storageService.assertPrivateStore();
   const a=await register("alpha"),b=await register("beta");
   const cfg=await (await request("/documents/upload-config",a.token)).json();assert.equal(cfg.mode,"blob");assert.equal(cfg.enabled,true);assert.equal(cfg.maxBytes,MAX_FILE_SIZE);
   assert.equal((await request("/documents/uploads/initiate",null,"POST",{})).status,401);
   const u=await initiate(a);
   assert.equal((await finalize(b,u)).status,404);
   assert.equal((await finalize(a,u)).status,409);
   await assert.rejects(()=>upload(u,sample,u.final));
   await assert.rejects(()=>upload(u,Buffer.concat([sample,Buffer.from("TOO MUCH")]),u.pathname));
   await upload(u);
   await assert.rejects(()=>upload(u,Buffer.alloc(sample.length,65)));
   const results=await Promise.all([finalize(a,u),finalize(a,u)]);
   assert.deepEqual(results.map(r=>r.status).sort(),[200,201]);
   const doc=await results[0].json();assert.equal(doc.id,u.uploadId);assert.equal(doc.storageKey,undefined);assert.equal(doc.storageEtag,undefined);
   const meta=await exists(u.final);assert.ok(meta);assert.equal(meta.size,sample.length);assert.equal(meta.contentType,"application/pdf");
   const anonymous=await fetch(meta.url,{redirect:"manual",signal:AbortSignal.timeout(15000)});assert.ok([401,403,404].includes(anonymous.status));await anonymous.body?.cancel();
   const original=await request("/documents/"+doc.id+"/file",a.token);assert.equal(original.status,200);assert.deepEqual(Buffer.from(await original.arrayBuffer()),sample);
   assert.equal((await request("/documents/"+doc.id+"/file",b.token)).status,404);
   assert.equal(await storageService.openFile(b.user.tenantId,u.final),null);assert.equal(await storageService.openFile(a.user.tenantId,u.pathname),null);
   assert.equal((await pool.query("select count(*)::int n from document_jobs where document_id=$1",[doc.id])).rows[0].n,1);
   const scope={tenantId:a.user.tenantId,documentId:doc.id};const claims=await Promise.all([claimDocumentJob(scope),claimDocumentJob(scope)]);assert.equal(claims.filter(Boolean).length,1);
   const first=claims.find(Boolean);assert.ok(await heartbeatJob(first.job,22));
   await pool.query("UPDATE document_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE document_id=$1",[scope.documentId]);
   const next=await claimDocumentJob(scope);assert.equal(next.job.attempts,2);assert.equal(await failJob(first.job,"STALE",true),false);
   const metadata={courtName:"Unknown court",category:"other",detectedProvisions:[],keyTakeaways:["Synthetic marker"],pages:1,concordance:"N/A",rawText:"Synthetic actual text",pageResults:[{page:1,text:"Synthetic actual text",source:"text-layer",confidence:null}],warnings:[],summaryText:"Synthetic excerpt",executiveSummary:"Synthetic test only",modelUsed:"Fixture"};
   assert.equal(await completeJob(next.job,metadata),true);assert.equal((await getDocumentJob(scope.tenantId,scope.documentId)).status,"succeeded");
   // Simulate a lost DB commit after a real immutable provider write.
   const interrupted=await initiate(a);await upload(interrupted);
   const staged=await ownedUpload(a.user.tenantId,a.user.id,interrupted.uploadId);
   const promoted=await storageService.promoteUpload(staged);assert.equal(promoted.storageKey,interrupted.final);
   const recovered=await finalize(a,interrupted);assert.equal(recovered.status,201);
   assert.equal((await exists(interrupted.final)).etag,promoted.etag);
   const invalid=await initiate(a);await upload(invalid,Buffer.alloc(sample.length,65));
   assert.equal((await finalize(a,invalid)).status,409);assert.equal(await exists(invalid.final),null);
   // In this synthetic-only fixture, backdate token expiry to exercise cleanup now.
   await pool.query("UPDATE document_uploads SET token_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[u.uploadId]);
   assert.equal(await cleanupOneExpiredUpload(),true);assert.equal(await exists(u.pathname),null);assert.ok(await exists(u.final));
   await pool.query("UPDATE document_uploads SET expires_at=clock_timestamp()-interval '1 second',token_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[invalid.uploadId]);
   assert.equal((await finalize(a,invalid)).status,409);assert.equal(await cleanupOneExpiredUpload(),true);assert.equal(await exists(invalid.pathname),null);
   // Additional reservations allocate no cloud files and prove the quota limit.
   for(let n=0;n<MAX_PENDING_UPLOADS;n++)await initiate(b);
   assert.equal((await request("/documents/uploads/initiate",b.token,"POST",{filename:"extra.pdf",size:sample.length,mimeType:"application/pdf"})).status,429);
   console.log("REAL BLOB PASS: synthetic PDF upload, scoped replay/oversize denied, immutable/idempotent finalization, anonymous provider 403, tenant authorization, exact bytes, quota, cleanup, durable job.");
 }finally{
   for(const key of keys){try{await del(key,{token,abortSignal:AbortSignal.timeout(30000)});}catch(e){if(!(e instanceof BlobNotFoundError))console.error("Synthetic object cleanup needs retry");}}
   for(const id of tenants)await pool.query("DELETE FROM tenants WHERE id=$1",[id]);
   await pool.end();await closeDatabase();
 }
});

