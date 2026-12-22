import type { LegalDocument } from "../types";
import { apiFetch, apiJson, API_BASE_URL, jsonRequest } from "./http";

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

type Progress = {
  step: "UPLOADING" | "EXTRACTING_TEXT" | "UNDERSTANDING_STRUCTURE" | "PREPARING_SUMMARY" | "COMPLETED" | "FAILED";
  progressPercent: number; message: string; error?: string;
};

export const documentsApi = {
  async getDocuments() {
    const data = await apiJson<any[]>("/documents");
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
  async uploadDocument(file: File, signal?: AbortSignal) {
    const form = new FormData();
    form.append("document", file);
    return mapDocFromBackend(await apiJson<any>("/documents/upload", { method: "POST", body: form, signal }));
  },
  subscribeToProgress(id: string, onProgress: (progress: Progress) => void) {
    let closed = false;
    let polling = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let source: EventSource | undefined;
    const controller = new AbortController();
    const stop = () => {
      closed = true; source?.close(); controller.abort();
      if (timer) clearTimeout(timer);
    };
    const receive = (progress: Progress) => {
      if (closed) return;
      if (!progress || !["UPLOADING", "EXTRACTING_TEXT", "UNDERSTANDING_STRUCTURE", "PREPARING_SUMMARY", "COMPLETED", "FAILED"].includes(progress.step)
        || !Number.isFinite(progress.progressPercent) || typeof progress.message !== "string") throw new Error("Invalid document processing status");
      onProgress(progress);
      if (progress.step === "COMPLETED" || progress.step === "FAILED") stop();
    };
    const poll = async () => {
      if (closed) return;
      try {
        const response = await apiFetch("/documents/" + encodeURIComponent(id) + "/status", { signal: controller.signal });
        if (!response.ok) throw new Error("Document progress unavailable");
        receive((await response.json()).progress);
      } catch {
        if (!closed) receive({ step: "FAILED", progressPercent: 0, message: "Unable to retrieve processing status", error: "Could not retrieve status. Check the document repository before uploading again." });
      }
      if (!closed) timer = setTimeout(poll, 1000);
    };
    const startPolling = () => {
      if (closed || polling) return;
      polling = true; source?.close(); void poll();
    };
    if (typeof EventSource !== "undefined") {
      try {
        source = new EventSource(API_BASE_URL + "/documents/" + encodeURIComponent(id) + "/progress", { withCredentials: true });
        source.addEventListener("progress", (event) => {
          if (closed || polling) return;
          try { receive(JSON.parse(event.data)); } catch { startPolling(); }
        });
        source.onerror = startPolling;
      } catch { startPolling(); }
    } else startPolling();
    return stop;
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
