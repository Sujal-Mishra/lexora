import "dotenv/config";

export type AuthMode = "developer" | "public";

export function normalizeDeveloperName(value: string): string | null {
  const name = value.trim().toLowerCase().replace(/ +/g, " ");
  if (name.length < 2 || name.length > 64 || !/^[a-z0-9][a-z0-9 ._-]*[a-z0-9]$/.test(name)) return null;
  return name;
}

const userIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function loadAuthPolicy(env: NodeJS.ProcessEnv) {
  // Public mode is explicit and must never be enabled by a missing/invalid
  // setting. In developer mode, every alias is bound to exactly one existing,
  // independently authenticated database account.
  const mode: AuthMode = env.LEXORA_AUTH_MODE === "public" ? "public" : "developer";
  const aliases = new Map<string, string>();
  const ids = new Set<string>();
  let configured = mode === "public";

  if (mode === "developer" && (env.LEXORA_AUTH_MODE === undefined || env.LEXORA_AUTH_MODE === "developer")) {
    try {
      const entries: unknown = JSON.parse(env.LEXORA_DEVELOPER_ACCOUNTS || "[]");
      if (!Array.isArray(entries) || entries.length < 1 || entries.length > 100) throw new Error();
      for (const entry of entries) {
        if (!entry || typeof entry.name !== "string" || typeof entry.userId !== "string") throw new Error();
        const name = normalizeDeveloperName(entry.name);
        const userId = entry.userId.toLowerCase();
        if (!name || !userIdPattern.test(userId) || aliases.has(name) || ids.has(userId)) throw new Error();
        aliases.set(name, userId);
        ids.add(userId);
      }
      configured = true;
    } catch {
      // No partial mappings: a typo must not silently grant access to a
      // different account or fall back to public email/password login.
      aliases.clear();
      ids.clear();
    }
  }

  return {
    mode,
    configured,
    registrationEnabled: mode === "public",
    userIdForDeveloper(name: string) {
      const normalized = normalizeDeveloperName(name);
      return normalized ? aliases.get(normalized) : undefined;
    },
    permitsUser(userId: string) {
      return mode === "public" || (configured && ids.has(userId.toLowerCase()));
    },
  };
}

export const authPolicy = loadAuthPolicy(process.env);
