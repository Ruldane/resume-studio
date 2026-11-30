CREATE TABLE "application_packets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"filename" text NOT NULL,
	"storage_key" text NOT NULL,
	"checksum" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"manifest" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "basis" jsonb;--> statement-breakpoint
ALTER TABLE "application_packets" ADD CONSTRAINT "application_packets_application_id_candidate_id_applications_id_candidate_id_fk" FOREIGN KEY ("application_id","candidate_id") REFERENCES "public"."applications"("id","candidate_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "application_packets_version_uq" ON "application_packets" USING btree ("application_id","version");