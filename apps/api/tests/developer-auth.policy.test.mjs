import test from "node:test";
import assert from "node:assert/strict";

delete process.env.LEXORA_AUTH_MODE;
process.env.LEXORA_AUTH_MODE = "developer";
process.env.LEXORA_DEVELOPER_ACCOUNTS = "[]";
const { loadAuthPolicy, normalizeDeveloperName } = await import("../dist/services/authPolicy.js");
const one = "12345678-1234-4234-8234-123456789abc";
const two = "22345678-1234-4234-8234-123456789abc";
const sample = (name, userId) => ({ name, userId });
const mapped = (entries) => loadAuthPolicy({ LEXORA_DEVELOPER_ACCOUNTS: JSON.stringify(entries) });

test("default, invalid mode and malformed or ambiguous mappings fail closed", () => {
  const policies = [
    loadAuthPolicy({}),
    loadAuthPolicy({ LEXORA_AUTH_MODE: "unexpected", LEXORA_DEVELOPER_ACCOUNTS: JSON.stringify([sample("Alpha", one)]) }),
    loadAuthPolicy({ LEXORA_DEVELOPER_ACCOUNTS: "not-json" }),
    mapped([sample("Alpha", one), sample(" ALPHA ", two)]),
    mapped([sample("Alpha", one), sample("Beta", one.toUpperCase())]),
    mapped([sample("Alpha", one), sample("bad/email", two)]),
    mapped([sample("Alpha", "not-an-account")]),
  ];
  for (const policy of policies) {
    assert.equal(policy.mode, "developer");
    assert.equal(policy.configured, false);
    assert.equal(policy.registrationEnabled, false);
    assert.equal(policy.permitsUser(one), false);
    assert.equal(policy.userIdForDeveloper("Alpha"), undefined);
  }
});

test("one normalized name refers to one account and public mode must be explicit", () => {
  const policy = mapped([sample("Alpha Student", one), sample("Beta", two)]);
  assert.equal(policy.configured, true);
  assert.equal(normalizeDeveloperName("  ALPHA   student "), "alpha student");
  assert.equal(policy.userIdForDeveloper("  ALPHA   student "), one);
  assert.equal(policy.permitsUser(two), true);
  assert.equal(policy.userIdForDeveloper("unknown"), undefined);
  const publicPolicy = loadAuthPolicy({ LEXORA_AUTH_MODE: "public" });
  assert.equal(publicPolicy.registrationEnabled, true);
  assert.equal(publicPolicy.permitsUser(one), true);
});

test("HTTP preview denies public account creation even without a configured mapping", async () => {
  const { default: app } = await import("../dist/app.js");
  const { closeDatabase } = await import("../dist/db/index.js");
  try {
    for (const prefix of ["", "/api"]) {
      const config = await app.request(prefix + "/auth/config");
      assert.deepEqual(await config.json(), { mode: "developer", registrationEnabled: false });
      const closed = await app.request(prefix + "/auth/register", { method: "POST" });
      assert.equal(closed.status, 403);
      assert.equal((await app.request(prefix + "/auth/forgot-password", { method: "POST" })).status, 403);
      const login = await app.request(prefix + "/auth/login", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Alpha", password: "synthetic-password" }) });
      assert.equal(login.status, 503);
      assert.equal(login.headers.get("set-cookie"), null);
    }
  } finally {
    await closeDatabase();
  }
});
