
import { and, eq, gt, isNull, sql, or, lte, asc, inArray, like, isNotNull } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { database } from "./index.js";
import { users, tenants, documents, documentUploads, documentJobs, documentJobInvocations, documentExtractions, documentSummaries } from "./schema.js";
import { stagingPath, finalPath, acceptedType, type AcceptedType, type PromotedUpload } from "../services/storageService.js";
import type { ExtractedLegalMetadata } from "../services/ocrService.js";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const LEASE_SECONDS = 150;
export const MAX_PENDING_UPLOADS = 5;
export const MAX_DAILY_USER_UPLOADS=6;
export const MAX_DAILY_TENANT_UPLOADS=8;
export const MAX_TENANT_BYTES=200*1024*1024;
export const MAX_GLOBAL_LOGICAL_BYTES=400*1024*1024;
export const MAX_DAILY_GLOBAL_UPLOADS=15;
const now = sql<Date>`clock_timestamp()`;
const leaseUntil = sql<Date>`clock_timestamp() + (${LEASE_SECONDS} * interval '1 second')`;
export type DocumentRow = typeof documents.$inferSelect;
export type JobRow = typeof documentJobs.$inferSelect;
export type UploadRow = typeof documentUploads.$inferSelect;
export type ClaimedJob = { job: JobRow & { leaseToken:string }; document:DocumentRow };

export async function reserveUpload(input: { tenantId:string; userId:string; filename:string; size:number; mimeType:AcceptedType }) {
  return database().transaction(async tx => {
    // Serialize application-wide quota reservations. With 400 MiB logical cap,
    // even simultaneous staging+final copies stay below 800 MiB for this app.
    // Account-level billing and other buckets are outside this database.
    await tx.execute(sql`select pg_advisory_xact_lock(73411482)`);
    // Serialize reservations across this tenant to make the storage cap atomic.
    // All pending, not-cleaned reservations count conservatively until cleanup.
    const [t]=await tx.select({id:tenants.id}).from(tenants).where(eq(tenants.id,input.tenantId)).for("update");
    const [u]=await tx.select({id:users.id}).from(users).where(and(eq(users.tenantId,input.tenantId),eq(users.id,input.userId))).for("update");
    if(!t || !u || !acceptedType(input.mimeType)) throw new Error("Invalid reservation owner");
    const [pending]=await tx.select({
      userCount:sql<number>`count(*) FILTER (WHERE ${documentUploads.userId}=${input.userId})::int`,
      bytes:sql<string>`coalesce(sum(${documentUploads.size}),0)::bigint`,
    }).from(documentUploads).where(and(eq(documentUploads.tenantId,input.tenantId),isNull(documentUploads.documentId),isNull(documentUploads.cleanedAt)));
    const [daily]=await tx.select({
      userCount:sql<number>`count(*) FILTER (WHERE ${documentUploads.userId}=${input.userId})::int`,
      tenantCount:sql<number>`count(*)::int`,
    }).from(documentUploads).where(and(eq(documentUploads.tenantId,input.tenantId),gt(documentUploads.createdAt,sql<Date>`clock_timestamp()-interval '24 hours'`)));
    const [stored]=await tx.select({bytes:sql<string>`coalesce(sum(${documents.fileBytes}),0)::bigint`})
      .from(documents).where(and(eq(documents.tenantId,input.tenantId),like(documents.storageKey,"blob/final/%")));
    const [globalPending]=await tx.select({bytes:sql<string>`coalesce(sum(${documentUploads.size}),0)::bigint`})
      .from(documentUploads).where(and(isNull(documentUploads.documentId),isNull(documentUploads.cleanedAt)));
    const [globalStored]=await tx.select({bytes:sql<string>`coalesce(sum(${documents.fileBytes}),0)::bigint`})
      .from(documents).where(like(documents.storageKey,"blob/final/%"));
    const [globalDaily]=await tx.select({count:sql<number>`count(*)::int`}).from(documentUploads)
      .where(gt(documentUploads.createdAt,sql<Date>`clock_timestamp()-interval '24 hours'`));
    if(globalDaily.count>=MAX_DAILY_GLOBAL_UPLOADS||Number(globalPending.bytes)+Number(globalStored.bytes)+input.size>MAX_GLOBAL_LOGICAL_BYTES||
       pending.userCount>=MAX_PENDING_UPLOADS||daily.userCount>=MAX_DAILY_USER_UPLOADS||
       daily.tenantCount>=MAX_DAILY_TENANT_UPLOADS||Number(pending.bytes)+Number(stored.bytes)+input.size>MAX_TENANT_BYTES) return null;
    const id=randomUUID();
    const [row]=await tx.insert(documentUploads).values({
      ...input,id,pathname:stagingPath(input.tenantId,id,input.mimeType),
      tokenExpiresAt:sql<Date>`clock_timestamp() + interval '10 minutes'`,
      expiresAt:sql<Date>`clock_timestamp() + interval '24 hours'`,
    }).returning();return row;
  });
}
export async function ownedUpload(tenantId:string,userId:string,id:string) {
  if(!uuid.test(id)) return undefined;
  const [upload]=await database().select().from(documentUploads).where(and(eq(documentUploads.id,id),eq(documentUploads.tenantId,tenantId),eq(documentUploads.userId,userId)));
  return upload;
}

