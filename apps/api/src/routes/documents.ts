import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { bodyLimit } from "hono/body-limit";
import { zValidator } from "@hono/zod-validator";
import { createDocumentSchema, updateDocumentStatusSchema, saveSummarySchema } from "../validators/schemas.js";
import {
  createDocument, listDocumentsForTenant, getDocumentById, updateDocumentStatus, softDeleteDocument,
  getDocumentsUpdatedSince, saveDocumentSummary,
} from "../db/queries.js";
import { processDocumentOcr } from "../services/ocrService.js";
import { progressTracker, type IngestionProgress } from "../services/progressTracker.js";
import { storageService } from "../services/storageService.js";
import { requireCounsel, type AuthVariables } from "../middlewares/auth.js";

export const documentRoutes = new Hono<{ Variables: AuthVariables }>();
const MAX_FILE_SIZE = 100 * 1024 * 1024;

function progressFor(doc: NonNullable<Awaited<ReturnType<typeof getDocumentById>>>): IngestionProgress {
  if (doc.status === "ready" || doc.status === "failed") {
    return {
      documentId: doc.id, step: doc.status === "ready" ? "COMPLETED" : "FAILED",
      progressPercent: doc.status === "ready" ? 100 : 0,
      message: doc.status === "ready" ? "Document processing completed" : "Document processing failed",
      updatedAt: doc.updatedAt.toISOString(),
    };
  }
  const activeProgress = progressTracker.findProgress(doc.id);
  if (activeProgress) return activeProgress;
  // The real upload/processing state is persisted; a process restart can lose
  // transient progress, so don't pretend that a new upload is underway.
  return {
    documentId: doc.id,
    step: doc.status === "processing" ? "EXTRACTING_TEXT" : "UPLOADING",
    progressPercent: 0,
    message: doc.status === "processing" ? "Processing status saved; live progress is unavailable" : "Document record saved; live progress is unavailable",
    updatedAt: doc.updatedAt.toISOString(),
  };
}

function documentResponse(doc: NonNullable<Awaited<ReturnType<typeof getDocumentById>>>) {
  const { storageKey: _key, ...record } = doc;
  return record;
}

documentRoutes.get("/", async (c) => c.json(await listDocumentsForTenant(c.get("tenantId"))));

documentRoutes.get("/sync", async (c) => {
  const since = new Date(c.req.query("since") || "");
  if (Number.isNaN(since.getTime())) return c.json({ error: "Valid 'since' timestamp required" }, 400);
  return c.json({ success: true, data: await getDocumentsUpdatedSince(c.get("tenantId"), since), error: null });
});

documentRoutes.post("/upload-url", (c) => c.json({ error: "Use the authenticated multipart upload endpoint" }, 501));

documentRoutes.get("/:id/progress", async (c) => {
  const doc = await getDocumentById(c.get("tenantId"), c.req.param("id"));
  if (!doc) return c.json({ error: "Document not found" }, 404);
  return streamSSE(c, async (stream) => {
    const initial = progressFor(doc);
    await stream.writeSSE({ data: JSON.stringify(initial), event: "progress" });
    if (initial.step === "COMPLETED" || initial.step === "FAILED") return;
    const unsubscribe = progressTracker.subscribe(doc.id, async (progress) => {
      try { await stream.writeSSE({ data: JSON.stringify(progress), event: "progress" }); } catch {}
    });
    stream.onAbort(unsubscribe);
    try {
      // Clients reconnect periodically so sessions and document access are rechecked.
      for (let i = 0; i < 30 && !stream.aborted; i++) {
        const current = progressTracker.getProgress(doc.id);
        if (current.step === "COMPLETED" || current.step === "FAILED") break;
        await stream.sleep(1000);
      }
    } finally {
      unsubscribe();
    }
  });
});

documentRoutes.get("/:id/status", async (c) => {
  const doc = await getDocumentById(c.get("tenantId"), c.req.param("id"));
  return doc ? c.json({ progress: progressFor(doc), document: documentResponse(doc) }) : c.json({ error: "Document not found" }, 404);
});

