import { apiJsonOptional } from "./http";

export interface StoredSummary {
  id: string; documentId: string; title: string; summaryText: string; modelUsed: string;
  executiveSummary: string | null; keyTakeaways: string[]; generatedAt: string;
}

export const summariesApi = {
  async getSummaryByDocId(id: string): Promise<StoredSummary | undefined> {
    return apiJsonOptional<StoredSummary>("/summaries/" + encodeURIComponent(id));
  },
};
