CREATE TABLE "candidate_self_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "candidate_self_profiles_cand_uq" UNIQUE("candidate_id")
);
--> statement-breakpoint
ALTER TABLE "mcp_tokens" ADD COLUMN "all_candidates" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "candidate_self_profiles" ADD CONSTRAINT "candidate_self_profiles_candidate_id_workspace_id_candidates_id_workspace_id_fk" FOREIGN KEY ("candidate_id","workspace_id") REFERENCES "public"."candidates"("id","workspace_id") ON DELETE cascade ON UPDATE no action;