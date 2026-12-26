import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID,randomBytes,createHash } from "node:crypto";
import { readFile,readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { normalizeSearchText,citationKeys } from "../dist/services/retrievalLexical.js";

// Real PostgreSQL WASM + pgvector SQL engine, isolated ephemeral DB. No external DATABASE_URL read.
test("Unicode search derivative and exact citation identifiers",()=>{
  assert.equal(normalizeSearchText("धारा १३८(A) ＣＩＶ–२०२६–०१४७"),"धारा 138(a) civ-2026-0147");
  assert.deepEqual(citationKeys("Section 138(2), अनुच्छेद २१. Case No. CIV-2026-0147"),["article:21","case:civ-2026-0147","section:138","section:138(2)"]);
});

test("migrated PostgreSQL pgvector SQL, index generations and authenticated passage boundaries",{timeout:120000},async()=>{
  const db=await PGlite.create({extensions:{vector}});
  const server=new PGLiteSocketServer({db,port:0,host:"127.0.0.1",maxConnections:2});
  try{
    for(const name of (await readdir(new URL("../drizzle/",import.meta.url))).filter(n=>n.endsWith(".sql")).sort()){
      await db.exec(await readFile(new URL("../drizzle/"+name,import.meta.url),"utf8"));
    }
    const ext=await db.query("SELECT extversion FROM pg_extension WHERE extname='vector'");
    assert.equal(ext.rows.length,1);
    console.info("Isolated pgvector version",ext.rows[0].extversion);
    await server.start();
    process.env.DATABASE_URL="postgresql://postgres:postgres@"+server.getServerConn()+"/postgres";
    process.env.LEXORA_AUTH_MODE="public";process.env.LEXORA_RETRIEVAL_ENABLED="1";
    const {default:app}=await import("../dist/app.js");
    const {runOneRetrievalIndex,requestReindex,nextRetrievalIndexDue}=await import("../dist/services/retrievalIndex.js");
    const {searchPassages,expandPassage}=await import("../dist/services/retrievalSearch.js");
    const {configureRetrievalEmbedder}=await import("../dist/routes/search.js");
    const {closeDatabase}=await import("../dist/db/index.js");
    const pg=await import("pg");const pool=new pg.default.Pool({connectionString:process.env.DATABASE_URL,max:1});
    const q=(sql,params=[])=>pool.query(sql,params);
    const fakeVector=(s)=>{let n=/cheque|चेक|138|१३८/i.test(s)?0:/civ-2026/i.test(s)?1:2;return Array.from({length:384},(_,i)=>i===n?1:0);};
    // Deterministic synthetic vectors exercise actual cosine SQL and rank fusion, NOT an E5 quality claim.
    let embedder={modelId:"synthetic-fixture",revision:"v1",quantization:"none-fixture",embeddingSpace:"synthetic-fixture:v1:normalized384",tokenCounter:{id:"synthetic-tokenizer-v1",count:s=>Math.ceil(s.length/2)+2},embedDocuments:async texts=>texts.map(fakeVector),embedQueries:async texts=>texts.map(fakeVector)};
    // This same disposable database proof can use the real local pinned int8 adapter.
    // No substitute model is permitted if the operator explicitly requests real assets.
    const actualE5=process.env.LEXORA_TEST_REAL_E5==="1";
    let realModel,disposeReal;
    if(actualE5){const { getLocalRetrievalEmbedder,disposeLocalRetrievalEmbedder }=await import("../dist/services/retrievalEmbeddingRuntime.js");
      disposeReal=disposeLocalRetrievalEmbedder;
      realModel=await getLocalRetrievalEmbedder();
      embedder=realModel;
      console.info("Verified real model",embedder.metadata.modelId,embedder.metadata.quantization,embedder.metadata.dimensions);}
    if(!actualE5)configureRetrievalEmbedder(embedder);
    async function tenant(label,role="admin"){
      const tenantId=randomUUID(),id=randomUUID(),token=randomBytes(32).toString("hex");
      await q("insert into tenants(id,name) values($1,$2)",[tenantId,"Synthetic "+label]);
      await q("insert into users(id,tenant_id,email,full_name,role) values($1,$2,$3,$4,$5)",[id,tenantId,id+"@example.invalid","Synthetic "+label,role]);
      await q("insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()+interval '1 hour')",[createHash("sha256").update(token).digest("hex"),id]);
      return {tenantId,id,token};
    }
    async function document(owner,text,title){
      const id=randomUUID();
      await q("insert into documents(id,tenant_id,uploaded_by,title,filename,status,storage_key) values($1,$2,$3,$4,'fixture.pdf','ready','synthetic')",[id,owner.tenantId,owner.id,title]);
      await q("insert into document_extractions(document_id,tenant_id,page_results,warnings) values($1,$2,$3::jsonb,'[]')",[id,owner.tenantId,JSON.stringify([{page:1,text,source:"text-layer",confidence:null}])]);
      return id;
    }
    async function req(owner,path,method="GET",body){
      return app.request("/api/search"+path,{method,headers:{...(owner?{Authorization:"Bearer "+owner.token}:{}),...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});
    }
    try{
      const alpha=await tenant("A"),beta=await tenant("B"),staff=await tenant("staff","staff");
      const en=await document(alpha,"Section 138(1). Dishonour of cheque for insufficient funds. The drawer received a written demand notice within thirty days.","Cheque");
      const hi=await document(alpha,"धारा १३८(२). अपर्याप्त निधि के कारण चेक का अनादरण। आहर्ता को लिखित मांग सूचना तीस दिनों के भीतर प्राप्त हुई।","Hindi");
      const unrelated=await document(alpha,"Article 21. Life and personal liberty. अनुच्छेद २१. जीवन और व्यक्तिगत स्वतंत्रता का संरक्षण।","Unrelated");
      const docket=await document(alpha,"Case No. CIV-2026-0147. अपीलकर्ता की याचिका में भूमि सीमा विवाद है।","Docket");
      const foreign=await document(beta,"Section 138(1). Confidential synthetic foreign marker. Cheque bounce notice.","Foreign");
      assert.equal((await req(null,"/passages","POST",{query:"cheque"})).status,401);
      assert.equal((await req(null,"/config")).status,401);
      assert.deepEqual(await (await req(alpha,"/config")).json(),{passageSearchEnabled:true});
      process.env.LEXORA_RETRIEVAL_ENABLED="0";
      assert.deepEqual(await (await req(alpha,"/config")).json(),{passageSearchEnabled:false});
      assert.equal((await req(alpha,"/passages","POST",{query:"cheque"})).status,503);
      assert.equal((await req(alpha,"?q=cheque")).status,200);
      process.env.LEXORA_RETRIEVAL_ENABLED="1";
      const pending=await searchPassages(alpha.tenantId,{query:"cheque"});assert.equal(pending.pendingDocuments,4);assert.equal(pending.results.length,0);
      for(let n=0;n<5;n++)assert.equal(await runOneRetrievalIndex(embedder),"indexed");
      assert.equal(await runOneRetrievalIndex(embedder),"idle");
      const lexical=await searchPassages(alpha.tenantId,{query:"धारा १३८(२)",mode:"lexical"});
      assert.equal(lexical.results[0].documentId,hi);assert.equal(lexical.results[0].rank.exactRank,1);
      assert.equal(lexical.indexedDocuments,4);assert.equal(lexical.rankingPolicy,"lexical-exact-v1");
      const exact=await searchPassages(alpha.tenantId,{query:"CIV–2026–0147",mode:"hybrid"},embedder);
      assert.equal(exact.results[0].documentId,docket);assert.equal(exact.results[0].rank.exactRank,1);assert.equal(exact.rankingPolicy,"dense-first-v1");
      const h=await searchPassages(alpha.tenantId,{query:"cheque bounce notice",mode:"hybrid"},embedder);
      assert.ok(h.results.some(r=>r.documentId===en));
      assert.equal(h.rankingPolicy,"dense-first-v1");
      assert.deepEqual(h.results.map(r=>r.rank.semanticRank),[1,2,3,4]);
      if(actualE5){assert.equal(h.mode,"hybrid");assert.equal(h.semanticIndexedDocuments,4);assert.ok(h.results.some(r=>r.rank.semanticRank!==null));
        const actualQuery=await searchPassages(alpha.tenantId,{query:"चेक अनादरण की सूचना",mode:"hybrid"},embedder);
        assert.ok([hi,en].includes(actualQuery.results[0].documentId));}
      assert.ok(h.results.some(r=>r.documentId===hi));assert.ok(h.results.every(r=>r.documentId!==foreign));
      const oldModel=await searchPassages(alpha.tenantId,{query:"cheque",mode:"hybrid"},{...embedder,embeddingSpace:"different-verified-model"});
      assert.equal(oldModel.mode,"lexical");assert.equal(oldModel.rankingPolicy,"lexical-exact-v1");assert.equal(oldModel.semanticIndexedDocuments,0);assert.ok(oldModel.results.every(r=>r.rank.semanticRank===null));
      // Do not market a matching embedding-space string as compatible if a
      // different model revision/counter would exclude all actual vectors.
      const wrongRevision=await searchPassages(alpha.tenantId,{query:"cheque",mode:"hybrid"},{...embedder,revision:"synthetic-incompatible-revision"});
      assert.equal(wrongRevision.mode,"lexical");assert.equal(wrongRevision.semanticIndexedDocuments,0);
      assert.equal(wrongRevision.rankingPolicy,"lexical-exact-v1");
      assert.ok(wrongRevision.results.every(r=>r.rank.semanticRank===null));
      // Native runtime failures and malformed vectors are unavailable, not bad queries.
      // No native diagnostic or private query is returned, and keyword mode still works.
      const {E5TokenLimitError}=await import("../dist/services/embeddingService.js");
      try {
        for(const embedQueries of [
          async()=>{throw new Error("native-private-diagnostic")},
          async()=>[[1]],
          async()=>[],
        ]){
          configureRetrievalEmbedder({...embedder,embedQueries});
          const unavailable=await req(alpha,"/passages","POST",{query:"cheque",mode:"hybrid"});
          assert.equal(unavailable.status,503);
          assert.deepEqual(await unavailable.json(),{error:"Local semantic model unavailable"});
          assert.equal((await req(alpha,"/passages","POST",{query:"cheque",mode:"lexical"})).status,200);
        }
        configureRetrievalEmbedder({...embedder,embedQueries:async()=>{throw new E5TokenLimitError(385)}});
        const tooLong=await req(alpha,"/passages","POST",{query:"cheque",mode:"hybrid"});
        assert.equal(tooLong.status,400);
      } finally { configureRetrievalEmbedder(embedder); }
      const response=await req(alpha,"/passages","POST",{query:"Section 138(1)",mode:actualE5?"hybrid":"lexical"});
      assert.equal(response.status,200);const result=await response.json();const hit=result.results[0];assert.equal(hit.documentId,en);
      assert.equal((await req(beta,"/passages/"+hit.id+"/context")).status,404);
      assert.equal((await req(staff,"/documents/"+en+"/reindex","POST")).status,403);
      assert.equal((await req(beta,"/documents/"+en+"/reindex","POST")).status,404);
      assert.equal((await req(alpha,"/passages","POST",{query:"cheque",documentId:foreign})).status,200);
      assert.equal((await (await req(alpha,"/passages","POST",{query:"cheque",documentId:foreign})).json()).results.length,0);
      await assert.rejects(()=>q("update retrieval_children set embedding=$2::vector where id=$1",[hit.id,JSON.stringify(Array(384).fill(0))]));
      const context=await expandPassage(alpha.tenantId,hit.id);assert.match(context.context.text,/written demand notice/);assert.equal(context.context.completeParent,true);
      const before=await q("select generation from retrieval_indexes where document_id=$1",[en]);
      await q("update document_extractions set page_results=page_results where document_id=$1",[en]);
      assert.equal((await q("select generation from retrieval_indexes where document_id=$1",[en])).rows[0].generation,before.rows[0].generation);
      assert.equal(await requestReindex(alpha.tenantId,en),true);
      const newGen=(await q("select generation from retrieval_indexes where document_id=$1",[en])).rows[0].generation;
      await requestReindex(alpha.tenantId,en);
      assert.equal((await q("select generation from retrieval_indexes where document_id=$1",[en])).rows[0].generation,newGen);
      assert.equal(await expandPassage(alpha.tenantId,hit.id),null);
      let replaced=false;
      const staleWorker={...embedder,embedDocuments:async texts=>{
        if(!replaced){replaced=true;await q("update document_extractions set page_results=$2::jsonb where document_id=$1",[en,JSON.stringify([{page:1,text:"Replacement evidence only.",source:"text-layer",confidence:null}])]);}
        return texts.map(fakeVector);
      }};
      assert.equal(await runOneRetrievalIndex(staleWorker),"obsolete");
      assert.equal((await q("select generation from retrieval_indexes where document_id=$1",[en])).rows[0].generation===newGen,false);
      assert.equal((await q("select count(*)::int n from retrieval_children where document_id=$1",[en])).rows[0].n,0);
      assert.equal(await runOneRetrievalIndex(embedder),"indexed");assert.equal(await expandPassage(alpha.tenantId,hit.id),null);
      await q("update documents set deleted_at=now() where id=$1",[hi]);
      assert.equal((await q("select count(*)::int n from retrieval_indexes where document_id=$1",[hi])).rows[0].n,0);
      assert.equal((await searchPassages(alpha.tenantId,{query:"धारा 138",mode:"lexical"})).results.some(r=>r.documentId===hi),false);
      const unchanged=await q("select count(*)::int n from retrieval_indexes where document_id=$1",[foreign]);assert.equal(unchanged.rows[0].n,1);
      // Explicitly malformed/foreign vectors and request shapes must never leak.
      assert.equal((await req(alpha,"/passages","POST",{query:"cheque",tenantId:beta.tenantId})).status,400);
      const bad=await document(alpha,"Synthetic indexing retry fixture.","Retry");
      assert.equal(await runOneRetrievalIndex({...embedder,embedDocuments:async ()=>[[1]]}),"retry");
      assert.equal((await q("select status from retrieval_indexes where document_id=$1",[bad])).rows[0].status,"retry");
      assert.equal((await q("select count(*)::int n from retrieval_children where document_id=$1",[bad])).rows[0].n,0);
      await q("update retrieval_indexes set next_attempt_at=now()-interval '1 second' where document_id=$1",[bad]);
      assert.equal(await runOneRetrievalIndex(embedder),"indexed");
      // A long document is finished over several short runs; nothing is embedded twice or shown early.
      assert.equal(await nextRetrievalIndexDue(),null);
      const longText=Array.from({length:60},(_,n)=>"Paragraph "+(n+1)+". The synthetic lighthouse agreement number "+(n+1)+" was signed by both parties and kept on the record of the court. ".repeat(5)).join("\n\n");
      const long=await document(alpha,longText,"Long");
      assert.ok(await nextRetrievalIndexDue() instanceof Date);
      const embedded=[];
      const counting={...embedder,embedDocuments:async texts=>{embedded.push(...texts);await new Promise(r=>setTimeout(r,2));return embedder.embedDocuments(texts);}};
      assert.equal(await runOneRetrievalIndex(counting,0),"partial");
      const part=(await q("select status,attempts from retrieval_indexes where document_id=$1",[long])).rows[0];
      assert.deepEqual(part,{status:"queued",attempts:0});assert.equal(embedded.length,8);
      assert.equal((await searchPassages(alpha.tenantId,{query:"lighthouse"})).results.length,0);
      // Work saved with a different model is discarded, never mixed.
      const other=[];const changed={...embedder,embeddingSpace:"other-space",embedDocuments:async texts=>{other.push(...texts);await new Promise(r=>setTimeout(r,2));return embedder.embedDocuments(texts);}};
      assert.equal(await runOneRetrievalIndex(changed,0),"partial");
      assert.equal((await q("select count(*)::int n from retrieval_children where document_id=$1",[long])).rows[0].n,8);
      embedded.length=0;let runs=0,state;
      do{state=await runOneRetrievalIndex(counting,0);runs++;}while(state==="partial"&&runs<100);
      assert.equal(state,"indexed");assert.ok(runs>1);
      const stored=(await q("select count(*)::int n from retrieval_children where document_id=$1",[long])).rows[0].n;
      assert.equal(embedded.length,stored);assert.equal(new Set(embedded).size,stored);
      assert.ok((await searchPassages(alpha.tenantId,{query:"lighthouse"})).results.every(r=>r.documentId===long));
      assert.ok((await searchPassages(alpha.tenantId,{query:"lighthouse"})).results.length>0);
      assert.equal(await nextRetrievalIndexDue(),null);
      // A last attempt that dies is closed by the next wake alone, and can be started again by hand.
      const stuck=await document(alpha,"Synthetic abandoned indexing fixture.","Stuck");
      const abandon=(lease)=>q("update retrieval_indexes set status='running',attempts=3,lease_token=gen_random_uuid(),lease_until=now()+$2::interval where document_id=$1",[stuck,lease]);
      const stuckState=async()=>(await q("select status from retrieval_indexes where document_id=$1",[stuck])).rows[0].status;
      await abandon("1 minute");
      assert.ok(await nextRetrievalIndexDue()>new Date());assert.equal(await stuckState(),"running");
      await abandon("-1 minute");
      assert.equal(await nextRetrievalIndexDue(),null);assert.equal(await stuckState(),"failed");
      await abandon("-1 minute");
      assert.equal(await requestReindex(alpha.tenantId,stuck),true);assert.equal(await stuckState(),"queued");
      assert.equal(await runOneRetrievalIndex(embedder),"indexed");
      // A corrupted child cannot masquerade as a validated source citation.
      const unrelatedHit=(await searchPassages(alpha.tenantId,{query:"Article 21"})).results.find(r=>r.documentId===unrelated);
      assert.ok(unrelatedHit);
      await q("update retrieval_children set text='tampered synthetic' where id=$1",[unrelatedHit.id]);
      await assert.rejects(()=>expandPassage(alpha.tenantId,unrelatedHit.id),/CITATION_MISMATCH/);
    }finally{await disposeReal?.();await pool.end();await closeDatabase();}
  }finally{await server.stop();await db.close();}
});
