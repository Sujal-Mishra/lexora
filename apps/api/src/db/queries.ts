import { and, desc, eq, gt, isNull, lt, getTableColumns } from "drizzle-orm";
import { z } from "zod";
import { HTTPException } from "hono/http-exception";
import { database } from "./index.js";
import { documents, documentSummaries, tenants, users, sessions } from "./schema.js";

type UserRole = typeof users.$inferSelect.role;
type DocumentStatus = typeof documents.$inferSelect.status;
const uuid = z.string().uuid();
const { passwordHash: _passwordHash, ...publicUserColumns } = getTableColumns(users);

export function publicUser(user: typeof users.$inferSelect) {
  const { passwordHash: _hash, ...profile } = user;
  return profile;
}

export async function registerChambers(input: {
  chamberName: string; email: string; fullName: string; barRoll?: string; passwordHash: string;
}) {
  return database().transaction(async (tx) => {
    const [tenant] = await tx.insert(tenants).values({ name: input.chamberName }).returning();
    const [user] = await tx.insert(users).values({
      tenantId: tenant.id, email: input.email, fullName: input.fullName,
      barCouncilId: input.barRoll, passwordHash: input.passwordHash,
      role: "admin", designation: "Managing Counsel",
    }).returning();
    return { user, tenant };
  });
}

export async function getTenantById(id: string) {
  if (!uuid.safeParse(id).success) return undefined;
  return database().query.tenants.findFirst({ where: eq(tenants.id, id) });
}

export async function updateTenant(id: string, input: { name?: string; jurisdiction?: string; address?: string }) {
  const [updated] = await database().update(tenants).set({ ...input, updatedAt: new Date() })
    .where(eq(tenants.id, id)).returning();
  return updated;
}

export async function createUser(input: {
  tenantId: string; email: string; fullName: string; role?: UserRole;
  barCouncilId?: string; designation?: string; passwordHash: string;
}) {
  const [user] = await database().insert(users).values(input).returning(publicUserColumns);
  return user;
}

export async function getUserByEmail(email: string) {
  return database().query.users.findFirst({ where: eq(users.email, email), with: { tenant: true } });
}

export async function getCredentialUserById(userId: string) {
  if (!uuid.safeParse(userId).success) return undefined;
  return database().query.users.findFirst({ where: eq(users.id, userId), with: { tenant: true } });
}

export async function getUserById(tenantId: string, userId: string) {
  if (!uuid.safeParse(userId).success) return undefined;
  const [profile] = await database().select(publicUserColumns).from(users)
    .where(and(eq(users.tenantId, tenantId), eq(users.id, userId)));
  return profile;
}

export async function listUsersForTenant(tenantId: string) {
  return database().select(publicUserColumns).from(users)
    .where(eq(users.tenantId, tenantId)).orderBy(desc(users.createdAt));
}

export async function updateUser(tenantId: string, id: string, input: {
  fullName?: string; role?: UserRole; barCouncilId?: string; designation?: string; passwordHash?: string;
}) {
  if (!uuid.safeParse(id).success) return undefined;
  return database().transaction(async (tx) => {
    // Serialize administrator role changes inside a chambers so simultaneous updates
    // cannot remove its last administrator.
    if (input.role && input.role !== "admin") {
      await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for("update");
      const administrators = await tx.select({ id: users.id }).from(users)
        .where(and(eq(users.tenantId, tenantId), eq(users.role, "admin")));
      if (administrators.length === 1 && administrators[0].id === id) {
        throw new HTTPException(409, { message: "Chambers requires an administrator" });
      }
    }
    const [updated] = await tx.update(users).set({ ...input, updatedAt: new Date() })
      .where(and(eq(users.tenantId, tenantId), eq(users.id, id))).returning(publicUserColumns);
    if (updated && input.passwordHash) {
      await tx.delete(sessions).where(eq(sessions.userId, id));
    }
    return updated;
  });
}

export async function createSession(userId: string, expectedPasswordHash: string, tokenHash: string, expiresAt: Date) {
  return database().transaction(async (tx) => {
    // A credential change and a concurrent login must serialize on the same user.
    // Never issue a fresh session based on a password that has just been revoked.
    const [user] = await tx.select({ passwordHash: users.passwordHash }).from(users)
      .where(eq(users.id, userId)).for("update");
    if (!user || user.passwordHash !== expectedPasswordHash) return false;
    await tx.delete(sessions).where(and(eq(sessions.userId, userId), lt(sessions.expiresAt, new Date())));
    await tx.insert(sessions).values({ userId, tokenHash, expiresAt });
    return true;
  });
}

export async function findSession(tokenHash: string) {
  const [session] = await database().select({
    user: publicUserColumns, tenant: getTableColumns(tenants), expiresAt: sessions.expiresAt,
  }).from(sessions).innerJoin(users, eq(users.id, sessions.userId))
    .innerJoin(tenants, eq(tenants.id, users.tenantId))
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, new Date())));
  return session;
}

