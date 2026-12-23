import {sql,type SQL} from "drizzle-orm";
import {database} from "../db/index.js";
import {citationKeys,lexicalTerms} from "./retrievalLexical.js";
import {assertVector,type RetrievalEmbedder} from "./retrievalIndex.js";
import {readSourceSpans,type ChunkPage,type PageSpan} from "./legalChunker.js";
import { E5TokenLimitError } from "./embeddingService.js";

/** An unavailable model is not an invalid query or a successful lexical fallback. */
export class SemanticQueryUnavailable extends Error {
  constructor() { super("SEMANTIC_QUERY_UNAVAILABLE"); this.name="SemanticQueryUnavailable"; }
}

type Ranked={id:string; score:number};
type PassageRow={id:string;documentId:string;parentId:string;title:string;text:string;spans:PageSpan[];sourceRevision:string;pageResults:ChunkPage[];parentSpans:PageSpan[];headings:unknown};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH=/^[0-9a-f]{64}$/;
const K=60, CANDIDATES=80;
function queryCitationKeys(query:string):string[]{
  const keys=citationKeys(query);
  // When a specific subsection is requested a broad base match is not exact.
  return keys.filter(key=>!keys.some(other=>other.startsWith(key+"(")));
}
function textArray(values:string[]):SQL {return sql`ARRAY(select jsonb_array_elements_text(${JSON.stringify(values)}::jsonb))`;}
type RankChannels={lexical:Ranked[];semantic:Ranked[];exact:Ranked[]};
type PassageRank={id:string;score:number;lexicalRank:number|null;semanticRank:number|null;exactRank:number|null};
export type RankingPolicy="dense-first-v1"|"lexical-exact-v1";
function collectRanks(channels:RankChannels):PassageRank[]{
  const fused=new Map<string,PassageRank>();
  const add=(rows:Ranked[],key:"lexicalRank"|"semanticRank"|"exactRank",weight:number)=>{
    rows.forEach((row,i)=>{
      const v=fused.get(row.id)||{id:row.id,score:0,lexicalRank:null,semanticRank:null,exactRank:null};
      v[key]=i+1;v.score+=weight/(K+i+1);fused.set(row.id,v);
    });
  };
  add(channels.lexical,"lexicalRank",1);add(channels.semantic,"semanticRank",1);add(channels.exact,"exactRank",2);
  return [...fused.values()];
}
const compareId=(a:PassageRank,b:PassageRank)=>a.id<b.id?-1:a.id>b.id?1:0;
const rankOrMissing=(n:number|null)=>n??Number.MAX_SAFE_INTEGER;
// Retained as an independent comparison baseline. The diagnostic score is
// reciprocal-rank evidence, not a probability or the dense-first sort key.
export function fuseRanks(channels:RankChannels,limit:number){
  return collectRanks(channels).sort((a,b)=>Number(b.exactRank!==null)-Number(a.exactRank!==null)||b.score-a.score||compareId(a,b)).slice(0,limit);
}
export function rankPassages(channels:RankChannels,limit:number,policy:RankingPolicy){
  if(policy==="lexical-exact-v1")return fuseRanks({...channels,semantic:[]},limit);
  const exactStrength=new Map(channels.exact.map(row=>[row.id,row.score]));
  return collectRanks(channels).sort((a,b)=>{
    // Explicit typed legal identifiers override semantics. Multiple matched
    // identifiers outrank fewer, then semantic/lexical context disambiguates.
    const exactOrder=Number(b.exactRank!==null)-Number(a.exactRank!==null);
    if(exactOrder)return exactOrder;
    if(a.exactRank!==null&&b.exactRank!==null){
      const strength=(exactStrength.get(b.id)??0)-(exactStrength.get(a.id)??0);
      if(strength)return strength;
    }
    // Ordinary passages keep their cosine ordering. Keyword-only candidates
    // follow the dense channel instead of displacing cross-language evidence.
    // No similarity threshold or lexical quota is claimed to be calibrated.
    return rankOrMissing(a.semanticRank)-rankOrMissing(b.semanticRank)
      ||rankOrMissing(a.lexicalRank)-rankOrMissing(b.lexicalRank)
      ||rankOrMissing(a.exactRank)-rankOrMissing(b.exactRank)||compareId(a,b);
  }).slice(0,limit);
}
function currentScope(tenant:string,documentId?:string,withVectors=false):SQL{
  return sql`select c.id,c.tenant_id,c.document_id,c.generation,c.term_count,c.citation_keys${withVectors?sql`,c.embedding`:sql``} from retrieval_children c
    join retrieval_indexes i on i.tenant_id=c.tenant_id and i.document_id=c.document_id and i.generation=c.generation
    join documents d on d.tenant_id=c.tenant_id and d.id=c.document_id
    where c.tenant_id=${tenant}::uuid and i.status='ready' and d.status='ready' and d.deleted_at is null
    ${documentId?sql`and d.id=${documentId}::uuid`:sql``}`;
}
const passageSelect=(tenant:string,includeParent=false)=>sql`
  select c.id, c.document_id as "documentId", c.parent_id as "parentId", d.title, c.text, c.spans,
    i.source_revision as "sourceRevision",
    (select jsonb_agg(page order by (page->>'page')::int) from jsonb_array_elements(e.page_results) page
      where page->>'page' in (select span->>'page' from jsonb_array_elements(c.spans) span)
      ${includeParent?sql`or (select coalesce(sum((span->>'end')::int-(span->>'start')::int+1),0) from jsonb_array_elements(p.spans) span)-1<=12000 and page->>'page' in (select span->>'page' from jsonb_array_elements(p.spans) span)`:sql``}
    ) as "pageResults", p.spans as "parentSpans", c.headings
  from retrieval_children c
  join retrieval_indexes i on (i.tenant_id,i.document_id,i.generation)=(c.tenant_id,c.document_id,c.generation)
  join retrieval_parents p on (p.tenant_id,p.document_id,p.generation,p.id)=(c.tenant_id,c.document_id,c.generation,c.parent_id)
  join documents d on (d.tenant_id,d.id)=(c.tenant_id,c.document_id)
  join document_extractions e on (e.tenant_id,e.document_id)=(c.tenant_id,c.document_id)
  where c.tenant_id=${tenant}::uuid and i.status='ready' and d.status='ready' and d.deleted_at is null`;
