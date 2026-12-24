import {
  pgTable,
  pgEnum,
  uuid,
  text,
  varchar,
  timestamp,
  index,
  integer,
  jsonb,
  check,
  customType,
  unique,
  foreignKey,
  primaryKey,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";

// ─────────────────────────────────────────────────────────
// CUSTOM TYPE: pgvector column (for AI embeddings / semantic search)
// ─────────────────────────────────────────────────────────
export const vector = (name: string, dimensions: number) =>
  customType<{ data: number[]; driverData: string }>({
    dataType() {
      return `vector(${dimensions})`;
    },
    toDriver(value: number[]) {
      return `[${value.join(",")}]`;
    },
    fromDriver(value: string) {
      return value
        .slice(1, -1)
        .split(",")
        .map(Number);
    },
  })(name);

// ─────────────────────────────────────────────────────────
// ENUMS
// ─────────────────────────────────────────────────────────
export const userRoleEnum = pgEnum("user_role", ["admin", "advocate", "staff"]);

export const documentStatusEnum = pgEnum("document_status", [
  "uploaded",     // just uploaded, OCR not started
  "processing",   // OCR / entity extraction running
  "ready",        // searchable + summarized
  "failed",
]);

export const documentCategoryEnum = pgEnum("document_category", [
  "fir",
  "court_order",
  "pleading",
  "contract",
  "other",
]);

// ─────────────────────────────────────────────────────────
// TENANTS (law firm chambers / advocate organization)
// ─────────────────────────────────────────────────────────
export const tenants = pgTable("tenants", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  jurisdiction: varchar("jurisdiction", { length: 255 }).default("Supreme Court of India • Appellate & Commercial"),
  address: text("address").default("Chambers of Supreme Court of India, Bhagwan Das Road, New Delhi"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

// ─────────────────────────────────────────────────────────
// USERS (advocates / partners / clerks)
// ─────────────────────────────────────────────────────────
export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    email: varchar("email", { length: 255 }).notNull().unique(),
    passwordHash: text("password_hash"),
    fullName: varchar("full_name", { length: 255 }).notNull(),
    role: userRoleEnum("role").notNull().default("advocate"),
    barCouncilId: varchar("bar_council_id", { length: 100 }),
    designation: varchar("designation", { length: 100 }).default("Counsel"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    tenantIdx: index("users_tenant_id_idx").on(table.tenantId),
    tenantUserUnique: unique("users_tenant_user_unique").on(table.tenantId, table.id),
  })
);

export const sessions = pgTable("sessions", {
  tokenHash: varchar("token_hash", { length: 64 }).primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  userIdx: index("sessions_user_id_idx").on(table.userId),
  expiryIdx: index("sessions_expires_at_idx").on(table.expiresAt),
}));

// ─────────────────────────────────────────────────────────
// DOCUMENTS (uploaded legal files with milestone status)
// ─────────────────────────────────────────────────────────
export const documents = pgTable(
  "documents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    uploadedBy: uuid("uploaded_by").notNull(),

    title: varchar("title", { length: 500 }).notNull(),
    filename: varchar("filename", { length: 500 }).notNull(),
    category: documentCategoryEnum("category").notNull().default("other"),
    status: documentStatusEnum("status").notNull().default("uploaded"),

    // Cloudflare R2 / S3 storage key
    storageKey: text("storage_key").notNull(),
    mimeType: varchar("mime_type", { length: 100 }),
    fileBytes: integer("file_bytes"),
    storageEtag: text("storage_etag"),

    // OCR output layer
    ocrText: text("ocr_text"),
    detectedActs: text("detected_acts").array(),

    // AI embedding for semantic similarity search
    embedding: vector("embedding", 1024),

    courtName: varchar("court_name", { length: 255 }).default("Supreme Court of India"),
    caseNumber: varchar("case_number", { length: 100 }),
    fileSize: varchar("file_size", { length: 50 }),
    pages: varchar("pages", { length: 20 }),
    concordance: varchar("concordance", { length: 20 }),

    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    // TOMBSTONE soft-delete
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => ({
    tenantIdx: index("documents_tenant_id_idx").on(table.tenantId),
    statusIdx: index("documents_status_idx").on(table.status),
    updatedAtIdx: index("documents_updated_at_idx").on(table.updatedAt),
    tenantDocumentUnique: unique("documents_tenant_document_unique").on(table.tenantId, table.id),
    tenantUploader: foreignKey({
      name: "documents_tenant_uploader_fk",
      columns: [table.tenantId, table.uploadedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
  })
);

// ─────────────────────────────────────────────────────────
// DOCUMENT SUMMARIES (AI synthesized brief milestone)
// ─────────────────────────────────────────────────────────
export const documentSummaries = pgTable(
  "document_summaries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" })
      .unique(),
    summaryText: text("summary_text").notNull(),
    modelUsed: varchar("model_used", { length: 100 }).notNull().default("Lexora-BGE-M3+Gemini1.5Pro"),
    keyTakeaways: text("key_takeaways"),
    executiveSummary: text("executive_summary"),
    concordance: varchar("concordance", { length: 50 }).default("98.4%"),
    generatedAt: timestamp("generated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    documentIdx: index("summaries_document_id_idx").on(table.documentId),
  })
);

