export const API_BASE_URL = (process.env.EXPO_PUBLIC_API_BASE_URL || "http://10.0.2.2:8787/api").replace(/\/+$/, "");
let token: string | undefined;
let sessionRevision = 0;
let onExpired: (() => void) | undefined;

export function setSessionToken(value?: string) {
  token = value;
  // A request belongs to the session that started it, even if a later login uses the same token.
  sessionRevision += 1;
}
export function hasSessionToken() { return Boolean(token); }
export function setSessionExpiredHandler(handler?: () => void) { onExpired = handler; }

export function getSessionRevision() { return sessionRevision; }

export function ensureCurrent(revision: number) {
  if (revision !== sessionRevision) throw new Error("Session changed; request cancelled.");
}

export async function apiFetch(path: string, init?: RequestInit) {
  const requestToken = token;
  const revision = sessionRevision;
  const headers = new Headers(init?.headers);
  // Only the current session may supply authorization; callers cannot carry a stale bearer.
  headers.delete("Authorization");
  if (requestToken) headers.set("Authorization", `Bearer ${requestToken}`);
  const response = await fetch(`${API_BASE_URL}${path}`, { ...init, headers, credentials: "omit" });
  ensureCurrent(revision);
  if (requestToken && response.status === 401) {
    setSessionToken(undefined);
    onExpired?.();
  }
  return response;
}

async function readJson<T>(path: string, init: RequestInit | undefined, optional: boolean): Promise<T | undefined> {
  const revision = sessionRevision;
  const response = await apiFetch(path, init);
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 404 && optional) {
      ensureCurrent(revision);
      return undefined;
    }
    throw new Error(typeof data?.error === "string" ? data.error : "Request failed");
  }
  // A logout or account change during body decoding must not deliver old tenant data.
  ensureCurrent(revision);
  if (data === null) throw new Error("Invalid response from Lexora API");
  return data as T;
}

export async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const revision = sessionRevision;
  const data = await readJson<T>(path, init, false);
  ensureCurrent(revision);
  if (data === undefined) throw new Error("Invalid response from Lexora API");
  return data;
}

export function apiJsonOptional<T>(path: string, init?: RequestInit): Promise<T | undefined> {
  return readJson<T>(path, init, true);
}
