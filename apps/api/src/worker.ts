
import "dotenv/config";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { claimDocumentJob, completeJob, failJob, heartbeatJob, cleanupExpiredUpload } from "./db/documentJobs.js";
import { closeDatabase } from "./db/index.js";
import { processDocumentOcr, OcrProcessingError } from "./services/ocrService.js";
import { NativeOcrError } from "./services/nativeTesseract.js";
import { verifyConfiguredOcrRuntime } from "./services/remoteOcr.js";
import { storageService, detectedMime, UploadValidationError } from "./services/storageService.js";

type Processor = typeof processDocumentOcr;
export async function runOneDocumentJob(processor: Processor = processDocumentOcr, scope?: {tenantId:string;documentId?:string}, invocationId?:string) {
  const claim=await claimDocumentJob(scope,invocationId);
  if(!claim) return false;
  const { job,document }=claim;
  let wantedProgress=1;
  // Only one outstanding heartbeat, and no late heartbeats after a terminal write.
  let heartbeatInFlight=Promise.resolve();
  const heartbeat=()=>{
    heartbeatInFlight=heartbeatInFlight.then(async()=>{
      await heartbeatJob(job,wantedProgress);
    }).catch(()=>{}); // Failure cannot grant a lease; the terminal write is fenced.
  };
  const timer=setInterval(heartbeat,20_000);
  let stopped=false;
  const stopHeartbeats=async()=>{if(!stopped){clearInterval(timer);stopped=true;}await heartbeatInFlight;};
  try {
    const buffer=await storageService.getFileBuffer(document.tenantId,document.storageKey,{size:document.fileBytes,etag:document.storageEtag,mimeType:document.mimeType});
    if(!buffer) { await stopHeartbeats(); await failJob(job,"ORIGINAL_UNAVAILABLE",true);return true; }
    if(detectedMime(buffer)!==document.mimeType) { await stopHeartbeats();await failJob(job,"OCR_INVALID_FILE",false);return true; }
    const result=await processor(buffer,document.filename,percent=>{
      const p=Math.max(1,Math.min(99,Math.round(percent)));
      if(p>wantedProgress) wantedProgress=p;
    });
    await stopHeartbeats();
    await completeJob(job,result);
  } catch(error) {
    await stopHeartbeats();
    const known=error instanceof OcrProcessingError;
    const invalidStorage=error instanceof UploadValidationError;
    const code=known?error.code:invalidStorage?"ORIGINAL_INVALID":"PROCESSING_FAILURE";
    // Never expose file names, text, object keys, or exception details in worker logs.
    console.warn("Lexora document job attempt not completed");
    await failJob(job,code,known?error.retryable:!invalidStorage);
  } finally { await stopHeartbeats(); }
  return true;
}
export async function cleanupOneExpiredUpload() {
  return cleanupExpiredUpload((reservation,finalized)=>storageService.cleanupReservation(reservation,finalized));
}

async function main() {
  // This is a separate long-running Node process, never a Vercel Function.
  if(process.env.VERCEL) throw new Error("Long-running OCR worker must run outside Vercel Functions");
  await verifyConfiguredOcrRuntime(); // Fail before claiming jobs if engine/model configuration is broken.
  let stopping=false;
  process.once("SIGINT",()=>{stopping=true;});
  process.once("SIGTERM",()=>{stopping=true;});
  console.info("Lexora document worker started");
  let cleanupAfter=0;
  while(!stopping) {
    try {
      const worked=await runOneDocumentJob();
      if(Date.now()>=cleanupAfter) {
        cleanupAfter=Date.now()+30_000;
        try { await cleanupOneExpiredUpload(); } catch { console.warn("Lexora expired-upload cleanup deferred"); }
      }
      if(!worked) await pause(2_000);
    } catch {
      console.warn("Lexora document worker temporarily unavailable");
      await pause(5_000);
    }
  }
}
if(process.argv[1] && path.resolve(process.argv[1])===path.resolve(fileURLToPath(import.meta.url))) {
  try { await main(); } catch(error) { console.error(error instanceof NativeOcrError?"Lexora worker OCR preflight failed: "+error.message:"Lexora worker could not start");process.exitCode=1; }
  finally { await closeDatabase(); }
}

