import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { bodyLimit } from "hono/body-limit";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { createDocumentSchema, updateDocumentStatusSchema, saveSummarySchema } from "../validators/schemas.js";
import {
  createDocument, listDocumentsForTenant, getDocumentById, updateDocumentStatus, softDeleteDocument,
  getDocumentsUpdatedSince, saveDocumentSummary,
} from "../db/queries.js";
import type { IngestionProgress } from "../services/progressTracker.js";
import { notifyFinalizedDocument } from "../services/hostedWake.js";
import { storageService, uploadConfig, ACCEPTED_TYPES, MAX_FILE_SIZE, detectedMime, UploadValidationError } from "../services/storageService.js";
import { createLocalUpload, finalizeUpload, getDocumentJob, ownedUpload, reserveUpload } from "../db/documentJobs.js";
import { requireCounsel, type AuthVariables } from "../middlewares/auth.js";

export const documentRoutes = new Hono<{ Variables: AuthVariables }>();

async function progressFor(doc: NonNullable<Awaited<ReturnType<typeof getDocumentById>>>): Promise<IngestionProgress> {
  if (doc.status === "ready" || doc.status === "failed") {
    return {
      documentId: doc.id, step: doc.status === "ready" ? "COMPLETED" : "FAILED",
      progressPercent: doc.status === "ready" ? 100 : 0,
      message: doc.status === "ready" ? "Document processing completed" : "Document processing failed",
      updatedAt: doc.updatedAt.toISOString(),
    };
  }
  const job=await getDocumentJob(doc.tenantId,doc.id);
  if(job) {
    const common={documentId:doc.id,updatedAt:job.updatedAt.toISOString(),attempts:job.attempts,maxAttempts:job.maxAttempts};
    if(job.status==="queued") return {...common,step:"QUEUED",progressPercent:0,message:"Document saved; waiting for extraction worker"};
    if(job.status==="retry") return {...common,step:"RETRY_WAIT",progressPercent:0,message:"Temporary processing interruption; retry scheduled"};
    if(job.status==="running") {
      if(job.leaseUntil && job.leaseUntil.getTime()<=Date.now()) return {...common,step:"RETRY_WAIT",progressPercent:0,message:"Worker lease interrupted; waiting for recovery"};
      const step=job.progress>=85?"PREPARING_SUMMARY":job.progress>=65?"UNDERSTANDING_STRUCTURE":"EXTRACTING_TEXT";
      return {...common,step,progressPercent:job.progress,message:"Extraction worker processing document"};
    }
  }
  // Legacy metadata-only records have no job; report the persisted status honestly.
  return {
    documentId: doc.id, step: doc.status === "processing" ? "EXTRACTING_TEXT" : "UPLOADING",
    progressPercent: 0,
    message: doc.status === "processing" ? "Processing status saved; live progress is unavailable" : "Document record saved; live progress is unavailable",
    updatedAt: doc.updatedAt.toISOString(),
  };
}

function documentResponse(doc: NonNullable<Awaited<ReturnType<typeof getDocumentById>>>) {
  const { storageKey: _key, storageEtag: _etag, ...record } = doc;
  return record;
}

documentRoutes.get("/", async (c) => c.json(await listDocumentsForTenant(c.get("tenantId"))));

documentRoutes.get("/sync", async (c) => {
  const since = new Date(c.req.query("since") || "");
  if (Number.isNaN(since.getTime())) return c.json({ error: "Valid 'since' timestamp required" }, 400);
  return c.json({ success: true, data: await getDocumentsUpdatedSince(c.get("tenantId"), since), error: null });
});

documentRoutes.get("/upload-config", c=>c.json(uploadConfig));
const uploadSchema=z.object({
  filename:z.string().trim().min(1).max(500).refine(s=>!/[/\\\x00-\x1f\x7f]/.test(s),"File name is invalid"),
  size:z.number().int().min(1).max(MAX_FILE_SIZE),
  mimeType:z.enum(ACCEPTED_TYPES),
}).strict();
documentRoutes.post("/uploads/initiate",zValidator("json",uploadSchema), async c=>{
  if(uploadConfig.mode!=="blob"||!uploadConfig.enabled) return c.json({error:"Private cloud uploads are unavailable"},503);
  await storageService.assertPrivateStore();
  const reservation=await reserveUpload({tenantId:c.get("tenantId"),userId:c.get("userId"),...c.req.valid("json")});
  if(!reservation) return c.json({error:"Upload quota reached; try again later or contact your administrator"},429);
  const signing=await storageService.createUploadAuthorization(reservation);
  return c.json({uploadId:reservation.id,...signing,expiresAt:reservation.tokenExpiresAt.toISOString()},201);
});
documentRoutes.post("/uploads/:id/finalize",async c=>{
  if(uploadConfig.mode!=="blob"||!uploadConfig.enabled) return c.json({error:"Private cloud uploads are unavailable"},503);
  const tenantId=c.get("tenantId"),userId=c.get("userId"),id=c.req.param("id");
  const reservation=await ownedUpload(tenantId,userId,id);
  if(!reservation) return c.json({error:"Upload not found"},404);
  try {
    const result=await finalizeUpload(tenantId,userId,id,upload=>storageService.promoteUpload(upload));
    if(!result) return c.json({error:"Upload is unavailable or expired"},409);
    // Commit the durable DB job first; wake failure is recovered by the schedule.
    await notifyFinalizedDocument(result.document.id);
    return c.json(documentResponse(result.document),result.created?201:200);
  } catch(error) { if(error instanceof UploadValidationError) return c.json({error:error.message},409);throw error; }
});
documentRoutes.post("/upload-url", (c) => c.json({ error: "Use the authenticated upload configuration endpoint" }, 501));