function uploadedDocument(input:{id?:string;tenantId:string;userId:string;filename:string;size:number;mimeType:string;storageKey:string;storageEtag?:string}) {
  return {
    id:input.id, tenantId:input.tenantId, uploadedBy:input.userId,
    filename:input.filename,title:input.filename.replace(/\.[^.]+$/,"").replace(/_/g," ").slice(0,500)||"Untitled document",
    storageKey:input.storageKey,mimeType:input.mimeType,fileBytes:input.size,storageEtag:input.storageEtag??null,
    fileSize:`${(input.size/(1024*1024)).toFixed(2)} MB`,status:"uploaded" as const,pages:null,courtName:null,concordance:null,
  };
}
export async function finalizeUpload(tenantId:string,userId:string,id:string,promote:(upload:UploadRow)=>Promise<PromotedUpload>) {
  if(!uuid.test(id)) return undefined;
  return database().transaction(async tx => {
    const [row]=await tx.select({upload:documentUploads,active:sql<boolean>`${documentUploads.expiresAt} > clock_timestamp()`})
      .from(documentUploads).where(and(eq(documentUploads.id,id),eq(documentUploads.tenantId,tenantId),eq(documentUploads.userId,userId))).for("update");
    if(!row) return undefined;
    const upload=row.upload;
    if(upload.documentId) {
      const [doc]=await tx.select().from(documents).where(and(eq(documents.tenantId,tenantId),eq(documents.id,upload.documentId),isNull(documents.deletedAt)));
      return doc ? {document:doc,created:false}:null;
    }
    if(!row.active || upload.cleanedAt || !acceptedType(upload.mimeType)) return null;
    // Keep this reservation locked during bounded provider promotion. Cleanup
    // cannot race with a committed or unacknowledged immutable final write.
    const verified=await promote(upload);
    if(verified.storageKey!==finalPath(tenantId,upload.id,upload.mimeType)||!verified.etag) throw Error("Invalid finalized original");
    const [doc]=await tx.insert(documents).values(uploadedDocument({...upload,id:upload.id,storageKey:verified.storageKey,storageEtag:verified.etag})).returning();
    await tx.insert(documentJobs).values({tenantId,documentId:doc.id});
    await tx.update(documentUploads).set({documentId:doc.id}).where(and(eq(documentUploads.id,id),eq(documentUploads.tenantId,tenantId),eq(documentUploads.userId,userId)));
    return {document:doc,created:true};
  });
}
export async function createLocalUpload(input:{tenantId:string;userId:string;filename:string;size:number;mimeType:string;storageKey:string}) {
  return database().transaction(async tx=>{
    const [doc]=await tx.insert(documents).values(uploadedDocument(input)).returning();
    await tx.insert(documentJobs).values({tenantId:doc.tenantId,documentId:doc.id});
    return doc;
  });
}
export async function getDocumentJob(tenantId:string, docId:string) {
  if(!uuid.test(docId)) return undefined;
  const [job]=await database().select().from(documentJobs).where(and(eq(documentJobs.tenantId,tenantId),eq(documentJobs.documentId,docId)));
  return job;
}

