CREATE TABLE "committee_passes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"packet" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"verdicts" jsonb,
	"synthesis" jsonb,
	"calls_planned" integer DEFAULT 4 NOT NULL,
	"model" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "profile_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"title" text NOT NULL,
	"origin" text NOT NULL,
	"learning_type" text DEFAULT 'other' NOT NULL,
	"url" text,
	"filename" text,
	"source_id" uuid NOT NULL,
	"statement" text,
	"completed_on" text,
	"statement_claim_id" uuid,
	"state" text DEFAULT 'extracting' NOT NULL,
	"extraction" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"impact" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profile_documents_id_cand_uq" UNIQUE("id","candidate_id")
);
--> statement-breakpoint
CREATE TABLE "proof_projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"skill_key" text NOT NULL,
	"skill_label" text NOT NULL,
	"origin" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"plan" jsonb NOT NULL,
	"plan_version" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"repo_url" text,
	"repo_source_id" uuid,
	"repo_linked_at" timestamp with time zone,
	"model" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "committee_passes" ADD CONSTRAINT "committee_passes_candidate_id_workspace_id_candidates_id_workspace_id_fk" FOREIGN KEY ("candidate_id","workspace_id") REFERENCES "public"."candidates"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "committee_passes" ADD CONSTRAINT "committee_passes_application_id_candidate_id_applications_id_candidate_id_fk" FOREIGN KEY ("application_id","candidate_id") REFERENCES "public"."applications"("id","candidate_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_documents" ADD CONSTRAINT "profile_documents_candidate_id_workspace_id_candidates_id_workspace_id_fk" FOREIGN KEY ("candidate_id","workspace_id") REFERENCES "public"."candidates"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_documents" ADD CONSTRAINT "profile_documents_source_id_candidate_id_sources_id_candidate_id_fk" FOREIGN KEY ("source_id","candidate_id") REFERENCES "public"."sources"("id","candidate_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_documents" ADD CONSTRAINT "profile_documents_statement_claim_id_candidate_id_evidence_claims_id_candidate_id_fk" FOREIGN KEY ("statement_claim_id","candidate_id") REFERENCES "public"."evidence_claims"("id","candidate_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proof_projects" ADD CONSTRAINT "proof_projects_candidate_id_workspace_id_candidates_id_workspace_id_fk" FOREIGN KEY ("candidate_id","workspace_id") REFERENCES "public"."candidates"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proof_projects" ADD CONSTRAINT "proof_projects_repo_source_id_candidate_id_sources_id_candidate_id_fk" FOREIGN KEY ("repo_source_id","candidate_id") REFERENCES "public"."sources"("id","candidate_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "committee_passes_app_idx" ON "committee_passes" USING btree ("application_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "profile_documents_source_uq" ON "profile_documents" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "profile_documents_cand_idx" ON "profile_documents" USING btree ("candidate_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "proof_projects_cand_skill_uq" ON "proof_projects" USING btree ("candidate_id","skill_key");--> statement-breakpoint
CREATE INDEX "proof_projects_cand_idx" ON "proof_projects" USING btree ("candidate_id","updated_at");