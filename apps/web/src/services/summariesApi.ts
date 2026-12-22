import { apiFetch, apiJson } from "./http";

export interface StoredSummary {
  id: string; documentId: string; title: string; summaryText: string; modelUsed: string;
  executiveSummary: string | null; keyTakeaways: string[]; concordance: string | null; generatedAt: string;
}

export const summariesApi = {
  async getSummaryByDocId(id: string) {
    const response = await apiFetch(`/summaries/${encodeURIComponent(id)}`);
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error("Could not load intelligence brief");
    return await response.json() as StoredSummary;
  },
  getAllSummaries() { return apiJson<StoredSummary[]>("/summaries"); },
};