export async function claimDocumentJob(scope?: {tenantId:string;documentId?:string}, invocationId?:string) : Promise<ClaimedJob|null> {
  if(invocationId!==undefined&&!/^[A-Za-z0-9:_-]{1,180}$/.test(invocationId))throw new Error("Invalid worker invocation");
  return database().transaction(async tx => {
    if(invocationId!==undefined){
      // Atomic receipt and claim. If the process crashes after claiming,
      // a later schedule retries the job after its lease expires.
      const [receipt]=await tx.insert(documentJobInvocations).values({invocationId})
        .onConflictDoNothing({target:documentJobInvocations.invocationId}).returning({id:documentJobInvocations.invocationId});
      if(!receipt)return null;
      await tx.execute(sql`delete from ${documentJobInvocations} where ${documentJobInvocations.invocationId} in
        (select ${documentJobInvocations.invocationId} from ${documentJobInvocations}
         where ${documentJobInvocations.createdAt}<clock_timestamp()-interval '7 days'
         order by ${documentJobInvocations.createdAt} limit 100 for update skip locked)`);
    }
    const [candidate]=await tx.select().from(documentJobs).where(and(or(
      and(inArray(documentJobs.status,["queued","retry"]),lte(documentJobs.nextAttemptAt,now)),
      and(eq(documentJobs.status,"running"),lte(documentJobs.leaseUntil,now)),
    ),scope?eq(documentJobs.tenantId,scope.tenantId):undefined,scope?.documentId?eq(documentJobs.documentId,scope.documentId):undefined)).orderBy(asc(documentJobs.nextAttemptAt),asc(documentJobs.createdAt))
      .limit(1).for("update",{skipLocked:true});
    if(!candidate) return null;
    const where=and(eq(documentJobs.documentId,candidate.documentId),eq(documentJobs.tenantId,candidate.tenantId));
    const docWhere=and(eq(documents.id,candidate.documentId),eq(documents.tenantId,candidate.tenantId),isNull(documents.deletedAt));
    const [doc]=await tx.select().from(documents).where(docWhere).for("update");
    if(!doc || doc.status==="ready") {
      await tx.update(documentJobs).set({status:doc?"succeeded":"cancelled",leaseToken:null,leaseUntil:null,progress:doc?100:0,updatedAt:now}).where(where);
      return null;
    }
    if(candidate.attempts>=candidate.maxAttempts) {
      await tx.update(documentJobs).set({status:"failed",leaseToken:null,leaseUntil:null,progress:0,errorCode:"LEASE_EXHAUSTED",updatedAt:now}).where(where);
      await tx.update(documents).set({status:"failed",updatedAt:now}).where(docWhere);
      return null;
    }
    const leaseToken=randomUUID();
    const [job]=await tx.update(documentJobs).set({status:"running",attempts:candidate.attempts+1,leaseToken,leaseUntil,
      progress:1,errorCode:null,updatedAt:now}).where(where).returning();
    await tx.update(documents).set({status:"processing",updatedAt:now}).where(docWhere);
    return {job:{...job,leaseToken},document:doc};
  });
}
function liveLease(j:ClaimedJob["job"]) {
  return and(eq(documentJobs.documentId,j.documentId),eq(documentJobs.tenantId,j.tenantId),
    eq(documentJobs.status,"running"),eq(documentJobs.leaseToken,j.leaseToken),gt(documentJobs.leaseUntil,now));
}
export async function heartbeatJob(j:ClaimedJob["job"], progress?:number) {
  const [row]=await database().update(documentJobs).set({
    leaseUntil, updatedAt:now, ...(progress===undefined?{}:{progress:sql<number>`greatest(${documentJobs.progress},${Math.max(1,Math.min(99,Math.round(progress)))})`}),
  }).where(liveLease(j)).returning({documentId:documentJobs.documentId});
  return !!row;
}

