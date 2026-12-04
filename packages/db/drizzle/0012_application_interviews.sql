CREATE TABLE "application_interviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"format" text NOT NULL,
	"status" text NOT NULL,
	"outcome" text NOT NULL,
	"round" integer,
	"scheduled_at" timestamp with time zone,
	"duration_minutes" integer,
	"self_rating" integer,
	"difficulty" integer,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "application_interviews" ADD CONSTRAINT "application_interviews_application_id_candidate_id_applications_id_candidate_id_fk" FOREIGN KEY ("application_id","candidate_id") REFERENCES "public"."applications"("id","candidate_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "application_interviews_app_idx" ON "application_interviews" USING btree ("application_id","scheduled_at");--> statement-breakpoint
CREATE INDEX "application_interviews_cand_idx" ON "application_interviews" USING btree ("candidate_id","scheduled_at");