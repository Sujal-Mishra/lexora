CREATE TABLE "retrieval_children" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"generation" uuid NOT NULL,
	"parent_id" varchar(64) NOT NULL,
	"ordinal" integer NOT NULL,
	"text" text NOT NULL,
	"spans" jsonb NOT NULL,
	"headings" jsonb NOT NULL,
	"token_count" integer NOT NULL,
	"term_count" integer NOT NULL,
	"citation_keys" text[] NOT NULL,
	"embedding" vector(384) NOT NULL,
	CONSTRAINT "retrieval_child_scope_unique" UNIQUE("tenant_id","document_id","generation","id"),
	CONSTRAINT "retrieval_child_counts_ck" CHECK ("retrieval_children"."token_count" > 0 AND "retrieval_children"."term_count" >= 0),
	CONSTRAINT "retrieval_child_norm_ck" CHECK (abs(vector_norm("retrieval_children"."embedding")-1.0)<=0.005)
);
--> statement-breakpoint
CREATE TABLE "retrieval_indexes" (
	"document_id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"generation" uuid DEFAULT gen_random_uuid() NOT NULL,
	"status" varchar(12) DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_token" uuid,
	"lease_until" timestamp with time zone,
	"source_revision" varchar(64),
	"chunker_version" text,
	"counter_id" text,
	"model_id" text,
	"model_revision" text,
	"quantization" text,
	"embedding_space" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "retrieval_index_scope_unique" UNIQUE("tenant_id","document_id","generation"),
	CONSTRAINT "retrieval_index_state_ck" CHECK ("retrieval_indexes"."status" IN ('queued','running','retry','ready','failed') AND "retrieval_indexes"."attempts" BETWEEN 0 AND 3 AND (("retrieval_indexes"."status" = 'running' AND "retrieval_indexes"."lease_token" IS NOT NULL AND "retrieval_indexes"."lease_until" IS NOT NULL) OR ("retrieval_indexes"."status" <> 'running' AND "retrieval_indexes"."lease_token" IS NULL AND "retrieval_indexes"."lease_until" IS NULL)) AND ("retrieval_indexes"."status" <> 'ready' OR ("retrieval_indexes"."source_revision" IS NOT NULL AND "retrieval_indexes"."chunker_version" IS NOT NULL AND "retrieval_indexes"."counter_id" IS NOT NULL AND "retrieval_indexes"."model_id" IS NOT NULL AND "retrieval_indexes"."model_revision" IS NOT NULL AND "retrieval_indexes"."quantization" IS NOT NULL AND "retrieval_indexes"."embedding_space" IS NOT NULL)))
);
--> statement-breakpoint
CREATE TABLE "retrieval_parents" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"generation" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"spans" jsonb NOT NULL,
	"headings" jsonb NOT NULL,
	CONSTRAINT "retrieval_parent_scope_unique" UNIQUE("tenant_id","document_id","generation","id")
);
--> statement-breakpoint
CREATE TABLE "retrieval_terms" (
	"tenant_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"generation" uuid NOT NULL,
	"child_id" varchar(64) NOT NULL,
	"term" text NOT NULL,
	"tf" integer NOT NULL,
	CONSTRAINT "retrieval_term_unique" UNIQUE("tenant_id","document_id","generation","child_id","term"),
	CONSTRAINT "retrieval_term_tf_ck" CHECK ("retrieval_terms"."tf" > 0)
);
--> statement-breakpoint
ALTER TABLE "retrieval_children" ADD CONSTRAINT "retrieval_child_parent_fk" FOREIGN KEY ("tenant_id","document_id","generation","parent_id") REFERENCES "public"."retrieval_parents"("tenant_id","document_id","generation","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retrieval_indexes" ADD CONSTRAINT "retrieval_index_document_fk" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retrieval_parents" ADD CONSTRAINT "retrieval_parent_generation_fk" FOREIGN KEY ("tenant_id","document_id","generation") REFERENCES "public"."retrieval_indexes"("tenant_id","document_id","generation") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retrieval_terms" ADD CONSTRAINT "retrieval_term_child_fk" FOREIGN KEY ("tenant_id","document_id","generation","child_id") REFERENCES "public"."retrieval_children"("tenant_id","document_id","generation","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "retrieval_child_parent_idx" ON "retrieval_children" USING btree ("tenant_id","document_id","generation","parent_id");--> statement-breakpoint
CREATE INDEX "retrieval_child_citation_idx" ON "retrieval_children" USING gin ("citation_keys");--> statement-breakpoint
CREATE INDEX "retrieval_index_due_idx" ON "retrieval_indexes" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "retrieval_index_tenant_idx" ON "retrieval_indexes" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE INDEX "retrieval_term_lookup_idx" ON "retrieval_terms" USING btree ("tenant_id","term");--> statement-breakpoint
-- Extraction changes invalidate the entire generation even before a worker runs.
-- This fires in the existing durable OCR completion transaction; no model runs there.
CREATE FUNCTION lexora_queue_retrieval_extraction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM retrieval_indexes WHERE document_id=OLD.document_id AND tenant_id=OLD.tenant_id;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.page_results IS NOT DISTINCT FROM NEW.page_results THEN
    RETURN NEW;
  END IF;
  DELETE FROM retrieval_indexes WHERE document_id=NEW.document_id AND tenant_id=NEW.tenant_id;
  INSERT INTO retrieval_indexes (document_id,tenant_id)
  SELECT NEW.document_id,NEW.tenant_id
  FROM documents d WHERE d.id=NEW.document_id AND d.tenant_id=NEW.tenant_id AND d.deleted_at IS NULL;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER retrieval_extraction_queue AFTER INSERT OR UPDATE OF page_results OR DELETE ON document_extractions
FOR EACH ROW EXECUTE FUNCTION lexora_queue_retrieval_extraction();
--> statement-breakpoint
CREATE FUNCTION lexora_drop_deleted_retrieval() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.deleted_at IS NOT NULL THEN
    DELETE FROM retrieval_indexes WHERE document_id=NEW.id AND tenant_id=NEW.tenant_id;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER retrieval_document_tombstone AFTER UPDATE OF deleted_at ON documents
FOR EACH ROW WHEN (OLD.deleted_at IS DISTINCT FROM NEW.deleted_at) EXECUTE FUNCTION lexora_drop_deleted_retrieval();
--> statement-breakpoint
INSERT INTO retrieval_indexes (tenant_id,document_id)
SELECT e.tenant_id,e.document_id FROM document_extractions e
JOIN documents d ON (d.tenant_id,d.id)=(e.tenant_id,e.document_id)
WHERE d.deleted_at IS NULL AND d.status='ready' ON CONFLICT DO NOTHING;
