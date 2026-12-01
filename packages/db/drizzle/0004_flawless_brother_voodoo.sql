CREATE TABLE "radar_set_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"set_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"job_snapshot_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "radar_set_jobs_set_job_uq" UNIQUE("set_id","job_id")
);
--> statement-breakpoint
CREATE TABLE "radar_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"profile_id" uuid,
	"name" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "radar_sets_id_cand_uq" UNIQUE("id","candidate_id")
);
--> statement-breakpoint
ALTER TABLE "radar_set_jobs" ADD CONSTRAINT "radar_set_jobs_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radar_set_jobs" ADD CONSTRAINT "radar_set_jobs_set_id_candidate_id_radar_sets_id_candidate_id_fk" FOREIGN KEY ("set_id","candidate_id") REFERENCES "public"."radar_sets"("id","candidate_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radar_sets" ADD CONSTRAINT "radar_sets_candidate_id_workspace_id_candidates_id_workspace_id_fk" FOREIGN KEY ("candidate_id","workspace_id") REFERENCES "public"."candidates"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radar_sets" ADD CONSTRAINT "radar_sets_profile_id_candidate_id_career_profiles_id_candidate_id_fk" FOREIGN KEY ("profile_id","candidate_id") REFERENCES "public"."career_profiles"("id","candidate_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "radar_set_jobs_set_idx" ON "radar_set_jobs" USING btree ("set_id");--> statement-breakpoint
CREATE INDEX "radar_sets_cand_idx" ON "radar_sets" USING btree ("candidate_id");