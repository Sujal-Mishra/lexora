
import "dotenv/config";
import assert from "node:assert/strict";
import { test } from "node:test";
import {randomUUID} from "node:crypto";
import {createServer as netServer} from "node:net";
import {fileURLToPath,pathToFileURL} from "node:url";
import path from "node:path";
import fs from "node:fs";
import {serve} from "@hono/node-server";
import {del,head,BlobNotFoundError} from "@vercel/blob";
import pg from "pg";

const db=new URL(process.env.DATABASE_URL||"http://invalid"),token=process.env.BLOB_READ_WRITE_TOKEN,store=process.env.LEXORA_BLOB_REAL_TEST_STORE_ID;
assert.ok(process.env.LEXORA_ISOLATED_INGESTION_TEST==="1"&&process.env.LEXORA_BLOB_REAL_TEST==="1"&&
 db.hostname==="127.0.0.1"&&db.pathname==="/lexora_ingestion_fixture"&&store&&token?.startsWith("vercel_blob_rw_"+store+"_"),
 "Only isolated local DB + explicitly authorized private development Blob store are allowed");
const webRoot=fileURLToPath(new URL("../../web/",import.meta.url));
function freePort(){return new Promise((resolve,reject)=>{const s=netServer();s.on("error",reject);s.listen(0,"127.0.0.1",()=>{const port=s.address().port;s.close(()=>resolve(port))})});}
const nativeOcr=process.env.LEXORA_OCR_BROWSER_TEST!=="0";
const remoteOcr=process.env.LEXORA_OCR_PROVIDER==="remote";
assert.ok(!remoteOcr||process.env.LEXORA_REAL_REMOTE_OCR_TEST==="1","Remote OCR requires explicit isolated synthetic test confirmation");
function pdf(){
 const content="BT /F1 12 Tf 40 700 Td (Lexora synthetic browser fixture.) Tj ET";
 const objects=["<< /Type /Catalog /Pages 2 0 R >>","<< /Type /Pages /Kids [3 0 R] /Count 1 >>","<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>","<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>","<< /Length "+Buffer.byteLength(content)+" >>\nstream\n"+content+"\nendstream"];
 let raw="%PDF-1.4\n";const offsets=[0];objects.forEach((o,i)=>{offsets.push(Buffer.byteLength(raw));raw+=(i+1)+" 0 obj\n"+o+"\nendobj\n"});const xref=Buffer.byteLength(raw);
 raw+="xref\n0 "+offsets.length+"\n0000000000 65535 f \n"+offsets.slice(1).map(n=>String(n).padStart(10,"0")+" 00000 n \n").join("")+"trailer\n<< /Size "+offsets.length+" /Root 1 0 R >>\nstartxref\n"+xref+"\n%%EOF\n";return Buffer.from(raw);
}

