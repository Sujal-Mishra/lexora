import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { openPglite, openPostgres, type PrecedentDb } from "./database.js";
import { chunkLegalDocument,readSourceSpans,type PageSpan,type ChunkPage } from "../services/legalChunker.js";
import { citationKeys, normalizeSearchText, lexicalTerms, termFrequencies } from "../services/retrievalLexical.js";
import type { RetrievalEmbedder } from "../services/retrievalIndex.js";
import { sourceInput, searchInput, type PublicSearch } from "./types.js";

const sha=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const neutralKey=(s:string)=>normalizeSearchText(s).replace(/[^\p{L}\p{N}]/gu,"");
const ID=/^[a-f0-9]{64}$/;
const MAX_CASE_CHUNKS=1000;
type Ranked={id:string;score:number};
type Row={id:string;edition_id:string;text:string;spans:PageSpan[];pages:ChunkPage[];title:string;country:string;jurisdiction:string;court:string;bench:string;bench_status:string;court_level:string;decision_year:number;decision_date:Date|string;neutral_citation:string;case_id:string;reporter_citation:string|null;language:string;statutes:unknown;topics:unknown;source_url:string;official_url:string|null;dataset_url:string;metadata_url:string;source_sha256:string;text_sha256:string;source_edition:string;source_accessed_at:Date|string;license:string;attribution:string;total_source_pages:number;source_coverage:string;collection:string;case_key:string};
const NOTE="Selected source editions only; no completeness, current precedential status, subsequent history, or legal advice. Verify original judgment and applicable law.";
function checkedVector(value:readonly number[]):string{
  if(!Array.isArray(value)||value.length!==384||value.some(n=>!Number.isFinite(n))||Math.abs(Math.sqrt(value.reduce((a,b)=>a+b*b,0))-1)>0.005)throw new Error("Invalid normalized embedding");
  return JSON.stringify(value);
}
function evidence(row:Row){
  if(sha(row.pages.map(p=>[p.page,p.text]))!==row.text_sha256||readSourceSpans(row.pages,row.spans)!==row.text)throw new Error("Public source citation failed verification");
  return {id:row.id,caseKey:row.case_key,editionId:row.edition_id,collection:row.collection,title:row.title,
    country:row.country,jurisdiction:row.jurisdiction,court:row.court,bench:row.bench,benchStatus:row.bench_status,courtLevel:row.court_level,year:row.decision_year,decisionDate:row.decision_date,
    neutralCitation:row.neutral_citation,caseId:row.case_id,reporterCitation:row.reporter_citation,language:row.language,statutes:row.statutes,topics:row.topics,
    text:row.text,spans:row.spans,source:{url:row.source_url,officialUrl:row.official_url,datasetUrl:row.dataset_url,metadataUrl:row.metadata_url,sha256:row.source_sha256,textSha256:row.text_sha256,edition:row.source_edition,accessedAt:row.source_accessed_at,license:row.license,attribution:row.attribution,totalSourcePages:row.total_source_pages,coverage:row.source_coverage}};
}
export class PublicPrecedentStore {
  private constructor(private readonly db:PrecedentDb, private readonly collection:"dattam_aws_sci"|"synthetic"){}
  /** Dedicated corpus database only: embedded PGlite, or a separate PostgreSQL database that holds no chambers tables. */
  static async open(options:{directory?:string;connectionString?:string;synthetic?:boolean}={}):Promise<PublicPrecedentStore>{
    if(process.env.LEXORA_PUBLIC_PRECEDENT_ENABLED!=="1")throw new Error("Public precedent preview disabled");
    if(options.directory&&!isAbsolute(options.directory))throw new Error("Absolute dedicated corpus directory required");
    const db=options.connectionString?openPostgres(options.connectionString):await openPglite(options.directory);
    try{
      const {rows}=await db.query<{private_schema:boolean;public_schema:boolean}>(`select to_regclass('public.tenants') is not null or to_regclass('public.documents') is not null as private_schema, to_regclass('public.public_precedent_case') is not null as public_schema`);
      if(rows[0].private_schema)throw new Error("Refuse private application database");
      if(!rows[0].public_schema)await db.exec(await readFile(new URL("../../public-precedent/0001_public_precedent.sql",import.meta.url),"utf8"));
      return new PublicPrecedentStore(db,options.synthetic?"synthetic":"dattam_aws_sci");
    }catch(error){await db.close();throw error;}
  }
  async close(){await this.db.close();}
  async ingest(input:unknown,embedder:RetrievalEmbedder){
    const source=sourceInput.parse(input);
    if(source.collection!==this.collection)throw new Error("Collection mismatch");
    if(!neutralKey(source.caseId)||!neutralKey(source.neutralCitation)||!embedder.embeddingSpace||!embedder.tokenCounter.id||embedder.tokenCounter.id==="lexora-unicode-estimate-v1")throw new Error("Unverified model space");
    const caseKey=sha([source.collection,source.country,source.jurisdiction,source.court,neutralKey(source.neutralCitation)]);
    const textHash=sha(source.pages.map(p=>[p.page,p.text]));
    const editionId=sha([caseKey,source.language,source.sourceSha256,textHash,embedder.embeddingSpace,source.sourceEdition]);
    const current=(await this.db.query<{withdrawn_at:string|null;active:boolean}>(`select c.withdrawn_at,coalesce(e.active,false) active from public_precedent_case c left join public_precedent_edition e on e.case_key=c.id and e.id=$2 where c.id=$1`,[caseKey,editionId])).rows[0];
    if(current?.withdrawn_at)throw new Error("Withdrawn case cannot be reingested");
    if(current?.active)return {caseKey,editionId,status:"unchanged",chunks:0};
    const chunks=chunkLegalDocument(source.pages,{documentId:editionId,tokenCounter:embedder.tokenCounter,targetTokens:256,maxTokens:384});
    if(chunks.requiresTokenizerVerification||chunks.children.length===0||chunks.children.length>MAX_CASE_CHUNKS)throw new Error("No bounded verified chunks");
    const vectors:string[]=[];
    for(let i=0;i<chunks.children.length;i+=8){
      const batch=chunks.children.slice(i,i+8), result=await embedder.embedDocuments(batch.map(c=>c.embeddingText));
      if(result.length!==batch.length)throw new Error("Embedding count mismatch");
      vectors.push(...result.map(checkedVector));
    }
    return this.db.transaction(async tx=>{
      await tx.query(`insert into public_precedent_case(id,collection,country,jurisdiction,court,neutral_citation,neutral_key,case_id,docket_key) values($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict(id) do nothing`,
        [caseKey,source.collection,source.country,source.jurisdiction,source.court,source.neutralCitation,neutralKey(source.neutralCitation),source.caseId,neutralKey(source.caseId)]);
      const locked=(await tx.query<{withdrawn_at:string|null}>(`select withdrawn_at from public_precedent_case where id=$1 for update`,[caseKey])).rows[0];
      if(!locked||locked.withdrawn_at)throw new Error("Withdrawn case cannot be reingested");
      const existing=(await tx.query<{active:boolean}>(`select active from public_precedent_edition where id=$1`,[editionId])).rows[0];
      if(existing?.active)return {caseKey,editionId,status:"unchanged",chunks:0};
      // Do not reactivate a stale source revision via accidental replay.
      if(existing)return {caseKey,editionId,status:"historical",chunks:0};
      await tx.query(`update public_precedent_edition set active=false where case_key=$1 and language=$2 and active`,[caseKey,source.language]);
      await tx.query(`insert into public_precedent_edition(id,case_key,language,source_sha256,text_sha256,source_url,official_url,dataset_url,metadata_url,source_edition,source_accessed_at,license,attribution,title,bench,bench_status,court_level,decision_date,decision_year,reporter_citation,statutes,topics,pages,total_source_pages,source_coverage,model_space)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb,$23::jsonb,$24,$25,$26)`,
        [editionId,caseKey,source.language,source.sourceSha256,textHash,source.sourceUrl,source.officialUrl,source.datasetUrl,source.metadataUrl,source.sourceEdition,source.accessedAt,source.license,source.attribution,source.title,source.bench,source.benchStatus,source.courtLevel,source.decisionDate,source.year,source.reporterCitation,JSON.stringify(source.statutes),JSON.stringify(source.topics),JSON.stringify(source.pages),source.totalSourcePages,source.sourceCoverage,embedder.embeddingSpace]);
      for(let i=0;i<chunks.children.length;i++){
        const c=chunks.children[i];if(readSourceSpans(source.pages,c.spans)!==c.text)throw new Error("Source citation mismatch");
        const {termCount,frequencies}=termFrequencies(c.text);
        await tx.query(`insert into public_precedent_chunk(id,edition_id,ordinal,text,spans,citations,term_count,embedding) values($1,$2,$3,$4,$5::jsonb,ARRAY(select jsonb_array_elements_text($6::jsonb)),$7,$8::vector)`,
          [c.id,editionId,c.ordinal,c.text,JSON.stringify(c.spans),JSON.stringify(citationKeys(c.text)),termCount,vectors[i]]);
        if(frequencies.length)await tx.query(`insert into public_precedent_term(chunk_id,term,tf) select $1,term,tf from jsonb_to_recordset($2::jsonb) as r(term text,tf int)`,[c.id,JSON.stringify(frequencies)]);
      }
      return {caseKey,editionId,status:"indexed",chunks:chunks.children.length};
    });
  }
  /** Corpus size for the interface; counts only what search can actually return. */
  async stats(){
    const {rows}=await this.db.query<{judgments:number;passages:number;fromYear:number|null;toYear:number|null}>(`select count(distinct c.id)::int judgments,count(ch.id)::int passages,min(e.decision_year)::int "fromYear",max(e.decision_year)::int "toYear"
      from public_precedent_case c join public_precedent_edition e on e.case_key=c.id and e.active left join public_precedent_chunk ch on ch.edition_id=e.id where c.collection=$1 and c.withdrawn_at is null`,[this.collection]);
    return rows[0];
  }
  async takeDown(caseKey:string,reasonCode:string){
    if(!ID.test(caseKey)||!["rights","privacy","source-withdrawn","verified-error"].includes(reasonCode))throw new Error("Invalid takedown");
    return this.db.transaction(async tx=>{
      const r=await tx.query(`update public_precedent_case set withdrawn_at=coalesce(withdrawn_at,now()) where id=$1 and collection=$2 returning id`,[caseKey,this.collection]);
      if(!r.rows.length)return false;
      await tx.query(`delete from public_precedent_chunk where edition_id in(select id from public_precedent_edition where case_key=$1)`,[caseKey]);
      await tx.query(`update public_precedent_edition set active=false,pages='[]'::jsonb where case_key=$1`,[caseKey]);
      await tx.query(`insert into public_precedent_takedown(case_key,reason_code) values($1,$2) on conflict(case_key) do nothing`,[caseKey,reasonCode]);
      return true;
    });
  }
  private scope(input:PublicSearch){
    const params:unknown[]=[this.collection,input.country];
    const where=["c.collection=$1","c.country=$2","c.withdrawn_at is null","e.active"];
    if(input.citation!==undefined){
      params.push(neutralKey(input.citation));
      where.push("c.neutral_key=$"+params.length);
    }
    for(const [key,column] of [["jurisdiction","c.jurisdiction"],["court","c.court"],["bench","e.bench"],["year","e.decision_year"],["courtLevel","e.court_level"],["language","e.language"]] as const){
      if(input[key]!==undefined){params.push(input[key]);where.push(column+"=$"+params.length);}
    }
    if(input.topic){params.push(input.topic);where.push(`exists(select 1 from jsonb_array_elements_text(e.topics) t where lower(t)=lower($${params.length}))`);}
    if(input.statute||input.section){
      const clauses:string[]=[];
      if(input.statute){params.push(input.statute);clauses.push(`lower(s->>'name')=lower($${params.length})`);}
      if(input.section){params.push(input.section);clauses.push(`lower(s->>'section')=lower($${params.length})`);}
      where.push(`exists(select 1 from jsonb_array_elements(e.statutes) s where ${clauses.join(" and ")})`);
    }
    return {params,where:where.join(" and ")};
  }
  async search(request:unknown,embedder?:RetrievalEmbedder){
    const q=searchInput.parse(request);
    const terms=[...new Set(lexicalTerms(q.query))].slice(0,24),keys=citationKeys(q.query).filter(k=>!citationKeys(q.query).some(o=>o.startsWith(k+"("))).slice(0,16);
    // A full question that merely mentions a section is ranked on its whole content; a bare provision or any case citation still goes first.
    const priorityKeys=q.mode==="hybrid"&&terms.length>3?keys.filter(key=>!/^(?:section|article):/.test(key)):keys;
    const scope=this.scope(q),t=scope.params.length+1,k=t,n=t+1;
    const active=`select ch.id,ch.term_count,ch.citations,ch.embedding,ch.edition_id,e.model_space,c.neutral_key,c.docket_key from public_precedent_chunk ch join public_precedent_edition e on e.id=ch.edition_id join public_precedent_case c on c.id=e.case_key where ${scope.where}`;
    const vector=q.mode!=="lexical"?(embedder?checkedVector((await embedder.embedQueries([q.query]))[0]):(()=>{throw new Error("Public model unavailable")})()):null;
    return this.db.transaction(async tx=>{
      const lex=q.mode!=="semantic"?(await tx.query<Ranked>(`with active as materialized (${active}), stats as(select count(*)::float8 n,coalesce(avg(term_count),1)::float8 avgdl from active), m as(select a.id,a.term_count,p.term,p.tf::float8 tf from active a join public_precedent_term p on p.chunk_id=a.id where p.term in(select jsonb_array_elements_text($${t}::jsonb))), df as(select term,count(*)::float8 df from m group by term)
      select m.id,sum(ln(1+(s.n-f.df+0.5)/(f.df+0.5))*m.tf*2.2/(m.tf+1.2*(0.25+0.75*m.term_count/greatest(s.avgdl,1))))::float8 score from m join df f using(term) cross join stats s group by m.id order by score desc,m.id limit 80`,[...scope.params,JSON.stringify(terms)])).rows:[];
      const exact=(await tx.query<Ranked>(`with active as materialized (${active}) select id,(case when neutral_key=$${n} or docket_key=$${n} then 10 else 1 end)::float8 score from active where neutral_key=$${n} or docket_key=$${n} or citations && ARRAY(select jsonb_array_elements_text($${k}::jsonb)) order by score desc,id limit 80`,[...scope.params,JSON.stringify(priorityKeys),neutralKey(q.query)])).rows;
      const semantic=vector&&embedder&&/[\p{L}\p{N}]/u.test(q.query)?(await tx.query<Ranked>(`with active as materialized (${active}) select id,(1-(embedding <=> $${scope.params.length+1}::vector))::float8 score from active where model_space=$${scope.params.length+2} order by embedding <=> $${scope.params.length+1}::vector,id limit 80`,[...scope.params,vector,embedder.embeddingSpace])).rows:[];
      // Semantic-first is the default; lexical stays independent; hybrid blends both evenly (measured better than either weighting towards meaning).
      // Exact citation/docket identity is a stronger primary priority, never inferred legal authority.
      const fused=new Map<string,{id:string;score:number;exact:boolean;semanticRank:number|null;lexicalRank:number|null}>();
      for(const [ranked,weight] of [[lex,1],[semantic,1],[exact,2]] as const)ranked.forEach((item,i)=>{
        const r=fused.get(item.id)||{id:item.id,score:0,exact:false,semanticRank:null,lexicalRank:null};
        r.score+=weight/(61+i);r.exact ||= ranked===exact;
        if(ranked===semantic)r.semanticRank=i+1;if(ranked===lex)r.lexicalRank=i+1;
        fused.set(item.id,r);
      });
      const ranks=[...fused.values()].sort((a,b)=>Number(b.exact)-Number(a.exact)||b.score-a.score||a.id.localeCompare(b.id)).slice(0,q.limit);
      const rows=await tx.query<Row>(`select e.*,ch.id,ch.edition_id,ch.text,ch.spans,c.collection,c.country,c.jurisdiction,c.court,c.neutral_citation,c.case_id from public_precedent_chunk ch join public_precedent_edition e on e.id=ch.edition_id join public_precedent_case c on c.id=e.case_key where ${scope.where} and ch.id in(select jsonb_array_elements_text($${scope.params.length+1}::jsonb))`,[...scope.params,JSON.stringify(ranks.map(r=>r.id))]);
      const lookup=new Map(rows.rows.map(r=>[r.id,r]));
      const results=ranks.map(rank=>{const row=lookup.get(rank.id);if(!row)throw new Error("Snapshot mismatch");return {...evidence(row),rank};});
      // Check the passages actually returned, not lexical rank membership:
      // Meaning mode intentionally does not run BM25, and lexical hits outside
      // the returned top results cannot establish overlap in those results.
      const queryTerms=new Set(lexicalTerms(q.query));
      const hasGrounding=results.some(hit=>hit.rank.exact||lexicalTerms(hit.text).some(term=>queryTerms.has(term)));
      // A Hindi query over entirely English excerpts naturally shares few
      // written terms. Do not imply missing shared words are evidence of poor
      // relevance across languages; the UI's general verification caveat stays.
      const crossLanguage=/[\u0900-\u097f]/u.test(q.query)&&results.every(hit=>hit.language==="en");
      return {preview:true,collection:this.collection,country:q.country,mode:q.mode==="hybrid"&&!semantic.length?"lexical":q.mode,requestedMode:q.mode,rankPolicy:q.mode==="semantic"?"semantic-first-exact-priority":q.mode==="lexical"?"bm25-exact-priority":"even-rrf-exact-priority",notice:NOTE,
        meaningOnly:q.mode!=="lexical"&&semantic.length>0&&results.length>0&&!hasGrounding&&!crossLanguage,
        results};
    });
  }
  /** Exact neutral case ID lookup only. Explicitly not a timeline or subsequent-treatment report. */
  async lookup(country:PublicSearch["country"],citation:string){
    if(!["IN","US","GB"].includes(country)||typeof citation!=="string"||citation.length>300||!neutralKey(citation))throw new Error("Invalid citation");
    const {rows}=await this.db.query(`select c.id as "caseKey",c.country,c.jurisdiction,c.court,c.neutral_citation as "neutralCitation",c.case_id as "caseId",e.title,e.language,e.source_url as "sourceUrl",e.official_url as "officialUrl",e.source_sha256 as "sourceSha256",e.attribution,e.source_coverage as "coverage" from public_precedent_case c join public_precedent_edition e on e.case_key=c.id where c.collection=$1 and c.country=$2 and (c.neutral_key=$3 or c.docket_key=$3) and c.withdrawn_at is null and e.active order by c.jurisdiction,c.court,e.language`,[this.collection,country,neutralKey(citation)]);
    return {preview:true,collection:this.collection,country,notice:NOTE,kind:"exact-case-identifier",records:rows};
  }
}
