import { handleCallback } from "@vercel/queue";
import pg from "pg";
import { inArray, sql } from "drizzle-orm";
import {database} from "../db/index.js";
import {documentJobs} from "../db/schema.js";
import {runOneDocumentJob,cleanupOneExpiredUpload} from "../worker.js";
import {verifyConfiguredOcrRuntime} from "./remoteOcr.js";
import {storageService} from "./storageService.js";
import {consumeWake,indexQueueEnabled,queueEnabled,wakeIndexer} from "./hostedWake.js";
import {nextRetrievalIndexDue} from "./retrievalIndex.js";

const LOCK=73411485;
let verifiedAt=0;
function directConnectionString():string{
  const raw=process.env.DATABASE_URL?.trim();
  const expected=process.env.LEXORA_WORKER_DB_HOST?.trim();
  if(!raw||!expected||!/^ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech$/i.test(expected)||expected.includes("-pooler."))throw Error("Worker database configuration invalid");
  const url=new URL(raw);
  if(!["postgres:","postgresql:"].includes(url.protocol)||url.pathname!=="/lexora"||
     url.hostname.replace(/-pooler(?=\.)/,"")!==expected||!url.username||!url.password||url.hash)throw Error("Worker database scope mismatch");
  url.hostname=expected;
  return url.toString();
}
async function checkDependencies(){
  if(Date.now()-verifiedAt<5*60_000)return;
  await verifyConfiguredOcrRuntime();
  await storageService.assertPrivateStore();
  verifiedAt=Date.now();
}
async function runUnderLock(receipt:string):Promise<boolean>{
  if(!queueEnabled())throw Error("Worker disabled");
  const client=new pg.Client({connectionString:directConnectionString(),connectionTimeoutMillis:8000,query_timeout:5000,statement_timeout:5000,application_name:"lexora-vercel-queue"});
  client.on("error",()=>{});
  try{
    await client.connect();
    const scope=await client.query("select current_database() as db, to_regclass('public.document_job_invocations') is not null as receipts");
    if(scope.rows[0]?.db!=="lexora"||scope.rows[0]?.receipts!==true)throw Error("Worker database migrations unavailable");
    const lock=await client.query("select pg_try_advisory_lock($1) as locked",[LOCK]);
    if(lock.rows[0]?.locked!==true)throw Error("Worker busy");
    await checkDependencies();
    const claimed=await runOneDocumentJob(undefined,undefined,receipt);
    // Reuse existing bounded cleanup: it only selects expired durable upload
    // reservations and tenant-scoped staging objects. Recovery wake only.
    if(receipt.startsWith("vercel-schedule:")){
      try{await cleanupOneExpiredUpload();}catch{console.warn("Lexora expired-upload cleanup deferred");}
    }
    return claimed;
  }finally{await client.end().catch(()=>{});}
}
async function nextDue():Promise<Date|null>{
  const [row]=await database().select({due:sql<Date|string|null>`min(case when ${documentJobs.status} = 'running' then ${documentJobs.leaseUntil} else ${documentJobs.nextAttemptAt} end)`}).from(documentJobs).where(inArray(documentJobs.status,["queued","retry","running"]));
  if(!row?.due)return null;
  const date=new Date(row.due);if(!Number.isFinite(date.getTime()))throw Error("Worker queue state unavailable");
  return date;
}
// Reading a document queues it for search in the same transaction. This only wakes the separate
// indexing function; the recovery schedule passes here too, so a missed wake is sent again.
async function wakeIndexerIfNeeded(messageId:string){
  if(!indexQueueEnabled())return;
  try{const due=await nextRetrievalIndexDue();if(due)await wakeIndexer("after-ocr:"+messageId,due);}
  catch{console.warn("Lexora index wake deferred to recovery schedule");}
}
// Verified Vercel private queue trigger is the ingress trust boundary; the
// SDK receives the trusted delivery and leases/acknowledges its message.
export const consumeVercelQueue=handleCallback(
  async(message,metadata)=>{
    if(await consumeWake(message,metadata,runUnderLock,nextDue)==="processed")await wakeIndexerIfNeeded(metadata.messageId);
  },
  {visibilityTimeoutSeconds:300,retry:(_error,metadata)=>metadata.deliveryCount>=5?{acknowledge:true}:{afterSeconds:Math.min(300,15*2**metadata.deliveryCount)}},
);
