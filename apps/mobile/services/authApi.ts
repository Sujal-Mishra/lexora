import type { AuthenticatedChambersUser, ChambersAuthResponse } from "../types";
import { apiJson, ensureCurrent, getSessionRevision, hasSessionToken, setSessionToken } from "./http";

export type CounselProfile = AuthenticatedChambersUser;
export interface AuthResponse extends ChambersAuthResponse { token: string }
let profile: CounselProfile | undefined;

function clearSession() {
  profile = undefined;
  setSessionToken(undefined);
}

async function authenticate(path: string, data: unknown): Promise<AuthResponse> {
  const revision = getSessionRevision();
  const response = await apiJson<ChambersAuthResponse>(path, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Lexora-Client": "mobile" },
    body: JSON.stringify(data),
  });
  // Do not complete a delayed sign-in after another authentication changed the session.
  ensureCurrent(revision);
  const user = response.user;
  if (typeof response.token !== "string" || !response.token || !user ||
      typeof user.id !== "string" || !user.id || typeof user.tenantId !== "string" || !user.tenantId ||
      typeof user.email !== "string" || typeof user.name !== "string" || typeof user.chamber !== "string" ||
      !["admin", "advocate", "staff"].includes(user.role)) {
    throw new Error("API did not return a valid session");
  }
  setSessionToken(response.token);
  profile = user;
  return { user, token: response.token };
}

export const authApi = {
  clearSession,
  getProfile() { return hasSessionToken() ? profile : undefined; },
  login(credentials: { email: string; password: string }) { return authenticate("/auth/login", credentials); },
  register(data: Record<string, string>) { return authenticate("/auth/register", data); },
  async logout() {
    // Dispatch the revocation with the old bearer, then discard local state immediately.
    // A late response cannot clear a newly authenticated session.
    const revoke = hasSessionToken() ? apiJson("/auth/logout", { method: "POST" }) : undefined;
    clearSession();
    try { await revoke; } catch {}
  },
  requestPasswordReset(email: string) {
    return apiJson<{ success: boolean; message: string }>("/auth/forgot-password", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }),
    });
  },
};
