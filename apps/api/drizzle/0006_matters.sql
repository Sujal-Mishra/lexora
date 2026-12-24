CREATE TABLE "matter_conflict_reviews" (
	"tenant_id" uuid NOT NULL,
	"matter_id" uuid NOT NULL,
	"conflict_key" varchar(64) NOT NULL,
	"state" varchar(12) NOT NULL,
	"reviewed_by" uuid NOT NULL,
	"reviewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "matter_conflict_reviews_pk" PRIMARY KEY("matter_id","conflict_key"),
	CONSTRAINT "matter_conflict_reviews_state_ck" CHECK ("matter_conflict_reviews"."state" IN ('confirmed','dismissed'))
);
--> statement-breakpoint
CREATE TABLE "matter_documents" (
	"tenant_id" uuid NOT NULL,
	"matter_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "matter_documents_pk" PRIMARY KEY("matter_id","document_id")
);
--> statement-breakpoint
CREATE TABLE "matters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"title" varchar(300) NOT NULL,
	"case_number" varchar(150),
	"court_name" varchar(255),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "matters_tenant_id_unique" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "matter_conflict_reviews" ADD CONSTRAINT "matter_conflict_reviews_matter_fk" FOREIGN KEY ("tenant_id","matter_id") REFERENCES "public"."matters"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matter_documents" ADD CONSTRAINT "matter_documents_matter_fk" FOREIGN KEY ("tenant_id","matter_id") REFERENCES "public"."matters"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matter_documents" ADD CONSTRAINT "matter_documents_document_fk" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matters" ADD CONSTRAINT "matters_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "matter_documents_document_idx" ON "matter_documents" USING btree ("tenant_id","document_id");--> statement-breakpoint
CREATE INDEX "matters_tenant_updated_idx" ON "matters" USING btree ("tenant_id","updated_at");