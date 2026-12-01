CREATE TABLE "voice_audio" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"part" integer NOT NULL,
	"storage_key" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"origin" text NOT NULL,
	"offset_ms" integer DEFAULT 0 NOT NULL,
	"duration_ms" integer,
	"status" text DEFAULT 'queued' NOT NULL,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voice_audio_id_cand_uq" UNIQUE("id","candidate_id")
);
--> statement-breakpoint
CREATE TABLE "voice_segments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"audio_id" uuid,
	"part" integer NOT NULL,
	"idx" integer NOT NULL,
	"start_ms" integer,
	"end_ms" integer,
	"text" text NOT NULL,
	"origin" text NOT NULL,
	"edited" boolean DEFAULT false NOT NULL,
	"span_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "voice_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"title" text NOT NULL,
	"language" text NOT NULL,
	"consent_at" timestamp with time zone NOT NULL,
	"consent_version" text NOT NULL,
	"status" text DEFAULT 'collecting' NOT NULL,
	"source_id" uuid,
	"extraction" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finalized_at" timestamp with time zone,
	CONSTRAINT "voice_sessions_id_cand_uq" UNIQUE("id","candidate_id")
);
--> statement-breakpoint
ALTER TABLE "voice_audio" ADD CONSTRAINT "voice_audio_session_id_candidate_id_voice_sessions_id_candidate_id_fk" FOREIGN KEY ("session_id","candidate_id") REFERENCES "public"."voice_sessions"("id","candidate_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_segments" ADD CONSTRAINT "voice_segments_session_id_candidate_id_voice_sessions_id_candidate_id_fk" FOREIGN KEY ("session_id","candidate_id") REFERENCES "public"."voice_sessions"("id","candidate_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_segments" ADD CONSTRAINT "voice_segments_audio_id_candidate_id_voice_audio_id_candidate_id_fk" FOREIGN KEY ("audio_id","candidate_id") REFERENCES "public"."voice_audio"("id","candidate_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_segments" ADD CONSTRAINT "voice_segments_span_id_candidate_id_source_spans_id_candidate_id_fk" FOREIGN KEY ("span_id","candidate_id") REFERENCES "public"."source_spans"("id","candidate_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_sessions" ADD CONSTRAINT "voice_sessions_candidate_id_workspace_id_candidates_id_workspace_id_fk" FOREIGN KEY ("candidate_id","workspace_id") REFERENCES "public"."candidates"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_sessions" ADD CONSTRAINT "voice_sessions_source_id_candidate_id_sources_id_candidate_id_fk" FOREIGN KEY ("source_id","candidate_id") REFERENCES "public"."sources"("id","candidate_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "voice_audio_session_idx" ON "voice_audio" USING btree ("session_id","part");--> statement-breakpoint
CREATE INDEX "voice_segments_session_idx" ON "voice_segments" USING btree ("session_id","part","idx");--> statement-breakpoint
CREATE INDEX "voice_sessions_cand_idx" ON "voice_sessions" USING btree ("candidate_id","created_at");