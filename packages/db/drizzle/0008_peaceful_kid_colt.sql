CREATE TABLE "model_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"candidate_id" uuid,
	"actor" jsonb NOT NULL,
	"task_class" text NOT NULL,
	"feature" text NOT NULL,
	"purpose" text NOT NULL,
	"contract_id" text,
	"operation_key" text NOT NULL,
	"call_index" integer NOT NULL,
	"request_hash" text NOT NULL,
	"system" text NOT NULL,
	"prompt" text NOT NULL,
	"images" jsonb,
	"output_mode" text NOT NULL,
	"output_schema" jsonb,
	"status" text DEFAULT 'pending' NOT NULL,
	"output" jsonb,
	"validation_errors" jsonb,
	"attempts" integer DEFAULT 0 NOT NULL,
	"origin" jsonb NOT NULL,
	"drift" jsonb,
	"outcome" jsonb,
	"submitted_by" text,
	"settled_at" timestamp with time zone,
	"submitted_at" timestamp with time zone,
	"consumed_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "model_tasks" ADD CONSTRAINT "model_tasks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_tasks" ADD CONSTRAINT "model_tasks_candidate_id_workspace_id_candidates_id_workspace_id_fk" FOREIGN KEY ("candidate_id","workspace_id") REFERENCES "public"."candidates"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "model_tasks_ws_status_idx" ON "model_tasks" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE INDEX "model_tasks_op_idx" ON "model_tasks" USING btree ("workspace_id","operation_key");--> statement-breakpoint
CREATE UNIQUE INDEX "model_tasks_open_call_uq" ON "model_tasks" USING btree ("workspace_id","operation_key","call_index") WHERE settled_at is null and status in ('pending', 'submitted', 'consumed');