export async function deleteSession(tokenHash: string) {
  await database().delete(sessions).where(eq(sessions.tokenHash, tokenHash));
}

export async function changePassword(userId: string, previousHash: string, newHash: string) {
  return database().transaction(async (tx) => {
    const [updated] = await tx.update(users).set({ passwordHash: newHash, updatedAt: new Date() })
      .where(and(eq(users.id, userId), eq(users.passwordHash, previousHash))).returning({ id: users.id });
    if (!updated) return false;
    await tx.delete(sessions).where(eq(sessions.userId, userId));
    return true;
  });
}

type NewDocument = Pick<typeof documents.$inferInsert, "tenantId" | "uploadedBy" | "title" | "category" | "courtName" | "caseNumber" | "fileSize" | "pages" | "mimeType"> & {
  filename?: string; storageKey?: string;
};

export async function createDocument(input: NewDocument) {
  const [doc] = await database().insert(documents).values({
    ...input, filename: input.filename || input.title, storageKey: input.storageKey || "",
    status: "uploaded",
  }).returning();
  return doc;
}

export async function listDocumentsForTenant(tenantId: string) {
  return database().query.documents.findMany({
    where: and(eq(documents.tenantId, tenantId), isNull(documents.deletedAt)),
    orderBy: desc(documents.createdAt),
    columns: { embedding: false, storageKey: false, storageEtag: false },
  });
}

export async function getDocumentById(tenantId: string, documentId: string) {
  if (!uuid.safeParse(documentId).success) return undefined;
  return database().query.documents.findFirst({
    where: and(eq(documents.id, documentId), eq(documents.tenantId, tenantId), isNull(documents.deletedAt)),
    columns: { embedding: false },
  });
}

type DocumentMetadata = Pick<typeof documents.$inferInsert, "courtName" | "caseNumber" | "pages" | "detectedActs" | "category">;

export async function updateDocumentStatus(tenantId: string, documentId: string,
  status: DocumentStatus, ocrText?: string, concordance?: string, extra?: DocumentMetadata) {
  if (!uuid.safeParse(documentId).success) return undefined;
  const [doc] = await database().update(documents).set({
    ...extra, status, ocrText, concordance, updatedAt: new Date(),
  }).where(and(eq(documents.id, documentId), eq(documents.tenantId, tenantId), isNull(documents.deletedAt))).returning();
  return doc;
}

export async function softDeleteDocument(tenantId: string, documentId: string) {
  if (!uuid.safeParse(documentId).success) return undefined;
  const [doc] = await database().update(documents).set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(documents.id, documentId), eq(documents.tenantId, tenantId), isNull(documents.deletedAt))).returning();
  return doc;
}

export async function getDocumentsUpdatedSince(tenantId: string, since: Date) {
  return database().query.documents.findMany({
    where: and(eq(documents.tenantId, tenantId), gt(documents.updatedAt, since)),
    orderBy: desc(documents.updatedAt),
    columns: { embedding: false, storageKey: false, storageEtag: false },
  });
}

type NewSummary = {
  documentId: string; summaryText: string; modelUsed: string; keyTakeaways?: string[];
  executiveSummary?: string; concordance?: string;
};

export async function saveDocumentSummary(tenantId: string, input: NewSummary) {
  if (!uuid.safeParse(input.documentId).success) return undefined;
  return database().transaction(async (tx) => {
    const [doc] = await tx.select({ id: documents.id }).from(documents).where(and(
      eq(documents.id, input.documentId), eq(documents.tenantId, tenantId), isNull(documents.deletedAt)
    )).for("update");
    if (!doc) return undefined;
    const values = { ...input, keyTakeaways: input.keyTakeaways ? JSON.stringify(input.keyTakeaways) : null };
    const [summary] = await tx.insert(documentSummaries).values(values).onConflictDoUpdate({
      target: documentSummaries.documentId,
      set: { ...values, generatedAt: new Date() },
    }).returning();
    return summary;
  });
}

export async function getDocumentSummary(tenantId: string, documentId: string) {
  if (!uuid.safeParse(documentId).success) return undefined;
  const [result] = await database().select({
    summary: getTableColumns(documentSummaries), title: documents.title,
  }).from(documentSummaries).innerJoin(documents, eq(documents.id, documentSummaries.documentId))
    .where(and(eq(documents.id, documentId), eq(documents.tenantId, tenantId), isNull(documents.deletedAt)));
  return result;
}

export async function listDocumentSummaries(tenantId: string) {
  return database().select({
    summary: getTableColumns(documentSummaries), title: documents.title,
  }).from(documentSummaries).innerJoin(documents, eq(documents.id, documentSummaries.documentId))
    .where(and(eq(documents.tenantId, tenantId), isNull(documents.deletedAt)))
    .orderBy(desc(documentSummaries.generatedAt));
}
