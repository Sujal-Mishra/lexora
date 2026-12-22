import { apiJson, jsonRequest } from "./http";

export type RetrievalMode = "lexical" | "hybrid";
export interface SourceSpan { page: number; start: number; end: number }
export interface SourceHeading { kind: string; text: string; spans: SourceSpan[] }
export interface PassageHit {
  id: string;
  documentId: string;
  parentId: string;
  title: string;
  text: string;
  spans: SourceSpan[];
  sourceRevision: string;
  headings: SourceHeading[];
  rank: { id: string; score: number; lexicalRank: number | null; semanticRank: number | null; exactRank: number | null };
}
export interface PassageResults {
  mode: RetrievalMode;
  requestedMode: RetrievalMode;
  rankingPolicy?: "dense-first-v1" | "lexical-exact-v1";
  indexedDocuments: number;
  pendingDocuments: number;
  semanticIndexedDocuments: number;
  semanticUnavailableReason?: string;
  results: PassageHit[];
}
export interface PassageContext {
  id: string;
  sourceRevision: string;
  context: { text: string; spans: SourceSpan[]; completeParent: boolean };
}
export const retrievalApi = {
  async enabled(signal?: AbortSignal) {
    const config = await apiJson<{ passageSearchEnabled?: boolean }>("/search/config", { signal });
    return config?.passageSearchEnabled === true;
  },
  search(query: string, mode: RetrievalMode, documentId: string, signal: AbortSignal) {
    return apiJson<PassageResults>("/search/passages", {
      ...jsonRequest("POST", { query, mode, ...(documentId ? { documentId } : {}), limit: 10 }),
      signal,
    });
  },
  context(id: string, signal: AbortSignal) {
    return apiJson<PassageContext>("/search/passages/" + encodeURIComponent(id) + "/context", { signal });
  },
};