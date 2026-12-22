import { apiJson, jsonRequest } from "./http";

export interface CounselProfile {
  id: string;
  tenantId: string;
  name: string;
  email: string;
  designation: string | null;
  barRollNumber: string | null;
  chamber: string;
  role: "admin" | "advocate" | "staff";
}
export interface AuthResponse { user: CounselProfile }

export const authApi = {
  login(credentials: { email: string; password: string }) {
    return apiJson<AuthResponse>("/auth/login", jsonRequest("POST", credentials));
  },
  register(data: { email: string; password: string; fullName: string; barRoll: string; chamberName: string }) {
    return apiJson<AuthResponse>("/auth/register", jsonRequest("POST", data));
  },
  me() { return apiJson<AuthResponse>("/auth/me"); },
  logout() { return apiJson<{ success: boolean }>("/auth/logout", jsonRequest("POST")); },
};
