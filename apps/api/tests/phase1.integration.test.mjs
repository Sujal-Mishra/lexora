import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";

test("persistent authentication, tenant isolation, and document workflow", async () => {
  assert.ok(process.env.DATABASE_URL, "A migrated development PostgreSQL database is required");
  // This suite explicitly exercises the future email/password registration mode.
  // Developer preview is tested separately and stays closed by default.
  process.env.LEXORA_AUTH_MODE = "public";
  const uploadDirectory = await mkdtemp(path.join(tmpdir(), "lexora-integration-"));
  process.env.UPLOADS_DIR = uploadDirectory;
  process.env.LEXORA_STORAGE_MODE = "local";
  const { default: app } = await import("../dist/app.js");
  const { closeDatabase } = await import("../dist/db/index.js");
  const { createSession } = await import("../dist/db/queries.js");
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const tenantIds = [];
  const nonce = randomUUID();
  const password = "integration-password-41";
  const email = (label) => `${label}-${nonce}@example.invalid`;

  async function request(url, { method = "GET", token, cookie, json, body, headers = {} } = {}) {
    const response = await app.request(url, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: json !== undefined ? JSON.stringify(json) : body,
    });
    return response;
  }
  async function register(label) {
    const response = await request("/api/auth/register", { method: "POST", headers: { "X-Lexora-Client": "mobile" },
      json: { email: email(label), password, fullName: label, chamberName: `Integration ${label}` } });
    assert.equal(response.status, 201);
    const result = await response.json();
    tenantIds.push(result.user.tenantId);
    assert.match(result.token, /^[a-f0-9]{64}$/);
    return result;
  }
  async function login(emailAddress, secret = password, client = "mobile") {
    return request("/api/auth/login", { method: "POST", headers: { "X-Lexora-Client": client },
      json: { email: emailAddress, password: secret } });
  }
  function pdf() {
    const content = "BT /F1 12 Tf 40 700 Td (Lexora isolated persistence marker. High Court of Delhi.) Tj ET";
    const objects = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    ];
    let data = "%PDF-1.4\n";
    const offsets = [0];
    objects.forEach((object, index) => {
      offsets.push(Buffer.byteLength(data));
      data += `${index + 1} 0 obj\n${object}\nendobj\n`;
    });
    const xref = Buffer.byteLength(data);
    data += `xref\n0 ${offsets.length}\n0000000000 65535 f \n` + offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("") +
      `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(data);
  }

  try {
    assert.equal((await request("/health")).status, 200);
    for (const route of ["/api/documents", "/documents", "/api/users", "/api/tenants", "/api/search", "/api/summaries", "/api/auth/me"]) {
      assert.equal((await request(route)).status, 401, route);
    }

    const alpha = await register("alpha");
    const beta = await register("beta");
    assert.notEqual(alpha.user.tenantId, beta.user.tenantId);

    // Session maintenance for one user must not change unrelated users' records.
    // Beta is another synthetic test tenant, not a pre-existing user.
    const expiredBetaHash = randomUUID().replaceAll("-", "").repeat(2);
    await pool.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)", [expiredBetaHash, beta.user.id, new Date(0)]);
    assert.equal((await login(email("alpha"))).status, 200);
    assert.equal((await pool.query("SELECT 1 FROM sessions WHERE token_hash=$1", [expiredBetaHash])).rowCount, 1);

    assert.equal((await login(email("alpha"), "incorrect-password")).status, 401);
    assert.equal((await login(email("unknown"))).status, 401);
    assert.equal((await request("/api/auth/register", { method: "POST", json: {
      email: email("alpha"), password, fullName: "Duplicate", chamberName: "Duplicate",
    } })).status, 409);

    const browserLogin = await login(email("alpha"), password, "web");
    assert.equal(browserLogin.status, 200);
    assert.equal((await browserLogin.json()).token, undefined);
    const cookies = browserLogin.headers.get("set-cookie");
    assert.match(cookies, /HttpOnly/i);
    assert.match(cookies, /SameSite=Lax/i);
    const cookie = cookies.split(";")[0];
    assert.equal((await request("/api/auth/me", { cookie })).status, 200);
    assert.equal((await request("/api/auth/logout", { method: "POST", cookie, headers: { Origin: "https://unrelated.example.invalid" } })).status, 403);

    const alphaToken = alpha.token, betaToken = beta.token;
    const confidentialSearchMarker = `private-search-${nonce}`;
    const recordedLogs = [];
    const originalLog = console.log;
    const originalInfo = console.info;
    try {
      console.log = (...values) => recordedLogs.push(values.join(" "));
      console.info = (...values) => recordedLogs.push(values.join(" "));
      assert.equal((await request(`/api/search?q=${encodeURIComponent(confidentialSearchMarker)}`, { token: alphaToken })).status, 200);
    } finally {
      console.log = originalLog;
      console.info = originalInfo;
    }
    assert.ok(recordedLogs.some((line) => /GET 200/.test(line)));
    assert.ok(recordedLogs.every((line) => !line.includes(confidentialSearchMarker)));

    const forgedHeaders = { "x-tenant-id": beta.user.tenantId, "x-user-id": beta.user.id };
    const tenantList = await (await request("/api/tenants", { token: alphaToken, headers: forgedHeaders })).json();
    assert.deepEqual(tenantList.data.map((tenant) => tenant.id), [alpha.user.tenantId]);
    assert.equal((await request(`/api/tenants/${beta.user.tenantId}`, { token: alphaToken })).status, 404);
    assert.equal((await request(`/api/tenants/${beta.user.tenantId}`, { token: alphaToken, method: "PATCH", json: { name: "Other" } })).status, 404);
    assert.equal((await request(`/api/users/${beta.user.id}`, { token: alphaToken })).status, 404);
    assert.equal((await request(`/api/users/${beta.user.id}`, { token: alphaToken, method: "PATCH", json: { role: "staff" } })).status, 404);

    const staffResponse = await request("/api/users", { token: alphaToken, method: "POST", json: {
      email: email("staff"), fullName: "Integration Staff", role: "staff", password,
    } });
    assert.equal(staffResponse.status, 201);
    const staff = (await staffResponse.json()).data;
    assert.equal(staff.passwordHash, undefined);
    const staffToken = (await (await login(email("staff"))).json()).token;
    for (const [route, method, json] of [
      ["/api/users", "GET", undefined],
      ["/api/users", "POST", { email: email("intruder"), fullName: "Intruder", role: "admin", password }],
      [`/api/tenants/${alpha.user.tenantId}`, "PATCH", { name: "Unauthorized" }],
    ]) assert.equal((await request(route, { token: staffToken, method, json })).status, 403);

    const savedMetadata = await request("/api/documents", { token: alphaToken, method: "POST", json: { title: "Synthetic metadata only" } });
    assert.equal(savedMetadata.status, 201);
    const savedDocId = (await savedMetadata.json()).id;
    const savedStatus = await (await request(`/api/documents/${savedDocId}/status`, { token: alphaToken })).json();
    assert.equal(savedStatus.document.status, "uploaded");
    assert.match(savedStatus.progress.message, /record saved; live progress is unavailable/);
    assert.equal((await request(`/api/documents/${savedDocId}/status`, { token: alphaToken, method: "PATCH", json: { status: "processing" } })).status, 200);
    const persistedStatus = await (await request(`/api/documents/${savedDocId}/status`, { token: alphaToken })).json();
    assert.equal(persistedStatus.progress.step, "EXTRACTING_TEXT");
    assert.match(persistedStatus.progress.message, /status saved; live progress is unavailable/);
    assert.equal((await request(`/api/documents/${savedDocId}`, { token: alphaToken, method: "DELETE" })).status, 200);

    const docBytes = pdf();
    const form = new FormData();
    form.append("document", new Blob([docBytes], { type: "application/pdf" }), "integration.pdf");
    const upload = await request("/api/documents/upload", { token: alphaToken, method: "POST", body: form });
    assert.equal(upload.status, 201);
    const doc = await upload.json();
    assert.equal(doc.tenantId, alpha.user.tenantId);
    assert.equal(doc.storageKey, undefined);
    const pathToDoc = `/api/documents/${doc.id}`;
    const { runOneDocumentJob } = await import("../dist/worker.js");
    const queued = await (await request(pathToDoc + "/status", { token: alphaToken })).json();
    assert.equal(queued.progress.step, "QUEUED");
    assert.equal(await runOneDocumentJob(undefined, {tenantId:alpha.user.tenantId,documentId:doc.id}), true);
    const summaryPath = `/api/summaries/${doc.id}`;
    let state;
    for (let i = 0; i < 120; i++) {
      state = await (await request(pathToDoc + "/status", { token: alphaToken })).json();
      if (["COMPLETED", "FAILED"].includes(state.progress.step)) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.equal(state.progress.step, "COMPLETED");
    assert.match(state.document.ocrText, /Lexora isolated persistence marker/);
    assert.equal(state.document.status, "ready");
    assert.equal((await request(pathToDoc + "/progress", { token: alphaToken })).status, 200);
    const original = await request(pathToDoc + "/file", { token: alphaToken });
    assert.equal(original.status, 200);
    assert.deepEqual(Buffer.from(await original.arrayBuffer()), docBytes);
    assert.equal((await request(summaryPath, { token: alphaToken })).status, 200);

    for (const route of [pathToDoc, pathToDoc + "/file", pathToDoc + "/status", pathToDoc + "/progress", summaryPath]) {
      assert.equal((await request(route, { token: betaToken, headers: { "x-tenant-id": alpha.user.tenantId } })).status, 404, route);
    }
    assert.equal((await request(pathToDoc + "/status", { token: betaToken, method: "PATCH", json: { status: "ready" } })).status, 404);
    assert.equal((await request(pathToDoc + "/summary", { token: betaToken, method: "POST", json: { summaryText: "unauthorized" } })).status, 404);
    assert.equal((await request(pathToDoc, { token: betaToken, method: "DELETE" })).status, 404);
    assert.equal((await request(pathToDoc, { token: staffToken, method: "DELETE" })).status, 403);
    assert.deepEqual(await (await request("/api/documents", { token: betaToken })).json(), []);
    assert.deepEqual(await (await request("/api/summaries", { token: betaToken })).json(), []);
    assert.deepEqual(await (await request("/api/search?q=Lexora", { token: betaToken })).json(), []);
    assert.equal((await (await request("/api/search?q=Lexora", { token: alphaToken })).json()).length, 1);
    const delta = await (await request("/api/documents/sync?since=2000-01-01", { token: betaToken })).json();
    assert.deepEqual(delta.data, []);

    const persisted = await pool.query("SELECT d.tenant_id, d.status, s.document_id FROM documents d JOIN document_summaries s ON s.document_id=d.id WHERE d.id=$1", [doc.id]);
    assert.deepEqual(persisted.rows[0], { tenant_id: alpha.user.tenantId, status: "ready", document_id: doc.id });
    const stored = await pool.query("SELECT password_hash FROM users WHERE id=$1", [alpha.user.id]);
    assert.match(stored.rows[0].password_hash, /^scrypt:/);
    assert.notEqual(stored.rows[0].password_hash, password);
    assert.equal((await request("/api/documents/upload", { token: alphaToken, method: "POST", body: new FormData() })).status, 400);

    assert.equal((await request("/api/auth/logout", { token: betaToken, method: "POST" })).status, 200);
    assert.equal((await request("/api/auth/me", { token: betaToken })).status, 401);
    assert.equal((await request("/api/auth/change-password", { token: alphaToken, method: "POST",
      json: { currentPassword: password, newPassword: "updated-integration-password-41" } })).status, 200);
    assert.equal((await request("/api/auth/me", { token: alphaToken })).status, 401);
    assert.equal((await request("/api/auth/me", { cookie })).status, 401);
    assert.equal((await login(email("alpha"), password)).status, 401);
    // Simulate a login that verified credentials before a concurrent password
    // change, and only attempts session creation after that change committed.
    const staleTokenHash = randomUUID().replaceAll("-", "").repeat(2);
    assert.equal(await createSession(alpha.user.id, stored.rows[0].password_hash, staleTokenHash, new Date(Date.now() + 300_000)), false);
    assert.equal((await pool.query("SELECT 1 FROM sessions WHERE token_hash=$1", [staleTokenHash])).rowCount, 0);
    const newSession = await login(email("alpha"), "updated-integration-password-41");
    assert.equal(newSession.status, 200);
    assert.equal((await request(pathToDoc, { token: (await newSession.json()).token, method: "DELETE" })).status, 200);
    const deleted = await pool.query("SELECT deleted_at FROM documents WHERE id=$1", [doc.id]);
    assert.ok(deleted.rows[0].deleted_at);
  } finally {
    // Only remove synthetic chambers created by this test.
    for (const id of tenantIds) await pool.query("DELETE FROM tenants WHERE id=$1", [id]);
    await pool.end();
    await closeDatabase();
    assert.equal(path.dirname(path.resolve(uploadDirectory)), path.resolve(tmpdir()));
    assert.ok(path.basename(uploadDirectory).startsWith("lexora-integration-"));
    await rm(uploadDirectory, { recursive: true, force: true });
  }
});
