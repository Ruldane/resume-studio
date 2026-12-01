CREATE TABLE "interview_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"language" text NOT NULL,
	"focus" text DEFAULT 'mixed' NOT NULL,
	"planned_length" integer NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"plan" jsonb NOT NULL,
	"debrief" jsonb,
	"provider" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "interview_sessions_id_cand_uq" UNIQUE("id","candidate_id")
);
--> statement-breakpoint
CREATE TABLE "interview_turns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"target_key" text NOT NULL,
	"target_type" text NOT NULL,
	"target_label" text NOT NULL,
	"question" text NOT NULL,
	"answer" text,
	"evaluation" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "interview_sessions" ADD CONSTRAINT "interview_sessions_application_id_candidate_id_applications_id_candidate_id_fk" FOREIGN KEY ("application_id","candidate_id") REFERENCES "public"."applications"("id","candidate_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interview_turns" ADD CONSTRAINT "interview_turns_session_id_candidate_id_interview_sessions_id_candidate_id_fk" FOREIGN KEY ("session_id","candidate_id") REFERENCES "public"."interview_sessions"("id","candidate_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "interview_sessions_app_idx" ON "interview_sessions" USING btree ("application_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "interview_turns_session_pos_uq" ON "interview_turns" USING btree ("session_id","position");