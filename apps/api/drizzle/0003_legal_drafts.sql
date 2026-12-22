CREATE TYPE "public"."legal_reference_kind" AS ENUM('source', 'external');--> statement-breakpoint
CREATE TABLE "legal_draft_references" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"draft_id" uuid NOT NULL,
	"kind" "legal_reference_kind" NOT NULL,
	"title" varchar(500) NOT NULL,
	"author" varchar(300),
	"publication" varchar(300),
	"year" varchar(30),
	"url" text,
	"source_document_id" uuid,
	"source_title" varchar(500),
	"page" integer,
	"start_offset" integer,
	"end_offset" integer,
	"quote" text,
	"page_hash" varchar(64),
	"source_storage_etag" text,
	"source_type" varchar(20),
	"source_confidence" integer,
	"review_state" varchar(20) DEFAULT 'unreviewed' NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "legal_references_anchor_shape" CHECK (("legal_draft_references"."kind" = 'source' AND "legal_draft_references"."source_document_id" IS NOT NULL AND "legal_draft_references"."page" > 0 AND "legal_draft_references"."start_offset" >= 0 AND "legal_draft_references"."end_offset" > "legal_draft_references"."start_offset" AND "legal_draft_references"."quote" IS NOT NULL AND "legal_draft_references"."page_hash" IS NOT NULL AND "legal_draft_references"."source_title" IS NOT NULL) OR ("legal_draft_references"."kind" = 'external' AND "legal_draft_references"."source_document_id" IS NULL AND "legal_draft_references"."page" IS NULL AND "legal_draft_references"."start_offset" IS NULL AND "legal_draft_references"."end_offset" IS NULL AND "legal_draft_references"."quote" IS NULL AND "legal_draft_references"."page_hash" IS NULL)),
	CONSTRAINT "legal_references_review_state" CHECK ("legal_draft_references"."review_state" IN ('unreviewed','reviewed'))
);
--> statement-breakpoint
CREATE TABLE "legal_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"source_document_id" uuid,
	"title" varchar(250) NOT NULL,
	"content" jsonb NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "legal_drafts_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "legal_drafts_revision_nonnegative" CHECK ("legal_drafts"."revision" >= 0)
);
--> statement-breakpoint
ALTER TABLE "legal_draft_references" ADD CONSTRAINT "legal_draft_references_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_draft_references" ADD CONSTRAINT "legal_references_tenant_draft_fk" FOREIGN KEY ("tenant_id","draft_id") REFERENCES "public"."legal_drafts"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_draft_references" ADD CONSTRAINT "legal_references_tenant_document_fk" FOREIGN KEY ("tenant_id","source_document_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_drafts" ADD CONSTRAINT "legal_drafts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_drafts" ADD CONSTRAINT "legal_drafts_tenant_owner_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_drafts" ADD CONSTRAINT "legal_drafts_tenant_source_fk" FOREIGN KEY ("tenant_id","source_document_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "legal_references_tenant_draft_idx" ON "legal_draft_references" USING btree ("tenant_id","draft_id");--> statement-breakpoint
CREATE INDEX "legal_drafts_tenant_updated_idx" ON "legal_drafts" USING btree ("tenant_id","updated_at");