import type { ChambersTenant, ChambersUser } from "../types";
import { apiJson, jsonRequest } from "./http";

export const tenantsApi = {
  async getTenants() { return (await apiJson<{ data: ChambersTenant[] }>("/tenants")).data; },
  async getTenantById(id: string) {
    return (await apiJson<{ data: ChambersTenant }>(`/tenants/${encodeURIComponent(id)}`)).data;
  },
  async updateTenant(id: string, data: Partial<ChambersTenant>) {
    return (await apiJson<{ data: ChambersTenant }>(`/tenants/${encodeURIComponent(id)}`, jsonRequest("PATCH", data))).data;
  },
  async getUsers() { return (await apiJson<{ data: ChambersUser[] }>("/users")).data; },
  async createUser(input: {
    tenantId: string; email: string; fullName: string; role?: "admin" | "advocate" | "staff";
    barCouncilId?: string; designation?: string; password: string;
  }) {
    const { tenantId: _tenantId, ...data } = input;
    return (await apiJson<{ data: ChambersUser }>("/users", jsonRequest("POST", data))).data;
  },
  async resetUserPassword(id: string, password: string) {
    await apiJson(`/users/${encodeURIComponent(id)}`, jsonRequest("PATCH", { password }));
  },
};