documentRoutes.get("/:id/progress", async (c) => {
  const tenantId=c.get("tenantId"),docId=c.req.param("id");
  if(!await getDocumentById(tenantId,docId)) return c.json({error:"Document not found"},404);
  return streamSSE(c, async (stream) => {
    // Workers run in a separate process; progress comes from PostgreSQL, not memory.
    let last="";
    for(let i=0;i<25&&!stream.aborted;i++){
      const doc=await getDocumentById(tenantId,docId);
      if(!doc) return;
      const progress=await progressFor(doc), payload=JSON.stringify(progress);
      if(payload!==last){await stream.writeSSE({data:payload,event:"progress"});last=payload;}
      if(progress.step==="COMPLETED"||progress.step==="FAILED") return;
      await stream.sleep(1000);
    }
  });
});

documentRoutes.get("/:id/status", async (c) => {
  const doc = await getDocumentById(c.get("tenantId"), c.req.param("id"));
  return doc ? c.json({ progress: await progressFor(doc), document: documentResponse(doc) }) : c.json({ error: "Document not found" }, 404);
});

documentRoutes.get("/:id/file", async (c) => {
  const tenantId = c.get("tenantId");
  const doc = await getDocumentById(tenantId, c.req.param("id"));
  if (!doc) return c.json({ error: "Document not found" }, 404);
  const file = await storageService.openFile(tenantId, doc.storageKey);
  if (!file) return c.json({ error: "Original document unavailable" }, 404);
  const safeName = doc.filename.replace(/[^a-zA-Z0-9._-]/g, "_");
  const mime = doc.mimeType || "application/octet-stream";
  if((file.contentType && file.contentType!==mime)||(doc.fileBytes!=null&&file.size!==doc.fileBytes)||(doc.storageEtag!=null&&file.etag!==doc.storageEtag)){await file.stream.cancel().catch(()=>{});return c.json({error:"Original document metadata differs"},409);}
  return c.body(file.stream, 200, {
    "Content-Type": mime,
    "Content-Length": String(file.size),
    "Content-Disposition": `${mime === "application/pdf" || mime.startsWith("image/") ? "inline" : "attachment"}; filename="${safeName}"`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control":"private, no-store",
  });
});

documentRoutes.get("/:id", async (c) => {
  const doc = await getDocumentById(c.get("tenantId"), c.req.param("id"));
  return doc ? c.json(documentResponse(doc)) : c.json({ error: "Document not found" }, 404);
});

documentRoutes.post("/", zValidator("json", createDocumentSchema), async (c) => {
  const created = await createDocument({
    ...c.req.valid("json"), tenantId: c.get("tenantId"), uploadedBy: c.get("userId"),
  });
  return c.json(documentResponse(created), 201);
});

documentRoutes.post("/upload", bodyLimit({ maxSize: MAX_FILE_SIZE + 65536 }), async (c) => {
  if(uploadConfig.mode!=="local"||!uploadConfig.enabled) return c.json({error:"Use authorized direct cloud upload"},503);
  const tenantId = c.get("tenantId"), userId = c.get("userId");
  const body = await c.req.parseBody().catch(() => null), file = body?.document;
  if (!(file instanceof File) || !file.size) return c.json({ error: "A document file is required" }, 400);
  if (file.size > MAX_FILE_SIZE) return c.json({ error: "Document exceeds 25 MiB" }, 413);
  const buffer = Buffer.from(await file.arrayBuffer()), mimeType = detectedMime(buffer);
  if (!mimeType) return c.json({ error: "Upload a PDF, PNG or JPEG document" }, 415);
  const parsed=uploadSchema.safeParse({filename:file.name,size:file.size,mimeType});
  if(!parsed.success) return c.json({error:"Invalid file name or size"},400);
  const storageKey = await storageService.saveFile(tenantId, buffer);
  try {
    const doc=await createLocalUpload({tenantId,userId,...parsed.data,storageKey});
    return c.json(documentResponse(doc),201);
  } catch(error) {
    // A lost commit acknowledgement is ambiguous; do not delete a potentially committed original.
    // This local-only adapter may leave an orphan for explicit fixture/store cleanup.
    throw error;
  }
});

documentRoutes.patch("/:id/status", requireCounsel, zValidator("json", updateDocumentStatusSchema), async (c) => {
  if(await getDocumentJob(c.get("tenantId"),c.req.param("id"))) return c.json({error:"Worker-managed status cannot be edited manually"},409);
  const { status, ocrText, concordance } = c.req.valid("json");
  const doc = await updateDocumentStatus(c.get("tenantId"), c.req.param("id"), status, ocrText, concordance);
  return doc ? c.json({ success: true, data: documentResponse(doc), error: null }) : c.json({ error: "Document not found" }, 404);
});

documentRoutes.delete("/:id", requireCounsel, async (c) => {
  const doc = await softDeleteDocument(c.get("tenantId"), c.req.param("id"));
  return doc ? c.json({ success: true, data: documentResponse(doc), error: null }) : c.json({ error: "Document not found" }, 404);
});

documentRoutes.post("/:id/summary", requireCounsel, zValidator("json", saveSummarySchema), async (c) => {
  if(await getDocumentJob(c.get("tenantId"),c.req.param("id"))) return c.json({error:"Worker-generated extraction cannot be overwritten"},409);
  const summary = await saveDocumentSummary(c.get("tenantId"), { ...c.req.valid("json"), documentId: c.req.param("id") });
  return summary ? c.json({ success: true, data: summary, error: null }, 201) : c.json({ error: "Document not found" }, 404);
});