// ─────────────────────────────────────────────────────────
// RELATIONS
// ─────────────────────────────────────────────────────────
// Private direct-upload reservations: never accept a client-supplied storage pathname.
export const documentUploads = pgTable("document_uploads", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull(),
  pathname: text("pathname").notNull().unique(),
  filename: varchar("filename", { length: 500 }).notNull(),
  mimeType: varchar("mime_type", { length: 100 }).notNull(),
  size: integer("size").notNull(),
  tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  documentId: uuid("document_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  cleanedAt: timestamp("cleaned_at", { withTimezone: true }),
}, t => ({
  ownerFk: foreignKey({ name: "upload_tenant_user_fk", columns: [t.tenantId, t.userId], foreignColumns: [users.tenantId, users.id] }),
  documentFk: foreignKey({ name: "upload_tenant_document_fk", columns: [t.tenantId, t.documentId], foreignColumns: [documents.tenantId, documents.id] }).onDelete("cascade"),
  expiryIdx: index("document_uploads_expiry_idx").on(t.expiresAt),
  sizeCheck: check("document_upload_size_check", sql`${t.size} > 0 AND ${t.size} <= 26214400`),
}));

export const documentJobStatusEnum = pgEnum("document_job_status", ["queued", "running", "retry", "succeeded", "failed", "cancelled"]);
export const documentJobs = pgTable("document_jobs", {
  documentId: uuid("document_id").primaryKey(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  status: documentJobStatusEnum("status").default("queued").notNull(),
  attempts: integer("attempts").default(0).notNull(),
  maxAttempts: integer("max_attempts").default(3).notNull(),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).defaultNow().notNull(),
  leaseToken: uuid("lease_token"),
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
  progress: integer("progress").default(0).notNull(),
  errorCode: varchar("error_code", { length: 80 }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, t => ({
  documentFk: foreignKey({ name: "job_tenant_document_fk", columns: [t.tenantId, t.documentId], foreignColumns: [documents.tenantId, documents.id] }).onDelete("cascade"),
  queueIdx: index("document_jobs_queue_idx").on(t.status, t.nextAttemptAt, t.leaseUntil),
  attemptCheck: check("document_job_attempt_check", sql`${t.attempts} >= 0 AND ${t.maxAttempts} BETWEEN 1 AND 10 AND ${t.attempts} <= ${t.maxAttempts}`),
  leaseCheck: check("document_job_lease_check", sql`(${t.status} = 'running' AND ${t.leaseToken} IS NOT NULL AND ${t.leaseUntil} IS NOT NULL) OR (${t.status} <> 'running' AND ${t.leaseToken} IS NULL AND ${t.leaseUntil} IS NULL)`),
  progressCheck: check("document_job_progress_check", sql`${t.progress} BETWEEN 0 AND 100`),
}));

// Durable schedule receipts: duplicate deliveries cannot claim another job.
export const documentJobInvocations = pgTable("document_job_invocations", {
  invocationId: varchar("invocation_id", { length: 180 }).primaryKey(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, t => ({ createdAtIdx:index("document_job_invocations_created_idx").on(t.createdAt) }));

export const documentExtractions = pgTable("document_extractions", {
  documentId: uuid("document_id").primaryKey(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  pageResults: jsonb("page_results").$type<Array<{page:number; text:string; source:"text-layer"|"ocr"|"empty"; confidence:number|null}>>().notNull(),
  warnings: jsonb("warnings").$type<string[]>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, t => ({
  documentFk: foreignKey({ name: "extraction_tenant_document_fk", columns: [t.tenantId, t.documentId], foreignColumns: [documents.tenantId, documents.id] }).onDelete("cascade"),
}));

export const tenantsRelations = relations(tenants, ({ many }) => ({
  users: many(users),
  documents: many(documents),
}));

export const usersRelations = relations(users, ({ one, many }) => ({
  tenant: one(tenants, { fields: [users.tenantId], references: [tenants.id] }),
  documents: many(documents),
}));

export const documentsRelations = relations(documents, ({ one }) => ({
  tenant: one(tenants, { fields: [documents.tenantId], references: [tenants.id] }),
  uploader: one(users, { fields: [documents.uploadedBy], references: [users.id] }),
  summary: one(documentSummaries, {
    fields: [documents.id],
    references: [documentSummaries.documentId],
  }),
}));

export const documentSummariesRelations = relations(documentSummaries, ({ one }) => ({
  document: one(documents, {
    fields: [documentSummaries.documentId],
    references: [documents.id],
  }),
}));

/** Authored legal drafts are separate from immutable OCR extraction and generated briefs. */
export const legalDrafts=pgTable("legal_drafts",{
  id:uuid("id").defaultRandom().primaryKey(),
  tenantId:uuid("tenant_id").notNull().references(()=>tenants.id,{onDelete:"cascade"}),
  createdBy:uuid("created_by").notNull(),
  sourceDocumentId:uuid("source_document_id"),
  title:varchar("title",{length:250}).notNull(),
  content:jsonb("content").$type<Record<string,unknown>>().notNull(),
  revision:integer("revision").notNull().default(0),
  createdAt:timestamp("created_at",{withTimezone:true}).defaultNow().notNull(),
  updatedAt:timestamp("updated_at",{withTimezone:true}).defaultNow().notNull(),
},t=>({
  tenantDraft:unique("legal_drafts_tenant_id_unique").on(t.tenantId,t.id),
  owner:foreignKey({name:"legal_drafts_tenant_owner_fk",columns:[t.tenantId,t.createdBy],foreignColumns:[users.tenantId,users.id]}),
  source:foreignKey({name:"legal_drafts_tenant_source_fk",columns:[t.tenantId,t.sourceDocumentId],foreignColumns:[documents.tenantId,documents.id]}),
  updated:index("legal_drafts_tenant_updated_idx").on(t.tenantId,t.updatedAt),
  revisionCheck:check("legal_drafts_revision_nonnegative",sql`${t.revision} >= 0`),
}));
export const legalReferenceKind=pgEnum("legal_reference_kind",["source","external"]);
export const legalDraftReferences=pgTable("legal_draft_references",{
  id:uuid("id").defaultRandom().primaryKey(),
  tenantId:uuid("tenant_id").notNull().references(()=>tenants.id,{onDelete:"cascade"}),
  draftId:uuid("draft_id").notNull(),
  kind:legalReferenceKind("kind").notNull(),
  title:varchar("title",{length:500}).notNull(),
  author:varchar("author",{length:300}),
  publication:varchar("publication",{length:300}),
  year:varchar("year",{length:30}),
  url:text("url"),
  sourceDocumentId:uuid("source_document_id"),
  sourceTitle:varchar("source_title",{length:500}),
  page:integer("page"),
  startOffset:integer("start_offset"),
  endOffset:integer("end_offset"),
  quote:text("quote"),
  pageHash:varchar("page_hash",{length:64}),
  sourceStorageEtag:text("source_storage_etag"),
  sourceType:varchar("source_type",{length:20}),
  sourceConfidence:integer("source_confidence"),
  reviewState:varchar("review_state",{length:20}).notNull().default("unreviewed"),
  revision:integer("revision").notNull().default(0),
  createdAt:timestamp("created_at",{withTimezone:true}).defaultNow().notNull(),
  updatedAt:timestamp("updated_at",{withTimezone:true}).defaultNow().notNull(),
},t=>({
  draft:foreignKey({name:"legal_references_tenant_draft_fk",columns:[t.tenantId,t.draftId],foreignColumns:[legalDrafts.tenantId,legalDrafts.id]}).onDelete("cascade"),
  source:foreignKey({name:"legal_references_tenant_document_fk",columns:[t.tenantId,t.sourceDocumentId],foreignColumns:[documents.tenantId,documents.id]}),
  byDraft:index("legal_references_tenant_draft_idx").on(t.tenantId,t.draftId),
  shape:check("legal_references_anchor_shape",sql`(${t.kind} = 'source' AND ${t.sourceDocumentId} IS NOT NULL AND ${t.page} > 0 AND ${t.startOffset} >= 0 AND ${t.endOffset} > ${t.startOffset} AND ${t.quote} IS NOT NULL AND ${t.pageHash} IS NOT NULL AND ${t.sourceTitle} IS NOT NULL) OR (${t.kind} = 'external' AND ${t.sourceDocumentId} IS NULL AND ${t.page} IS NULL AND ${t.startOffset} IS NULL AND ${t.endOffset} IS NULL AND ${t.quote} IS NULL AND ${t.pageHash} IS NULL)`),
  review:check("legal_references_review_state",sql`${t.reviewState} IN ('unreviewed','reviewed')`),
}));


// Retrieval generation is an atomic source fence: one live generation per document.
// Children/postings are cascaded when extraction changes or a document is deleted.
export const retrievalIndexes = pgTable("retrieval_indexes", {
  documentId: uuid("document_id").primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  generation: uuid("generation").defaultRandom().notNull(),
  status: varchar("status", { length: 12 }).notNull().default("queued"),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone:true }).notNull().defaultNow(),
  leaseToken: uuid("lease_token"),
  leaseUntil: timestamp("lease_until", { withTimezone:true }),
  sourceRevision: varchar("source_revision", { length: 64 }),
  chunkerVersion: text("chunker_version"),
  counterId: text("counter_id"),
  modelId: text("model_id"),
  modelRevision: text("model_revision"),
  quantization: text("quantization"),
  embeddingSpace: text("embedding_space"),
  updatedAt: timestamp("updated_at", { withTimezone:true }).notNull().defaultNow(),
}, t=>({
  scope: unique("retrieval_index_scope_unique").on(t.tenantId,t.documentId,t.generation),
  documentFk: foreignKey({name:"retrieval_index_document_fk",columns:[t.tenantId,t.documentId],foreignColumns:[documents.tenantId,documents.id]}).onDelete("cascade"),
  due: index("retrieval_index_due_idx").on(t.status,t.nextAttemptAt),
  tenant: index("retrieval_index_tenant_idx").on(t.tenantId,t.status),
  state: check("retrieval_index_state_ck",sql`${t.status} IN ('queued','running','retry','ready','failed') AND ${t.attempts} BETWEEN 0 AND 3 AND ((${t.status} = 'running' AND ${t.leaseToken} IS NOT NULL AND ${t.leaseUntil} IS NOT NULL) OR (${t.status} <> 'running' AND ${t.leaseToken} IS NULL AND ${t.leaseUntil} IS NULL)) AND (${t.status} <> 'ready' OR (${t.sourceRevision} IS NOT NULL AND ${t.chunkerVersion} IS NOT NULL AND ${t.counterId} IS NOT NULL AND ${t.modelId} IS NOT NULL AND ${t.modelRevision} IS NOT NULL AND ${t.quantization} IS NOT NULL AND ${t.embeddingSpace} IS NOT NULL))`),
}));
export const retrievalParents = pgTable("retrieval_parents", {
  id: varchar("id",{length:64}).primaryKey(),
  tenantId: uuid("tenant_id").notNull(), documentId: uuid("document_id").notNull(), generation: uuid("generation").notNull(),
  ordinal: integer("ordinal").notNull(),
  spans: jsonb("spans").notNull(), headings: jsonb("headings").notNull(),
},t=>({
  scope: unique("retrieval_parent_scope_unique").on(t.tenantId,t.documentId,t.generation,t.id),
  generationFk: foreignKey({name:"retrieval_parent_generation_fk",columns:[t.tenantId,t.documentId,t.generation],foreignColumns:[retrievalIndexes.tenantId,retrievalIndexes.documentId,retrievalIndexes.generation]}).onDelete("cascade"),
}));
export const retrievalChildren = pgTable("retrieval_children", {
  id: varchar("id",{length:64}).primaryKey(),
  tenantId: uuid("tenant_id").notNull(), documentId: uuid("document_id").notNull(), generation: uuid("generation").notNull(),
  parentId: varchar("parent_id",{length:64}).notNull(),
  ordinal: integer("ordinal").notNull(), text: text("text").notNull(),
  spans: jsonb("spans").notNull(), headings: jsonb("headings").notNull(),
  tokenCount: integer("token_count").notNull(), termCount: integer("term_count").notNull(),
  citationKeys: text("citation_keys").array().notNull(),
  embedding: vector("embedding",384).notNull(),
},t=>({
  scope: unique("retrieval_child_scope_unique").on(t.tenantId,t.documentId,t.generation,t.id),
  parentFk: foreignKey({name:"retrieval_child_parent_fk",columns:[t.tenantId,t.documentId,t.generation,t.parentId],foreignColumns:[retrievalParents.tenantId,retrievalParents.documentId,retrievalParents.generation,retrievalParents.id]}).onDelete("cascade"),
  byParent: index("retrieval_child_parent_idx").on(t.tenantId,t.documentId,t.generation,t.parentId),
  byCitation: index("retrieval_child_citation_idx").using("gin",t.citationKeys),
  positive: check("retrieval_child_counts_ck",sql`${t.tokenCount} > 0 AND ${t.termCount} >= 0`),
  norm: check("retrieval_child_norm_ck",sql`abs(vector_norm(${t.embedding})-1.0)<=0.005`),
}));
export const retrievalTerms = pgTable("retrieval_terms", {
  tenantId: uuid("tenant_id").notNull(), documentId: uuid("document_id").notNull(), generation: uuid("generation").notNull(),
  childId: varchar("child_id",{length:64}).notNull(),
  term: text("term").notNull(),
  tf: integer("tf").notNull(),
},t=>({
  uniqueTerm: unique("retrieval_term_unique").on(t.tenantId,t.documentId,t.generation,t.childId,t.term),
  childFk: foreignKey({name:"retrieval_term_child_fk",columns:[t.tenantId,t.documentId,t.generation,t.childId],foreignColumns:[retrievalChildren.tenantId,retrievalChildren.documentId,retrievalChildren.generation,retrievalChildren.id]}).onDelete("cascade"),
  termIdx: index("retrieval_term_lookup_idx").on(t.tenantId,t.term),
  positive: check("retrieval_term_tf_ck",sql`${t.tf} > 0`),
}));


// Matters group a chamber's documents by case. Timelines and conflicts are computed
// from the current extraction, never stored, so they cannot go stale.
// created_by and reviewed_by are set from the session and carry no foreign key: one would stop a chamber being deleted.
export const matters = pgTable("matters", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  createdBy: uuid("created_by").notNull(),
  title: varchar("title", { length: 300 }).notNull(),
  caseNumber: varchar("case_number", { length: 150 }),
  courtName: varchar("court_name", { length: 255 }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, t => ({
  scope: unique("matters_tenant_id_unique").on(t.tenantId, t.id),
  updated: index("matters_tenant_updated_idx").on(t.tenantId, t.updatedAt),
}));
export const matterDocuments = pgTable("matter_documents", {
  tenantId: uuid("tenant_id").notNull(),
  matterId: uuid("matter_id").notNull(),
  documentId: uuid("document_id").notNull(),
  addedAt: timestamp("added_at", { withTimezone: true }).defaultNow().notNull(),
}, t => ({
  once: primaryKey({ name: "matter_documents_pk", columns: [t.matterId, t.documentId] }),
  matter: foreignKey({ name: "matter_documents_matter_fk", columns: [t.tenantId, t.matterId], foreignColumns: [matters.tenantId, matters.id] }).onDelete("cascade"),
  document: foreignKey({ name: "matter_documents_document_fk", columns: [t.tenantId, t.documentId], foreignColumns: [documents.tenantId, documents.id] }).onDelete("cascade"),
  byDocument: index("matter_documents_document_idx").on(t.tenantId, t.documentId),
}));
/** Counsel's decision on a possible conflict. The key covers its values and sources, so new evidence reopens it. */
export const matterConflictReviews = pgTable("matter_conflict_reviews", {
  tenantId: uuid("tenant_id").notNull(),
  matterId: uuid("matter_id").notNull(),
  conflictKey: varchar("conflict_key", { length: 64 }).notNull(),
  state: varchar("state", { length: 12 }).notNull(),
  reviewedBy: uuid("reviewed_by").notNull(),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }).defaultNow().notNull(),
}, t => ({
  once: primaryKey({ name: "matter_conflict_reviews_pk", columns: [t.matterId, t.conflictKey] }),
  matter: foreignKey({ name: "matter_conflict_reviews_matter_fk", columns: [t.tenantId, t.matterId], foreignColumns: [matters.tenantId, matters.id] }).onDelete("cascade"),
  stateCheck: check("matter_conflict_reviews_state_ck", sql`${t.state} IN ('confirmed','dismissed')`),
}));
