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
export interface AuthConfig {
  mode: "developer" | "public";
  registrationEnabled: boolean;
}
type LoginCredentials = { email: string; password: string } | { name: string; password: string };

export const authApi = {
  async config(): Promise<AuthConfig> {
    const config = await apiJson<AuthConfig>("/auth/config");
    if (!config || !["developer", "public"].includes(config.mode) || config.registrationEnabled !== (config.mode === "public")) {
      throw new Error("Invalid authentication configuration");
    }
    return config;
  },
  login(credentials: LoginCredentials) {
    return apiJson<AuthResponse>("/auth/login", jsonRequest("POST", credentials));
  },
  register(data: { email: string; password: string; fullName: string; barRoll: string; chamberName: string }) {
    return apiJson<AuthResponse>("/auth/register", jsonRequest("POST", data));
  },
  me() { return apiJson<AuthResponse>("/auth/me"); },
  logout() { return apiJson<{ success: boolean }>("/auth/logout", jsonRequest("POST")); },
};