async function scannedPdf(){
  const {createCanvas,GlobalFonts}=await import("@napi-rs/canvas");
  const font=[process.env.OCR_TEST_DEVANAGARI_FONT,"C:\\Windows\\Fonts\\NIRMALA.TTF","/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf"].filter(Boolean).find(fs.existsSync);
  assert.ok(font,"A Devanagari font is required for the generated OCR fixture");
  GlobalFonts.registerFromPath(font,"LexoraFixtureHindi");
  const width=1200,height=420,canvas=createCanvas(width,height),ctx=canvas.getContext("2d");
  ctx.fillStyle="#fff";ctx.fillRect(0,0,width,height);ctx.fillStyle="#000";
  ctx.font="bold 58px LexoraFixtureHindi";ctx.fillText("न्यायालय आदेश",48,90);
  ctx.font="48px LexoraFixtureHindi";ctx.fillText("आवेदक रवि कुमार",48,180);
  ctx.font="bold 46px Arial";ctx.fillText("CASE NO. 123/2026",48,270);ctx.fillText("DATE 15/01/2027",48,350);
  const jpeg=canvas.toBuffer("image/jpeg",95);
  const contents=Buffer.from("q\n600 0 0 210 0 0 cm\n/Im1 Do\nQ\n");
  const stream=(data,extra="")=>Buffer.concat([Buffer.from("<< /Length "+data.length+" "+extra+" >>\nstream\n"),data,Buffer.from("\nendstream")]);
  const objects=[
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 210] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>"),
    stream(jpeg,"/Type /XObject /Subtype /Image /Width "+width+" /Height "+height+" /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode"),
    stream(contents)
  ];
  const chunks=[Buffer.from("%PDF-1.4\n")],offsets=[0];let offset=chunks[0].length;
  objects.forEach((o,i)=>{const bytes=Buffer.concat([Buffer.from((i+1)+" 0 obj\n"),o,Buffer.from("\nendobj\n")]);offsets.push(offset);chunks.push(bytes);offset+=bytes.length;});
  chunks.push(Buffer.from("xref\n0 "+offsets.length+"\n0000000000 65535 f \n"+offsets.slice(1).map(n=>String(n).padStart(10,"0")+" 00000 n \n").join("")+"trailer\n<< /Size "+offsets.length+" /Root 1 0 R >>\nstartxref\n"+offset+"\n%%EOF\n"));
  return Buffer.concat(chunks);
}