function verifiedPassage(row:PassageRow){
  const evidence=readSourceSpans(row.pageResults,row.spans);
  if(evidence!==row.text)throw new Error("RETRIEVAL_CITATION_MISMATCH");
  return {id:row.id,documentId:row.documentId,parentId:row.parentId,title:row.title,text:evidence,spans:row.spans,sourceRevision:row.sourceRevision,headings:row.headings};
}
export async function searchPassages(tenant:string,input:{query:string;mode?:"lexical"|"hybrid";documentId?:string;limit?:number},embedder?:RetrievalEmbedder){
  const {query,documentId}=input, mode=input.mode||"lexical",limit=input.limit??10;
  if(!UUID.test(tenant)||documentId&&!UUID.test(documentId)||typeof query!=="string"||!query.trim()||query.length>1000||!Number.isSafeInteger(limit)||limit<1||limit>30||!["lexical","hybrid"].includes(mode))throw new RangeError("INVALID_SEARCH");
  const terms=[...new Set(lexicalTerms(query))].slice(0,24),cites=queryCitationKeys(query).slice(0,16);
  if(!terms.length&&!cites.length)throw new RangeError("INVALID_SEARCH");
  // Semantic operation is explicit. Inability to load a local model is never advertised as hybrid search.
  let vector:string|undefined;
  if(mode==="hybrid"){
    if(!embedder)throw new SemanticQueryUnavailable();
    try {
      const results=await embedder.embedQueries([query]);
      if(results.length!==1)throw new Error("INVALID_QUERY_EMBEDDING");
      vector=JSON.stringify(assertVector(results[0]));
    } catch(error) {
      if(error instanceof E5TokenLimitError)throw error;
      // Do not surface native errors or private text, or claim semantic results.
      throw new SemanticQueryUnavailable();
    }
  }
  return database().transaction(async tx=>{
    const base=currentScope(tenant,documentId);
    const counts=await tx.execute<{indexed:string;pending:string;compatible:string}>(sql`
      select count(*) filter(where i.status='ready')::text as indexed,
      count(*) filter(where i.status is distinct from 'ready')::text as pending,
      count(*) filter(where i.status='ready' and i.embedding_space=${embedder?.embeddingSpace??''}
        and i.model_id=${embedder?.modelId??''} and i.model_revision=${embedder?.revision??''}
        and i.quantization=${embedder?.quantization??''} and i.counter_id=${embedder?.tokenCounter.id??''})::text as compatible
      from documents d join document_extractions e on (e.tenant_id,e.document_id)=(d.tenant_id,d.id)
      left join retrieval_indexes i on (i.tenant_id,i.document_id)=(d.tenant_id,d.id)
      where d.tenant_id=${tenant}::uuid and d.status='ready' and d.deleted_at is null
      ${documentId?sql`and d.id=${documentId}::uuid`:sql``}`);
    // True BM25 (k1 1.2, b 0.75), IDF and document length computed in the selected tenant corpus only.
    const lexical=terms.length?(await tx.execute<Ranked>(sql`
      with active as materialized (${base}),
      stats as (select count(*)::float8 n, coalesce(avg(term_count),1)::float8 avgdl from active),
      matches as (select a.id,a.term_count,p.term,p.tf::float8 tf from active a join retrieval_terms p
      on (p.tenant_id,p.document_id,p.generation,p.child_id)=(a.tenant_id,a.document_id,a.generation,a.id)
      where p.tenant_id=${tenant}::uuid and p.term=any(${textArray(terms)})),
      df as (select term,count(*)::float8 df from matches group by term)
      select m.id,sum(ln(1+(s.n-f.df+0.5)/(f.df+0.5))*m.tf*2.2/(m.tf+1.2*(0.25+0.75*m.term_count/greatest(s.avgdl,1))))::float8 score
      from matches m join df f using(term) cross join stats s group by m.id order by score desc,m.id asc limit ${CANDIDATES}`)).rows:[];
    const exact=cites.length?(await tx.execute<Ranked>(sql`
      with active as materialized (${base})
      select a.id,(select count(*)::float8 from unnest(a.citation_keys) k where k=any(${textArray(cites)})) score
      from active a where a.citation_keys && ${textArray(cites)} order by score desc,a.id asc limit ${CANDIDATES}`)).rows:[];
    const semantic=vector&&embedder?(await tx.execute<Ranked>(sql`
      with active as materialized (${currentScope(tenant,documentId,true)})
      select a.id,(1-(a.embedding <=> ${vector}::vector))::float8 score
      from active a join retrieval_indexes i on (i.tenant_id,i.document_id,i.generation)=(a.tenant_id,a.document_id,a.generation)
      where i.embedding_space=${embedder.embeddingSpace} and i.model_id=${embedder.modelId} and i.model_revision=${embedder.revision} and i.quantization=${embedder.quantization} and i.counter_id=${embedder.tokenCounter.id}
      order by a.embedding <=> ${vector}::vector, a.id asc limit ${CANDIDATES}`)).rows:[];
    const compatible=Number(counts.rows[0]?.compatible||0);
    const effectiveMode=mode==="hybrid"&&compatible>0&&semantic.length>0?"hybrid":"lexical";
    const rankingPolicy:RankingPolicy=effectiveMode==="hybrid"?"dense-first-v1":"lexical-exact-v1";
    const ranks=rankPassages({lexical,semantic,exact},limit,rankingPolicy);
    const rows=ranks.length?(await tx.execute<PassageRow>(sql`${passageSelect(tenant)} and c.id=any(${textArray(ranks.map(r=>r.id))})`)).rows:[];
    const lookup=new Map(rows.map(row=>[row.id,row]));
    const results=ranks.map(rank=>{const row=lookup.get(rank.id);if(!row)throw new Error("INDEX_SNAPSHOT_MISMATCH");return {...verifiedPassage(row),rank};});
    return {mode:effectiveMode,requestedMode:mode,rankingPolicy,semanticIndexedDocuments:mode==="hybrid"?compatible:0,
      ...(mode==="hybrid"&&effectiveMode!=="hybrid"?{semanticUnavailableReason:compatible>0?"No compatible semantic passages are ready":"No compatible semantic index is ready"}:{}),
      indexedDocuments:Number(counts.rows[0]?.indexed||0),pendingDocuments:Number(counts.rows[0]?.pending||0),results};
  },{isolationLevel:"repeatable read",accessMode:"read only"});
}
/** Expand a retrieved parent only via the matching live generation and exact source spans. */
export async function expandPassage(tenant:string,id:string){
  if(!UUID.test(tenant)||!HASH.test(id))throw new RangeError("INVALID_PASSAGE");
  const {rows}=await database().execute<PassageRow>(sql`${passageSelect(tenant,true)} and c.id=${id}`);
  const row=rows[0];if(!row)return null;
  const hit=verifiedPassage(row);
  const parentLength=row.parentSpans.reduce((n,s)=>n+s.end-s.start,0)+Math.max(0,row.parentSpans.length-1);
  // Do not invent synthetic excerpts or offsets: an oversized parent returns the verified hit excerpt.
  const bounded=parentLength<=12_000;
  return {...hit,context:{text:bounded?readSourceSpans(row.pageResults,row.parentSpans):hit.text,spans:bounded?row.parentSpans:hit.spans,completeParent:bounded}};
}
