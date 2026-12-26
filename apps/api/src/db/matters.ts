import { createHash } from "node:crypto";
import { UNREAD_PAGE } from "../services/ocrService.js";
import { and, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { database } from "./index.js";
import { documentExtractions, documents, matterConflictReviews, matterDocuments, matters } from "./schema.js";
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
/** Beyond this a matter is refused with a message instead of exhausting memory: roughly 15,000 to 30,000 pages. */
export const MAX_MATTER_TEXT = 40_000_000;
export class MatterTooLarge extends Error {}
const readable = (tenantId: string, id: string) => and(eq(matterDocuments.tenantId, tenantId), eq(matterDocuments.matterId, id), eq(documents.status, "ready"));
const extraction = and(eq(documentExtractions.tenantId, documents.tenantId), eq(documentExtractions.documentId, documents.id));
/**
 * What the matter's finished documents are, without their text, plus how many are not readable yet.
 * `key` changes whenever a document is added, removed, renamed or read again.
 */
export async function matterEvidence(tenantId: string, id: string): Promise<{ key: string; analysed: number; waiting: number; failed: number; unreadPages: number; load: () => Promise<FactDocument[]> } | undefined> {
  const matter = await getMatter(tenantId, id);
  if (!matter) return undefined;
  const rows = await database().select({ id: documents.id, title: documents.title, readAt: documentExtractions.updatedAt, warnings: documentExtractions.warnings })
    .from(matterDocuments).innerJoin(documents, liveDocument).innerJoin(documentExtractions, extraction).where(readable(tenantId, id)).orderBy(matterDocuments.addedAt, documents.id);
  const failed = matter.documents.filter(item => item.status === "failed").length;
  const unreadPages = rows.flatMap(row => row.warnings).filter(warning => warning.endsWith(UNREAD_PAGE)).length;
  const key = createHash("sha256").update(JSON.stringify([tenantId, id, rows.map(row => [row.id, row.title, row.readAt])])).digest("hex");
  return { key, analysed: rows.length, waiting: matter.documents.length - rows.length - failed, failed, unreadPages, load: () => matterText(tenantId, id) };
}
/** The extracted pages, once their size is known to be safe to load. */
async function matterText(tenantId: string, id: string): Promise<FactDocument[]> {
  const [{ size }] = await database().select({ size: sql<string>`coalesce(sum(length(${documentExtractions.pageResults}::text)), 0)` })
    .from(matterDocuments).innerJoin(documents, liveDocument).innerJoin(documentExtractions, extraction).where(readable(tenantId, id));
  if (Number(size) > MAX_MATTER_TEXT) throw new MatterTooLarge();
  return database().select({ id: documents.id, title: documents.title, pages: documentExtractions.pageResults })
    .from(matterDocuments).innerJoin(documents, liveDocument).innerJoin(documentExtractions, extraction).where(readable(tenantId, id)).orderBy(matterDocuments.addedAt, documents.id);
}
export async function conflictReviews(tenantId: string, id: string) {
  const rows = await database().select({ key: matterConflictReviews.conflictKey, state: matterConflictReviews.state }).from(matterConflictReviews).where(and(eq(matterConflictReviews.tenantId, tenantId), eq(matterConflictReviews.matterId, id)));
  return new Map(rows.map(row => [row.key, row.state]));
}
export async function reviewConflict(tenantId: string, id: string, conflictKey: string, reviewedBy: string, state: "confirmed" | "dismissed" | "open") {
  const [matter] = await database().select({ id: matters.id }).from(matters).where(owned(tenantId, id));
  if (!matter) return false;
  if (state === "open") await database().delete(matterConflictReviews).where(and(eq(matterConflictReviews.tenantId, tenantId), eq(matterConflictReviews.matterId, id), eq(matterConflictReviews.conflictKey, conflictKey)));
  else await database().insert(matterConflictReviews).values({ tenantId, matterId: id, conflictKey, state, reviewedBy }).onConflictDoUpdate({ target: [matterConflictReviews.matterId, matterConflictReviews.conflictKey], set: { state, reviewedBy, reviewedAt: new Date() } });
  return true;
}
