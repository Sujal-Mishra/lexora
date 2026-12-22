import type { LegalDocument } from "../types";
import { apiJson, apiJsonOptional } from "./http";

export function mapDocument(doc: any): LegalDocument {
  return {
    id: doc.id, filename: doc.filename, title: doc.title, courtName: doc.courtName || "Unknown court",
    caseNumber: doc.caseNumber || undefined,
    status: doc.status === "ready" ? "Processed" : doc.status === "processing" ? "Processing" : doc.status === "failed" ? "Failed" : "In Queue",
    type: doc.category === "pleading" ? "Special Leave Petition" : doc.category === "contract" ? "Commercial Award" : "Judgment",
    date: new Date(doc.createdAt).toLocaleDateString(), pages: Number(doc.pages) || 0,
    fileSize: doc.fileSize, snippet: doc.ocrText, ocrText: doc.ocrText, detectedActs: doc.detectedActs,
  };
}

type Progress = {
  step: "UPLOADING" | "EXTRACTING_TEXT" | "UNDERSTANDING_STRUCTURE" | "PREPARING_SUMMARY" | "COMPLETED" | "FAILED";
  progressPercent: number; message: string; error?: string;
};

export const documentsApi = {
  async getDocuments() { return (await apiJson<any[]>("/documents")).map(mapDocument); },
  async getDocumentById(id: string) {
    const doc = await apiJsonOptional<any>("/documents/" + encodeURIComponent(id));
    return doc === undefined ? undefined : mapDocument(doc);
  },
  async uploadDocument(file: { name: string; size?: number; uri?: string }) {
    if (!file.uri) throw new Error("Select a real document before uploading.");
    const form = new FormData();
    form.append("document", { uri: file.uri, name: file.name, type: "application/pdf" } as any);
    return mapDocument(await apiJson<any>("/documents/upload", { method: "POST", body: form }));
  },
  subscribeToProgress(id: string, onProgress: (progress: Progress) => void) {
    const interval = setInterval(async () => {
      try {
        const result = await apiJson<{ progress: Progress }>(`/documents/${encodeURIComponent(id)}/status`);
        onProgress(result.progress);
        if (result.progress.step === "COMPLETED" || result.progress.step === "FAILED") clearInterval(interval);
      } catch {
        clearInterval(interval);
        onProgress({ step: "FAILED", progressPercent: 0, message: "Processing status unavailable" });
      }
    }, 1000);
    return () => clearInterval(interval);
  },
};
