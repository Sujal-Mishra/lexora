import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile,readdir } from "node:fs/promises";
import { createServer as netServer } from "node:net";
import { fileURLToPath,pathToFileURL } from "node:url";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { serve } from "@hono/node-server";
import pg from "pg";

const freePort=()=>new Promise((resolve,reject)=>{const s=netServer();s.on("error",reject);s.listen(0,"127.0.0.1",()=>{const port=s.address().port;s.close(()=>resolve(port));});});
const root=fileURLToPath(new URL("../../web/",import.meta.url));
const fixtureModel={modelId:"synthetic-browser",revision:"1",quantization:"fixture",embeddingSpace:"fixture-browser:384",tokenCounter:{id:"fixture-browser-token",count:s=>Math.ceil(s.length/2)+2},
  embedDocuments:async texts=>texts.map(vec),embedQueries:async texts=>texts.map(vec)};
function vec(s){const n=/cheque|138|चेक|धारा/i.test(s)?0:/rental|lease/i.test(s)?1:2;return Array.from({length:384},(_,i)=>i===n?1:0);}

test("authenticated private passage search, exact context, fallback, keyword regression and mobile through actual browser",{timeout:180000},async()=>{
  assert.ok(process.env.LEXORA_BROWSER_DRIVER&&process.env.LEXORA_CHROME_EXECUTABLE,"Supply isolated browser driver and Chrome executable");
  const db=await PGlite.create({extensions:{vector}});
  const socket=new PGLiteSocketServer({db,port:0,host:"127.0.0.1",maxConnections:4});
  let api,vite,browser,pool,closeDatabase,disposeReal;
  try{
    for(const name of (await readdir(new URL("../drizzle/",import.meta.url))).filter(n=>n.endsWith(".sql")).sort())
      await db.exec(await readFile(new URL("../drizzle/"+name,import.meta.url),"utf8"));
    await socket.start();
    process.env.DATABASE_URL="postgresql://postgres:postgres@"+socket.getServerConn()+"/postgres";
    process.env.WEB_ORIGIN="http://127.0.0.1:"+await freePort();
    process.env.NODE_ENV="test";process.env.LEXORA_AUTH_MODE="public";process.env.LEXORA_RETRIEVAL_ENABLED="1";
    const webUrl=process.env.WEB_ORIGIN,apiPort=await freePort(),apiUrl="http://127.0.0.1:"+apiPort+"/api";
    process.env.VITE_API_BASE_URL=apiUrl;
    const {default:app}=await import("../dist/app.js");
    ({closeDatabase}=await import("../dist/db/index.js"));
    const {runOneRetrievalIndex}=await import("../dist/services/retrievalIndex.js");
    const {configureRetrievalEmbedder}=await import("../dist/routes/search.js");
    let model=fixtureModel;
    if(process.env.LEXORA_TEST_REAL_E5==="1"){
      const runtime=await import("../dist/services/retrievalEmbeddingRuntime.js");
      model=await runtime.getLocalRetrievalEmbedder();disposeReal=runtime.disposeLocalRetrievalEmbedder;
      console.info("Browser uses verified pinned E5 model", model.modelId);
    }else console.info("Browser fixture vectors are synthetic; real pgvector, auth, HTTP and UI are used.");
    configureRetrievalEmbedder(model);
    pool=new pg.Pool({connectionString:process.env.DATABASE_URL,max:1});
    const q=(statement,args=[])=>pool.query(statement,args);
    api=await new Promise((resolve,reject)=>{const server=serve({fetch:app.fetch,hostname:"127.0.0.1",port:apiPort},()=>resolve(server));server.on("error",reject);});
    const {createServer}=await import(pathToFileURL(path.join(root,"node_modules","vite","dist","node","index.js")).href);
    process.chdir(root); vite=await createServer({root,configFile:path.join(root,"vite.config.ts"),server:{host:"127.0.0.1",port:Number(new URL(webUrl).port),strictPort:true},logLevel:"error"});await vite.listen();
    const {chromium}=await import(pathToFileURL(process.env.LEXORA_BROWSER_DRIVER).href);
    browser=await chromium.launch({headless:true,executablePath:process.env.LEXORA_CHROME_EXECUTABLE,args:["--disable-extensions","--no-first-run"]});
    const a=await browser.newContext({viewport:{width:1440,height:1000}}),b=await browser.newContext();
    const page=await a.newPage();
    async function register(ctx,label){
      const res=await ctx.request.post(apiUrl+"/auth/register",{headers:{Origin:webUrl},data:{email:randomUUID()+"@example.invalid",password:randomUUID(),fullName:"Synthetic "+label,chamberName:"Synthetic "+label+" workspace"}});
      assert.equal(res.status(),201);return (await res.json()).user;
    }
    async function doc(owner,title,text){
      const id=randomUUID();
      await q("insert into documents(id,tenant_id,uploaded_by,title,filename,status,storage_key,category,ocr_text,pages) values($1,$2,$3,$4,'synthetic.pdf','ready','synthetic','court_order',$5,'1')",[id,owner.tenantId,owner.id,title,text]);
      await q("insert into document_extractions(document_id,tenant_id,page_results,warnings) values($1,$2,$3::jsonb,'[]')",[id,owner.tenantId,JSON.stringify([{page:1,text,source:"text-layer",confidence:null}])]);
      return id;
    }
    const alpha=await register(a,"A"),beta=await register(b,"B");
    const cheque=await doc(alpha,"Synthetic demand notice","Section 138(1). Dishonour of cheque for insufficient funds. The drawer received a written demand notice within thirty days.");
    const hindi=await doc(alpha,"Synthetic Hindi receipt","धारा १३८(१). चेक का भुगतान नहीं हुआ। लिखित मांग सूचना तीस दिन के भीतर भेजी गई।");
    await doc(beta,"Foreign confidential synthetic marker","Section 138(1). Cheque foreign marker invisible to tenant A.");
    for(let i=0;i<3;i++) assert.equal(await runOneRetrievalIndex(model),"indexed");
    await doc(alpha,"Pending synthetic indexing","Pending synthetic fixture not indexed yet.");
    await page.goto(webUrl+"/search");
    await page.getByRole("button",{name:"Passages",exact:true}).waitFor();
    const keyword=page.getByRole("textbox",{name:"Search your chambers"});
    await keyword.fill("cheque");
    await page.getByRole("link",{name:"Synthetic demand notice",exact:true}).waitFor();
    assert.equal(await page.getByText("Foreign confidential synthetic marker",{exact:true}).count(),0);
    await page.getByRole("button",{name:"Passages",exact:true}).click();
    await page.getByRole("textbox",{name:"Search private document passages"}).fill("Section 138(1)");
    await page.getByRole("button",{name:"Search passages",exact:true}).click();
    await page.getByRole("heading",{name:/matching passage/}).waitFor();
    await page.getByText("1 extracted document is not indexed yet.",{exact:false}).waitFor();
    const card=page.locator(".lx-passage-card").filter({hasText:"Synthetic demand notice"});
    await card.waitFor();
    await card.getByText("Exact legal identifier").waitFor();
    assert.match(await card.locator("blockquote").first().innerText(),/written demand notice/);
    assert.ok(await card.getByRole("link",{name:"Original · p. 1"}).getAttribute("href").then(x=>x.endsWith("/"+cheque+"/file#page=1")));
    await card.getByRole("button",{name:"Read surrounding context"}).click();
    await card.getByText(/Surrounding source/).waitFor();
    await card.getByText("Source coordinates",{exact:true}).first().click();
    await card.getByText(/Page 1 · 0/).first().waitFor();
    const result=await (await a.request.post(apiUrl+"/search/passages",{headers:{Origin:webUrl},data:{query:"Section 138(1)",mode:"hybrid"}})).json();
    assert.equal(result.mode,"hybrid");assert.equal(result.semanticIndexedDocuments,2);
    assert.equal(result.results.some(x=>x.documentId===cheque),true);
    assert.equal((await b.request.get(apiUrl+"/search/passages/"+result.results.find(x=>x.documentId===cheque).id+"/context")).status(),404);
    assert.equal(await page.getByText("Foreign confidential synthetic marker",{exact:true}).count(),0);
    await page.evaluate(()=>window.scrollTo(0,0)); await page.waitForTimeout(400);
    await page.screenshot({path:fileURLToPath(new URL("../dist/lexora-private-search-desktop.png",import.meta.url)),fullPage:true});
    await page.setViewportSize({width:390,height:844});
    await page.evaluate(()=>window.scrollTo(0,0)); await page.waitForTimeout(500);
    const size=await page.evaluate(()=>({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));
    assert.ok(size.scroll<=size.width+2,"No mobile page-level overflow");
    assert.ok(await page.locator(".lx-sidebar").evaluate(e=>e.getBoundingClientRect().right<=1),"Mobile drawer is offscreen");
    await page.screenshot({path:fileURLToPath(new URL("../dist/lexora-private-search-mobile.png",import.meta.url)),fullPage:true});
    await page.getByLabel("Limit search to a document").selectOption(hindi);
    await page.getByRole("button",{name:"Exact words",exact:true}).click();
    await page.getByRole("textbox",{name:"Search private document passages"}).fill("धारा १३८(१)");
    await page.getByRole("button",{name:"Search passages",exact:true}).click();
    await page.getByRole("link",{name:"Synthetic Hindi receipt",exact:true}).waitFor();
    assert.equal(await page.getByRole("link",{name:"Synthetic demand notice",exact:true}).count(),0);
    await page.getByRole("textbox",{name:"Search private document passages"}).fill("zzzznonexistent");
    await page.getByRole("button",{name:"Search passages",exact:true}).click();
    await page.getByText("No matching passages",{exact:true}).waitFor();
    configureRetrievalEmbedder({...model,embeddingSpace:"synthetic-incompatible-space",embedQueries:model.embedQueries.bind(model)});
    await page.getByRole("button",{name:"Meaning + words",exact:true}).click();
    await page.getByRole("textbox",{name:"Search private document passages"}).fill("धारा १३८(१)");
    await page.getByRole("button",{name:"Search passages",exact:true}).click();
    await page.getByText("Meaning-based index unavailable for this scope.",{exact:false}).waitFor();
    configureRetrievalEmbedder({...model,embedQueries:async()=>{throw new Error("synthetic unavailable model")}});
    const queryBeforeFailure=await page.getByRole("textbox",{name:"Search private document passages"}).inputValue();
    await page.getByRole("button",{name:"Search passages",exact:true}).click();
    await page.getByRole("button",{name:"Search exact words instead"}).click();
    await page.getByRole("heading",{name:/matching passage/}).waitFor();
    assert.equal(await page.getByRole("button",{name:"Exact words",exact:true}).getAttribute("aria-pressed"),"true");
    assert.equal(await page.getByRole("textbox",{name:"Search private document passages"}).inputValue(),queryBeforeFailure);
    assert.equal(await page.getByLabel("Limit search to a document").inputValue(),hindi);
    await page.getByRole("link",{name:"Synthetic Hindi receipt",exact:true}).waitFor();
    configureRetrievalEmbedder(model);
    await page.getByRole("button",{name:"Meaning + words",exact:true}).click();
    process.env.LEXORA_RETRIEVAL_ENABLED="0";
    await page.getByRole("button",{name:"Search passages",exact:true}).click();
    await page.getByRole("alert").getByText("Search could not be completed").waitFor();
    assert.equal(await page.getByText("Meaning-based search is unavailable.",{exact:false}).count(),1);
    await page.reload();await page.getByRole("textbox",{name:"Search your chambers"}).waitFor();
    await page.waitForTimeout(250);assert.equal(await page.getByRole("button",{name:"Passages",exact:true}).count(),0);
    console.info("Browser desktop/mobile, private source context, tenant denial, keyword compatibility and disabled gate verified.");
  }finally{
    await browser?.close();await vite?.close();await new Promise(r=>api?api.close(r):r());await disposeReal?.();await pool?.end();await closeDatabase?.();await socket.stop();await db.close();
  }
});