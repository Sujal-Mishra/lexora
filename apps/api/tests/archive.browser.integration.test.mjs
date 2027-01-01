import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer as netServer } from "node:net";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { serve } from "@hono/node-server";
import pg from "pg";

// Real Vite frontend, actual Hono API (same-origin proxy), in-memory PostgreSQL
// with all migrations. No real credentials, cloud storage or external AI service.
const webRoot = fileURLToPath(new URL("../../web/", import.meta.url));
const freePort = () => new Promise((resolve, reject) => {
  const server = netServer();
  server.on("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const port = server.address().port;
    server.close(() => resolve(port));
  });
});
function syntheticPdf() {
  const content = "BT /F1 12 Tf 40 700 Td (Synthetic archive test notice. Case 123/2026.) Tj ET";
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>","<< /Type /Pages /Kids [3 0 R] /Count 1 >>","<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>","<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>","<< /Length "+Buffer.byteLength(content)+" >>\nstream\n"+content+"\nendstream"];
  let raw = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object,i) => { offsets.push(Buffer.byteLength(raw)); raw += (i+1)+" 0 obj\n"+object+"\nendobj\n"; });
  const xref = Buffer.byteLength(raw);
  raw += "xref\n0 "+offsets.length+"\n0000000000 65535 f \n"+offsets.slice(1).map(n=>String(n).padStart(10,"0")+" 00000 n \n").join("")+"trailer\n<< /Size "+offsets.length+" /Root 1 0 R >>\nstartxref\n"+xref+"\n%%EOF\n";
  return Buffer.from(raw);
}
test("archive volumes exercise authenticated Lexora backend and tenant isolation", { timeout: 180000 }, async () => {
  assert.ok(process.env.LEXORA_BROWSER_DRIVER && process.env.LEXORA_CHROME_EXECUTABLE, "Supply browser driver and Chrome executable");
  const db = await PGlite.create({ extensions: { vector } });
  const socket = new PGLiteSocketServer({ db, port:0, host:"127.0.0.1", maxConnections:8 });
  const temp = await mkdtemp(path.join(tmpdir(), "lexora-archive-integration-"));
  let pool, api, vite, browser, closeDatabase, precedentStore;
  const errors = [];

  const logPhase = label => console.info("ARCHIVE:", label);
  try {
    for (const name of (await readdir(new URL("../drizzle/",import.meta.url))).filter(n=>n.endsWith(".sql")).sort())
      await db.exec(await readFile(new URL("../drizzle/"+name,import.meta.url),"utf8"));
    await socket.start();
    const webPort = await freePort(), apiPort = await freePort();
    const origin = "http://127.0.0.1:"+webPort;
    Object.assign(process.env,{
      DATABASE_URL:"postgresql://postgres:postgres@"+socket.getServerConn()+"/postgres",
      WEB_ORIGIN:origin, NODE_ENV:"test", LEXORA_AUTH_MODE:"developer",
      LEXORA_STORAGE_MODE:"local", UPLOADS_DIR:temp, VITE_API_BASE_URL:"/api",
      LEXORA_RETRIEVAL_ENABLED:"0",LEXORA_PUBLIC_PRECEDENT_ENABLED:"0",LEXORA_PRECEDENT_DATABASE_URL:"",
      LEXORA_HOSTED_INGESTION_READY:"0", LEXORA_PROTECTED_PREVIEW:"0", VERCEL:"",
    });
    const { registerChambers, createUser } = await import("../dist/db/queries.js");
    const { hashPassword } = await import("../dist/services/authService.js");
    ({closeDatabase} = await import("../dist/db/index.js"));
    const alphaCredentials = {name:"Archive Counsel A",password:randomUUID()};
    const betaCredentials = {name:"Archive Counsel B",password:randomUUID()};
    const staffCredentials = {name:"Archive Staff C",password:randomUUID()};
    const register = async user => registerChambers({chamberName:"Synthetic "+user.name,email:randomUUID()+"@example.invalid",fullName:user.name,passwordHash:await hashPassword(user.password)});
    const alpha = await register(alphaCredentials), beta = await register(betaCredentials);
    const staff = await createUser({tenantId:alpha.tenant.id,email:randomUUID()+"@example.invalid",fullName:staffCredentials.name,role:"staff",passwordHash:await hashPassword(staffCredentials.password)});
    process.env.LEXORA_DEVELOPER_ACCOUNTS = JSON.stringify([{name:alphaCredentials.name,userId:alpha.user.id},{name:betaCredentials.name,userId:beta.user.id},{name:staffCredentials.name,userId:staff.id}]);
    const {default:app} = await import("../dist/app.js");
    const {runOneDocumentJob} = await import("../dist/worker.js");
    pool = new pg.Pool({connectionString:process.env.DATABASE_URL,max:1});
    const foreignId = randomUUID();
    await pool.query("INSERT INTO documents(id,tenant_id,uploaded_by,title,filename,status,storage_key) VALUES($1,$2,$3,'Foreign confidential synthetic marker','foreign.pdf','ready','synthetic')",[foreignId,beta.tenant.id,beta.user.id]);
    api = await new Promise((resolve,reject)=>{const s=serve({fetch:app.fetch,hostname:"127.0.0.1",port:apiPort},()=>resolve(s));s.on("error",reject)});
    const {createServer}=await import(pathToFileURL(path.join(webRoot,"node_modules","vite","dist","node","index.js")).href);
    process.chdir(webRoot);
    vite=await createServer({root:webRoot,configFile:path.join(webRoot,"vite.config.ts"),server:{host:"127.0.0.1",port:webPort,strictPort:true,open:false,proxy:{"/api":{target:"http://127.0.0.1:"+apiPort}}},logLevel:"error"});
    await vite.listen();
    const {chromium}=await import(pathToFileURL(process.env.LEXORA_BROWSER_DRIVER).href);
    browser=await chromium.launch({headless:true,executablePath:process.env.LEXORA_CHROME_EXECUTABLE,args:["--disable-extensions","--no-first-run"]});
    const ctx=await browser.newContext({viewport:{width:1440,height:900}}), other=await browser.newContext(), staffCtx=await browser.newContext();
    const page=await ctx.newPage();page.on("pageerror",err=>errors.push(err.message));
    const request=(context,method,route,data)=>context.request.fetch(origin+"/api"+route,{method,data,headers:{Origin:origin}});
    const open=async (number,title,heading)=>{
      await page.getByRole("link",{name:"Home",exact:true}).click();
      await page.getByRole("heading",{name:"LEXORA.",exact:true}).waitFor();
      await page.getByRole("link",{name:"Open volume "+number+" "+title,exact:true}).locator(".la-folder-tab").click();
      if(heading)await page.getByRole("heading",{name:heading,exact:true}).waitFor();
    };
    await page.goto(origin+"/");
    await page.getByRole("heading",{name:"LEXORA.",exact:true}).waitFor();
    assert.equal(await page.getByRole("link",{name:/^Open volume /}).count(),8);
    const folder=page.getByRole("link",{name:"Open volume 06 Drafts",exact:true});
    const original=await folder.locator(".la-folder-tab").boundingBox();
    await folder.locator(".la-folder-tab").hover();
    await page.waitForFunction(()=>{const el=document.querySelector('[aria-label="Open volume 06 Drafts"] .la-folder-face');return el && new DOMMatrixReadOnly(getComputedStyle(el).transform).m42 < -85;});
    const lifted=await folder.locator(".la-folder-tab").boundingBox();
    assert.ok(original.y-lifted.y>85 && original.y-lifted.y<=92,"Desktop 90px dossier lift preserved");
    await page.mouse.move(10,10);
    await page.getByRole("link",{name:"Open volume 02 Documents",exact:true}).locator(".la-folder-tab").click();
    await page.waitForURL(/\/auth\/login/);
    await page.getByRole("heading",{name:"Developer sign in.",exact:true}).waitFor();
    assert.equal((await request(ctx,"GET","/documents")).status(),401);
    await page.getByPlaceholder("Your assigned developer name").fill(alphaCredentials.name);
    await page.locator('input[type="password"]').fill(alphaCredentials.password);
    await page.getByRole("button",{name:"Sign in",exact:true}).click();
    await page.waitForURL(u=>u.pathname==="/documents");
    await page.getByRole("heading",{name:"Documents.",exact:true}).waitFor();
    await page.getByText("Your repository is empty",{exact:true}).waitFor();
    assert.equal((await request(other,"POST","/auth/login",betaCredentials)).status(),200);
    assert.equal((await request(staffCtx,"POST","/auth/login",staffCredentials)).status(),200);
    logPhase("guest protection and developer sign-in return to requested volume");

    await open("07","New document","Upload a document.");
    await page.getByRole("button",{name:"Choose a file",exact:true}).waitFor();
    const bytes=syntheticPdf();
    await page.locator('input[type=file]').setInputFiles({name:"archive-synthetic.pdf",mimeType:"application/pdf",buffer:bytes});
    await page.getByRole("button",{name:"Upload & process",exact:true}).click();
    await page.getByRole("link",{name:"Open document",exact:true}).waitFor();
    const uploaded=(await (await request(ctx,"GET","/documents")).json()).find(d=>d.filename==="archive-synthetic.pdf");
    assert.ok(uploaded?.id,"Upload was persisted in actual backend");
    assert.equal((await request(other,"GET","/documents/"+uploaded.id)).status(),404);
    assert.equal((await request(ctx,"GET","/documents/"+foreignId)).status(),404);
    assert.deepEqual(await (await request(ctx,"GET","/documents/"+uploaded.id+"/file")).body(),bytes);
    assert.equal(await runOneDocumentJob(undefined,{tenantId:alpha.tenant.id,documentId:uploaded.id}),true);
    await page.getByRole("heading",{name:"Document ready.",exact:true}).waitFor({timeout:30000});
    logPhase("real upload, extraction job, durable original, cross-tenant denials");

    await open("01","Workspace","The workspace.");
    await open("02","Documents","Documents.");
    await page.getByText(uploaded.title||uploaded.filename,{exact:true}).first().waitFor();
    assert.equal(await page.getByText("Foreign confidential synthetic marker",{exact:true}).count(),0);
    await open("03","Matters","Matters.");
    await page.getByRole("button",{name:"New matter",exact:true}).click();
    await page.getByLabel("Matter name").fill("Archive integration matter");
    await page.getByRole("button",{name:"Create matter",exact:true}).click();
    await page.getByRole("heading",{name:"Archive integration matter",exact:true}).waitFor();
    const matterId=new URL(page.url()).pathname.split("/").pop();
    assert.equal((await request(other,"GET","/matters/"+matterId)).status(),404);
    assert.equal((await (await request(ctx,"GET","/matters/"+matterId)).json()).title,"Archive integration matter");
    // Two synthetic records create a real finding. Simulate a stale open tab
    // by correcting the extraction while that card is still displayed.
    const reviewDocs = [randomUUID(), randomUUID()];
    const conflictPages = date => JSON.stringify([{page:1,text:"The accident took place on "+date+" near Shivaji Chowk.",source:"text-layer",confidence:null}]);
    for (let i=0; i<reviewDocs.length; i++) {
      await pool.query("insert into documents(id,tenant_id,uploaded_by,title,filename,status,storage_key) values($1,$2,$3,$4,'synthetic.pdf','ready','synthetic')",[reviewDocs[i],alpha.tenant.id,alpha.user.id,"Synthetic conflict "+i]);
      await pool.query("insert into document_extractions(document_id,tenant_id,page_results,warnings) values($1,$2,$3::jsonb,'[]')",[reviewDocs[i],alpha.tenant.id,conflictPages(i===0?"12.03.2023":"21.03.2023")]);
    }
    assert.equal((await request(ctx,"POST","/matters/"+matterId+"/documents",{documentIds:reviewDocs})).status(),200);
    await page.getByRole("button",{name:"Inconsistencies",exact:true}).click();
    await page.getByRole("button",{name:"Not a conflict",exact:true}).waitFor();
    await page.getByRole("button",{name:"Real conflict",exact:true}).click();
    await page.getByRole("button",{name:"Reopen",exact:true}).waitFor();
    assert.equal((await pool.query("select state from matter_conflict_reviews where matter_id=$1",[matterId])).rows[0].state,"confirmed");
    await page.getByRole("button",{name:"Reopen",exact:true}).click();
    await page.getByRole("button",{name:"Not a conflict",exact:true}).waitFor();
    // The API really commits; the browser receives a synthetic lost-response
    // 503, as can happen near a COMMIT deadline. Never claim it was not saved.
    const reviewPattern = "**/api/matters/" + matterId + "/conflicts/*";
    const ambiguousCommit = async route => {
      assert.equal(route.request().method(), "PUT");
      const response = await route.fetch();
      assert.equal(response.status(), 204);
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "The matter took too long to read. Refresh the review and try again in a minute." }) });
    };
    await page.route(reviewPattern, ambiguousCommit);
    await page.getByRole("button",{name:"Real conflict",exact:true}).click();
    await page.getByText("Could not confirm your decision. Refresh findings before trying again.",{exact:true}).waitFor();
    await page.unroute(reviewPattern, ambiguousCommit);
    assert.equal(await page.getByRole("button",{name:"Real conflict",exact:true}).count(),0);
    assert.equal(await page.getByRole("button",{name:"Not a conflict",exact:true}).count(),0);
    assert.equal((await pool.query("select state from matter_conflict_reviews where matter_id=$1",[matterId])).rows[0].state,"confirmed");
    await page.getByRole("button",{name:"Refresh findings",exact:true}).click();
    await page.getByRole("button",{name:"Reopen",exact:true}).waitFor();
    await page.getByRole("button",{name:"Reopen",exact:true}).click();
    await page.getByRole("button",{name:"Not a conflict",exact:true}).waitFor();
    logPhase("ambiguous response refreshed actual committed review before retry");

    await pool.query("update document_extractions set page_results=$2::jsonb where document_id=$1",[reviewDocs[1],conflictPages("12.03.2023")]);
    const rejectedReview = page.waitForResponse(response => response.request().method()==="PUT" && response.url().includes("/conflicts/"));
    await page.getByRole("button",{name:"Not a conflict",exact:true}).click();
    assert.equal((await rejectedReview).status(),409);
    await page.getByText("The finding is no longer current. Your decision was not saved.",{exact:true}).waitFor();
    assert.equal(await page.getByRole("button",{name:"Not a conflict",exact:true}).count(),0);
    assert.equal((await pool.query("select 1 from matter_conflict_reviews where matter_id=$1",[matterId])).rowCount,0);
    await page.getByRole("button",{name:"Refresh findings",exact:true}).click();
    await page.getByRole("heading",{name:"No conflicts found",exact:true}).waitFor();
    logPhase("stale finding rejected, no review saved, refreshed evidence");

    await open("04","Intelligence briefs","Briefs.");
    await page.getByRole("link",{name:"Read brief",exact:true}).first().waitFor();
    await open("05","Legal research","Search.");
    await page.getByRole("textbox",{name:"Search your chambers"}).fill("archive");
    await page.getByRole("link",{name:uploaded.title||uploaded.filename,exact:true}).waitFor();
    // Exercise the real browser and authenticated API over a separate,
    // synthetic precedent database. No production dataset/model is involved.
    process.env.LEXORA_PUBLIC_PRECEDENT_ENABLED="1";
    const { PublicPrecedentStore }=await import("../dist/publicPrecedent/store.js");
    const { configurePrecedents }=await import("../dist/routes/precedents.js");
    precedentStore=await PublicPrecedentStore.open({synthetic:true});
    const vector=()=>Array.from({length:384},(_,i)=>Number(i===0));
    const embedder={modelId:"fixture",revision:"1",quantization:"fixture",embeddingSpace:"archive-warning-fixture",tokenCounter:{id:"fixture-count",count:s=>Math.ceil(s.length/2)+2},embedDocuments:async a=>a.map(vector),embedQueries:async a=>a.map(vector)};
    await precedentStore.ingest({collection:"synthetic",country:"IN",jurisdiction:"IN-national",court:"Synthetic court",bench:"Synthetic panel",benchStatus:"synthetic",courtLevel:"supreme",year:2024,decisionDate:"2024-03-01",neutralCitation:"2024 INSC 1",caseId:"S-1",reporterCitation:null,title:"Synthetic precedent warning fixture",language:"en",topics:[],statutes:[],sourceUrl:"https://example.invalid/a.pdf",officialUrl:null,datasetUrl:"https://example.invalid",metadataUrl:"https://example.invalid/m",license:"CC-BY-4.0",attribution:"Synthetic test only, not a judgment.",sourceEdition:"v1",accessedAt:"2026-12-31",sourceSha256:"a".repeat(64),totalSourcePages:3,sourceCoverage:"excerpt",pages:[{page:2,text:"A cheque was returned unpaid under Section 138."}]},embedder);
    configurePrecedents(precedentStore,embedder);
    await page.reload();
    await page.getByRole("button",{name:"Supreme Court judgments",exact:true}).click();
    const query=page.getByRole("textbox",{name:"Search Supreme Court judgments"});
    const search=page.getByRole("button",{name:"Search judgments",exact:true});
    const warning=page.getByText("No matching query terms or exact citations were found in the returned passages. These meaning-based matches may be unrelated.",{exact:true});
    const hit=page.getByRole("heading",{name:"Synthetic precedent warning fixture",exact:true});
    await query.fill("zzqxv");
    await page.getByRole("button",{name:"Meaning",exact:true}).click();
    await search.click();await hit.waitFor();await warning.waitFor();
    await page.getByRole("button",{name:"Best match",exact:true}).click();
    await search.click();await hit.waitFor();await warning.waitFor();
    await query.fill("cheque");
    assert.equal(await warning.count(),0,"changing query clears previous warning");
    await page.getByRole("button",{name:"Meaning",exact:true}).click();
    await search.click();await hit.waitFor();assert.equal(await warning.count(),0);
    await query.fill("\u0915\u093e\u0928\u0942\u0928");
    await search.click();await hit.waitFor();assert.equal(await warning.count(),0,"cross-language meaning result does not imply term overlap is required");
    await query.fill("zzqxv");
    await page.getByRole("button",{name:"Exact words",exact:true}).click();
    await search.click();await page.getByText("No matching judgments",{exact:true}).waitFor();assert.equal(await warning.count(),0);
    logPhase("real public precedent browser warning in Meaning and Best match; ordinary, cross-language and empty controls");
    await open("06","Drafts","Drafts.");
    await page.getByLabel("Draft title",{exact:true}).fill("Archive integration draft");
    await page.getByRole("button",{name:"Create draft",exact:true}).click();
    await page.waitForURL(/\/drafts\/[a-f0-9-]+$/);
    const draftId=new URL(page.url()).pathname.split("/").pop();
    await page.locator(".lx-legal-prose").waitFor();
    assert.equal((await (await request(ctx,"GET","/drafts/"+draftId)).json()).title,"Archive integration draft");
    assert.equal((await request(other,"GET","/drafts/"+draftId)).status(),404);
    assert.equal((await request(staffCtx,"GET","/drafts/"+draftId)).status(),403);
    await open("08","Account","Account settings.");
    await page.getByText(alphaCredentials.name,{exact:true}).first().waitFor();
    await page.getByRole("link",{name:"Manage chambers",exact:true}).click();
    await page.getByRole("heading",{name:"Synthetic "+alphaCredentials.name,exact:true}).waitFor();
    logPhase("all eight dossiers, real matter/draft persistence, briefs, search, settings and admin portal");

    const staffPage=await staffCtx.newPage();await staffPage.goto(origin+"/");
    await staffPage.getByRole("heading",{name:"LEXORA.",exact:true}).waitFor();
    assert.equal(await staffPage.getByRole("link",{name:/^Open volume /}).count(),7);
    assert.equal(await staffPage.getByRole("link",{name:"Open volume 06 Drafts",exact:true}).count(),0);
    await staffPage.goto(origin+"/portal");await staffPage.waitForURL(u=>u.pathname==="/");
    for(const width of [768,390,320]){
      await page.setViewportSize({width,height:width===768?1024:844});
      await open("03","Matters","Matters.");
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),"Archive volume fits "+width);
      await page.getByRole("link",{name:"Home",exact:true}).click();
      await page.getByRole("heading",{name:"LEXORA.",exact:true}).waitFor();
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),"Archive fits "+width);
    }
    await page.getByRole("button",{name:"Sign out",exact:true}).click();
    await page.waitForURL(/\/auth\/login/);
    assert.equal((await request(ctx,"GET","/documents")).status(),401);
    assert.deepEqual(errors,[]);
    logPhase("staff role restrictions, mobile routing, and server-side logout");
  } finally {
    await browser?.close();await vite?.close();
    if(api){api.closeAllConnections?.();await new Promise(r=>api.close(r));}
    await precedentStore?.close();await pool?.end();await closeDatabase?.();await socket.stop();await db.close();
    const relative=path.relative(tmpdir(),temp);
    assert.ok(relative.startsWith("lexora-archive-integration-")&&!relative.includes(path.sep),"Only test-owned temp directory cleanup");
    await rm(temp,{recursive:true,force:true});
  }
});