documentRoutes.get("/:id/file", async (c) => {
  const tenantId = c.get("tenantId");
  const doc = await getDocumentById(tenantId, c.req.param("id"));
  if (!doc) return c.json({ error: "Document not found" }, 404);
  const buffer = await storageService.getFileBuffer(tenantId, doc.storageKey);
  if (!buffer) return c.json({ error: "Original document unavailable" }, 404);
  const safeName = doc.filename.replace(/[^a-zA-Z0-9._-]/g, "_");
  const mime = doc.mimeType || "application/octet-stream";
  return c.body(new Uint8Array(buffer), 200, {
    "Content-Type": mime,
    "Content-Disposition": `${mime === "application/pdf" || mime.startsWith("image/") ? "inline" : "attachment"}; filename="${safeName}"`,
    "X-Content-Type-Options": "nosniff",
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

function detectedMime(buffer: Buffer): string | undefined {
  if (buffer.subarray(0, 5).toString() === "%PDF-") return "application/pdf";
  if (buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return "image/png";
  if (buffer.subarray(0, 3).equals(Buffer.from([255,216,255]))) return "image/jpeg";
  if (buffer.subarray(0, 4).equals(Buffer.from([73,73,42,0])) || buffer.subarray(0, 4).equals(Buffer.from([77,77,0,42]))) return "image/tiff";
  return undefined;
}

documentRoutes.post("/upload", bodyLimit({ maxSize: MAX_FILE_SIZE + 65536 }), async (c) => {
  const tenantId = c.get("tenantId");
  const uploadedBy = c.get("userId");
  const body = await c.req.parseBody().catch(() => null);
  const file = body?.document;
  if (!(file instanceof File) || !file.size) return c.json({ error: "A document file is required" }, 400);
  if (file.size > MAX_FILE_SIZE) return c.json({ error: "Document exceeds 100 MB" }, 413);
  const filename = file.name.slice(0, 500);
  const buffer = Buffer.from(await file.arrayBuffer());
  const mimeType = detectedMime(buffer);
  if (!mimeType) return c.json({ error: "Upload a PDF, PNG, JPEG or TIFF document" }, 415);
  const storageKey = await storageService.saveFile(tenantId, buffer);
  let doc: Awaited<ReturnType<typeof createDocument>>;
  try {
    doc = await createDocument({
      tenantId, uploadedBy, filename, title: filename.replace(/\.[^.]+$/, "").replace(/_/g, " "),
      storageKey, mimeType, fileSize: `${(buffer.length / (1024 * 1024)).toFixed(2)} MB`, pages: null,
    });
  } catch (error) {
    await storageService.removeFile(tenantId, storageKey).catch(() => {});
    throw error;
  }

  progressTracker.updateProgress(doc.id, "UPLOADING", 25, "Document received");
  void (async () => {
    try {
      await updateDocumentStatus(tenantId, doc.id, "processing");
      const metadata = await processDocumentOcr(buffer, filename, (percent, message) => {
        const step = percent >= 85 ? "PREPARING_SUMMARY" : percent >= 70 ? "UNDERSTANDING_STRUCTURE" : "EXTRACTING_TEXT";
        progressTracker.updateProgress(doc.id, step, percent, message);
      });
      const summary = await saveDocumentSummary(tenantId, {
        documentId: doc.id, summaryText: metadata.rawText.slice(0, 2000),
        modelUsed: "Lexora-OCR-rules", keyTakeaways: metadata.keyTakeaways,
        executiveSummary: `Extracted text from ${filename}.`, concordance: metadata.concordance,
      });
      if (!summary) return;
      const updated = await updateDocumentStatus(tenantId, doc.id, "ready", metadata.rawText, metadata.concordance, {
        courtName: metadata.courtName, caseNumber: metadata.caseNumber, pages: String(metadata.pages),
        category: metadata.category, detectedActs: metadata.detectedProvisions.map((p) => `${p.sectionNumber} (${p.actName})`),
      });
      if (updated) progressTracker.updateProgress(doc.id, "COMPLETED", 100, "Document processing completed");
    } catch {
      console.error("Document processing failed");
      await updateDocumentStatus(tenantId, doc.id, "failed").catch(() => {});
      progressTracker.updateProgress(doc.id, "FAILED", 0, "Document processing failed");
    }
  })();
  return c.json(documentResponse(doc), 201);
});

documentRoutes.patch("/:id/status", requireCounsel, zValidator("json", updateDocumentStatusSchema), async (c) => {
  const { status, ocrText, concordance } = c.req.valid("json");
  const doc = await updateDocumentStatus(c.get("tenantId"), c.req.param("id"), status, ocrText, concordance);
  return doc ? c.json({ success: true, data: documentResponse(doc), error: null }) : c.json({ error: "Document not found" }, 404);
});

documentRoutes.delete("/:id", requireCounsel, async (c) => {
  const doc = await softDeleteDocument(c.get("tenantId"), c.req.param("id"));
  return doc ? c.json({ success: true, data: documentResponse(doc), error: null }) : c.json({ error: "Document not found" }, 404);
});

documentRoutes.post("/:id/summary", requireCounsel, zValidator("json", saveSummarySchema), async (c) => {
  const summary = await saveDocumentSummary(c.get("tenantId"), { ...c.req.valid("json"), documentId: c.req.param("id") });
  return summary ? c.json({ success: true, data: summary, error: null }, 201) : c.json({ error: "Document not found" }, 404);
});
