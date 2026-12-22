import type { LegalDocument } from "../types";
import { apiFetch, apiJson, API_BASE_URL, jsonRequest } from "./http";
import { createDocumentUploadClient } from "./documentUploads";
import { normalizeProgress, watchDocumentProgress, type ProcessingStatus, type ConnectionState } from "./documentProgress";

export const mapDocFromBackend = (doc: any): LegalDocument => {
  const status: LegalDocument["status"] = doc.status === "ready" ? "Processed" :
    doc.status === "processing" ? "Processing" : doc.status === "failed" ? "Failed" : "In Queue";
  const type: LegalDocument["type"] = doc.category === "pleading" ? "Special Leave Petition" :
    doc.category === "contract" ? "Commercial Award" : doc.category === "fir" ? "Criminal Appeal" : "Judgment";
  return {
    id: doc.id, filename: doc.filename, title: doc.title, courtName: doc.courtName || "Unknown court",
    caseNumber: doc.caseNumber || undefined, type, date: new Date(doc.createdAt).toLocaleDateString("en-GB"),
    pages: Number(doc.pages) || 0, status, fileSize: doc.fileSize || undefined,
    concordance: doc.concordance || undefined, snippet: doc.ocrText || undefined,
    ocrText: doc.ocrText || undefined, detectedActs: doc.detectedActs || [], tenantId: doc.tenantId,
  };
};

export const documentUploadClient = createDocumentUploadClient({ mapDocument: mapDocFromBackend });

export const documentsApi = {
  async getDocuments(signal?: AbortSignal) {
    const data = await apiJson<any[]>("/documents", { signal });
    return data.map(mapDocFromBackend);
  },
  async search(query: string, category = "All") {
    const data = await apiJson<any[]>(`/search?q=${encodeURIComponent(query)}&category=${encodeURIComponent(category)}`);
    return data.map(mapDocFromBackend);
  },
  async getDocumentById(id: string) {
    const response = await apiFetch(`/documents/${encodeURIComponent(id)}`);
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error("Could not load document");
    return mapDocFromBackend(await response.json());
  },
  async getProcessingStatus(id: string, signal: AbortSignal): Promise<ProcessingStatus> {
    const result = await apiJson<{ progress: unknown; document: any }>("/documents/" + encodeURIComponent(id) + "/status", { signal });
    if (!result?.document || result.document.id !== id ||
        !["uploaded", "processing", "ready", "failed"].includes(result.document.status)) {
      throw new Error("Processing status is temporarily unavailable.");
    }
    const document = mapDocFromBackend(result.document);
    return { document, progress: normalizeProgress(result.progress, document) };
  },
  watchProgress(id: string, onStatus: (status: ProcessingStatus) => void, onConnection?: (state: ConnectionState) => void) {
    return watchDocumentProgress(id, { getStatus: documentsApi.getProcessingStatus, onStatus, onConnection });
  },
  getFileUrl(id: string) { return `${API_BASE_URL}/documents/${encodeURIComponent(id)}/file`; },
  async updateMilestoneStatus(id: string, status: "uploaded" | "processing" | "ready" | "failed", ocrText?: string, concordance?: string) {
    const result = await apiJson<{ data: any }>(`/documents/${encodeURIComponent(id)}/status`, jsonRequest("PATCH", { status, ocrText, concordance }));
    return mapDocFromBackend(result.data);
  },
  async deleteDocument(id: string) {
    await apiJson(`/documents/${encodeURIComponent(id)}`, { method: "DELETE" });
    return true;
  },
};
