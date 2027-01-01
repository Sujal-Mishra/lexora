import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import pg from "pg";

const docker = (...args) => execFileSync("docker", args, { encoding: "utf8" }).trim();
const real = process.env.LEXORA_TEST_MATTER_REAL_PG === "1";
test("release blockers: matter evidence and finding review integrity", { timeout: 180000 }, async t => {
  let db, server, container, pool, closeDatabase;
  try {
    // No caller-supplied database URL ever reaches this harness.
    if (real) {
      const password = randomUUID();
      container = docker("run", "-d", "--rm", "-p", "127.0.0.1::5432", "-e", "POSTGRES_PASSWORD=" + password, "--tmpfs", "/var/lib/postgresql/data", "pgvector/pgvector:pg17");
      assert.match(container, /^[a-f0-9]{64}$/);
      const port = docker("port", container, "5432/tcp").match(/^127\.0\.0\.1:(\d+)$/)[1];
      process.env.DATABASE_URL = "postgresql://postgres:" + password + "@127.0.0.1:" + port + "/postgres";
      pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
      for (let i = 0; ; i++) {
        try { await pool.query("select 1"); break; }
        catch (error) { if (i >= 60) throw error; await wait(500); }
      }
      assert.equal((await pool.query("select count(*)::int n from pg_tables where schemaname='public'")).rows[0].n, 0);
      for (const name of (await readdir(new URL("../drizzle/", import.meta.url))).filter(n => n.endsWith(".sql")).sort()) await pool.query(await readFile(new URL("../drizzle/" + name, import.meta.url), "utf8"));
    } else {
      db = await PGlite.create({ extensions: { vector } });
      server = new PGLiteSocketServer({ db, port: 0, host: "127.0.0.1", maxConnections: 2 });
      for (const name of (await readdir(new URL("../drizzle/", import.meta.url))).filter(n => n.endsWith(".sql")).sort()) await db.exec(await readFile(new URL("../drizzle/" + name, import.meta.url), "utf8"));
      await server.start();
      process.env.DATABASE_URL = "postgresql://postgres:postgres@" + server.getServerConn() + "/postgres";
      pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    }
    Object.assign(process.env, { LEXORA_AUTH_MODE: "public", LEXORA_PROTECTED_PREVIEW: "0", LEXORA_PUBLIC_PRECEDENT_ENABLED: "0", VERCEL: "" });
    const { default: app } = await import("../dist/app.js");
    ({ closeDatabase } = await import("../dist/db/index.js"));
    const { matterEvidence } = await import("../dist/db/matters.js");
    const q = (sql, params) => pool.query(sql, params);
    async function person(role = "admin", tenantId = randomUUID()) {
      const id = randomUUID(), token = randomBytes(32).toString("hex");
      await q("insert into tenants(id,name) values($1,'Synthetic') on conflict do nothing", [tenantId]);
      await q("insert into users(id,tenant_id,email,full_name,role) values($1,$2,$3,'Synthetic',$4)", [id, tenantId, id + "@example.invalid", role]);
      await q("insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()+interval '1 hour')", [createHash("sha256").update(token).digest("hex"), id]);
      return { tenantId, id, token };
    }
    const pages = text => JSON.stringify([{ page: 1, text, source: "text-layer", confidence: null }]);
    const line = date => "The accident took place on " + date + " near Shivaji Chowk.";
    async function document(owner, text, status = "ready") {
      const id = randomUUID();
      await q("insert into documents(id,tenant_id,uploaded_by,title,filename,status,storage_key) values($1,$2,$3,'Record','r.pdf',$4,'synthetic')", [id, owner.tenantId, owner.id, status]);
      if (status === "ready") await q("insert into document_extractions(document_id,tenant_id,page_results,warnings) values($1,$2,$3::jsonb,'[]')", [id, owner.tenantId, pages(text)]);
      return id;
    }
    async function call(owner, method, path, body) {
      const response = await app.request("/api" + path, { method, headers: { Authorization: "Bearer " + owner.token, ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const text = await response.text(); return { status: response.status, body: text ? JSON.parse(text) : null };
    }
    const owner = await person(), staff = await person("staff", owner.tenantId), outsider = await person();
    async function fixture() {
      const docs = [await document(owner, line("12.03.2023")), await document(owner, line("21.03.2023"))];
      const created = await call(owner, "POST", "/matters", { title: "Synthetic" });
      assert.equal(created.status, 201);
      const id = created.body.id, path = "/matters/" + id;
      assert.equal((await call(owner, "POST", path + "/documents", { documentIds: docs })).status, 200);
      return { id, path, docs };
    }
    const review = (actor, path, key, state) => call(actor, "PUT", path + "/conflicts/" + key, { state });
    const records = async id => (await q("select conflict_key,state,reviewed_by from matter_conflict_reviews where matter_id=$1 order by conflict_key", [id])).rows;

    await t.test("unknown IDs cannot write, current decisions and roles remain valid", async () => {
      const { id, path } = await fixture();
      const conflict = (await call(owner, "GET", path + "/conflicts")).body.conflicts[0];
      assert.ok(conflict);
      for (const state of ["confirmed", "dismissed", "open"]) assert.equal((await review(owner, path, "a".repeat(64), state)).status, 404);
      assert.deepEqual(await records(id), []);
      assert.equal((await review(staff, path, conflict.id, "confirmed")).status, 403);
      assert.equal((await review(outsider, path, conflict.id, "confirmed")).status, 404);
      assert.equal((await review(owner, path, conflict.id, "confirmed")).status, 204);
      assert.deepEqual(await records(id), [{ conflict_key: conflict.id, state: "confirmed", reviewed_by: owner.id }]);
      assert.equal((await review(owner, path, conflict.id, "dismissed")).status, 204);
      assert.equal((await call(owner, "GET", path + "/conflicts")).body.conflicts[0].review, "dismissed");
      assert.equal((await review(owner, path, conflict.id, "open")).status, 204);
      assert.deepEqual(await records(id), []);
    });
    await t.test("old-tab revision cannot mutate a still-current finding; existing valid review survives unrelated evidence", async () => {
      const { id, path } = await fixture();
      const earlier = (await call(owner, "GET", path + "/conflicts")).body;
      const key = earlier.conflicts[0].id;
      assert.match(earlier.revision, /^[a-f0-9]{64}$/);
      const put = (state, revision) => call(owner, "PUT", path + "/conflicts/" + key, { state, revision });
      assert.equal((await put("confirmed", earlier.revision)).status, 204);
      const previous = await records(id);
      const pending = await document(owner, "", "uploaded");
      assert.equal((await call(owner, "POST", path + "/documents", { documentIds: [pending] })).status, 200);
      assert.equal((await put("dismissed", earlier.revision)).status, 409);
      assert.deepEqual(await records(id), previous);
      const current = (await call(owner, "GET", path + "/conflicts")).body;
      assert.notEqual(current.revision, earlier.revision);
      assert.equal(current.conflicts[0].id, key);
      assert.equal(current.conflicts[0].review, "confirmed");
      assert.equal((await put("dismissed", current.revision)).status, 204);
      assert.equal((await records(id))[0].state, "dismissed");
    });

    await t.test("stale finding following document removal cannot write", async () => {
      const { id, path, docs } = await fixture();
      const conflict = (await call(owner, "GET", path + "/conflicts")).body.conflicts[0];
      assert.equal((await call(owner, "DELETE", path + "/documents/" + docs[1])).status, 204);
      assert.equal((await review(owner, path, conflict.id, "confirmed")).status, 404);
      assert.deepEqual(await records(id), []);
    });
    await t.test("lazy loader rejects changed pages even if updated_at unchanged, never poisons old cache", async () => {
      const { id, path, docs } = await fixture();
      const before = await matterEvidence(owner.tenantId, id);
      const first = (await call(owner, "GET", path + "/timeline")).body;
      assert.deepEqual(first.events.map(e => e.date), ["2023-03-12", "2023-03-21"]);
      await q("update document_extractions set page_results=$2::jsonb where document_id=$1", [docs[1], pages(line("25.03.2023"))]);
      const after = await matterEvidence(owner.tenantId, id);
      assert.notEqual(after.key, before.key);
      await assert.rejects(before.load(), error => error.name === "Error" && /changed/i.test(error.message));
      assert.deepEqual((await call(owner, "GET", path + "/timeline")).body.events.map(e => e.date), ["2023-03-12", "2023-03-25"]);
    });
    await t.test("late membership and status changes reject old loader and change counts", async () => {
      const { id, path, docs } = await fixture();
      const before = await matterEvidence(owner.tenantId, id);
      const pending = await document(owner, "", "uploaded");
      await call(owner, "POST", path + "/documents", { documentIds: [pending] });
      const after = await matterEvidence(owner.tenantId, id);
      assert.notEqual(before.key, after.key);
      assert.deepEqual([after.analysed, after.waiting, after.failed], [2, 1, 0]);
      await assert.rejects(before.load(), /changed/i);
      await q("update documents set status='failed' where id=$1", [pending]);
      const failed = await matterEvidence(owner.tenantId, id);
      assert.notEqual(failed.key, after.key);
      assert.deepEqual([failed.analysed, failed.waiting, failed.failed], [2, 0, 1]);
      await q("update documents set deleted_at=now() where id=$1", [docs[1]]);
      assert.notEqual((await matterEvidence(owner.tenantId, id)).key, failed.key);
      await assert.rejects(failed.load(), /changed/i);
    });
    await t.test("stale finding after extraction correction with no timestamp update is rejected", async () => {
      const { id, path, docs } = await fixture();
      const earlier = (await call(owner, "GET", path + "/conflicts")).body.conflicts[0];
      await q("update document_extractions set page_results=$2::jsonb where document_id=$1", [docs[1], pages(line("12.03.2023"))]);
      assert.equal((await review(owner, path, earlier.id, "dismissed")).status, 404);
      assert.deepEqual(await records(id), []);
      assert.deepEqual((await call(owner, "GET", path + "/conflicts")).body.conflicts, []);
    });
    await t.test("repeatable read keeps size/key and page load on the same revision even across a committed update", { skip: !real }, async () => {
      const { id, docs } = await fixture();
      const before = await matterEvidence(owner.tenantId, id);
      const original = pg.Client.prototype.query;
      let updated = false;
      // Inject a deterministic concurrent update immediately before the actual
      // page SELECT, after the loader has checked the evidence fingerprint/size.
      pg.Client.prototype.query = function (config, ...args) {
        const sql = typeof config === "string" ? config : config.text;
        if (!updated && /select "documents"\."id", "documents"\."title", "document_extractions"\."page_results"/i.test(sql)) {
          updated = true;
          return q("update document_extractions set page_results=$2::jsonb where document_id=$1", [docs[1], pages(line("25.03.2023"))])
            .then(() => original.call(this, config, ...args));
        }
        return original.call(this, config, ...args);
      };
      let loaded;
      try { loaded = await before.load(); } finally { pg.Client.prototype.query = original; }
      assert.equal(updated, true, "test did not intercept page load");
      assert.equal(loaded.find(doc => doc.id === docs[1]).pages[0].text, line("21.03.2023"));
      const after = await matterEvidence(owner.tenantId, id);
      assert.notEqual(after.key, before.key);
      assert.equal((await after.load()).find(doc => doc.id === docs[1]).pages[0].text, line("25.03.2023"));
    });
    await t.test("oversized matter is rejected before lazy evidence loading", async () => {
      const { id, path, docs } = await fixture();
      const initial = await matterEvidence(owner.tenantId, id);
      await q("update document_extractions set page_results=jsonb_build_array(jsonb_build_object('page',1,'text',repeat('x',40000001),'source','text-layer','confidence',null)) where document_id=$1", [docs[1]]);
      await assert.rejects(initial.load(), /changed/i);
      await assert.rejects(matterEvidence(owner.tenantId, id), error => error.constructor.name === "MatterTooLarge");
      assert.equal((await call(owner, "GET", path + "/timeline")).status, 413);
    });

    await t.test("review transaction rechecks evidence after waiting behind concurrent writer", { skip: !real }, async () => {
      const { id, path, docs } = await fixture();
      const conflict = (await call(owner, "GET", path + "/conflicts")).body.conflicts[0];
      const blocker = await pool.connect();
      let request;
      try {
        await blocker.query("begin");
        await blocker.query("select id from documents where id=$1 for update", [docs[1]]);
        request = review(owner, path, conflict.id, "confirmed");
        let blocked = false;
        for (let i = 0; i < 100; i++) {
          const { rows } = await q("select 1 from pg_stat_activity where wait_event_type='Lock' and query ilike '%for update%' and pid<>pg_backend_pid()");
          if (rows.length) { blocked = true; break; }
          await wait(25);
        }
        assert.equal(blocked, true, "review did not acquire an evidence lock");
        await blocker.query("update document_extractions set page_results=$2::jsonb where document_id=$1", [docs[1], pages(line("12.03.2023"))]);
        await blocker.query("commit");
        assert.equal((await request).status, 409);
        assert.deepEqual(await records(id), []);
      } finally { await blocker.query("rollback"); blocker.release(); await request; }
    });
  } finally {
    await closeDatabase?.(); await pool?.end(); await server?.stop(); await db?.close();
    if (container) docker("stop", "-t", "2", container);
  }
});

