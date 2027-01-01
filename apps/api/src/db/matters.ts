import { createHash } from "node:crypto";
import { UNREAD_PAGE } from "../services/ocrService.js";
import { and, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { database, withAnalysisRead, withAnalysisConnection } from "./index.js";
import { checkDeadline } from "../services/analysisDeadline.js";
import { documentExtractions, documents, matterConflictReviews, matterDocuments, matters, users } from "./schema.js";
import type { FactDocument } from "../services/caseFacts.js";

export const MAX_MATTER_DOCUMENTS = 100;
type Details = { title: string; caseNumber?: string | null; courtName?: string | null };
const owned = (tenantId: string, id: string) => and(eq(matters.tenantId, tenantId), eq(matters.id, id));
const liveDocument = and(eq(documents.tenantId, matterDocuments.tenantId), eq(documents.id, matterDocuments.documentId), isNull(documents.deletedAt));

export const listMatters = (tenantId: string) => database()
  .select({ id: matters.id, title: matters.title, caseNumber: matters.caseNumber, courtName: matters.courtName, updatedAt: matters.updatedAt, documents: count(documents.id) })
  .from(matters).leftJoin(matterDocuments, and(eq(matterDocuments.tenantId, matters.tenantId), eq(matterDocuments.matterId, matters.id))).leftJoin(documents, liveDocument)
  .where(eq(matters.tenantId, tenantId)).groupBy(matters.id).orderBy(desc(matters.updatedAt));

export async function getMatter(tenantId: string, id: string) {
  const [matter] = await database().select().from(matters).where(owned(tenantId, id));
  if (!matter) return undefined;
  const files = await database().select({ id: documents.id, title: documents.title, filename: documents.filename, status: documents.status, pages: documents.pages })
    .from(matterDocuments).innerJoin(documents, liveDocument).where(and(eq(matterDocuments.tenantId, tenantId), eq(matterDocuments.matterId, id))).orderBy(matterDocuments.addedAt);
  return { id: matter.id, title: matter.title, caseNumber: matter.caseNumber, courtName: matter.courtName, createdAt: matter.createdAt, updatedAt: matter.updatedAt, documents: files };
}
export async function createMatter(tenantId: string, createdBy: string, details: Details) {
  const [created] = await database().insert(matters).values({ tenantId, createdBy, ...details }).returning({ id: matters.id });
  return created.id;
}
export async function updateMatter(tenantId: string, id: string, details: Partial<Details>) {
  return (await database().update(matters).set({ ...details, updatedAt: new Date() }).where(owned(tenantId, id)).returning({ id: matters.id })).length > 0;
}
/** Removes the grouping and its reviews. The documents themselves stay in the repository. */
export async function deleteMatter(tenantId: string, id: string) {
  return (await database().delete(matters).where(owned(tenantId, id)).returning({ id: matters.id })).length > 0;
}
export async function addMatterDocuments(tenantId: string, id: string, documentIds: string[]): Promise<"added" | "missing" | "full"> {
  return database().transaction(async tx => {
    const [matter] = await tx.select({ id: matters.id }).from(matters).where(owned(tenantId, id)).for("update");
    if (!matter) return "missing";
    const wanted = [...new Set(documentIds)];
    const found = await tx.select({ id: documents.id }).from(documents).where(and(eq(documents.tenantId, tenantId), inArray(documents.id, wanted), isNull(documents.deletedAt)));
    if (found.length !== wanted.length) return "missing";
    await tx.insert(matterDocuments).values(wanted.map(documentId => ({ tenantId, matterId: id, documentId }))).onConflictDoNothing();
    const [{ total }] = await tx.select({ total: count(documents.id) }).from(matterDocuments).innerJoin(documents, liveDocument).where(and(eq(matterDocuments.tenantId, tenantId), eq(matterDocuments.matterId, id)));
    if (total > MAX_MATTER_DOCUMENTS) { await tx.delete(matterDocuments).where(and(eq(matterDocuments.matterId, id), inArray(matterDocuments.documentId, wanted), sql`${matterDocuments.addedAt} = now()`)); return "full"; }
    await tx.update(matters).set({ updatedAt: new Date() }).where(owned(tenantId, id));
    return "added";
  });
}
export async function removeMatterDocument(tenantId: string, id: string, documentId: string) {
  return (await database().delete(matterDocuments).where(and(eq(matterDocuments.tenantId, tenantId), eq(matterDocuments.matterId, id), eq(matterDocuments.documentId, documentId))).returning({ id: matterDocuments.documentId })).length > 0;
}
/** Beyond this a matter is refused before its page text is transferred from the database. */
export const MAX_MATTER_TEXT = 40_000_000;
export class MatterTooLarge extends Error {}
export class MatterEvidenceChanged extends Error {
  constructor() { super("The matter evidence changed. Refresh and try again."); }
}
const readable = (tenantId: string, id: string) => and(eq(matterDocuments.tenantId, tenantId), eq(matterDocuments.matterId, id), eq(documents.status, "ready"));
const extraction = and(eq(documentExtractions.tenantId, documents.tenantId), eq(documentExtractions.documentId, documents.id));
type ReadDatabase = Pick<ReturnType<typeof database>, "select">;

/**
 * One statement observes membership, status, warnings, content digest and
 * length under the same PostgreSQL MVCC snapshot. Only ready originals with
 * an extraction contribute text. Hash the page JSON in PostgreSQL (not the
 * millisecond-resolution update date alone); the caller receives only metadata.
 */
async function evidenceSnapshot(db: ReadDatabase, tenantId: string, id: string) {
  const ready = and(eq(documents.status, "ready"), extraction);
  const rows = await db.select({
    id: documents.id, title: documents.title, status: documents.status,
    extractionId: documentExtractions.documentId,
    readAt: sql<string | null>`${documentExtractions.updatedAt}::text`,
    warnings: documentExtractions.warnings,
    size: sql<number>`coalesce(length(${documentExtractions.pageResults}::text), 0)`,
    digest: sql<string | null>`encode(sha256(convert_to(${documentExtractions.pageResults}::text, 'UTF8')), 'hex')`,
  }).from(matters)
    .leftJoin(matterDocuments, and(eq(matterDocuments.tenantId, matters.tenantId), eq(matterDocuments.matterId, matters.id)))
    .leftJoin(documents, liveDocument)
    .leftJoin(documentExtractions, ready)
    .where(owned(tenantId, id)).orderBy(matterDocuments.addedAt, documents.id);
  if (!rows.length) return undefined;
  const members = rows.filter(row => row.id !== null);
  const readableRows = members.filter(row => row.extractionId !== null);
  const failed = members.filter(row => row.status === "failed").length;
  const unreadPages = readableRows.flatMap(row => row.warnings ?? []).filter(warning => warning.endsWith(UNREAD_PAGE)).length;
  const size = readableRows.reduce((sum, row) => sum + Number(row.size), 0);
  const key = createHash("sha256").update(JSON.stringify([tenantId, id, members.map(row =>
    [row.id, row.title, row.status, row.extractionId, row.readAt, row.digest, row.warnings, row.size])])).digest("hex");
  return { key, analysed: readableRows.length, waiting: members.length - readableRows.length - failed, failed, unreadPages, size };
}

/** Metadata and its lazy loader always describe the same evidence version.
 * No database transaction is held open while waiting for a worker or cache hit.
 */
export async function matterEvidence(tenantId: string, id: string, signal?: AbortSignal): Promise<{ key: string; analysed: number; waiting: number; failed: number; unreadPages: number; load: (signal?: AbortSignal) => Promise<FactDocument[]> } | undefined> {
  const snapshot = await withAnalysisRead(signal, db => evidenceSnapshot(db, tenantId, id));
  if (!snapshot) return undefined;
  const { size, ...counts } = snapshot;
  if (size > MAX_MATTER_TEXT) throw new MatterTooLarge();
  return { ...counts, load: (loadSignal?: AbortSignal) => withAnalysisRead(loadSignal, db => db.transaction(async tx => {
    // Revalidate after acquiring worker admission, then load the pages in
    // the same repeatable-read snapshot as the size/key check. Reject rather
    // than putting a different revision into an old analysis-cache entry.
    const current = await evidenceSnapshot(tx, tenantId, id);
    if (!current || current.key !== counts.key) throw new MatterEvidenceChanged();
    if (current.size > MAX_MATTER_TEXT) throw new MatterTooLarge();
    return tx.select({ id: documents.id, title: documents.title, pages: documentExtractions.pageResults })
      .from(matterDocuments).innerJoin(documents, liveDocument).innerJoin(documentExtractions, extraction)
      .where(readable(tenantId, id)).orderBy(matterDocuments.addedAt, documents.id);
  }, { isolationLevel: "repeatable read", accessMode: "read only" })) };
}

export async function conflictReviews(tenantId: string, id: string, signal?: AbortSignal) {
  return withAnalysisRead(signal, async db => {
    const rows = await db.select({ key: matterConflictReviews.conflictKey, state: matterConflictReviews.state }).from(matterConflictReviews).where(and(eq(matterConflictReviews.tenantId, tenantId), eq(matterConflictReviews.matterId, id)));
    return new Map(rows.map(row => [row.key, row.state]));
  });
}

/** Route passes a finding id verified against the analysed evidence key.
 * Revalidate under short database locks before changing the review so
 * concurrent membership edits, document updates and extraction writes
 * cannot slip between the final check and the mutation.
 */
export async function reviewConflict(tenantId: string, id: string, conflictKey: string, reviewedBy: string, state: "confirmed" | "dismissed" | "open", evidenceKey: string, signal?: AbortSignal): Promise<"reviewed" | "missing" | "stale" | "forbidden"> {
  return withAnalysisConnection(signal, (db, scope) => db.transaction(async tx => {
    const [matter] = await tx.select({ id: matters.id }).from(matters).where(owned(tenantId, id)).for("update");
    if (!matter) return "missing";
    const [reviewer] = await tx.select({ role: users.role }).from(users).where(and(eq(users.id, reviewedBy), eq(users.tenantId, tenantId))).for("share");
    if (!reviewer || reviewer.role === "staff") return "forbidden";
    const membership = await tx.select({ id: matterDocuments.documentId }).from(matterDocuments)
      .where(and(eq(matterDocuments.tenantId, tenantId), eq(matterDocuments.matterId, id))).orderBy(matterDocuments.documentId);
    const ids = membership.map(row => row.id);
    if (ids.length) {
      // FOR UPDATE on parent document rows also excludes new extraction
      // inserts (FK key-share). Existing extraction updates are locked separately.
      await tx.select({ id: documents.id }).from(documents)
        .where(and(eq(documents.tenantId, tenantId), inArray(documents.id, ids))).orderBy(documents.id).for("update");
      // A direct removal can race the initial membership read. Lock the
      // surviving join rows after the document locks (cascade-safe order).
      await tx.select({ id: matterDocuments.documentId }).from(matterDocuments)
        .where(and(eq(matterDocuments.tenantId, tenantId), eq(matterDocuments.matterId, id)))
        .orderBy(matterDocuments.documentId).for("update");
      await tx.select({ id: documentExtractions.documentId }).from(documentExtractions)
        .where(and(eq(documentExtractions.tenantId, tenantId), inArray(documentExtractions.documentId, ids)))
        .orderBy(documentExtractions.documentId).for("update");
    }
    const current = await evidenceSnapshot(tx, tenantId, id);
    if (!current || current.key !== evidenceKey || current.size > MAX_MATTER_TEXT) return "stale";
    checkDeadline(scope);
    if (state === "open") await tx.delete(matterConflictReviews).where(and(eq(matterConflictReviews.tenantId, tenantId), eq(matterConflictReviews.matterId, id), eq(matterConflictReviews.conflictKey, conflictKey)));
    else await tx.insert(matterConflictReviews).values({ tenantId, matterId: id, conflictKey, state, reviewedBy }).onConflictDoUpdate({ target: [matterConflictReviews.matterId, matterConflictReviews.conflictKey], set: { state, reviewedBy, reviewedAt: new Date() } });
    checkDeadline(scope);
    return "reviewed";
  }));
}
