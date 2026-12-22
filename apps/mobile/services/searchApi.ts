import { apiJson } from "./http";
import { mapDocument } from "./documentsApi";

export const searchApi = {
  async searchCases(query: string, category = "All") {
    return (await apiJson<any[]>(`/search?q=${encodeURIComponent(query)}&category=${encodeURIComponent(category)}`)).map(mapDocument);
  },
};
