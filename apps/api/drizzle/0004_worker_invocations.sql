CREATE TABLE "document_job_invocations" (
	"invocation_id" varchar(180) PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "document_job_invocations_created_idx" ON "document_job_invocations" USING btree ("created_at");