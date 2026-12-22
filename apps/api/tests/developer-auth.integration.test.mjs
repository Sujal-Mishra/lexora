import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

test("assigned developer login uses existing credentials and scoped roles, with no public signup", async () => {
  assert.ok(process.env.DATABASE_URL, "A migrated development PostgreSQL database is required");
  const { closeDatabase } = await import("../dist/db/index.js");
  const { registerChambers, createUser } = await import("../dist/db/queries.js");
  const { hashPassword, issueSession } = await import("../dist/services/authService.js");
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const nonce = randomUUID();
  const password = "synthetic-developer-password-42";
  const tenantIds = [];
  const email = label => `developer-${label}-${nonce}@example.invalid`;

  try {
    const first = await registerChambers({
      chamberName: "Developer integration A", email: email("alpha"), fullName: "Synthetic Alpha",
      passwordHash: await hashPassword(password),
    });
    tenantIds.push(first.tenant.id);
    const second = await registerChambers({
      chamberName: "Developer integration B", email: email("beta"), fullName: "Synthetic Unmapped",
      passwordHash: await hashPassword(password),
    });
    tenantIds.push(second.tenant.id);
    const staff = await createUser({
      tenantId: second.tenant.id, email: email("staff"), fullName: "Synthetic Staff", role: "staff",
      passwordHash: await hashPassword(password),
    });
    const unmappedSession = await issueSession(second.user.id, second.user.passwordHash);
    assert.ok(unmappedSession);
    process.env.LEXORA_AUTH_MODE = "developer";
    process.env.LEXORA_DEVELOPER_ACCOUNTS = JSON.stringify([
      { name: "Developer Alpha", userId: first.user.id },
      { name: "Developer Staff", userId: staff.id },
    ]);
    const { default: app } = await import("../dist/app.js");

    const request = (url, { method = "GET", token, cookie, json, client } = {}) =>
      app.request(url, { method, headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...(client ? { "X-Lexora-Client": client } : {}),
        ...(json === undefined ? {} : { "Content-Type": "application/json" }),
      }, ...(json === undefined ? {} : { body: JSON.stringify(json) }) });
    const login = (json, client = "mobile") => request("/api/auth/login", { method: "POST", json, client });
    assert.deepEqual(await (await request("/api/auth/config")).json(), { mode: "developer", registrationEnabled: false });
    assert.equal((await request("/api/auth/register", { method: "POST" })).status, 403);
    assert.equal((await request("/api/auth/forgot-password", { method: "POST" })).status, 403);
    assert.equal((await request("/api/auth/me", { token: unmappedSession })).status, 401);
    assert.equal((await login({ email: email("alpha"), password })).status, 400);
    const wrong = await login({ name: "Developer Alpha", password: "wrong-password" });
    const unknown = await login({ name: "Developer Unknown", password });
    assert.equal(wrong.status, 401);
    assert.equal(unknown.status, 401);
    assert.deepEqual(await wrong.json(), await unknown.json());
    assert.equal(wrong.headers.get("set-cookie"), null);
    assert.equal((await login({ name: "Developer Alpha", email: email("alpha"), password })).status, 400);

    const matched = await login({ name: " DEVELOPER   alpha ", password });
    assert.equal(matched.status, 200);
    const firstLogin = await matched.json();
    assert.equal(firstLogin.user.id, first.user.id);
    assert.equal(firstLogin.user.tenantId, first.tenant.id);
    assert.equal(firstLogin.user.role, "admin");
    assert.match(firstLogin.token, /^[a-f0-9]{64}$/);
    const browserLogin = await login({ name: "Developer Alpha", password }, "web");
    assert.equal(browserLogin.status, 200);
    assert.equal((await browserLogin.json()).token, undefined);
    const cookieHeader = browserLogin.headers.get("set-cookie");
    assert.match(cookieHeader, /HttpOnly/);
    assert.equal((await request("/api/auth/me", { cookie: cookieHeader.split(";")[0] })).status, 200);

    const staffResult = await login({ name: "developer staff", password });
    assert.equal(staffResult.status, 200);
    const staffLogin = await staffResult.json();
    assert.equal(staffLogin.user.id, staff.id);
    assert.equal(staffLogin.user.tenantId, second.tenant.id);
    assert.equal(staffLogin.user.role, "staff");
    assert.equal((await request("/api/users", { token: staffLogin.token })).status, 403);
    assert.equal((await request(`/api/tenants/${second.tenant.id}`, { token: firstLogin.token })).status, 404);
    assert.equal((await request(`/api/tenants/${first.tenant.id}`, { token: staffLogin.token })).status, 404);

    // A public registration attempt remains forbidden even with a forged
    // client header and otherwise valid public registration data.
    assert.equal((await request("/auth/register", { method: "POST", client: "mobile",
      json: { email: email("forbidden"), password, fullName: "Forbidden", chamberName: "Forbidden" } })).status, 403);
    assert.equal((await pool.query("SELECT 1 FROM users WHERE email=$1", [email("forbidden")])).rowCount, 0);
    assert.equal((await request("/api/auth/logout", { method: "POST", token: firstLogin.token })).status, 200);
    assert.equal((await request("/api/auth/me", { token: firstLogin.token })).status, 401);
  } finally {
    for (const id of tenantIds) await pool.query("DELETE FROM tenants WHERE id=$1", [id]);
    await pool.end();
    await closeDatabase();
  }
});