class LostLease extends Error {}
async function finishJob(j:ClaimedJob["job"], action: {kind:"success";metadata:ExtractedLegalMetadata}|{kind:"error";code:string;retryable:boolean}) {
  try {
    return await database().transaction(async tx=>{
      const [owned]=await tx.select().from(documentJobs).where(liveLease(j)).for("update");
      if(!owned) return false;
      const docWhere=and(eq(documents.id,j.documentId),eq(documents.tenantId,j.tenantId),isNull(documents.deletedAt));
      const [doc]=await tx.select({id:documents.id}).from(documents).where(docWhere).for("update");
      let state: {documentId:string;tenantId:string;status:JobRow["status"];progress:number;errorCode?:string|null;nextAttemptAt?:Date|ReturnType<typeof sql<Date>>};
      if(!doc) state={documentId:j.documentId,tenantId:j.tenantId,status:"cancelled",progress:0};
      else if(action.kind==="success") {
        const meta=action.metadata;
        const summary={
          documentId:j.documentId,summaryText:meta.summaryText,modelUsed:meta.modelUsed,
          keyTakeaways:JSON.stringify(meta.keyTakeaways),executiveSummary:meta.executiveSummary,concordance:meta.concordance,
          generatedAt:now,
        };
        await tx.insert(documentSummaries).values(summary).onConflictDoUpdate({target:documentSummaries.documentId,set:summary});
        const extraction={documentId:j.documentId,tenantId:j.tenantId,pageResults:meta.pageResults,warnings:meta.warnings,updatedAt:now};
        await tx.insert(documentExtractions).values(extraction).onConflictDoUpdate({target:documentExtractions.documentId,set:extraction});
        await tx.update(documents).set({
          status:"ready",ocrText:meta.rawText,concordance:meta.concordance,courtName:meta.courtName,
          caseNumber:meta.caseNumber??null,pages:String(meta.pages),category:meta.category,
          detectedActs:meta.detectedProvisions.map(p=>`${p.sectionNumber} (${p.actName})`),updatedAt:now,
        }).where(docWhere);
        state={documentId:j.documentId,tenantId:j.tenantId,status:"succeeded",progress:100,errorCode:null};
      } else {
        const retry=action.retryable&&owned.attempts<owned.maxAttempts;
        const delay=5*Math.pow(4,owned.attempts-1);
        state={documentId:j.documentId,tenantId:j.tenantId,status:retry?"retry":"failed",progress:0,
          errorCode:/^[A-Z0-9_]{1,80}$/.test(action.code)?action.code:"PROCESSING_FAILURE",
          nextAttemptAt:retry?sql<Date>`clock_timestamp() + (${delay} * interval '1 second')`:now};
        await tx.update(documents).set({status:retry?"uploaded":"failed",updatedAt:now}).where(docWhere);
      }
      // If lease expires while writing, roll back all summary, extraction, and document changes.
      const [finished]=await tx.update(documentJobs).set({...state,leaseToken:null,leaseUntil:null,updatedAt:now}).where(liveLease(j)).returning({documentId:documentJobs.documentId});
      if(!finished) throw new LostLease();
      return true;
    });
  } catch(error) { if(error instanceof LostLease) return false; throw error; }
}
export function completeJob(j:ClaimedJob["job"],metadata:ExtractedLegalMetadata) {
  return finishJob(j,{kind:"success",metadata});
}
export function failJob(j:ClaimedJob["job"],code:string,retryable:boolean) {
  return finishJob(j,{kind:"error",code,retryable});
}
export async function cleanupExpiredUpload(cleaner:(reservation:UploadRow,finalized:boolean)=>Promise<void>) {
  return database().transaction(async tx=>{
    const [reservation]=await tx.select().from(documentUploads).where(and(
      like(documentUploads.pathname,"blob/staging/%"),isNull(documentUploads.cleanedAt),
      lte(documentUploads.tokenExpiresAt,now),or(isNotNull(documentUploads.documentId),lte(documentUploads.expiresAt,now)),
    )).orderBy(asc(documentUploads.expiresAt)).limit(1).for("update",{skipLocked:true});
    if(!reservation)return false;
    // Do not delete a staging key until its signed write URL is expired.
    // Expired unfinalized reservations may also have an orphan final object
    // from an ambiguous commit; while this lock is held no finalizer can race.
    await cleaner(reservation,Boolean(reservation.documentId));
    await tx.update(documentUploads).set({cleanedAt:now}).where(and(eq(documentUploads.id,reservation.id),eq(documentUploads.tenantId,reservation.tenantId)));
    return true;
  });
}
