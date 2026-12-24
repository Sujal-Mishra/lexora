import { randomUUID } from "node:crypto";
import { and,eq,sql,isNull } from "drizzle-orm";
import { database } from "../db/index.js";
import { documents,documentExtractions,retrievalIndexes,retrievalParents,retrievalChildren,retrievalTerms } from "../db/schema.js";
import {chunkLegalDocument,readSourceSpans,type TokenCounter,type ChunkPage} from "./legalChunker.js";
import {citationKeys,termFrequencies} from "./retrievalLexical.js";
export interface RetrievalEmbedder {
  readonly modelId:string; readonly revision:string; readonly quantization:string;readonly embeddingSpace:string;
  readonly tokenCounter:TokenCounter;
  embedDocuments(texts:readonly string[]):Promise<readonly (readonly number[])[]>;
  embedQueries(texts:readonly string[]):Promise<readonly (readonly number[])[]>;
}
export function assertVector(value:readonly number[]):number[] {
  if(!Array.isArray(value)||value.length!==384||value.some(n=>typeof n!=="number"||!Number.isFinite(n)))throw new Error("INVALID_EMBEDDING");
  const norm=Math.sqrt(value.reduce((s,n)=>s+n*n,0));
  if(Math.abs(norm-1)>0.005)throw new Error("NON_NORMALIZED_EMBEDDING");
  return [...value];
}
type IndexRow=typeof retrievalIndexes.$inferSelect;
const scope=(j:Pick<IndexRow,"tenantId"|"documentId"|"generation">)=>and(eq(retrievalIndexes.tenantId,j.tenantId),eq(retrievalIndexes.documentId,j.documentId),eq(retrievalIndexes.generation,j.generation));
const live=(j:IndexRow)=>and(scope(j),eq(retrievalIndexes.status,"running"),eq(retrievalIndexes.leaseToken,j.leaseToken!),sql`${retrievalIndexes.leaseUntil}>clock_timestamp()`);
// No model execution while holding database transaction/locks. Claim one bounded job, then fence all writes.
export async function claimRetrievalIndex():Promise<IndexRow|null>{
  return database().transaction(async tx=>{
    await tx.execute(sql`update retrieval_indexes set status='failed',lease_token=null,lease_until=null,updated_at=clock_timestamp() where document_id in (select document_id from retrieval_indexes where status='running' and attempts>=3 and lease_until<=clock_timestamp() order by lease_until,document_id limit 100 for update skip locked)`);
    const [job]=await tx.select().from(retrievalIndexes)
      .where(sql`(${retrievalIndexes.status} in ('queued','retry') and ${retrievalIndexes.nextAttemptAt}<=clock_timestamp() or ${retrievalIndexes.status}='running' and ${retrievalIndexes.leaseUntil}<=clock_timestamp()) and ${retrievalIndexes.attempts}<3 and exists(select 1 from documents d where d.id=${retrievalIndexes.documentId} and d.tenant_id=${retrievalIndexes.tenantId} and d.status='ready' and d.deleted_at is null)`)
      .orderBy(retrievalIndexes.nextAttemptAt,retrievalIndexes.documentId).limit(1).for("update",{skipLocked:true});
    if(!job)return null;
    const [claimed]=await tx.update(retrievalIndexes).set({status:"running",attempts:job.attempts+1,leaseToken:randomUUID(),leaseUntil:sql`clock_timestamp()+interval '180 seconds'`,updatedAt:sql`clock_timestamp()`}).where(scope(job)).returning();
    return claimed||null;
  });
}
async function fail(j:IndexRow){
  await database().update(retrievalIndexes).set({status:j.attempts>=3?"failed":"retry",leaseUntil:null,leaseToken:null,nextAttemptAt:sql`clock_timestamp()+(${30*j.attempts} * interval '1 second')`,updatedAt:sql`clock_timestamp()`}).where(live(j));
}
/** Party lists in court files make many short passages, so a long document can need several thousand. */
const MAX_PASSAGES=4000;
export async function runOneRetrievalIndex(embedder:RetrievalEmbedder,timeLimitMs=120_000):Promise<"idle"|"indexed"|"retry"|"obsolete">{
  if(!embedder.modelId||!embedder.revision||!embedder.quantization||!embedder.embeddingSpace||!embedder.tokenCounter.id||embedder.tokenCounter.id==="lexora-unicode-estimate-v1")throw new Error("INVALID_EMBEDDER_METADATA");
  const job=await claimRetrievalIndex();if(!job)return "idle";
  const started=Date.now();
  try {
    const [source]=await database().select({pageResults:documentExtractions.pageResults}).from(documentExtractions).where(and(eq(documentExtractions.tenantId,job.tenantId),eq(documentExtractions.documentId,job.documentId)));
    if(!source){await fail(job);return "obsolete";}
    const pages:ChunkPage[]=source.pageResults.map(({page,text})=>({page,text}));
    const chunked=chunkLegalDocument(pages,{documentId:job.documentId,tokenCounter:embedder.tokenCounter,maxTokens:384,targetTokens:256});
    if(chunked.requiresTokenizerVerification)throw new Error("TOKENIZER_UNVERIFIED");
    if(chunked.children.length>MAX_PASSAGES||chunked.parents.length>MAX_PASSAGES)throw new Error("INDEX_LIMIT");
    const vectors:number[][]=[];
    let renewed=started;
    for(let i=0;i<chunked.children.length;i+=8){
      if(Date.now()-started>timeLimitMs)throw new Error("INDEX_TIME_LIMIT");
      if(Date.now()-renewed>45_000){
        const [held]=await database().update(retrievalIndexes).set({leaseUntil:sql`clock_timestamp()+interval '180 seconds'`}).where(live(job)).returning({id:retrievalIndexes.documentId});
        if(!held)return "obsolete";
        renewed=Date.now();
      }
      const batch=chunked.children.slice(i,i+8);
      const output=await embedder.embedDocuments(batch.map(c=>c.embeddingText));
      if(output.length!==batch.length)throw new Error("INVALID_EMBEDDING_COUNT");
      vectors.push(...output.map(assertVector));
      if(Date.now()-started>timeLimitMs)throw new Error("INDEX_TIME_LIMIT");
    }
    const common={tenantId:job.tenantId, documentId:job.documentId, generation:job.generation};
    const parents=chunked.parents.map(p=>({...common,id:p.id,ordinal:p.ordinal,spans:p.spans,headings:p.headings}));
    const terms:typeof retrievalTerms.$inferInsert[]=[];
    const children=chunked.children.map((c,i)=>{
      if(readSourceSpans(pages,c.spans)!==c.text)throw new Error("SOURCE_SPAN_MISMATCH");
      const {termCount,frequencies}=termFrequencies(c.text);
      for(const term of frequencies)terms.push({...common,childId:c.id,...term});
      return {...common,id:c.id,parentId:c.parentId,ordinal:c.ordinal,text:c.text,spans:c.spans,headings:c.headings,tokenCount:c.tokenCount,termCount,citationKeys:citationKeys(c.text),embedding:vectors[i]};
    });
    if(terms.length>400_000)throw new Error("INDEX_TERMS_LIMIT");
    return await database().transaction(async tx=>{
      // Document -> index lock ordering matches extraction/delete triggers; current generation is checked after lock.
      const [doc]=await tx.select({id:documents.id}).from(documents).where(and(eq(documents.id,job.documentId),eq(documents.tenantId,job.tenantId),eq(documents.status,"ready"),isNull(documents.deletedAt))).for("update");
      if(!doc)return "obsolete";
      const [active]=await tx.select({id:retrievalIndexes.documentId}).from(retrievalIndexes).where(live(job)).for("update");
      if(!active)return "obsolete";
      for(let i=0;i<parents.length;i+=100)await tx.insert(retrievalParents).values(parents.slice(i,i+100));
      for(let i=0;i<children.length;i+=50)await tx.insert(retrievalChildren).values(children.slice(i,i+50));
      for(let i=0;i<terms.length;i+=500)await tx.insert(retrievalTerms).values(terms.slice(i,i+500));
      const [finished]=await tx.update(retrievalIndexes).set({status:"ready",leaseUntil:null,leaseToken:null,sourceRevision:chunked.sourceRevision,chunkerVersion:chunked.version,counterId:chunked.counterId,modelId:embedder.modelId,modelRevision:embedder.revision,quantization:embedder.quantization,embeddingSpace:embedder.embeddingSpace,updatedAt:sql`clock_timestamp()`}).where(live(job)).returning();
      if(!finished)throw new Error("INDEX_LEASE_LOST");
      return "indexed";
    });
  }catch{await fail(job);return "retry";}
}
/** Explicit counsel reindex; transaction invalidates prior generation and all descendants immediately. */
export async function requestReindex(tenantId:string,documentId:string):Promise<boolean>{
  return database().transaction(async tx=>{
    const [doc]=await tx.select({id:documents.id}).from(documents).where(and(eq(documents.id,documentId),eq(documents.tenantId,tenantId),eq(documents.status,"ready"),isNull(documents.deletedAt))).for("update");
    if(!doc)return false;
    const [source]=await tx.select({id:documentExtractions.documentId}).from(documentExtractions).where(and(eq(documentExtractions.documentId,documentId),eq(documentExtractions.tenantId,tenantId)));
    if(!source)return false;
    const [existing]=await tx.select({status:retrievalIndexes.status}).from(retrievalIndexes).where(and(eq(retrievalIndexes.documentId,documentId),eq(retrievalIndexes.tenantId,tenantId))).for("update");
    if(existing&&["queued","running","retry"].includes(existing.status))return true;
    await tx.delete(retrievalIndexes).where(and(eq(retrievalIndexes.documentId,documentId),eq(retrievalIndexes.tenantId,tenantId)));
    await tx.insert(retrievalIndexes).values({tenantId,documentId});
    return true;
  });
}
