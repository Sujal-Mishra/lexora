export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || (import.meta.env.PROD ? "/api" : "http://localhost:8787/api");

export async function apiFetch(path: string, init?: RequestInit) {
  const response = await fetch(`${API_BASE_URL}${path}`, { ...init, credentials: "include" });
  if (response.status === 401 && !path.startsWith("/auth/login")) {
    window.dispatchEvent(new Event("lexora:session-expired"));
  }
  return response;
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); this.name = "ApiError"; }
}

export async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(path, init);
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const message = typeof body?.error === "string" ? body.error : body?.error?.message;
    throw new ApiError(message || (response.status === 400 ? "Check the submitted details." : "Request failed. Please try again."), response.status);
  }
  return body as T;
}

export function jsonRequest(method: string, data?: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) };
}
