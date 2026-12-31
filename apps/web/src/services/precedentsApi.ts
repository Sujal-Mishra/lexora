import { apiJson, jsonRequest } from "./http";
import type { SourceSpan } from "./retrievalApi";

export type PrecedentMode = "hybrid" | "semantic" | "lexical";
export interface PrecedentCorpus { enabled: boolean; judgments?: number; passages?: number; fromYear?: number | null; toYear?: number | null }
export interface PrecedentHit {
  id: string; caseKey: string; title: string; court: string; bench: string; decisionDate: string;
  neutralCitation: string; caseId: string; reporterCitation: string | null; text: string; spans: SourceSpan[];
  source: { url: string; license: string; attribution: string };
  rank: { exact: boolean };
}
export const precedentsApi = {
  corpus(signal?: AbortSignal) { return apiJson<PrecedentCorpus>("/precedents/config", { signal }); },
  search(query: string, mode: PrecedentMode, filters: { year?: number; citation?: string; court?: string }, signal: AbortSignal) {
    return apiJson<{ notice: string; meaningOnly: boolean; results: PrecedentHit[] }>("/precedents/search",
      { ...jsonRequest("POST", { query, mode, ...filters }), signal });
  },
};
