import { apiFetch, apiJson, ApiError, jsonRequest } from "./http";

export interface MatterSummary { id: string; title: string; caseNumber: string | null; courtName: string | null; updatedAt: string; documents: number }
export interface MatterDocument { id: string; title: string; filename: string; status: "uploaded" | "processing" | "ready" | "failed"; pages: string | null }
export interface Matter extends Omit<MatterSummary, "documents"> { documents: MatterDocument[] }
export interface SourceRef { documentId: string; documentTitle: string; page: number; start: number; end: number; quote: string; ocr: boolean }
export interface TimelineEvent { id: string; date: string; precision: "day" | "month"; label: string; people: string[]; sources: SourceRef[] }
export type Review = "open" | "confirmed" | "dismissed";
export interface Conflict { id: string; kind: "date" | "amount" | "name" | "reference" | "statement"; label: string; strength: "strong" | "possible"; note: string; sides: Array<{ value: string; sources: SourceRef[] }>; review: Review }
interface Analysis { analysed: number; waiting: number; failed: number; unreadPages: number }
export interface Timeline extends Analysis { events: TimelineEvent[] }
export interface Conflicts extends Analysis { revision: string; conflicts: Conflict[] }
export interface MatterDetails { title: string; caseNumber?: string; courtName?: string }

const at = (id: string, rest = "") => "/matters/" + encodeURIComponent(id) + rest;
async function send(path: string, init: RequestInit) {
  const response = await apiFetch(path, init);
  if (!response.ok) throw new ApiError("Request failed. Please try again.", response.status);
}
export const mattersApi = {
  list: (signal?: AbortSignal) => apiJson<MatterSummary[]>("/matters", { signal }),
  get: (id: string, signal?: AbortSignal) => apiJson<Matter>(at(id), { signal }),
  create: (details: MatterDetails) => apiJson<Matter>("/matters", jsonRequest("POST", details)),
  remove: (id: string) => send(at(id), { method: "DELETE" }),
  addDocuments: (id: string, documentIds: string[]) => apiJson<Matter>(at(id, "/documents"), jsonRequest("POST", { documentIds })),
  removeDocument: (id: string, documentId: string) => send(at(id, "/documents/" + encodeURIComponent(documentId)), { method: "DELETE" }),
  timeline: (id: string, signal?: AbortSignal) => apiJson<Timeline>(at(id, "/timeline"), { signal }),
  conflicts: (id: string, signal?: AbortSignal) => apiJson<Conflicts>(at(id, "/conflicts"), { signal }),
  review: (id: string, conflictId: string, state: Review, revision: string) => send(at(id, "/conflicts/" + conflictId), jsonRequest("PUT", { state, revision })),
};
