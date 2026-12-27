import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

// Disposable in-memory PostgreSQL with every migration applied. Synthetic data only.
test("matters, timeline, conflicts and precedents over the authenticated API", { timeout: 120000 }, async () => {
  const db = await PGlite.create({ extensions: { vector } });
  const server = new PGLiteSocketServer({ db, port: 0, host: "127.0.0.1", maxConnections: 2 });
  for (const name of (await readdir(new URL("../drizzle/", import.meta.url))).filter(n => n.endsWith(".sql")).sort()) await db.exec(await readFile(new URL("../drizzle/" + name, import.meta.url), "utf8"));
  await server.start();
  process.env.DATABASE_URL = "postgresql://postgres:postgres@" + server.getServerConn() + "/postgres";
  process.env.LEXORA_AUTH_MODE = "public"; process.env.LEXORA_PUBLIC_PRECEDENT_ENABLED = "1"; process.env.LEXORA_PRECEDENT_DATABASE_URL = "";
  const { default: app } = await import("../dist/app.js");
  const { closeDatabase } = await import("../dist/db/index.js");
  const { configurePrecedents } = await import("../dist/routes/precedents.js");
  const { PublicPrecedentStore } = await import("../dist/publicPrecedent/store.js");
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const q = (sql, params) => pool.query(sql, params);
  let store;
  try {
    async function person(role = "admin", tenantId) {
      const id = randomUUID(), token = randomBytes(32).toString("hex");
      if (!tenantId) { tenantId = randomUUID(); await q("insert into tenants(id,name) values($1,'Synthetic')", [tenantId]); }
      await q("insert into users(id,tenant_id,email,full_name,role) values($1,$2,$3,'Synthetic',$4)", [id, tenantId, id + "@example.invalid", role]);
      await q("insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()+interval '1 hour')", [createHash("sha256").update(token).digest("hex"), id]);
      return { tenantId, id, token };
    }
    async function document(owner, text, status = "ready") {
      const id = randomUUID();
      await q("insert into documents(id,tenant_id,uploaded_by,title,filename,status,storage_key) values($1,$2,$3,'Record','r.pdf',$4,'synthetic')", [id, owner.tenantId, owner.id, status]);
      if (status === "ready") await q("insert into document_extractions(document_id,tenant_id,page_results,warnings) values($1,$2,$3::jsonb,'[]')", [id, owner.tenantId, JSON.stringify([{ page: 1, text, source: "text-layer", confidence: null }])]);
      return id;
    }
    const call = async (owner, method, path, body) => {
      const response = await app.request("/api" + path, { method, headers: { ...(owner ? { Authorization: "Bearer " + owner.token } : {}), ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : null };
    };
    const alpha = await person(), beta = await person(), staff = await person("staff", alpha.tenantId);
    const one = await document(alpha, "The accident took place on 12.03.2023 near Shivaji Chowk.");
    const two = await document(alpha, "The accident took place on 21.03.2023 near Shivaji Chowk.");
    const pending = await document(alpha, "", "uploaded"), foreign = await document(beta, "Foreign marker 01.01.2020.");

    assert.equal((await call(null, "GET", "/matters")).status, 401);
    assert.equal((await call(alpha, "POST", "/matters", { title: "  " })).status, 400);
    assert.equal((await call(alpha, "POST", "/matters", { title: "X", tenantId: beta.tenantId })).status, 400);
    const created = await call(alpha, "POST", "/matters", { title: "Rao v. Orbit", caseNumber: "" });
    assert.equal(created.status, 201); assert.equal(created.body.caseNumber, null);
    const path = "/matters/" + created.body.id;
    assert.equal((await call(alpha, "POST", path + "/documents", { documentIds: [one, foreign] })).status, 404);
    assert.equal((await call(alpha, "GET", path)).body.documents.length, 0);
    assert.equal((await call(alpha, "POST", path + "/documents", { documentIds: [one, two, pending, one] })).body.documents.length, 3);
    assert.equal((await call(alpha, "GET", "/matters")).body[0].documents, 3);

    // Another chamber can neither see nor change it.
    assert.deepEqual((await call(beta, "GET", "/matters")).body, []);
    for (const [method, suffix, body] of [["GET", ""], ["GET", "/timeline"], ["GET", "/conflicts"], ["PATCH", "", { title: "Z" }], ["DELETE", ""], ["DELETE", "/documents/" + one], ["POST", "/documents", { documentIds: [foreign] }], ["PUT", "/conflicts/" + "a".repeat(64), { state: "dismissed" }]])
      assert.equal((await call(beta, method, path + suffix, body)).status, 404, method + suffix);
    assert.equal((await call(alpha, "GET", "/matters/not-a-uuid/timeline")).status, 404);

    const timeline = (await call(staff, "GET", path + "/timeline")).body;
    assert.deepEqual([timeline.analysed, timeline.waiting, timeline.failed, timeline.events.map(e => e.date)], [2, 1, 0, ["2023-03-12", "2023-03-21"]]);
    assert.equal(timeline.unreadPages, 0);
    await q("update document_extractions set warnings=$2::jsonb where document_id=$1", [two, JSON.stringify(["Page 7 took too long to recognise and was not read.", "Page 8 contained no readable text."])]);
    for (const view of ["/timeline", "/conflicts"]) assert.equal((await call(alpha, "GET", path + view)).body.unreadPages, 1);
    // More text than can be checked safely is refused with an explanation, and removing it restores the matter.
    const huge = await document(alpha, "Synthetic.");
    await q("update document_extractions set page_results=jsonb_build_array(jsonb_build_object('page',1,'text',repeat('word ',8100000),'source','text-layer','confidence',null)) where document_id=$1", [huge]);
    await call(alpha, "POST", path + "/documents", { documentIds: [huge] });
    const refused = await call(alpha, "GET", path + "/conflicts");
    assert.equal(refused.status, 413); assert.match(refused.body.error, /too much text/);
    assert.equal((await call(alpha, "DELETE", path + "/documents/" + huge)).status, 204);
    const conflict = (await call(alpha, "GET", path + "/conflicts")).body.conflicts[0];
    assert.equal(conflict.review, "open"); assert.equal(conflict.sides.length, 2);
    assert.equal((await call(staff, "PUT", path + "/conflicts/" + conflict.id, { state: "dismissed" })).status, 403);
    assert.equal((await call(alpha, "PUT", path + "/conflicts/" + conflict.id, { state: "dismissed" })).status, 204);
    assert.equal((await call(alpha, "GET", path + "/conflicts")).body.conflicts[0].review, "dismissed");
    assert.equal((await call(alpha, "PUT", path + "/conflicts/" + conflict.id, { state: "open" })).status, 204);
    assert.equal((await call(alpha, "GET", path + "/conflicts")).body.conflicts[0].review, "open");

    // Deleting a document takes it out of the analysis; deleting the matter keeps documents.
    await q("update documents set deleted_at=now() where id=$1", [two]);
    assert.deepEqual((await call(alpha, "GET", path + "/timeline")).body.events.map(e => e.date), ["2023-03-12"]);
    assert.equal((await call(alpha, "DELETE", path + "/documents/" + pending)).status, 204);
    assert.equal((await call(staff, "DELETE", path)).status, 403);
    assert.equal((await call(alpha, "DELETE", path)).status, 204);
    assert.equal((await call(alpha, "GET", "/documents/" + one)).status, 200);

    const documents = Array.from({ length: 101 }, () => randomUUID());
    for (const id of documents) await q("insert into documents(id,tenant_id,uploaded_by,title,filename,status,storage_key) values($1,$2,$3,'Many','m.pdf','uploaded','synthetic')", [id, alpha.tenantId, alpha.id]);
    const big = "/matters/" + (await call(alpha, "POST", "/matters", { title: "Big" })).body.id;
    assert.equal((await call(alpha, "POST", big + "/documents", { documentIds: documents.slice(0, 100) })).status, 200);
    assert.equal((await call(alpha, "POST", big + "/documents", { documentIds: [documents[100]] })).status, 409);
    assert.equal((await call(alpha, "GET", big)).body.documents.length, 100);

    // A chamber with matters and reviews can still be deleted completely.
    const gone = await person(), a1 = await document(gone, "The accident took place on 12.03.2023 near Shivaji Chowk."), a2 = await document(gone, "The accident took place on 21.03.2023 near Shivaji Chowk.");
    const last = "/matters/" + (await call(gone, "POST", "/matters", { title: "Gone" })).body.id;
    await call(gone, "POST", last + "/documents", { documentIds: [a1, a2] });
    const key = (await call(gone, "GET", last + "/conflicts")).body.conflicts[0].id;
    assert.equal((await call(gone, "PUT", last + "/conflicts/" + key, { state: "confirmed" })).status, 204);
    await q("delete from tenants where id=$1", [gone.tenantId]);
    assert.equal((await q("select 1 from matters where tenant_id=$1 union all select 1 from matter_conflict_reviews where tenant_id=$1", [gone.tenantId])).rowCount, 0);

    // Public judgments: signed-in only, separate store, hidden until configured.
    assert.deepEqual((await call(alpha, "GET", "/precedents/config")).body, { enabled: false });
    assert.equal((await call(alpha, "POST", "/precedents/search", { query: "cheque" })).status, 503);
    const embed = text => Array.from({ length: 384 }, (_, i) => Number(i === (/cheque/i.test(text) ? 0 : 1)));
    const embedder = { modelId: "t", revision: "1", quantization: "t", embeddingSpace: "t", tokenCounter: { id: "t", count: s => Math.ceil(s.length / 2) + 2 }, embedDocuments: async a => a.map(embed), embedQueries: async a => a.map(embed) };
    store = await PublicPrecedentStore.open({ synthetic: true });
    await store.ingest({ collection: "synthetic", country: "IN", jurisdiction: "IN-national", court: "Synthetic", bench: "Synthetic", benchStatus: "synthetic", courtLevel: "supreme", year: 2024, decisionDate: "2024-03-01", neutralCitation: "2024 INSC 1", caseId: "S-1", reporterCitation: null, title: "Synthetic", language: "en", topics: [], statutes: [], sourceUrl: "https://example.invalid/a.pdf", officialUrl: null, datasetUrl: "https://example.invalid", metadataUrl: "https://example.invalid/m", license: "CC-BY-4.0", attribution: "Synthetic test only, not a judgment.", sourceEdition: "v1", accessedAt: "2026-12-24", sourceSha256: "a".repeat(64), totalSourcePages: 9, sourceCoverage: "excerpt", pages: [{ page: 4, text: "A cheque was returned unpaid under Section 138." }] }, embedder);
    configurePrecedents(store, embedder);
    assert.equal((await call(null, "POST", "/precedents/search", { query: "cheque" })).status, 401);
    const config = (await call(alpha, "GET", "/precedents/config")).body;
    assert.deepEqual([config.enabled, config.judgments, config.fromYear], [true, 1, 2024]);
    const hit = (await call(alpha, "POST", "/precedents/search", { query: "cheque bounce" })).body.results[0];
    assert.deepEqual([hit.neutralCitation, hit.spans[0].page], ["2024 INSC 1", 4]);
    const filters = { query: "cheque", year: 2024, court: "Synthetic", citation: "2024insc1" };
    for (const [overrides, expected] of [[{},1],[{court:"Other"},0],[{citation:"2024 INSC 2"},0]]) {
      const response = await call(alpha,"POST","/precedents/search",{...filters,...overrides});
      assert.equal(response.status,200);
      assert.equal(response.body.results.length,expected);
    }
    assert.equal((await call(alpha, "POST", "/precedents/search", { query: "cheque", year: 2020 })).body.results.length, 0);
    assert.equal((await call(alpha, "POST", "/precedents/search", { query: "" })).status, 400);
    assert.deepEqual((await call(alpha, "POST", "/precedents/search", { query: "???" })).body.results, []);
    // An unknown word may be a paraphrase: the nearest passages are offered, but labelled.
    const unknown = (await call(alpha, "POST", "/precedents/search", { query: "zzqxv" })).body;
    assert.ok(unknown.results.length); assert.equal(unknown.meaningOnly, true);
  } finally { await store?.close(); await pool.end(); await closeDatabase(); await server.stop(); await db.close(); }
});
