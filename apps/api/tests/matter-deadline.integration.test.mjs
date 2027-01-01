import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { sql } from "drizzle-orm";
import { serve } from "@hono/node-server";

const image = "pgvector/pgvector@sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab4444e8d361e0739061";
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 90_000 }).trim();
async function until(check, timeout = 3000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    if (await check()) return;
    await sleep(25);
  }
  assert.fail("condition did not become true within the test budget");
}

// This fixture always creates a new ephemeral loopback-only PostgreSQL
// container and does not accept a supplied server URL. No existing data.
test("authenticated matter API deadlines and disconnects drain real PostgreSQL reads and leave no stale results", { timeout: 120_000 }, async () => {
  const id = randomBytes(6).toString("hex"), name = "lexora-deadline-" + id, password = randomBytes(16).toString("hex");
  let attempted = false, db, lock, server, closeDatabase;
  try {
    // Name and credentials are local and synthetic. No host data is mounted.
    attempted = true;
    docker("run", "-d", "--rm", "--name", name, "-e", "POSTGRES_PASSWORD=" + password, "-p", "127.0.0.1::5432", image);
    const port = Number(docker("port", name, "5432/tcp").split(":").at(-1));
    assert.ok(Number.isInteger(port) && port > 0);
    const connectionString = "postgresql://postgres:" + password + "@127.0.0.1:" + port + "/postgres";
    db = new pg.Pool({ connectionString, connectionTimeoutMillis: 250, max: 4 });
    await until(async () => { try { return (await db.query("select 1")).rowCount === 1; } catch { return false; } }, 15_000);
    for (const n of (await readdir(new URL("../drizzle/", import.meta.url))).filter(n => n.endsWith(".sql")).sort())
      await db.query(await readFile(new URL("../drizzle/" + n, import.meta.url), "utf8"));
    const tenant = randomUUID(), user = randomUUID(), matter = randomUUID(), document = randomUUID(), token = randomBytes(32).toString("hex");
    await db.query("insert into tenants(id,name) values($1,'Deadline fixture')", [tenant]);
    await db.query("insert into users(id,tenant_id,email,full_name,role) values($1,$2,'deadline@example.invalid','Synthetic','admin')", [user, tenant]);
    await db.query("insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()+interval '1 hour')", [createHash("sha256").update(token).digest("hex"), user]);
    await db.query("insert into matters(id,tenant_id,created_by,title) values($1,$2,$3,'Deadline matter')", [matter, tenant, user]);
    await db.query("insert into documents(id,tenant_id,uploaded_by,title,filename,status,storage_key) values($1,$2,$3,'Record','r.pdf','ready','synthetic')", [document, tenant, user]);
    await db.query("insert into document_extractions(document_id,tenant_id,page_results,warnings) values($1,$2,$3::jsonb,'[]')", [document, tenant, JSON.stringify([{ page: 1, text: "The accident took place on 12.03.2023 near Shivaji Chowk.", source: "text-layer", confidence: null }])]);
    await db.query("insert into matter_documents(tenant_id,matter_id,document_id) values($1,$2,$3)", [tenant,matter,document]);

    process.env.DATABASE_URL = connectionString + "?application_name=" + name;
    process.env.LEXORA_AUTH_MODE = "public";
    process.env.LEXORA_MATTER_ANALYSIS_TIMEOUT_MS = "1200";
    const { default: app } = await import("../dist/app.js");
    const databaseModule = await import("../dist/db/index.js");
    closeDatabase = databaseModule.closeDatabase;
    const { withAnalysisRead } = databaseModule;
    const { createAnalysisDeadline } = await import("../dist/services/analysisDeadline.js");
    const ownDeadline = createAnalysisDeadline({ timeoutMs: 120 });
    // The actual server query must time out, not merely the waiting JS promise.
    await assert.rejects(ownDeadline(undefined, scope => withAnalysisRead(scope.signal, d => d.execute(sql`select pg_sleep(20)`))), /too long/);
    const blocked = async () => Number((await db.query("select count(*) from pg_stat_activity where application_name=$1 and state='active' and wait_event_type='Lock'", [name])).rows[0].count);
    await until(async () => Number((await db.query("select count(*) from pg_stat_activity where application_name=$1 and state='active' and query like '%pg_sleep%'", [name])).rows[0].count) === 0);
    const [{ statement_timeout }] = (await databaseModule.database().execute(sql`show statement_timeout`)).rows;
    assert.equal(statement_timeout, "0", "borrowed client settings cannot bleed into regular pool work");

    let origin;
    await new Promise(resolve => {
      server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, info => {
        origin = "http://127.0.0.1:" + info.port;
        resolve();
      });
    });
    const route = "/api/matters/" + matter + "/timeline";
    const request = signal => fetch(origin + route, { signal, headers: { Authorization: "Bearer " + token } });
    lock = await db.connect();
    await lock.query("begin");
    await lock.query("lock table matter_documents in access exclusive mode");
    const began = performance.now();
    const pending = request();
    await until(async () => await blocked() > 0, 1000);
    const health = await fetch(origin + "/health");
    assert.equal(health.status, 200);
    const timeout = await pending;
    const elapsed = performance.now() - began;
    assert.equal(timeout.status, 503);
    assert.equal(timeout.headers.get("Retry-After"), "60");
    assert.match((await timeout.json()).error, /too long.*try again/i);
    assert.ok(elapsed < 2450, "timed-out HTTP response must remain bounded");
    await until(async () => await blocked() === 0, 2500);
    // A real client disconnect while the read is blocked must not enqueue
    // analysis after the lock opens or consume a lasting pool slot.
    const client = new AbortController();
    const abandoned = request(client.signal);
    await until(async () => await blocked() > 0, 1000);
    client.abort();
    await assert.rejects(abandoned, { name: "AbortError" });
    await until(async () => await blocked() === 0, 2500);
    await lock.query("rollback");
    lock.release(); lock = undefined;
    // Late work from the blocked request cannot be cached under the current
    // key, and the next request must succeed normally after database recovery.
    const good = await request();
    assert.equal(good.status, 200);
    const result = await good.json();
    assert.deepEqual(result.events.map(e => e.date), ["2023-03-12"]);
    assert.equal(result.analysed, 1);
    assert.equal(Number((await db.query("select count(*) from matter_conflict_reviews where matter_id=$1", [matter])).rows[0].count), 0);
    // #3/#4's revision-bound review now enters the same deadline gate.
    const second = randomUUID();
    await db.query("insert into documents(id,tenant_id,uploaded_by,title,filename,status,storage_key) values($1,$2,$3,'Record','s.pdf','ready','synthetic')", [second, tenant, user]);
    await db.query("insert into document_extractions(document_id,tenant_id,page_results,warnings) values($1,$2,$3::jsonb,'[]')", [second, tenant, JSON.stringify([{ page: 1, text: "The accident took place on 21.03.2023 near Shivaji Chowk.", source: "text-layer", confidence: null }])]);
    await db.query("insert into matter_documents(tenant_id,matter_id,document_id) values($1,$2,$3)", [tenant,matter,second]);
    const conflictPath = "/api/matters/" + matter + "/conflicts";
    const conflictResponse = await fetch(origin + conflictPath, { headers: { Authorization: "Bearer " + token } });
    assert.equal(conflictResponse.status, 200);
    const conflictBody = await conflictResponse.json();
    assert.equal(conflictBody.conflicts.length, 1); assert.match(conflictBody.revision, /^[0-9a-f]{64}$/);
    const reviewed = conflictBody.conflicts[0].id;
    const putReview = () => fetch(origin + conflictPath + "/" + reviewed, {
      method: "PUT", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ state: "confirmed", revision: conflictBody.revision })
    });
    lock = await db.connect();
    await lock.query("begin");
    await lock.query("lock table matter_conflict_reviews in access exclusive mode");
    const blockedReview = putReview();
    await until(async () => await blocked() > 0, 1000);
    const failedReview = await blockedReview;
    assert.equal(failedReview.status, 503);
    assert.match((await failedReview.json()).error, /refresh the review/i);
    assert.equal(failedReview.headers.get("Retry-After"), "60");
    await until(async () => await blocked() === 0, 2500);
    await lock.query("rollback"); lock.release(); lock = undefined;
    assert.equal(Number((await db.query("select count(*) from matter_conflict_reviews where matter_id=$1", [matter])).rows[0].count), 0, "timed-out blocked review cannot publish a late write");
    assert.equal((await putReview()).status, 204);
    const reviewRows = await db.query("select state from matter_conflict_reviews where matter_id=$1", [matter]);
    assert.deepEqual(reviewRows.rows, [{ state: "confirmed" }]);

    console.log("Matter deadline HTTP timeout ms:", Math.round(elapsed), "; blocked queries drained, healthy endpoint responsive, request recovered");
  } finally {
    if (lock) { await lock.query("rollback").catch(() => {}); lock.release(); }
    if (server) { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); }
    if (closeDatabase) await closeDatabase();
    if (db) await db.end();
    if (attempted) {
      let exists = false;
      try { docker("inspect", name); exists = true; } catch { /* No container was created. */ }
      if (exists) docker("rm", "-f", name);
    }
  }
});
