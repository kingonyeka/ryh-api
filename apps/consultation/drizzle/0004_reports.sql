CREATE TYPE "public"."report_status" AS ENUM('awaiting_transcript', 'drafting', 'draft_ready', 'draft_failed', 'published');--> statement-breakpoint
CREATE TABLE "reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"user_id" uuid,
	"assessment_id" uuid,
	"status" "report_status" DEFAULT 'awaiting_transcript' NOT NULL,
	"transcript" text,
	"transcript_source" text,
	"transcript_id" text,
	"transcript_received_at" timestamp with time zone,
	"transcript_deleted_at" timestamp with time zone,
	"clinician_notes" text DEFAULT '' NOT NULL,
	"ai_draft" jsonb,
	"ai_model" text,
	"draft_attempts" integer DEFAULT 0 NOT NULL,
	"draft_started_at" timestamp with time zone,
	"drafted_at" timestamp with time zone,
	"draft_error" text,
	"content" jsonb,
	"private_notes" text DEFAULT '' NOT NULL,
	"answers_applied_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"published_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "transcript_consent" boolean;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "reports_booking_key" ON "reports" USING btree ("booking_id");--> statement-breakpoint
CREATE INDEX "reports_user_idx" ON "reports" USING btree ("user_id","published_at");--> statement-breakpoint
CREATE INDEX "reports_status_idx" ON "reports" USING btree ("status","updated_at");