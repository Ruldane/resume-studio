CREATE TABLE "tremplin_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"url" text DEFAULT 'http://host.docker.internal:8000/mcp' NOT NULL,
	"host_header" text DEFAULT '127.0.0.1:8000',
	"app_url" text DEFAULT 'http://127.0.0.1:5173' NOT NULL,
	"secret_ciphertext" text,
	"secret_key_id" text,
	"token_mask" text,
	"last_sync_at" timestamp with time zone,
	"last_sync" jsonb,
	"last_error" text,
	"postings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tremplin_links_candidate_uq" UNIQUE("candidate_id")
);
--> statement-breakpoint
ALTER TABLE "tremplin_links" ADD CONSTRAINT "tremplin_links_candidate_id_workspace_id_candidates_id_workspace_id_fk" FOREIGN KEY ("candidate_id","workspace_id") REFERENCES "public"."candidates"("id","workspace_id") ON DELETE cascade ON UPDATE no action;