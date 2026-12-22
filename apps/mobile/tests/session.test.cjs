/* eslint-env node */
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

// Compile the two dependency-free mobile session modules in memory. These tests
// never contact an API or create a real account; every fetch below is synthetic.
function loadSessionModules() {
  const cache = new Map();
  function load(name) {
    if (cache.has(name)) return cache.get(name).exports;
    const filename = path.resolve(__dirname, "../services", name + ".ts");
    const source = fs.readFileSync(filename, "utf8");
    const result = ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
    } });
    const module = new Module(filename);
    module.filename = filename;
    cache.set(name, module);
    const native = module.require.bind(module);
    module.require = (requested) => requested === "./http" ? load("http") : native(requested);
    module._compile(result.outputText, filename);
    return module.exports;
  }
  return { http: load("http"), auth: load("authApi").authApi };
}
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}
function profile(label) {
  return {
    id: "synthetic-" + label, tenantId: "tenant-" + label,
    email: label + "@example.invalid", name: "Synthetic " + label,
    chamber: "Test chambers", role: "admin", designation: null, barRollNumber: null,
  };
}
function loginResult(label) { return Response.json({ user: profile(label), token: "test-token-" + label }); }
function jsonResponse(value, status = 200) { return Response.json(value, { status }); }

test("logout clears locally at once; old 401 and old logout cannot revoke a new login", async () => {
  const { http, auth } = loadSessionModules();
  const originalFetch = global.fetch;
  const oldRequest = deferred();
  const logoutResponse = deferred();
  let oldBearer;
  let logoutBearer;
  let expiryCount = 0;
  http.setSessionExpiredHandler(() => { expiryCount++; auth.clearSession(); });
  global.fetch = async (url, init) => {
    if (url.endsWith("/auth/login")) return loginResult(JSON.parse(init.body).email);
    if (url.endsWith("/documents")) {
      oldBearer = init.headers.get("Authorization");
      return oldRequest.promise;
    }
    if (url.endsWith("/auth/logout")) {
      logoutBearer = init.headers.get("Authorization");
      return logoutResponse.promise;
    }
    throw new Error("Unexpected synthetic route");
  };
  try {
    await auth.login({ email: "one", password: "synthetic-password" });
    const stale = assert.rejects(http.apiJson("/documents", { headers: { Authorization: "stale" } }), /Session changed/);
    const loggingOut = auth.logout();
    assert.equal(auth.getProfile(), undefined);
    await auth.login({ email: "two", password: "synthetic-password" });
    oldRequest.resolve(jsonResponse({ error: "expired" }, 401));
    logoutResponse.resolve(jsonResponse({ success: true }));
    await Promise.all([stale, loggingOut]);
    assert.equal(oldBearer, "Bearer test-token-one");
    assert.equal(logoutBearer, "Bearer test-token-one");
    assert.equal(auth.getProfile().tenantId, "tenant-two");
    assert.equal(expiryCount, 0);
  } finally { global.fetch = originalFetch; }
});

test("old response cannot deliver data after account changes during body decoding", async () => {
  const { http } = loadSessionModules();
  const originalFetch = global.fetch;
  const body = deferred();
  const bodyStarted = deferred();
  global.fetch = async () => ({ ok: true, status: 200, json: () => { bodyStarted.resolve(); return body.promise; } });
  try {
    http.setSessionToken("one");
    const stale = assert.rejects(http.apiJson("/documents"), /Session changed/);
    await bodyStarted.promise;
    http.setSessionToken("two");
    body.resolve([{ id: "synthetic-old-tenant-document" }]);
    await stale;
  } finally { global.fetch = originalFetch; }
});

test("current authenticated 401 expires only that session; missing document is not fake data", async () => {
  const { http } = loadSessionModules();
  const originalFetch = global.fetch;
  let expiries = 0;
  http.setSessionExpiredHandler(() => expiries++);
  try {
    http.setSessionToken("one");
    global.fetch = async () => jsonResponse({ error: "not found" }, 404);
    assert.equal(await http.apiJsonOptional("/documents/missing"), undefined);
    assert.equal(http.hasSessionToken(), true);
    global.fetch = async () => jsonResponse({ error: "expired" }, 401);
    await assert.rejects(http.apiJson("/documents"), /expired/);
    assert.equal(http.hasSessionToken(), false);
    assert.equal(expiries, 1);
  } finally { global.fetch = originalFetch; }
});

test("concurrent sign-in callbacks cannot replace an accepted session", async () => {
  const { auth } = loadSessionModules();
  const originalFetch = global.fetch;
  const pending = [deferred(), deferred()];
  let index = 0;
  global.fetch = async () => pending[index++].promise;
  try {
    const [first, second] = [
      auth.login({ email: "one", password: "synthetic" }),
      auth.login({ email: "two", password: "synthetic" }),
    ];
    const results = Promise.allSettled([first, second]);
    pending[0].resolve(loginResult("one"));
    pending[1].resolve(loginResult("two"));
    const [one, two] = await results;
    assert.equal(one.status, "fulfilled");
    assert.equal(two.status, "rejected");
    assert.equal(auth.getProfile().tenantId, "tenant-one");
  } finally { global.fetch = originalFetch; }
});

test("malformed login responses never populate a session", async () => {
  const { auth, http } = loadSessionModules();
  const originalFetch = global.fetch;
  global.fetch = async () => jsonResponse({ user: { name: "not a valid profile" }, token: "test-token" });
  try {
    await assert.rejects(auth.login({ email: "invalid", password: "synthetic" }), /valid session/);
    assert.equal(auth.getProfile(), undefined);
    assert.equal(http.hasSessionToken(), false);
  } finally { global.fetch = originalFetch; }
});
