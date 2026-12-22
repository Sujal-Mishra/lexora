import "dotenv/config";
import { parseArgs } from "node:util";
import { createInterface } from "node:readline/promises";
import { z } from "zod";
import { authPolicy, normalizeDeveloperName } from "../src/services/authPolicy.js";
import { createUser, getTenantById, getUserByEmail, registerChambers } from "../src/db/queries.js";
import { closeDatabase } from "../src/db/index.js";
import { hashPassword } from "../src/services/authService.js";

class ProvisioningError extends Error {}

const usage = "Provision one developer account locally; no web signup is opened.\n"
  + "npm run auth:provision-developer -- --name <alias> --full-name <name> --email <email> "
  + "(--chamber <new-test-chamber> OR --tenant <existing-tenant-uuid> [--role advocate|staff|admin])\n"
  + "Password is prompted without echo. The script does not change .env or issue a session.";

async function readSecret(label: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new ProvisioningError("Run this command in an interactive terminal.");
  process.stdout.write(label);
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    let value = "";
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    function finish(error?: Error) {
      stdin.off("data", input);
      stdin.setRawMode(wasRaw);
      stdin.pause();
      process.stdout.write("\n");
      if (error) reject(error); else resolve(value);
    }
    function input(chunk: string) {
      for (const character of chunk) {
        if (character === "\u0003") { finish(new ProvisioningError("Cancelled")); return; }
        if (character === "\r" || character === "\n") { finish(); return; }
        if (character === "\u007f" || character === "\b") {
          value = Array.from(value).slice(0, -1).join("");
        } else if (character >= " " && value.length < 128) {
          value += character;
        }
      }
    }
    stdin.on("data", input);
    stdin.resume();
  });
}

async function main() {
  const { values } = parseArgs({ options: {
    help: { type: "boolean" }, name: { type: "string" }, "full-name": { type: "string" },
    email: { type: "string" }, chamber: { type: "string" }, tenant: { type: "string" }, role: { type: "string" },
  } });
  if (values.help) { console.log(usage); return; }
  if (process.env.NODE_ENV === "production" || authPolicy.mode !== "developer" ||
    (process.env.LEXORA_AUTH_MODE !== undefined && process.env.LEXORA_AUTH_MODE !== "developer")) {
    throw new ProvisioningError("Use only in an explicitly authorized development environment.");
  }
  if (!process.env.DATABASE_URL) throw new ProvisioningError("Development database is not configured.");
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new ProvisioningError("Run this command in an interactive terminal.");
  const name = normalizeDeveloperName(values.name || "");
  const fullName = z.string().trim().min(1).max(255).parse(values["full-name"]);
  const email = z.string().trim().toLowerCase().email().max(255).parse(values.email);
  const chamber = values.chamber?.trim();
  if (!name || (Boolean(chamber) === Boolean(values.tenant))) throw new ProvisioningError("Supply a valid name and exactly one chamber or tenant.");
  if (chamber && chamber.length > 255) throw new ProvisioningError("Chamber name is too long.");
  if (chamber && values.role) throw new ProvisioningError("A new test chamber's first account must be its administrator.");
  const role = z.enum(["advocate", "staff", "admin"]).parse(values.role || "advocate");
  if (process.env.LEXORA_DEVELOPER_ACCOUNTS && process.env.LEXORA_DEVELOPER_ACCOUNTS.trim() !== "[]" && !authPolicy.configured) {
    throw new ProvisioningError("Fix the invalid existing developer account mapping first.");
  }
  if (authPolicy.userIdForDeveloper(name)) throw new ProvisioningError("Developer name is already mapped.");
  if (values.tenant && !(await getTenantById(values.tenant))) throw new ProvisioningError("Existing tenant does not exist.");
  if (await getUserByEmail(email)) throw new ProvisioningError("Account already exists. Map its confirmed ID instead; no changes made.");

  const confirmation = createInterface({ input: process.stdin, output: process.stdout });
  const consent = await confirmation.question(
    "Create the specified account in the configured development database? Type CREATE to confirm: "
  );
  confirmation.close();
  if (consent !== "CREATE") throw new ProvisioningError("Cancelled");
  const password = await readSecret("New independent password (12–128 characters): ");
  const repeat = await readSecret("Confirm password: ");
  if (password !== repeat || password.length < 12 || password.length > 128) throw new ProvisioningError("Passwords do not match or fail length requirements.");
  const passwordHash = await hashPassword(password);
  const user = values.tenant
    ? await createUser({ tenantId: values.tenant, email, fullName, role, passwordHash })
    : (await registerChambers({ chamberName: chamber!, email, fullName, passwordHash })).user;
  console.log("Account provisioned. Add this entry to the private LEXORA_DEVELOPER_ACCOUNTS JSON array and restart the API:");
  console.log(JSON.stringify({ name, userId: user.id }));
  console.log("Workspace ID (for additional developer accounts):", user.tenantId);
}

try { await main(); }
catch (error) {
  // Known local validation messages above are nonsensitive. Never dump a
  // database error or credentials if a write fails.
  const message = error instanceof ProvisioningError
    ? error.message : "Provisioning failed; check development database configuration and input.";
  console.error(message);
  process.exitCode = 1;
} finally {
  await closeDatabase();
}
