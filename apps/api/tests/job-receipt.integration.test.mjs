import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import pg from "pg";
const db=new URL(process.env.DATABASE_URL??"http://invalid");
assert.ok(process.env.LEXORA_ISOLATED_INGESTION_TEST==="1"&&db.hostname==="127.0.0.1"&&db.pathname==="/lexora_ingestion_fixture",
  "Receipt tests require the disposable loopback PostgreSQL fixture");
const {registerChambers}=await import("../dist/db/queries.js");
const {hashPassword}=await import("../dist/services/authService.js");
const {createLocalUpload,claimDocumentJob,failJob,getDocumentJob}=await import("../dist/db/documentJobs.js");
const {closeDatabase}=await import("../dist/db/index.js");
test("atomic schedule receipts dedupe across concurrent DB claims, later schedule recovers expired lease",async()=>{
  const pool=new pg.Pool({connectionString:process.env.DATABASE_URL});
  const tenant=await registerChambers({chamberName:"Synthetic receipt test",email:"fixture-"+randomUUID()+"@example.invalid",
    fullName:"Synthetic fixture",passwordHash:await hashPassword(randomUUID())});
  const tenantId=tenant.tenant.id, userId=tenant.user.id;
  const queue=()=>createLocalUpload({tenantId,userId,filename:"fixture.pdf",size:20,mimeType:"application/pdf",storageKey:"synthetic-only:"+randomUUID()});
  const id="fixture:"+randomUUID(),retry="fixture:"+randomUUID(),other="fixture:"+randomUUID();
  try{
    const first=await queue(),second=await queue();
    const both=await Promise.all([claimDocumentJob({tenantId},id),claimDocumentJob({tenantId},id)]);
    assert.equal(both.filter(Boolean).length,1);const claim=both.find(Boolean);
    const remaining=claim.document.id===first.id?second:first;
    assert.equal((await getDocumentJob(tenantId,remaining.id)).status,"queued");
    assert.equal(await claimDocumentJob({tenantId},id),null);
    assert.equal((await pool.query("select count(*)::int n from document_job_invocations where invocation_id=$1",[id])).rows[0].n,1);
    // A new occurrence can reclaim the same abandoned document, never a stale write.
    await pool.query("UPDATE document_jobs SET lease_until=clock_timestamp()-interval '1 second',next_attempt_at=clock_timestamp()-interval '10 seconds' WHERE document_id=$1",[claim.document.id]);
    const recovered=await claimDocumentJob({tenantId,documentId:claim.document.id},retry);
    assert.equal(recovered.job.attempts,2);
    assert.equal(await failJob(claim.job,"STALE",false),false);
    assert.equal(await failJob(recovered.job,"SYNTHETIC_TERMINAL",false),true);
    const rest=await claimDocumentJob({tenantId},other);
    assert.equal(rest.document.id,remaining.id);
    assert.equal(await failJob(rest.job,"SYNTHETIC_TERMINAL",false),true);
    assert.equal(await claimDocumentJob({tenantId},other),null);
  }finally{
    await pool.query("delete from document_job_invocations where invocation_id=any($1::varchar[])",[[id,retry,other]]);
    await pool.query("delete from tenants where id=$1",[tenantId]);await pool.end();await closeDatabase();
  }
});