test("real browser UI synthetic PDF upload and authenticated original",async()=>{
 const driver=process.env.LEXORA_BROWSER_DRIVER, chrome=process.env.LEXORA_CHROME_EXECUTABLE;
 assert.ok(driver&&fs.existsSync(driver)&&chrome&&fs.existsSync(chrome),"Fixture browser dependency/executable missing");
 const {chromium}=await import(pathToFileURL(driver).href);
 const {createServer}=await import(pathToFileURL(path.join(webRoot,"node_modules","vite","dist","node","index.js")).href);
 const webPort=await freePort(),webUrl="http://127.0.0.1:"+webPort;
 process.env.WEB_ORIGIN=webUrl;process.env.LEXORA_AUTH_MODE="developer";process.env.LEXORA_STORAGE_MODE="blob";
 const {registerChambers}=await import("../dist/db/queries.js"),{hashPassword}=await import("../dist/services/authService.js"),{closeDatabase}=await import("../dist/db/index.js");
 const {finalPath,stagingPath}=await import("../dist/services/storageService.js");
 if(remoteOcr){
   const {verifyConfiguredOcrRuntime}=await import("../dist/services/remoteOcr.js");
   await verifyConfiguredOcrRuntime();
   console.log("Remote OCR health, model revision and limits verified.");
 }
 const password=randomUUID(),alias="Blob Fixture";
 const created=await registerChambers({chamberName:"Synthetic browser fixture only",email:"fixture-"+randomUUID()+"@example.invalid",fullName:alias,passwordHash:await hashPassword(password)});
 process.env.LEXORA_DEVELOPER_ACCOUNTS=JSON.stringify([{name:alias,userId:created.user.id}]);
 const {default:app}=await import("../dist/app.js");
 const pool=new pg.Pool({connectionString:process.env.DATABASE_URL});
 const keys=new Set();let apiServer,vite,browser,cleanupError=false,phase="startup";
 try{
   const apiPort=await freePort(),apiUrl="http://127.0.0.1:"+apiPort+"/api";
   apiServer=await new Promise((resolve,reject)=>{const server=serve({fetch:app.fetch,hostname:"127.0.0.1",port:apiPort},()=>resolve(server));server.on("error",reject);});
   process.env.VITE_API_BASE_URL=apiUrl;process.chdir(webRoot);
   vite=await createServer({root:webRoot,configFile:path.join(webRoot,"vite.config.ts"),server:{host:"127.0.0.1",port:webPort,strictPort:true,open:false},logLevel:"error"});
   await vite.listen();console.log("Temporary loopback browser fixture: "+webUrl+" (will close at end)");
   browser=await chromium.launch({headless:true,executablePath:chrome,args:["--disable-extensions","--no-first-run"]});
   const context=await browser.newContext(),page=await context.newPage();
   phase="developer login";
   await page.goto(webUrl+"/auth/login",{waitUntil:"domcontentloaded"});
   await page.getByPlaceholder("Your assigned developer name").fill(alias);
   await page.locator('input[type="password"]').fill(password);
   await page.getByRole("button",{name:"Sign in",exact:true}).click();
   await page.waitForURL(u=>u.pathname!=="/auth/login",{timeout:30000});
   phase="upload UI";
   await page.goto(webUrl+"/upload",{waitUntil:"domcontentloaded"});
   await page.getByText("Drop your file here.",{exact:true}).waitFor({timeout:30000});
   const bytes=nativeOcr?await scannedPdf():pdf();
   await page.locator('input[type="file"]').setInputFiles({name:"synthetic-browser.pdf",mimeType:"application/pdf",buffer:bytes});
   const initiated=page.waitForResponse(r=>r.url()===apiUrl+"/documents/uploads/initiate"&&r.request().method()==="POST",{timeout:40000});
   const finalized=page.waitForResponse(r=>r.url().startsWith(apiUrl+"/documents/uploads/")&&r.url().endsWith("/finalize")&&r.request().method()==="POST",{timeout:60000});
   // Avoid unhandled rejection if one transfer fails before the other promise is awaited.
   finalized.catch(()=>{});
   await page.getByRole("button",{name:"Upload & process",exact:true}).click();
   const initRes=await initiated;assert.equal(initRes.status(),201);
   const init=await initRes.json();keys.add(stagingPath(created.tenant.id,init.uploadId,"application/pdf"));keys.add(finalPath(created.tenant.id,init.uploadId,"application/pdf"));
   const finalRes=await finalized;assert.equal(finalRes.status(),201);const doc=await finalRes.json();assert.equal(doc.status,"uploaded");assert.equal(doc.id,init.uploadId);
   await page.getByRole("link",{name:"Open document",exact:true}).waitFor({timeout:25000});
   console.log("UI uploaded and finalized a real synthetic PDF; queued status visible.");
   if(nativeOcr){
     phase=remoteOcr?"remote OCR authenticated durable worker":"native OCR durable worker";
     if(remoteOcr){
       // The test DB is freshly created and contains only this synthetic document.
       // Exercise the same isolated request handler that can later run in Neon.
       const {default:consumer}=await import("../dist/jobConsumer.js");
       const schedulerSecret=randomUUID()+randomUUID();
       process.env.LEXORA_JOB_CONSUMER_ENABLED="1";
       process.env.LEXORA_JOB_CONSUMER_TOKEN=schedulerSecret;
       assert.equal((await consumer.request("/jobs/run-one",{method:"POST"})).status,401);
       const request=()=>consumer.request("/jobs/run-one",{method:"POST",headers:{Authorization:"Bearer "+schedulerSecret}});
       const run=await request();assert.equal(run.status,200);assert.deepEqual(await run.json(),{claimed:true});
       const status=(await pool.query("select status,error_code from document_jobs where document_id=$1 and tenant_id=$2",[doc.id,created.tenant.id])).rows[0];
       if(status?.status!=="succeeded")console.error("Synthetic remote job result: "+status?.status+" "+status?.error_code);
       assert.equal(status?.status,"succeeded");
       const second=await request();assert.equal(second.status,200);assert.deepEqual(await second.json(),{claimed:false});
     }else{
       const {runOneDocumentJob}=await import("../dist/worker.js");
       assert.equal(await runOneDocumentJob(undefined,{tenantId:created.tenant.id,documentId:doc.id}),true);
     }
     const result=(await pool.query("select j.status job_status,d.status document_status,e.page_results,s.model_used from document_jobs j join documents d on d.id=j.document_id and d.tenant_id=j.tenant_id join document_extractions e on e.document_id=d.id and e.tenant_id=d.tenant_id join document_summaries s on s.document_id=d.id where j.tenant_id=$1 and j.document_id=$2",[created.tenant.id,doc.id])).rows[0];
     assert.ok(result,"No persistent extraction record");
     assert.equal(result.job_status,"succeeded");assert.equal(result.document_status,"ready");
     assert.equal(result.page_results[0].source,"ocr");assert.ok(result.page_results[0].confidence>=0&&result.page_results[0].confidence<=100);
     assert.match(result.page_results[0].text,/न्यायालय/u);
     assert.match(result.page_results[0].text,/123\/2026/);assert.match(result.page_results[0].text,/15\/01\/2027/);
     assert.match(result.model_used,remoteOcr?/remote native Tesseract 5 eng\+hin/:/^native Tesseract 5 eng\+hin/);
     await page.getByText("Document ready.",{exact:true}).waitFor({timeout:30000});
     console.log("Real scoped worker read private Blob, processed scanned bilingual PDF, persisted extraction/summary/job, UI ready.");
   }
   phase="viewer/original";
   await page.getByRole("link",{name:"Open document",exact:true}).click();
   await page.getByRole("button",{name:"Original file"}).waitFor({timeout:30000});
   if(nativeOcr)await page.getByText(/न्यायालय/u).first().waitFor({timeout:30000});
   const seen=page.waitForResponse(r=>r.url()===apiUrl+"/documents/"+doc.id+"/file",{timeout:30000});
   await page.getByRole("button",{name:"Original file"}).click();
   const fileResponse=await seen;assert.equal(fileResponse.status(),200);
   const authenticated=await context.request.get(apiUrl+"/documents/"+doc.id+"/file");
   assert.equal(authenticated.status(),200);assert.deepEqual(await authenticated.body(),bytes);
   assert.equal((await pool.query("select count(*)::int n from document_jobs where document_id=$1 and tenant_id=$2",[doc.id,created.tenant.id])).rows[0].n,1);
   const meta=await head(finalPath(created.tenant.id,doc.id,"application/pdf"),{token});const anonymous=await fetch(meta.url,{redirect:"manual",signal:AbortSignal.timeout(10000)});assert.ok([401,403,404].includes(anonymous.status));await anonymous.body?.cancel();
   await context.request.post(apiUrl+"/auth/logout",{headers:{Origin:webUrl}});
   assert.equal((await context.request.get(apiUrl+"/auth/me")).status(),401);
   console.log("BROWSER PASS: developer sign in, actual browser Blob transfer, saved queued document"+(nativeOcr?", real native OCR, persisted ready, visible Hindi text":"")+", original viewer 200, exact original bytes, anonymous Blob denied, logout revoked.");
 }catch(error){
   // Browser errors may embed private signed URLs; never print provider/request details.
   console.error("Synthetic browser fixture failed at "+phase);throw Error("Local browser integration did not complete at "+phase);
 }finally{
   await browser?.close().catch(()=>{});
   // Capture any issued exact synthetic reservation, even if the browser failed mid-transfer.
   const rows=await pool.query("SELECT id, pathname, mime_type FROM document_uploads WHERE tenant_id=$1",[created.tenant.id]);
   for(const r of rows.rows){
     if(r.pathname===stagingPath(created.tenant.id,r.id,r.mime_type)){keys.add(r.pathname);keys.add(finalPath(created.tenant.id,r.id,r.mime_type));}
   }
   for(const key of keys){try{await del(key,{token,abortSignal:AbortSignal.timeout(30000)});}
     catch(e){if(!(e instanceof BlobNotFoundError))cleanupError=true;}}
   await pool.query("DELETE FROM tenants WHERE id=$1",[created.tenant.id]);await pool.end();
   if(vite)await vite.close();if(apiServer)await new Promise(resolve=>apiServer.close(()=>resolve()));await closeDatabase();
   if(cleanupError)throw Error("Exact synthetic object cleanup needs retry");
   console.log("Disposable browser, loopback servers, test records, and Blob objects cleaned.");
 }
});


