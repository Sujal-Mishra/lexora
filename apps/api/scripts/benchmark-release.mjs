import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import pg from "pg";
import { pdf, devanagariFixture } from "../tests/fixtures/scan.mjs";

// Never accept a target URL. Each run owns a new disposable loopback database.
const docker = (...args) => execFileSync("docker",args,{encoding:"utf8"}).trim();
const lab=process.argv[2];
if(!process.env.LEXORA_FIXTURE_PASSWORD){
  const password=randomUUID();
  const network=lab?["--network","container:"+lab]:["-p","127.0.0.1::5432"];
  const container=docker("run","-d","--rm",...network,"-e","POSTGRES_PASSWORD="+password,
    "--tmpfs","/var/lib/postgresql/data","pgvector/pgvector:pg17",
    ...(lab?["-c","listen_addresses=127.0.0.1"]:[]));
  assert.match(container,/^[0-9a-f]{64}$/);
  try{
    if(lab){
      execFileSync("docker",["exec","-e","LEXORA_FIXTURE_PASSWORD",lab,"node","scripts/benchmark-release.mjs"],{stdio:"inherit",env:{...process.env,LEXORA_FIXTURE_PASSWORD:password}});
    }else{
      const port=docker("port",container,"5432/tcp").match(/^127\.0\.0\.1:(\d+)$/)[1];
      execFileSync(process.execPath,[process.argv[1]],{stdio:"inherit",env:{...process.env,LEXORA_FIXTURE_PASSWORD:password,LEXORA_FIXTURE_PORT:port}});
    }
  }finally{docker("stop","-t","2",container);}
  process.exit(0);
}
const password=process.env.LEXORA_FIXTURE_PASSWORD,port=process.env.LEXORA_FIXTURE_PORT||"5432";
assert.match(password,/^[a-f0-9-]{36}$/);
assert.match(port,/^\d+$/);
const dir=await mkdtemp(join(tmpdir(),"lexora-bench-"));
let db,closeDatabase,model;
try{
  Object.assign(process.env,{
    DATABASE_URL:"postgresql://postgres:"+password+"@127.0.0.1:"+port+"/postgres",
    LEXORA_AUTH_MODE:"public",LEXORA_RETRIEVAL_ENABLED:"1",LEXORA_STORAGE_MODE:"local",
    LEXORA_OCR_PROVIDER:"native",LEXORA_OCR_QUEUE_ENABLED:"0",LEXORA_PROTECTED_PREVIEW:"0",
    LEXORA_PUBLIC_PRECEDENT_ENABLED:"0",VERCEL:"",UPLOADS_DIR:dir,
    E5_ASSETS_DIR:resolve(process.env.E5_ASSETS_DIR||".e5-assets")
  });
  db = new pg.Pool({connectionString:process.env.DATABASE_URL});
  for(let i=0;;i++){
    try{await db.query("select 1");break;}catch(e){if(i>=60)throw e;await wait(500);}
  }
  assert.equal((await db.query("select count(*)::int n from pg_tables where schemaname='public'")).rows[0].n,0);
  for(const file of (await readdir("drizzle")).filter(x=>x.endsWith(".sql")).sort())
    await db.query(await readFile("drizzle/"+file,"utf8"));
  const {default:app}=await import("../dist/app.js");
  ({closeDatabase}=await import("../dist/db/index.js"));
  const {getLocalRetrievalEmbedder}=await import("../dist/services/retrievalEmbeddingRuntime.js");
  const {claimDocumentJob,completeJob,failJob,reserveUpload,ownedUpload}=await import("../dist/db/documentJobs.js");
  const {runOneDocumentJob}=await import("../dist/worker.js");
  const {runOneRetrievalIndex}=await import("../dist/services/retrievalIndex.js");
  model=await getLocalRetrievalEmbedder();
  const query=async(sql,params)=>(await db.query(sql,params)).rows;
  async function person(tenant=randomUUID(),role="admin"){
    const id=randomUUID(),token=randomUUID().replaceAll("-","").repeat(2);
    await query("insert into tenants(id,name) values($1,'Fixture') on conflict do nothing",[tenant]);
    await query("insert into users(id,tenant_id,email,full_name,role) values($1,$2,$3,'Synthetic',$4)",[id,tenant,id+"@example.invalid",role]);
    await query("insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()+interval '1 hour')",[createHash("sha256").update(token).digest("hex"),id]);
    return {tenant,token,userId:id};
  }
  async function call(user,method,path,body,status=200){
    const headers=user?{Authorization:"Bearer "+user.token}:{};
    if(body && !(body instanceof FormData)){headers["Content-Type"]="application/json";body=JSON.stringify(body);}
    const res=await app.request("/api"+path,{method,headers,body});
    assert.equal(res.status,status,method+" "+path+" returned "+res.status);
    return res.status===204?null:res.json();
  }
  async function upload(user,bytes){
    const form=new FormData();
    form.set("document",new File([bytes],"fixture.pdf",{type:"application/pdf"}));
    return (await call(user,"POST","/documents/upload",form,201)).id;
  }
  const search=(u,q)=>call(u,"POST","/search/passages",{query:q,mode:"hybrid"});
  const owner=await person(), outsider=await person(),staff=await person(owner.tenant,"staff");
  const reserved=await reserveUpload({tenantId:owner.tenant,userId:owner.userId,filename:"fixture.pdf",size:123,mimeType:"application/pdf"});
  assert.ok(reserved);
  assert.ok(await ownedUpload(owner.tenant,owner.userId,reserved.id));
  assert.equal(await ownedUpload(owner.tenant,staff.userId,reserved.id),undefined);
  assert.equal(await ownedUpload(outsider.tenant,outsider.userId,reserved.id),undefined);
  const scanned=await upload(owner,pdf([devanagariFixture(true)]));
  const scope={tenantId:owner.tenant,documentId:scanned};
  const claims=await Promise.all([1,2].map(()=>claimDocumentJob(scope,"same-delivery")));
  assert.equal(claims.filter(Boolean).length,1);
  const stale=claims.find(Boolean).job;
  await query("update document_jobs set lease_until=now()-interval '1 second' where document_id=$1",[scanned]);
  assert.equal(await completeJob(stale,{}),false);
  assert.equal((await query("select * from document_extractions")).length,0);
  assert.equal(await runOneDocumentJob(undefined,scope,"recovery"),true);
  assert.equal(await runOneDocumentJob(undefined,scope,"recovery"),false);
  assert.equal(await runOneRetrievalIndex(model),"indexed");
  assert.equal(await runOneRetrievalIndex(model),"idle");
  const hits=(await search(owner,"न्यायालय आदेश")).results;
  assert.equal(hits[0].documentId,scanned);
  assert.match(hits[0].text,/न्यायालय/);
  assert.match(hits[0].text,/CASE/i);
  await call(null,"GET","/documents/"+scanned,undefined,401);
  await call({token:"invalid"},"GET","/documents/"+scanned,undefined,401);
  await call(outsider,"GET","/documents/"+scanned,undefined,404);
  await call(outsider,"GET","/search/passages/"+hits[0].id+"/context",undefined,404);
  await call(staff,"PATCH","/documents/"+scanned+"/status",{status:"ready"},403);
  assert.deepEqual((await search(outsider,"न्यायालय")).results,[]);
  console.log("PASS bilingual scan, interrupted lease, duplicate receipt, E5 search and authorization");
  for(const size of [30,60]){
    const users=await Promise.all(Array.from({length:size},()=>person()));
    const times={};let errors=0,peak=0;
    const measure=async(name,fn)=>{
      const start=performance.now();
      try{return await fn();}catch(e){errors++;throw e;}
      finally{(times[name]??=[]).push(performance.now()-start);}
    };
    const burst=async(name,fn)=>{
      const results=await Promise.allSettled(users.map(u=>measure(name,()=>fn(u))));
      const failed=results.find(r=>r.status==="rejected");
      if(failed){console.error({name,errors,size});throw failed.reason;}
    };
    const cpu=process.cpuUsage(),start=performance.now();
    const sample=setInterval(()=>{peak=Math.max(peak,process.memoryUsage.rss());},50);
    try{
      await burst("upload",async u=>{
        u.id=await upload(u,pdf([{lines:["SYNTHETIC ARBITRATION RECORD","Notice of arbitration on 12 March 2024.",
          "The contract requires a written notice to both parties.","Fixture "+u.tenant]}]));
        u.queued=performance.now();
      });
      await burst("matterCreate",async u=>{u.path="/matters/"+(await call(u,"POST","/matters",{title:"Fixture"},201)).id;});
      await burst("attach",u=>call(u,"POST",u.path+"/documents",{documentIds:[u.id]}));
      const failed=await claimDocumentJob({tenantId:users[0].tenant});
      assert.ok(await failJob(failed.job,"FIXTURE_RETRY",true));
      assert.equal(await claimDocumentJob({tenantId:users[0].tenant}),null);
      const retryAt=performance.now()+5100;
      const queue=users.slice(1).concat(users[0]);
      async function worker(){
        while(queue.length){
          const u=queue.shift();
          if(u===users[0])await wait(Math.max(0,retryAt-performance.now()));
          await measure("worker",()=>runOneDocumentJob(async(...args)=>{
            (times.queueToProcessor??=[]).push(performance.now()-u.queued);
            const {processDocumentOcr}=await import("../dist/services/ocrService.js");
            return processDocumentOcr(...args);
          },{tenantId:u.tenant}).then(ok=>assert.ok(ok)));
          assert.equal(await measure("index",()=>runOneRetrievalIndex(model)),"indexed");
        }
      }
      await Promise.all([worker(),worker(),burst("matterView",u=>call(u,"GET",u.path))]);
      await burst("search",async u=>{
        const result=await search(u,"arbitration");
        assert.ok(result.results.length && result.results.every(hit=>hit.documentId===u.id));
      });
      const [counts]=await query("select count(*)::int as n, count(distinct e.document_id)::int as unique_docs from document_extractions e join retrieval_indexes i using(document_id) join document_jobs j using(document_id) where i.status='ready' and j.status='succeeded' and e.tenant_id=any($1::uuid[])",[users.map(u=>u.tenant)]);
      assert.deepEqual(counts,{n:size,unique_docs:size});
      assert.equal(await runOneRetrievalIndex(model),"idle");
      const usage=process.cpuUsage(cpu);
      const metrics={};
      for(const [key,list] of Object.entries(times)){
        list.sort((a,b)=>a-b);
        metrics[key]=[50,95,99].map(p=>Math.round(list[Math.ceil(list.length*p/100)-1]));
      }
      console.log("BASELINE",JSON.stringify({size,errors,requests:size*5,elapsedMs:Math.round(performance.now()-start),
        cpuMs:Math.round((usage.user+usage.system)/1000),rssMiB:Math.round(peak/1048576),metrics}));
    }finally{clearInterval(sample);}
  }
}finally{
  try{await model?.dispose();await closeDatabase?.();await db?.end();}
  finally{await rm(dir,{recursive:true,force:true});}
}
