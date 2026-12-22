import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {existsSync} from "node:fs";
import pg from "pg";
import {put as clientPut} from "@vercel/blob/client";
import {del,BlobNotFoundError} from "@vercel/blob";
import {createCanvas,GlobalFonts} from "@napi-rs/canvas";
const db=new URL(process.env.DATABASE_URL??"http://invalid"),token=process.env.BLOB_READ_WRITE_TOKEN;
const origin=new URL(process.env.LEXORA_HOSTED_WORKER_PROOF_ORIGIN??"http://invalid");
const scheduler=process.env.LEXORA_HOSTED_WORKER_PROOF_TOKEN;
assert.equal(process.env.LEXORA_HOSTED_WORKER_PROOF,"1");
const expectedHost=process.env.LEXORA_HOSTED_WORKER_PROOF_DB_HOST,expectedPath=process.env.LEXORA_HOSTED_WORKER_PROOF_DB_PATH;
const expectedBlobPrefix=process.env.LEXORA_HOSTED_WORKER_PROOF_BLOB_PREFIX,expectedOrigin=process.env.LEXORA_HOSTED_WORKER_PROOF_EXPECTED_ORIGIN;
assert.ok(expectedHost&&expectedPath&&expectedBlobPrefix&&expectedBlobPrefix.length>=16&&expectedOrigin,"Explicit isolated fixture configuration required");
assert.equal(db.hostname,expectedHost);assert.equal(db.pathname,expectedPath);
assert.ok(token?.startsWith(expectedBlobPrefix));
assert.ok(origin.protocol==="https:"&&origin.origin===expectedOrigin&&origin.pathname==="/"&&!origin.username&&!origin.password&&!origin.search&&!origin.hash);
assert.ok(scheduler?.length>=32);
process.env.LEXORA_STORAGE_MODE="blob";
const {registerChambers}=await import("../dist/db/queries.js");
const {hashPassword}=await import("../dist/services/authService.js");
const {closeDatabase}=await import("../dist/db/index.js");
const {storageService,stagingPath,finalPath}=await import("../dist/services/storageService.js");
const {reserveUpload,finalizeUpload}=await import("../dist/db/documentJobs.js");
function scannedPdf(){
 const font=["C:\\Windows\\Fonts\\NIRMALA.TTF","/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf"].find(existsSync);
 assert.ok(font,"Generated proof fixture requires a Devanagari font");
 GlobalFonts.registerFromPath(font,"ProofHindi");const w=1200,h=420,c=createCanvas(w,h),ctx=c.getContext("2d");
 ctx.fillStyle="#fff";ctx.fillRect(0,0,w,h);ctx.fillStyle="#000";ctx.font="bold 58px ProofHindi";ctx.fillText("\u0928\u094d\u092f\u093e\u092f\u093e\u0932\u092f \u0906\u0926\u0947\u0936",48,90);
 ctx.font="48px ProofHindi";ctx.fillText("\u0915\u0947\u0935\u0932 \u092a\u0930\u0940\u0915\u094d\u0937\u0923",48,180);
 ctx.font="bold 46px Arial";ctx.fillText("CASE NO. 123/2026",48,270);ctx.fillText("DATE 15/01/2027",48,350);
 const jpeg=c.toBuffer("image/jpeg",95);const stream=(data,extra="")=>Buffer.concat([Buffer.from("<< /Length "+data.length+" "+extra+" >>\nstream\n"),data,Buffer.from("\nendstream")]);
 const objects=[Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
 Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 210] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>"),
 stream(jpeg,"/Type /XObject /Subtype /Image /Width "+w+" /Height "+h+" /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode"),
 stream(Buffer.from("q\n600 0 0 210 0 0 cm\n/Im1 Do\nQ\n"))];
 const chunks=[Buffer.from("%PDF-1.4\n")],offsets=[0];let offset=chunks[0].length;
 objects.forEach((o,i)=>{const b=Buffer.concat([Buffer.from((i+1)+" 0 obj\n"),o,Buffer.from("\nendobj\n")]);offsets.push(offset);chunks.push(b);offset+=b.length});
 chunks.push(Buffer.from("xref\n0 "+offsets.length+"\n0000000000 65535 f \n"+offsets.slice(1).map(n=>String(n).padStart(10,"0")+" 00000 n \n").join("")+"trailer\n<< /Size "+offsets.length+" /Root 1 0 R >>\nstartxref\n"+offset+"\n%%EOF\n"));
 return Buffer.concat(chunks);
}
test("actual hosted Node worker processes isolated synthetic PDF",async()=>{
 const pool=new pg.Pool({connectionString:process.env.DATABASE_URL});
 let owner=null;const keys=new Set();let phase="precheck";
 try{
  const count=await pool.query("select count(*)::int n from users");
  assert.equal(count.rows[0].n,0,"Proof branch must start without any user records");
  await storageService.assertPrivateStore();
  owner=await registerChambers({chamberName:"Synthetic hosted worker proof only",email:"fixture-"+randomUUID()+"@example.invalid",fullName:"Synthetic fixture",passwordHash:await hashPassword(randomUUID())});
  const tenantId=owner.tenant.id,userId=owner.user.id,bytes=scannedPdf();
  phase="private Blob staging/finalizing";
  const upload=await reserveUpload({tenantId,userId,filename:"synthetic-hosted.pdf",size:bytes.length,mimeType:"application/pdf"});
  assert.ok(upload);keys.add(stagingPath(tenantId,upload.id,"application/pdf"));keys.add(finalPath(tenantId,upload.id,"application/pdf"));
  const authorization=await storageService.createUploadAuthorization(upload);
  await clientPut(authorization.pathname,new File([bytes],"synthetic.pdf",{type:"application/pdf"}),{access:"private",token:authorization.clientToken,contentType:"application/pdf",multipart:false,abortSignal:AbortSignal.timeout(40_000)});
  const final=await finalizeUpload(tenantId,userId,upload.id,r=>storageService.promoteUpload(r));assert.ok(final?.created);
  const runURL=new URL("/jobs/run-one",origin);
  phase="hosted worker authentication";
  assert.equal((await fetch(runURL,{method:"POST",redirect:"error",signal:AbortSignal.timeout(15000)})).status,401);
  phase="hosted worker queued attempt";
  const invoke=()=>fetch(runURL,{method:"POST",redirect:"error",headers:{Authorization:"Bearer "+scheduler},signal:AbortSignal.timeout(180000)});
  const ran=await invoke();assert.equal(ran.status,200);assert.deepEqual(await ran.json(),{claimed:true});
  const state=(await pool.query("select j.status,j.error_code,d.status as doc_status,e.page_results,s.model_used from document_jobs j join documents d on d.id=j.document_id left join document_extractions e on e.document_id=d.id left join document_summaries s on s.document_id=d.id where j.tenant_id=$1 and j.document_id=$2",[tenantId,upload.id])).rows[0];
  if(state?.status!=="succeeded")console.error("Synthetic hosted job status: "+state?.status+" "+state?.error_code);
  assert.equal(state.status,"succeeded");assert.equal(state.doc_status,"ready");assert.equal(state.page_results[0].source,"ocr");
  assert.match(state.page_results[0].text,/\u0928\u094d\u092f\u093e\u092f\u093e\u0932\u092f/u);assert.match(state.page_results[0].text,/123\/2026/);assert.match(state.page_results[0].text,/15\/01\/2027/);
  assert.match(state.model_used,/remote native Tesseract/);
  const idle=await invoke();assert.equal(idle.status,200);assert.deepEqual(await idle.json(),{claimed:false});
  const original=await storageService.getFileBuffer(tenantId,final.document.storageKey,{size:final.document.fileBytes,etag:final.document.storageEtag,mimeType:final.document.mimeType});
  assert.deepEqual(original,bytes);
  console.log("HOSTED NODE PASS: actual authenticated remote worker acquired and completed queue, native ARM64 PDF raster + hosted Python OCR, persisted Hindi and English fields, exact private original, second invocation idle.");
 }catch(e){console.error("Hosted synthetic fixture failed at "+phase);throw Error("Hosted synthetic proof did not complete");}
 finally{
   let cleanupFailed=false;
   for(const key of keys)try{await del(key,{token,abortSignal:AbortSignal.timeout(30000)})}catch(e){if(!(e instanceof BlobNotFoundError))cleanupFailed=true;}
   if(owner)await pool.query("delete from tenants where id=$1",[owner.tenant.id]);
   await pool.end();await closeDatabase();
   if(cleanupFailed)throw Error("Exact synthetic Blob cleanup needs retry");
   console.log("Exact synthetic proof records and Blob keys removed.");
 }
});

